import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../api/contracts";
import type { RequestContext } from "../../../api/client";
import { isAbort } from "../../../api/errors";
import { useAuth } from "../../../auth/provider";
import { useWorkspace } from "../../../app/workspace-context";
import { previewDraft } from "./sample";
import type { TemplateKind } from "./template-model";
import type { TemplateValue } from "./template-value";

/**
 * A gallery card's picture is page one of the REAL PDF: `createDocumentPdf` over `previewDraft(org, kind, value)` (the
 * same spec builder a document and the editor's live preview use), drawn by pdf.js at about 240 px wide. It therefore shows
 * the labelled sample data, the organization's own logo, colours and letterhead, and can never drift from the PDF.
 *
 * Cheap by construction (AGENTS rules 16 and 17):
 * - a card renders only while it is on screen (IntersectionObserver); one that scrolls away before its turn is dropped;
 * - at most `MAX_CONCURRENT_THUMBNAILS` renders run at once, in one queue shared by every card;
 * - finished pictures are cached (`THUMBNAIL_CACHE_LIMIT`, least recently used first out) by organization, template or
 *   starter, version and a hash of the branding, so a changed logo or colour draws again and nothing else does;
 * - every card makes and revokes its own object URL, and a render that is overtaken is aborted and never shown;
 * - a failure (or a browser without IntersectionObserver) is not an error screen: the card keeps its text.
 */

export const MAX_CONCURRENT_THUMBNAILS = 2;
export const THUMBNAIL_CACHE_LIMIT = 60;
/** The picture is this wide in CSS pixels (drawn at up to twice that on dense screens). */
export const THUMBNAIL_WIDTH_PX = 240;
/** A card starts drawing a little before it scrolls into view. */
const ROOT_MARGIN = "100px";

/* ------------------------------------------------------------------ queue */

type Waiting = { start: () => void; fail: (error: unknown) => void };
const waiting: Waiting[] = [];
let running = 0;
/** Bumped by `resetThumbnails`, so a job from before the reset does not give back a slot it no longer holds. */
let epoch = 0;

function pump() {
  while (running < MAX_CONCURRENT_THUMBNAILS && waiting.length > 0) {
    const next = waiting.shift();
    if (!next) break;
    running += 1;
    next.start();
  }
}

const aborted = () => new DOMException("Aborted", "AbortError");

/**
 * Runs `task` when one of the shared slots is free. `cancel` removes a job that has not started (its promise rejects with an
 * abort) and aborts the signal of one that has; a running job keeps its slot until it settles.
 */
export function runThumbnailJob<T>(task: (signal: AbortSignal) => Promise<T>): {
  promise: Promise<T>;
  cancel: () => void;
} {
  const controller = new AbortController();
  let entry: Waiting | null = null;
  const promise = new Promise<T>((resolve, reject) => {
    entry = {
      start: () => {
        const mine = epoch;
        void Promise.resolve()
          .then(() => task(controller.signal))
          .then(resolve, reject)
          .finally(() => {
            if (mine !== epoch) return;
            running -= 1;
            pump();
          });
      },
      fail: reject,
    };
    waiting.push(entry);
  });
  pump();
  return {
    promise,
    cancel: () => {
      controller.abort();
      const index = entry ? waiting.indexOf(entry) : -1;
      if (entry && index >= 0) {
        waiting.splice(index, 1);
        entry.fail(aborted());
      }
    },
  };
}

/** Renders and waiting, for tests and diagnostics. */
export function thumbnailQueueState() {
  return { running, waiting: waiting.length };
}

/* ------------------------------------------------------------------ cache */

/** Finished pictures and optional skipped-logo notice. Every card makes and revokes its own object URL. */
type CachedThumbnail = { picture: Blob; warning: string };
const cache = new Map<string, CachedThumbnail>();

function cacheGet(key: string): CachedThumbnail | undefined {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function cacheSet(key: string, value: CachedThumbnail) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > THUMBNAIL_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function thumbnailCacheSize(): number {
  return cache.size;
}

/** Test hook: forget every picture and every job that has not started. */
export function resetThumbnails() {
  cache.clear();
  epoch += 1;
  running = 0;
  for (const job of waiting.splice(0)) job.fail(aborted());
}

/** What a thumbnail shows of the organization: a change to any of these draws the pictures again. */
const BRAND_FIELDS = [
  "name",
  "logo_url",
  "letterhead_url",
  "brand_color",
  "name_arabic",
  "tagline",
  "address",
  "tax_id",
  // Also printed on the sample page.
  "stamp_url",
  "signature_url",
  "currency",
  "bank_details",
] as const;

/** FNV-1a, 32 bits, as hex: a short stable stand-in for the branding text in a cache key (not a security hash). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    h ^= text.charCodeAt(index);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function brandKey(org: Pick<Organization, "id">): string {
  const record = org as unknown as Record<string, unknown>;
  return hash(
    JSON.stringify(
      BRAND_FIELDS.map((field) =>
        typeof record[field] === "string" ? record[field] : null,
      ),
    ),
  );
}

/** `${orgId}:${templateId or starterId}:${version}:${brandKey}`. */
export function thumbnailCacheKey(
  org: Pick<Organization, "id">,
  id: string,
  version: string | number,
): string {
  return `${org.id}:${id}:${version}:${brandKey(org)}`;
}

/* --------------------------------------------------------------- drawing */

/** The PDF builder and engine, loaded once, on the first picture that is needed (AGENTS rule 16). */
let engine: Promise<typeof import("../pdf")> | null = null;
function loadEngine() {
  engine ??= import("../pdf").catch((error: unknown) => {
    engine = null;
    throw error;
  });
  return engine;
}

function check(signal: AbortSignal) {
  if (signal.aborted) throw aborted();
}

/** pdf.js and its worker address, loaded once, when the first page is drawn. */
let pdfjs: Promise<{
  lib: typeof import("pdfjs-dist");
  worker: string;
}> | null = null;
function loadPdfjs() {
  pdfjs ??= Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ])
    .then(([lib, worker]) => ({ lib, worker: worker.default }))
    .catch((error: unknown) => {
      pdfjs = null;
      throw error;
    });
  return pdfjs;
}

/** Page one of a PDF as a PNG about `THUMBNAIL_WIDTH_PX` wide. pdf.js loads only when this first runs. */
async function pdfFirstPageImage(pdf: Blob, signal: AbortSignal): Promise<Blob> {
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  check(signal);
  const { lib, worker } = await loadPdfjs();
  check(signal);
  lib.GlobalWorkerOptions.workerSrc = worker;
  const task = lib.getDocument({
    data: bytes,
    useSystemFonts: false,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    wasmUrl: "/pdfjs/wasm/",
    useWorkerFetch: true,
    stopAtErrors: true,
    disableAutoFetch: true,
    disableRange: true,
    enableXfa: false,
  });
  const abort = () => void task.destroy();
  signal.addEventListener("abort", abort, { once: true });
  const canvas = document.createElement("canvas");
  try {
    const document_ = await task.promise;
    check(signal);
    const page = await document_.getPage(1);
    try {
      const unit = page.getViewport({ scale: 1 });
      const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const viewport = page.getViewport({
        scale: (THUMBNAIL_WIDTH_PX * density) / unit.width,
      });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const render = page.render({ canvas, viewport });
      const stop = () => render.cancel();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await render.promise;
      } finally {
        signal.removeEventListener("abort", stop);
      }
      check(signal);
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (picture) =>
            picture
              ? resolve(picture)
              : reject(new Error("The preview could not be drawn.")),
          "image/png",
        ),
      );
    } finally {
      page.cleanup();
    }
  } finally {
    signal.removeEventListener("abort", abort);
    canvas.width = 0;
    canvas.height = 0;
    void task.destroy();
  }
}

/* ------------------------------------------------------------------- hook */

export interface UseTemplateThumbnailOptions {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  /** False draws nothing (a card that has no picture, such as one that needs repair). */
  enabled: boolean;
  /** `template:<id>` or `starter:<id>`; with `version` it names the picture in the cache. */
  id: string;
  /** The stored version of a template (or any text that changes when its design does); a starter's is constant. */
  version: string | number;
}

/**
 * - `idle`: not drawn (not on screen yet, or `enabled` is false)
 * - `loading`: waiting for a slot, or being drawn
 * - `ready`: `url` is the picture
 * - `failed`: it could not be drawn (or the browser cannot tell what is on screen): show the card as text
 */
export type ThumbnailStatus = "idle" | "loading" | "ready" | "failed";

export interface TemplateThumbnail {
  /** Attach to the element that holds the picture: it is drawn while that element is on screen. */
  watch: (node: Element | null) => void;
  url: string | null;
  status: ThumbnailStatus;
  warning?: string;
}

type Outcome = {
  key: string;
  status: "ready" | "failed";
  url: string | null;
  warning?: string;
};

export function useTemplateThumbnail({
  org,
  kind,
  value,
  enabled,
  id,
  version,
}: UseTemplateThumbnailOptions): TemplateThumbnail {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [node, setNode] = useState<Element | null>(null);
  const [visible, setVisible] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";

  // The newest inputs, so a render started for an older card state reads the design it was asked for at start time.
  const latest = useRef<{
    id: string;
    org: Organization;
    kind: TemplateKind;
    value: TemplateValue;
    context: RequestContext;
    store: typeof store;
  }>({ id, org, kind, value, context, store });
  useEffect(() => {
    latest.current = { id, org, kind, value, context, store };
  });

  const key = useMemo(
    () => thumbnailCacheKey(org, id, version),
    [org, id, version],
  );

  useEffect(() => {
    if (!enabled || !node || !supported) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last) setVisible(last.isIntersecting);
      },
      { rootMargin: ROOT_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, node, supported]);

  const active = enabled && supported && visible;
  // Primitive identity, so a re-rendered provider that hands out an equal context does not restart the drawing.
  const sessionKey = context.sessionKey;
  const generation = context.generation;
  const orgId = context.orgId;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let made: string | null = null;
    let job: { cancel: () => void } | null = null;
    void (async () => {
      try {
        let entry = cacheGet(key);
        if (!entry) {
          const started = runThumbnailJob(async (signal) => {
            const { createDocumentPdf } = await loadEngine();
            check(signal);
            const now = latest.current;
            let warning = "";
            const pdf = await createDocumentPdf(
              now.org,
              previewDraft(now.org, now.kind, now.value),
              now.context,
              (current) => now.store.isCurrent(current),
              signal,
              undefined,
              undefined,
              (message) => {
                warning = message;
              },
            );
            check(signal);
            const picture = await pdfFirstPageImage(pdf, signal);
            return { picture, warning };
          });
          job = started;
          entry = await started.promise;
          cacheSet(key, entry);
        }
        if (stopped) return;
        made = URL.createObjectURL(entry.picture);
        setOutcome({
          key,
          status: "ready",
          url: made,
          warning: entry.warning,
        });
      } catch (error) {
        if (stopped || isAbort(error)) return;
        console.warn("[template-thumbnail]", latest.current.id, error);
        setOutcome({ key, status: "failed", url: null, warning: "" });
      }
    })();
    return () => {
      stopped = true;
      job?.cancel();
      if (made) URL.revokeObjectURL(made);
      // The revoked address must never be handed out again, and a card that comes back tries again.
      setOutcome((shown) => (shown?.key === key ? null : shown));
    };
  }, [active, key, sessionKey, generation, orgId]);

  if (!enabled) return { watch: setNode, url: null, status: "idle", warning: "" };
  if (!supported) return { watch: setNode, url: null, status: "failed", warning: "" };
  if (!active) return { watch: setNode, url: null, status: "idle", warning: "" };
  if (outcome?.key !== key) return { watch: setNode, url: null, status: "loading", warning: "" };
  return {
    watch: setNode,
    url: outcome.url,
    status: outcome.status,
    warning: outcome.warning ?? "",
  };
}
