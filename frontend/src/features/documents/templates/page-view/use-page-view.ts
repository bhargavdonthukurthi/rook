import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../../api/contracts";
import { isAbort } from "../../../../api/errors";
import { prewarmDocumentRender } from "../../../../api/render-document-pdf";
import { PipelineTrace, takeTrace } from "../../../../api/pipeline-trace";
import type {
  LayoutPage,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import { sheetSizeMm } from "../canvas/sheet-metrics";
import type { TemplateKind } from "../template-model";
import type { TemplateValue } from "../template-value";
import type { TemplateLayoutSchema } from "../types/template-schema";
import {
  NO_PENDING_EDITS,
  diffPendingEdits,
  pendingIdsOf,
  type PendingEdits,
} from "./pending-edits";
import {
  preloadPdfjs,
  quantizeRenderScale,
  sharedPageRenderer,
  type PageImage,
  type PageRenderer,
  type PageWindow,
} from "./pdf-pages";
import {
  usePageRender,
  type PageRenderFn,
  type PageRenderResult,
} from "./use-page-render";
import { zoomOf } from "./geometry";

/** Pages on screen: the bitmaps and the layout report they were drawn with (swapped together, never mixed). */
export interface ShownPages {
  /** The drawing the pages belong to. */
  id: string;
  layout: PdfLayoutReport;
  pages: PageImage[];
  /** The render scale the bitmaps were drawn at. */
  scale: number;
  /** False while the pages of the drawing that were not on screen are still being drawn (they show an older bitmap meanwhile). */
  complete?: boolean;
  /** The design key and the design the drawing was made from (`stale` and `pendingIds` compare them with the current design). */
  key?: string;
  schema?: TemplateLayoutSchema;
}

/** Everything the page view draws from; tests build it by hand, the editor gets it from `usePageView`. */
export interface PageViewModel {
  /** What is on screen. Kept while a newer drawing or zoom is in flight, so the page never flashes blank. */
  shown: ShownPages | null;
  /** The first pages have not been drawn yet (skeleton pages show). */
  loading: boolean;
  /** A newer design or zoom is drawing; the previous pages are still shown. */
  updating: boolean;
  /** Why the newest drawing failed; empty when it did not. The last good pages stay. */
  error: string;
  retry: () => void;
  /** The page size to reserve before the first drawing says what the pages are (points). */
  fallbackPage: LayoutPage;
  /**
   * True from the moment the design changes until the pages that show it are on screen: the pages shown are older than
   * the design. Absent (a hand-built model) means false.
   */
  stale?: boolean;
  /**
   * What the design changed structurally since the shown pages were drawn, by region id (see `pending-edits.ts`).
   * Empty while nothing is stale and when only content or settings changed. Absent means empty.
   */
  pending?: PendingEdits;
  /** `pending.removed`, `pending.added` and `pending.moved` together. Absent means empty. */
  pendingIds?: ReadonlySet<string>;
  /**
   * Tells the model which pages are on screen (the scroll window), so the next drawing puts those on screen first and
   * draws the rest afterwards. Optional to call: without it page 0 is the visible page. Takes effect from the next drawing.
   */
  setVisiblePages?: (window: PageWindow) => void;
}

/**
 * How long a zoom must stay still before the pages are drawn at the new size (the old bitmaps are stretched meanwhile).
 * Zero: the new size is drawn at once (a drawing that a newer zoom overtakes is cancelled), and a size drawn before comes
 * straight from the bitmap cache.
 */
export const ZOOM_REDRAW_DEBOUNCE_MS = 0;
const MM_TO_PT = 72 / 25.4;
/** Pixel ratios above 2 only cost memory. */
const MAX_PIXEL_RATIO = 2;

interface BitmapOptions {
  result: PageRenderResult | null;
  /** Device pixels per PDF point wanted. */
  rawScale: number;
  renderer: PageRenderer;
  debounceMs: number;
  /** The pages on screen, read when a drawing starts. */
  visible: { current: PageWindow };
}

function usePageBitmaps({ result, rawScale, renderer, debounceMs, visible }: BitmapOptions) {
  const wanted = quantizeRenderScale(rawScale);
  const [settled, setSettled] = useState(wanted);
  const [shown, setShown] = useState<ShownPages | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(result);
  const shownNow = useRef<ShownPages | null>(null);
  const tracing = useRef<{ id: string; trace: PipelineTrace } | null>(null);
  useEffect(() => {
    latest.current = result;
    shownNow.current = shown;
  });

  // A new zoom is drawn at once; with a wait set it redraws once the zoom has stopped changing.
  useEffect(() => {
    if (debounceMs <= 0 || wanted === settled) return;
    const timer = window.setTimeout(() => setSettled(wanted), debounceMs);
    return () => window.clearTimeout(timer);
  }, [wanted, settled, debounceMs]);
  const scale = debounceMs <= 0 ? wanted : settled;

  const id = result?.id ?? null;
  const key = `${id}@${scale}#${attempt}`;
  useEffect(() => {
    const current = latest.current;
    if (!current || current.id !== id) return;
    const from = (pages: PageImage[], complete: boolean): ShownPages => ({
      id: current.id,
      layout: current.layout,
      pages,
      scale,
      complete,
      ...(current.key !== undefined ? { key: current.key } : {}),
      ...(current.schema ? { schema: current.schema } : {}),
    });
    // Every page of this drawing is already drawn at this scale (a zoom back, a second visit): on screen in this commit.
    const drawn = renderer.peek?.(current.id, scale);
    if (drawn) {
      setShown(from(drawn, true));
      setFailure(null);
      return;
    }
    // The trace of the edit that made this drawing, carried on to the pixels; a zoom starts its own.
    if (tracing.current?.id !== current.id)
      tracing.current = { id: current.id, trace: takeTrace(current.id) ?? new PipelineTrace("zoom") };
    const trace = tracing.current.trace;
    let partial = false;
    const owner = new AbortController();
    void renderer
      .render({
        blob: current.blob,
        blobId: current.id,
        scale,
        signal: owner.signal,
        visible: visible.current,
        trace,
        // The pages on screen are drawn: show them now, with the previous bitmap standing in for the pages still to draw.
        onPriorityReady: (pages) => {
          if (owner.signal.aborted) return;
          const before = shownNow.current;
          const filled = pages.map((page, index) => page ?? before?.pages[index]);
          if (filled.some((page) => page === undefined)) return;
          partial = true;
          trace.finish({ pages: pages.length, scale, partial: true });
          setShown(from(filled as PageImage[], false));
          setFailure(null);
        },
      })
      .then((pages) => {
        if (owner.signal.aborted) return;
        trace.finish({ pages: pages.length, scale, partial });
        tracing.current = null;
        setShown(from(pages, true));
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (owner.signal.aborted || isAbort(error)) return;
        setFailure({ key, message: "The page could not be drawn. Try again." });
      });
    return () => owner.abort();
  }, [id, scale, renderer, attempt, key, visible]);

  const failed = failure?.key === key;
  const upToDate =
    shown !== null && shown.id === id && shown.scale === scale && shown.complete !== false;
  return {
    shown,
    updating: id !== null && !upToDate && !failed,
    error: failed ? failure.message : "",
    retry: () => setAttempt((count) => count + 1),
  };
}

/**
 * Gets the two things the first drawing of a session waits for ready while the editor is still being looked at: the PDF
 * worker (its fonts are read, the engine is compiled and draws a one-line page) and pdf.js with its own worker. Both are
 * idempotent, never throw, and do nothing in tests (`MODE` test) or without a Worker. It reads only the fixed theme
 * fonts the first drawing would read anyway.
 */
export function prewarmPageView(): void {
  if (import.meta.env.MODE === "test") return;
  void prewarmDocumentRender();
  preloadPdfjs();
}

export interface UsePageViewOptions {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  /** The editor's zoom (1 = real size); the pages are drawn sharp at it. */
  scale: number;
  active?: boolean;
  debounceMs?: number;
  /** Replaces the PDF drawing with the layout report (tests, fixtures). */
  render?: PageRenderFn;
  /** Extra document values used by a custom renderer. */
  renderKey?: string;
  /** Replaces the pdf.js page renderer (tests, fixtures). */
  renderer?: PageRenderer;
  zoomDebounceMs?: number;
}

/**
 * The page view's data: the template drawn by the real engine (`usePageRender`, debounced) and its pages drawn into
 * bitmaps by pdf.js at the zoom on screen (`usePageBitmaps`). The pages and layout that are shown only change together,
 * when a complete new set is ready, and stay while a newer one is in flight.
 */
export function usePageView({
  org,
  kind,
  value,
  scale,
  active = true,
  debounceMs,
  render,
  renderKey,
  renderer,
  zoomDebounceMs = ZOOM_REDRAW_DEBOUNCE_MS,
}: UsePageViewOptions): PageViewModel {
  // Only while the page view is the editing view: a person on the classic canvas pays for none of it.
  useEffect(() => {
    if (active) prewarmPageView();
  }, [active]);
  const drawing = usePageRender({ org, kind, value, active, debounceMs, render, renderKey });
  const visible = useRef<PageWindow>({ first: 0, last: 0 });
  const setVisiblePages = useCallback((window: PageWindow) => {
    visible.current = window;
  }, []);
  const pixelRatio =
    typeof window === "undefined"
      ? 1
      : Math.min(MAX_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
  const pages = usePageBitmaps({
    result: active ? drawing.result : null,
    rawScale: zoomOf(scale) * pixelRatio,
    renderer: renderer ?? sharedPageRenderer(),
    debounceMs: zoomDebounceMs,
    visible,
  });
  const schema = value.layoutSchemaV2;
  const fallbackPage = useMemo<LayoutPage>(() => {
    const size = sheetSizeMm(schema?.pageConfig ?? { size: "A4", orientation: "portrait" });
    return { width: size.width * MM_TO_PT, height: size.height * MM_TO_PT };
  }, [schema?.pageConfig]);
  const error = drawing.error || pages.error;
  // The pages shown are older than the design from the moment it changes until the drawing of it is on screen.
  const shownPages = pages.shown;
  const stale = shownPages !== null && shownPages.key !== undefined && shownPages.key !== drawing.key;
  const pending = useMemo(
    () => (stale ? diffPendingEdits(shownPages?.schema, schema) : NO_PENDING_EDITS),
    [stale, shownPages?.schema, schema],
  );
  const pendingIds = useMemo(() => pendingIdsOf(pending), [pending]);
  return {
    stale,
    pending,
    pendingIds,
    setVisiblePages,
    shown: pages.shown,
    loading: pages.shown === null && !error,
    updating:
      !error &&
      (drawing.status === "updating" ||
        drawing.status === "loading" ||
        pages.updating) &&
      pages.shown !== null,
    error,
    retry: drawing.error ? drawing.retry : pages.retry,
    fallbackPage,
  };
}
