import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../../api/contracts";
import { isAbort } from "../../../../api/errors";
import type {
  LayoutPage,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import { sheetSizeMm } from "../canvas/sheet-metrics";
import type { TemplateKind } from "../template-model";
import type { TemplateValue } from "../template-value";
import {
  quantizeRenderScale,
  sharedPageRenderer,
  type PageImage,
  type PageRenderer,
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
}

/** How long a zoom must stay still before the pages are drawn at the new size (the old bitmaps are stretched meanwhile). */
export const ZOOM_REDRAW_DEBOUNCE_MS = 150;
const MM_TO_PT = 72 / 25.4;
/** Pixel ratios above 2 only cost memory. */
const MAX_PIXEL_RATIO = 2;

interface BitmapOptions {
  result: PageRenderResult | null;
  /** Device pixels per PDF point wanted. */
  rawScale: number;
  renderer: PageRenderer;
  debounceMs: number;
}

function usePageBitmaps({ result, rawScale, renderer, debounceMs }: BitmapOptions) {
  const wanted = quantizeRenderScale(rawScale);
  const [scale, setScale] = useState(wanted);
  const [shown, setShown] = useState<ShownPages | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(result);
  useEffect(() => {
    latest.current = result;
  });

  // A new zoom redraws once it has stopped changing.
  useEffect(() => {
    if (wanted === scale) return;
    const timer = window.setTimeout(() => setScale(wanted), debounceMs);
    return () => window.clearTimeout(timer);
  }, [wanted, scale, debounceMs]);

  const id = result?.id ?? null;
  const key = `${id}@${scale}#${attempt}`;
  useEffect(() => {
    const current = latest.current;
    if (!current || current.id !== id) return;
    const owner = new AbortController();
    void renderer
      .render({
        blob: current.blob,
        blobId: current.id,
        scale,
        signal: owner.signal,
      })
      .then((pages) => {
        if (owner.signal.aborted) return;
        setShown({ id: current.id, layout: current.layout, pages, scale });
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (owner.signal.aborted || isAbort(error)) return;
        setFailure({ key, message: "The page could not be drawn. Try again." });
      });
    return () => owner.abort();
  }, [id, scale, renderer, attempt, key]);

  const failed = failure?.key === key;
  const upToDate = shown !== null && shown.id === id && shown.scale === scale;
  return {
    shown,
    updating: id !== null && !upToDate && !failed,
    error: failed ? failure.message : "",
    retry: () => setAttempt((count) => count + 1),
  };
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
  renderer,
  zoomDebounceMs = ZOOM_REDRAW_DEBOUNCE_MS,
}: UsePageViewOptions): PageViewModel {
  const drawing = usePageRender({ org, kind, value, active, debounceMs, render });
  const pixelRatio =
    typeof window === "undefined"
      ? 1
      : Math.min(MAX_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
  const pages = usePageBitmaps({
    result: active ? drawing.result : null,
    rawScale: zoomOf(scale) * pixelRatio,
    renderer: renderer ?? sharedPageRenderer(),
    debounceMs: zoomDebounceMs,
  });
  const schema = value.layoutSchemaV2;
  const fallbackPage = useMemo<LayoutPage>(() => {
    const size = sheetSizeMm(schema?.pageConfig ?? { size: "A4", orientation: "portrait" });
    return { width: size.width * MM_TO_PT, height: size.height * MM_TO_PT };
  }, [schema?.pageConfig]);
  const error = drawing.error || pages.error;
  return {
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
