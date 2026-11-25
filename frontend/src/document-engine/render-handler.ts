import { renderPdfWithLayout } from "./renderer";
import type { PdfLayoutReport } from "./layout-report";
import { specNeedsShaping } from "./spec-text";
import {
  DocumentEngineError,
  type PdfDocumentSpec,
  type PdfTextShaper,
} from "./types";
import type {
  FinalReply,
  RenderRequest,
  WireError,
} from "./render-protocol";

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
    const spec: PdfDocumentSpec = { ...request.spec };
    if (request.assets.fonts) spec.fonts = request.assets.fonts;
    if (specNeedsShaping(spec)) {
      // The engine's own recoverable error stays the answer when the caller supplied no Arabic font at all.
      if (request.assets.arabic) {
        if (!env.shaperFor) throw new ShaperUnavailableError();
        spec.shaper = await env.shaperFor(request.assets.arabic);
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

/** The buffers to transfer (not copy) with a reply. */
export function transferList(reply: FinalReply): ArrayBuffer[] {
  return reply.type === "done" ? [reply.bytes] : [];
}
