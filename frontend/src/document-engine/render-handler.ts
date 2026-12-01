import { renderPdfWithLayout } from "./renderer";
import type { PdfLayoutReport } from "./layout-report";
import { specNeedsShaping } from "./spec-text";
import {
  DocumentEngineError,
  type PdfDocumentSpec,
  type PdfTextShaper,
} from "./types";
import {
  RENDER_PROTOCOL_VERSION,
  isBytesRef,
  type FinalReply,
  type RenderRequest,
  type WarmRequest,
  type WireAssets,
  type WireBytes,
  type WireError,
  type WireSpec,
} from "./render-protocol";

/**
 * The byte arrays this worker was sent (fonts, pictures), by fingerprint, oldest first. A message names bytes by their
 * fingerprint and carries them only the first time, so the 1.2 MB of fonts are not copied on every render.
 */
export type BytesCache = Map<string, Uint8Array>;
/** Past this many arrays (or bytes) the oldest are forgotten; a message that needs one again gets a `need` reply. */
export const MAX_CACHED_BLOBS = 24;
export const MAX_CACHED_BLOB_BYTES = 48 * 1024 * 1024;
const workerBytes: BytesCache = new Map();

/** Test seam: forgets every byte array the worker kept. */
export function clearWorkerBytes(cache: BytesCache = workerBytes): void {
  cache.clear();
}

function remember(cache: BytesCache, blobs: Record<string, Uint8Array> | undefined) {
  if (!blobs) return;
  for (const [key, bytes] of Object.entries(blobs)) {
    cache.delete(key);
    cache.set(key, bytes);
  }
  let total = 0;
  for (const bytes of cache.values()) total += bytes.byteLength;
  // The newest entries (this message's) are last: older ones go first, never the ones just sent.
  for (const key of cache.keys()) {
    if (cache.size <= MAX_CACHED_BLOBS && total <= MAX_CACHED_BLOB_BYTES) break;
    if (blobs[key]) continue;
    total -= cache.get(key)!.byteLength;
    cache.delete(key);
  }
}

/** The bytes behind a reference (or the inline bytes); a missing one is noted in `missing`. */
function bytesOf(value: WireBytes | undefined, cache: BytesCache, missing: Set<string>): Uint8Array | undefined {
  if (value === undefined) return undefined;
  if (!isBytesRef(value)) return value;
  const known = cache.get(value.ref);
  if (known) {
    // Used lately: last in line to be forgotten.
    cache.delete(value.ref);
    cache.set(value.ref, known);
    return known;
  }
  missing.add(value.ref);
  return undefined;
}

type Resolved = { spec: PdfDocumentSpec; arabic: Uint8Array | undefined };

/** The spec with every reference replaced by its bytes, the fonts in `spec.fonts` and the Arabic font beside it. */
function resolve(
  wire: WireSpec | undefined,
  assets: WireAssets,
  cache: BytesCache,
  missing: Set<string>,
): Resolved {
  const spec = { ...(wire ?? {}) } as PdfDocumentSpec;
  if (wire?.branding) {
    const branding = { ...wire.branding } as Record<string, unknown>;
    for (const slot of ["logo", "stamp", "signature", "letterhead"] as const) {
      const image = wire.branding[slot];
      if (image) branding[slot] = { ...image, bytes: bytesOf(image.bytes, cache, missing) };
    }
    spec.branding = branding as unknown as PdfDocumentSpec["branding"];
  }
  if (assets.fonts) {
    const regular = bytesOf(assets.fonts.regular, cache, missing);
    const bold = bytesOf(assets.fonts.bold, cache, missing);
    const arabicFont = bytesOf(assets.fonts.arabic, cache, missing);
    if (regular) {
      spec.fonts = { regular };
      if (bold) spec.fonts.bold = bold;
      if (arabicFont) spec.fonts.arabic = arabicFont;
    }
  }
  return { spec, arabic: bytesOf(assets.arabic, cache, missing) };
}

/** Thrown by an environment that cannot shape Arabic; the client then renders that spec on the main thread. */
export class ShaperUnavailableError extends Error {
  constructor(message = "Text shaping is unavailable in this worker.") {
    super(message);
    this.name = "ShaperUnavailableError";
  }
}

/** What the handler needs from where it runs. The worker supplies the OffscreenCanvas shaper, tests supply mocks. */
export type HandlerEnv = {
  /**
   * The shaper for an Arabic font file. It may be shared across renders (the worker keeps one per font); the handler
   * never disposes it. Absent, or throwing `ShaperUnavailableError`, means "this environment cannot shape".
   */
  shaperFor?: (arabic: Uint8Array) => Promise<PdfTextShaper>;
  /** The engine entry; the real `renderPdfWithLayout` unless a test substitutes it (it is preferred over `render`). */
  renderWithLayout?: (
    spec: PdfDocumentSpec,
  ) => Promise<{ bytes: Uint8Array; layout: PdfLayoutReport }>;
  /** A bytes-only engine entry (tests): the reply then carries no layout. */
  render?: (spec: PdfDocumentSpec) => Promise<Uint8Array>;
  /** The byte arrays sent to this worker so far; the worker's own (module) cache unless a test supplies one. */
  bytes?: BytesCache;
};

export function toWireError(error: unknown): WireError {
  if (error instanceof DocumentEngineError)
    return { name: error.name, message: error.message, code: error.code };
  if (error instanceof ShaperUnavailableError)
    return {
      name: error.name,
      message: error.message,
      shaperUnavailable: true,
    };
  if (error instanceof Error)
    return { name: error.name, message: error.message };
  return { name: "Error", message: "The PDF could not be drawn." };
}

/** An exactly-sized ArrayBuffer holding `bytes` (the transferred buffer must carry nothing but the PDF). */
function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  )
    return bytes.buffer;
  return bytes.slice().buffer;
}

/**
 * One render, as a pure function of the request: the same engine call the main thread makes, over the same spec, fonts
 * and (for Arabic) the same canvas shaping arithmetic, so the bytes are the same. It never throws: a failure comes back
 * as an `error` reply. The worker entry only wraps this in `onmessage` / `postMessage`.
 */
export async function handleRender(
  request: RenderRequest,
  env: HandlerEnv = {},
): Promise<FinalReply> {
  try {
    if (request.v !== undefined && request.v > RENDER_PROTOCOL_VERSION)
      throw new Error("The render worker is older than the page that asked for this render. Reload the page.");
    const cache = env.bytes ?? workerBytes;
    remember(cache, request.blobs);
    const missing = new Set<string>();
    const { spec, arabic } = resolve(request.spec, request.assets, cache, missing);
    if (missing.size) return { type: "need", id: request.id, keys: [...missing] };
    if (specNeedsShaping(spec)) {
      // The engine's own recoverable error stays the answer when the caller supplied no Arabic font at all.
      if (arabic) {
        if (!env.shaperFor) throw new ShaperUnavailableError();
        spec.shaper = await env.shaperFor(arabic);
      }
    }
    // A substituted bytes-only renderer (tests) replies without a layout; the real engine always carries one.
    const { bytes, layout } = env.renderWithLayout
      ? await env.renderWithLayout(spec)
      : env.render
        ? { bytes: await env.render(spec), layout: undefined }
        : await renderPdfWithLayout(spec);
    return {
      type: "done",
      id: request.id,
      bytes: exactBuffer(bytes),
      ...(layout ? { layout } : {}),
    };
  } catch (error) {
    return { type: "error", id: request.id, error: toWireError(error) };
  }
}

/** The spec of the warm-up render: one bold line and one regular line, so both document fonts are parsed and embedded. */
export function warmSpec(): PdfDocumentSpec {
  return {
    orgId: 1,
    title: "Warm-up",
    reference: "W-1",
    branding: { orgId: 1, name: "Warm-up" },
    blocks: [
      { type: "text", text: "Warm-up", bold: true, size: 14 },
      { type: "text", text: "The first page is drawn before anyone asks for it." },
    ],
  };
}

/**
 * Keeps the fonts of a `warm` request and draws `warmSpec()` once with them: the fonts are parsed, the engine's code is
 * compiled and its caches (the whole-file font's deflate, the glyph widths, the inflated bold tables) are filled, so the
 * first real render only pays for its own text. Never throws: a failed warm-up is just a worker that is not warm.
 */
export async function handleWarm(request: WarmRequest, env: HandlerEnv = {}): Promise<FinalReply> {
  try {
    const cache = env.bytes ?? workerBytes;
    remember(cache, request.blobs);
    const missing = new Set<string>();
    const { spec } = resolve(undefined, request.assets, cache, missing);
    if (missing.size) return { type: "need", id: request.id, keys: [...missing] };
    const warm: PdfDocumentSpec = { ...warmSpec(), ...(spec.fonts ? { fonts: spec.fonts } : {}) };
    if (env.renderWithLayout) await env.renderWithLayout(warm);
    else if (env.render) await env.render(warm);
    else await renderPdfWithLayout(warm);
    return { type: "warmed", id: request.id };
  } catch (error) {
    return { type: "error", id: request.id, error: toWireError(error) };
  }
}

/** The buffers to transfer (not copy) with a reply. */
export function transferList(reply: FinalReply): ArrayBuffer[] {
  return reply.type === "done" ? [reply.bytes] : [];
}
