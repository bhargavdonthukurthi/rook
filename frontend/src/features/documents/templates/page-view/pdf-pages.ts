/**
 * Draws the pages of a PDF with the bundled pdf.js, for the page view.
 *
 * - One canvas per page, at a requested render scale (device pixels per PDF point: the CSS zoom times the pixel ratio).
 * - Finished pages are cached by (blob id, page, render scale), least recently used first out, within a pixel budget; pages of
 *   a PDF older than the previous one are dropped as soon as a newer PDF is asked for, so editing never piles canvases up.
 * - A render is cancellable (an overtaken render stops between pages and cancels pdf.js's own work) and reports the finished
 *   set through `onRendered`; the caller keeps showing the previous pages until then.
 * - pdf.js loads only when the first page is drawn (AGENTS rule 16). The PDF itself is opened once per blob and kept for
 *   zoom changes; at most two stay open.
 *
 * - The pages on screen are drawn first (`visible`), then the page after them, then the page before, then the rest; the caller
 *   hears about the first set through `onPriorityReady` and may put it on screen while the others are still being drawn.
 * - Every PDF is opened on ONE long-lived pdf.js worker (a new PDF no longer starts a new Web Worker and loads its script).
 * - pdf.js can be loaded before the first page is wanted (`preloadPdfjs`), and a render does not stall when the browser
 *   throttles `requestAnimationFrame` (a hidden tab, a pane that is not painting): see `paceStep`.
 *
 * The page view never touches pdf.js directly: tests inject an `OpenPdf` that returns fake pages.
 */
import type { PipelineTrace } from "../../../../api/pipeline-trace";

/** One drawn page. `element` is what is put on screen (a canvas); its pixel size is `pixelWidth` by `pixelHeight`. */
export interface PageImage {
  /** Zero-based page. */
  index: number;
  /** The page's size in PDF points. */
  widthPt: number;
  heightPt: number;
  pixelWidth: number;
  pixelHeight: number;
  element: HTMLElement;
}

/** An opened PDF: how many pages it has and how to draw one. */
export interface PdfSession {
  pageCount: number;
  renderPage: (
    index: number,
    scale: number,
    signal: AbortSignal,
  ) => Promise<PageImage>;
  destroy: () => void;
}

export type OpenPdf = (blob: Blob, signal: AbortSignal) => Promise<PdfSession>;

/** The pages on screen (zero-based, inclusive). */
export interface PageWindow {
  first: number;
  last: number;
}

export interface RenderPagesInput {
  blob: Blob;
  /** Identifies the PDF for the cache: a new id means different bytes. */
  blobId: string;
  /** Device pixels per PDF point. */
  scale: number;
  signal: AbortSignal;
  /** Called with every page once the whole set is ready (just before `render` resolves). */
  onRendered?: (pages: PageImage[]) => void;
  /**
   * The pages on screen: they are drawn first, and `onPriorityReady` is called as soon as they are done (when more pages
   * are still to draw) with every page drawn so far at its index and `undefined` for the rest. Without it the pages are
   * drawn in order and only `onRendered` is called.
   */
  visible?: PageWindow;
  onPriorityReady?: (pages: Array<PageImage | undefined>) => void;
  /** Receives the `pv:openpdf` and `pv:raster` phases. */
  trace?: PipelineTrace;
}

export interface PageRenderer {
  render: (input: RenderPagesInput) => Promise<PageImage[]>;
  /** Every page of a PDF that is already drawn at this scale, at once (no waiting), or null when any is missing. */
  peek?: (blobId: string, scale: number) => PageImage[] | null;
  /** Forgets every cached page and closes every open PDF. */
  dispose: () => void;
  /** For tests and diagnostics. */
  stats: () => { cachedPages: number; openPdfs: number };
}

/** No page is drawn with more pixels than this (the same ceiling as the letterhead picture). */
export const MAX_PAGE_PIXELS = 8_000_000;
/** Pages kept for the PDF on screen and the one before it, in pixels (about 128 MB of RGBA). */
export const CACHE_PIXEL_BUDGET = 32_000_000;
export const MAX_OPEN_PDFS = 2;

const aborted = () => new DOMException("Aborted", "AbortError");
function check(signal: AbortSignal) {
  if (signal.aborted) throw aborted();
}

/** A render scale in quarter steps (never below half), so near-identical zooms share their cached pages. */
export function quantizeRenderScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.max(0.5, Math.ceil(scale * 4) / 4);
}

/** The scale, lowered when needed so a page of this size stays within `MAX_PAGE_PIXELS`. */
export function capRenderScale(
  scale: number,
  widthPt: number,
  heightPt: number,
): number {
  const area = widthPt * heightPt;
  if (area <= 0) return scale;
  return Math.min(scale, Math.sqrt(MAX_PAGE_PIXELS / area));
}

/**
 * The order the pages are drawn in: the visible window, then the page after it, then the one before it, then the rest
 * ascending. `priority` is how many of the first entries are the visible window.
 */
export function pageOrder(
  count: number,
  visible: PageWindow | undefined,
): { order: number[]; priority: number } {
  const all = Array.from({ length: Math.max(0, count) }, (_, index) => index);
  if (!visible || count <= 0) return { order: all, priority: all.length };
  const first = Math.min(count - 1, Math.max(0, visible.first));
  const last = Math.min(count - 1, Math.max(first, visible.last));
  const order: number[] = [];
  for (let index = first; index <= last; index += 1) order.push(index);
  const priority = order.length;
  for (const index of [last + 1, first - 1]) if (index >= 0 && index < count) order.push(index);
  for (const index of all) if (!order.includes(index)) order.push(index);
  return { order, priority };
}

/** A stable text for a scale in cache keys (two decimals, no `toFixed`). */
function scaleKey(scale: number): string {
  return String(Math.round(scale * 100) / 100);
}

/* ------------------------------------------------------------------ cache */

/** Finished pages by (blob id, page, scale), least recently used first out, within `CACHE_PIXEL_BUDGET`. */
export class PageCache {
  private readonly entries = new Map<string, PageImage>();
  private pixels = 0;

  constructor(private readonly budget = CACHE_PIXEL_BUDGET) {}

  static key(blobId: string, index: number, scale: number): string {
    return `${blobId}|${index}|${scaleKey(scale)}`;
  }

  get(blobId: string, index: number, scale: number): PageImage | undefined {
    const key = PageCache.key(blobId, index, scale);
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(blobId: string, image: PageImage, scale: number): void {
    const key = PageCache.key(blobId, image.index, scale);
    const old = this.entries.get(key);
    if (old) this.pixels -= old.pixelWidth * old.pixelHeight;
    this.entries.delete(key);
    this.entries.set(key, image);
    this.pixels += image.pixelWidth * image.pixelHeight;
    // The newest entry always stays, even when it alone is over budget.
    while (this.pixels > this.budget && this.entries.size > 1) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.drop(oldest);
    }
  }

  /** Drops every page of every PDF except `keep`. */
  retain(keep: ReadonlySet<string>): void {
    for (const key of [...this.entries.keys()]) {
      const blobId = key.slice(0, key.indexOf("|"));
      if (!keep.has(blobId)) this.drop(key);
    }
  }

  clear(): void {
    this.entries.clear();
    this.pixels = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  private drop(key: string) {
    const image = this.entries.get(key);
    if (!image) return;
    this.pixels -= image.pixelWidth * image.pixelHeight;
    this.entries.delete(key);
  }
}

/* ---------------------------------------------------------------- renderer */

export interface PageRendererOptions {
  /** Opens a PDF; defaults to pdf.js. */
  open?: OpenPdf;
  cache?: PageCache;
}

/** The renderer: sessions per blob, the cache, and the page-by-page loop. */
export function createPageRenderer(
  options: PageRendererOptions = {},
): PageRenderer {
  const open = options.open ?? openWithPdfjs;
  const cache = options.cache ?? new PageCache();
  const sessions = new Map<string, Promise<PdfSession>>();
  const counts = new Map<string, number>();
  const owner = new AbortController();
  /** Newest last: what is kept when a newer PDF is asked for. */
  const recent: string[] = [];

  function touch(blobId: string) {
    const at = recent.indexOf(blobId);
    if (at >= 0) recent.splice(at, 1);
    recent.push(blobId);
    const keep = new Set(recent.slice(-MAX_OPEN_PDFS));
    cache.retain(keep);
    for (const id of [...sessions.keys()]) {
      if (keep.has(id)) continue;
      const stale = sessions.get(id);
      sessions.delete(id);
      counts.delete(id);
      void stale?.then((session) => session.destroy()).catch(() => undefined);
    }
  }

  function sessionOf(blobId: string, blob: Blob): Promise<PdfSession> {
    let session = sessions.get(blobId);
    if (!session) {
      session = open(blob, owner.signal);
      sessions.set(blobId, session);
      session.then(
        (opened) => counts.set(blobId, opened.pageCount),
        () => {
          sessions.delete(blobId);
        },
      );
    }
    return session;
  }

  /** Every page of a PDF already drawn at this scale, or null. */
  function cachedPages(blobId: string, scale: number): PageImage[] | null {
    const known = counts.get(blobId);
    if (known === undefined || known <= 0) return null;
    const cached: PageImage[] = [];
    for (let index = 0; index < known; index += 1) {
      const hit = cache.get(blobId, index, scale);
      if (!hit) return null;
      cached.push(hit);
    }
    return cached;
  }

  return {
    async render({ blob, blobId, scale, signal, onRendered, visible, onPriorityReady, trace }) {
      check(signal);
      touch(blobId);
      const cached = cachedPages(blobId, scale);
      if (cached) {
        onRendered?.(cached);
        return cached;
      }
      const opening = !sessions.has(blobId);
      if (opening) trace?.begin("pv:openpdf");
      const session = await sessionOf(blobId, blob);
      if (opening) trace?.end("pv:openpdf");
      check(signal);
      const { order, priority } = pageOrder(session.pageCount, visible);
      const drawn: Array<PageImage | undefined> = new Array(session.pageCount).fill(undefined);
      trace?.begin("pv:raster");
      for (let step = 0; step < order.length; step += 1) {
        check(signal);
        const index = order[step]!;
        let image = cache.get(blobId, index, scale);
        if (!image) {
          image = await session.renderPage(index, scale, signal);
          check(signal);
          cache.set(blobId, image, scale);
        }
        drawn[index] = image;
        if (step + 1 === priority && priority < order.length) {
          trace?.end("pv:raster");
          onPriorityReady?.([...drawn]);
        }
      }
      trace?.end("pv:raster");
      const pages = drawn as PageImage[];
      onRendered?.(pages);
      return pages;
    },
    peek(blobId, scale) {
      const cached = cachedPages(blobId, scale);
      if (cached) touch(blobId);
      return cached;
    },
    dispose() {
      owner.abort();
      cache.clear();
      for (const session of sessions.values())
        void session.then((opened) => opened.destroy()).catch(() => undefined);
      sessions.clear();
      counts.clear();
      recent.length = 0;
    },
    stats: () => ({ cachedPages: cache.size, openPdfs: sessions.size }),
  };
}

let shared: PageRenderer | null = null;
/** The renderer the editor uses: one for the whole app, so a second visit to the page view reuses its pages. */
export function sharedPageRenderer(): PageRenderer {
  shared ??= createPageRenderer();
  return shared;
}

/** Test hook: closes and forgets the shared renderer. */
export function resetSharedPageRenderer(): void {
  shared?.dispose();
  shared = null;
}

/* ------------------------------------------------------------------ pdf.js */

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

/**
 * The one pdf.js worker every page-view PDF is opened on. Without it each `getDocument` starts its own Web Worker and loads
 * the 1 MB worker script again, on every edit; a worker that was destroyed (it crashed) is replaced by a new one.
 */
let sharedWorker: InstanceType<typeof import("pdfjs-dist").PDFWorker> | null = null;
function pdfjsWorker(lib: typeof import("pdfjs-dist")) {
  if (!sharedWorker || sharedWorker.destroyed)
    sharedWorker = new lib.PDFWorker();
  return sharedWorker;
}

/**
 * Loads pdf.js and starts its worker now, so the first page of a session does not pay for the 1 MB library and its worker
 * script. Safe to call more than once and from anywhere; never throws (a failed load is retried by the first real use).
 * It does nothing where there is no Worker (tests, old browsers).
 */
export function preloadPdfjs(): void {
  if (typeof Worker === "undefined" || typeof window === "undefined") return;
  void loadPdfjs()
    .then(({ lib, worker }) => {
      lib.GlobalWorkerOptions.workerSrc = worker;
      pdfjsWorker(lib);
    })
    .catch(() => undefined);
}

/* ---------------------------------------------------------- paint pacing */

/** How long a paced step waits for `requestAnimationFrame` before it goes ahead without it. */
export const PAINT_FALLBACK_MS = 100;

/** What `paceStep` needs from the browser (a test supplies fakes). */
export interface PaceEnv {
  hidden: () => boolean;
  raf?: (callback: () => void) => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** Runs the callback soon, as a task of its own (not throttled like a timer in a background tab). */
  macrotask: (callback: () => void) => void;
}

function browserPaceEnv(): PaceEnv {
  return {
    hidden: () => typeof document !== "undefined" && document.hidden,
    ...(typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? { raf: window.requestAnimationFrame.bind(window) }
      : {}),
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    macrotask: (callback) => {
      if (typeof MessageChannel === "function") {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          callback();
        };
        channel.port2.postMessage(null);
      } else window.setTimeout(callback, 0);
    },
  };
}

/**
 * Runs one step of a render once the browser is ready to paint. pdf.js draws a page in steps and waits for
 * `requestAnimationFrame` between them, which a browser does not call for a hidden tab (and some embedded panes throttle
 * hard), so the page would not be drawn until someone looked at it. So: a hidden document steps on a task of its own, and a
 * visible one waits for the frame but goes ahead after `PAINT_FALLBACK_MS` if none comes. Each step runs exactly once.
 */
export function paceStep(step: () => void, env: PaceEnv = browserPaceEnv()): void {
  if (!env.raf || env.hidden()) {
    env.macrotask(step);
    return;
  }
  let ran = false;
  const run = () => {
    if (ran) return;
    ran = true;
    env.clearTimer(timer);
    step();
  };
  // `run` only reads `timer` when it fires, after this line.
  const timer = env.setTimer(run, PAINT_FALLBACK_MS);
  env.raf(run);
}

/** The part of `window` `pacedContinue` swaps for a moment. */
export type FrameTarget = { requestAnimationFrame: (callback: FrameRequestCallback) => number };

/**
 * Continues a pdf.js render (`RenderTask.onContinue`'s callback) so its next step is paced by `paceStep`. pdf.js asks for
 * its next frame inside `continuation()` with a plain `requestAnimationFrame` call; during that one synchronous call the
 * function is replaced by a paced one, then put back, so nothing else on the page ever sees the replacement.
 */
export function pacedContinue(
  continuation: () => void,
  target: FrameTarget = window,
  env?: PaceEnv,
): void {
  // Built BEFORE the swap: the browser env binds `window.requestAnimationFrame`, which must still be the real one
  // (read after the swap it is the replacement below, and a visible tab recursed until the stack overflowed).
  const paced = env ?? browserPaceEnv();
  const original = target.requestAnimationFrame;
  target.requestAnimationFrame = (callback) => {
    paceStep(() => callback(typeof performance !== "undefined" ? performance.now() : 0), paced);
    return 0;
  };
  try {
    continuation();
  } finally {
    target.requestAnimationFrame = original;
  }
}

/** Opens a PDF with pdf.js (the same options the gallery thumbnails and the letterhead use). */
export const openWithPdfjs: OpenPdf = async (blob, signal) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  check(signal);
  const { lib, worker } = await loadPdfjs();
  check(signal);
  lib.GlobalWorkerOptions.workerSrc = worker;
  const task = lib.getDocument({
    worker: pdfjsWorker(lib),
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
  let document_: Awaited<typeof task.promise>;
  try {
    document_ = await task.promise;
  } catch (error) {
    // A shared worker that died takes the next open down with it: start a new one then.
    if (sharedWorker?.destroyed) sharedWorker = null;
    throw error;
  }
  check(signal);
  return {
    pageCount: document_.numPages,
    renderPage: async (index, scale, pageSignal) => {
      check(pageSignal);
      const page = await document_.getPage(index + 1);
      try {
        const unit = page.getViewport({ scale: 1 });
        const effective = capRenderScale(scale, unit.width, unit.height);
        const viewport = page.getViewport({ scale: effective });
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const render = page.render({ canvas, viewport });
        // Steps between frames are paced so a hidden or throttled pane still draws (see `paceStep`).
        render.onContinue = (continuation: () => void) => pacedContinue(continuation);
        const stop = () => render.cancel();
        pageSignal.addEventListener("abort", stop, { once: true });
        try {
          await render.promise;
        } finally {
          pageSignal.removeEventListener("abort", stop);
        }
        check(pageSignal);
        return {
          index,
          widthPt: unit.width,
          heightPt: unit.height,
          pixelWidth: canvas.width,
          pixelHeight: canvas.height,
          element: canvas,
        };
      } catch (error) {
        // pdf.js words a cancelled render as its own exception; to callers it is an abort.
        if (pageSignal.aborted) throw aborted();
        throw error;
      } finally {
        page.cleanup();
      }
    },
    destroy: () => {
      signal.removeEventListener("abort", abort);
      void task.destroy();
    },
  };
};
