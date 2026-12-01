import type { PdfDocumentSpec } from "../document-engine/types";
import type { PdfLayoutReport } from "../document-engine/layout-report";
import { specNeedsShaping } from "../document-engine/spec-text";
import {
  canUseRenderWorker,
  prewarmRenderWorker,
  renderPdfWithLayout as renderPdfWithLayoutOffMainThread,
} from "../document-engine/render-client";
import { loadDocumentFonts, loadArabicDocumentFont } from "./document-fonts";
import { traceOf } from "./pipeline-trace";
/** Shared native raster shaping boundary. Caller retains record/session ownership;
 * this adapter owns fonts/shaper lifetime and never adds branding assets.
 * The render itself runs in the PDF worker when the browser has one (`render-client.ts`); the main-thread path below is
 * the fallback (no Worker, a failed worker) and produces the same bytes. */
export async function renderDocumentPdf(
  spec: PdfDocumentSpec,
  current: () => boolean,
  signal?: AbortSignal,
): Promise<Blob> {
  return (await renderWith(spec, current, signal, false)).blob;
}
/**
 * Gets the PDF worker ready before the first render of a session: the fonts are read (the same fixed theme fonts the first
 * render needs, so nothing is fetched that would not be fetched anyway), the worker is started and draws a one-line page,
 * so the first real render does not pay for a cold engine (about a second). Does nothing without a worker (tests, old
 * browsers), never throws, and answers whether the worker is warm.
 */
export async function prewarmDocumentRender(signal?: AbortSignal): Promise<boolean> {
  if (!canUseRenderWorker()) return false;
  try {
    return await prewarmRenderWorker({ fonts: await loadDocumentFonts(signal) });
  } catch {
    return false;
  }
}
/**
 * `renderDocumentPdf` and the layout report of the same render (where each design block, row, table row, header, title
 * strip and footer landed on the pages; `document-engine/layout-report.ts`). The worker and the main-thread fallback
 * return the same report for the same spec.
 */
export async function renderDocumentPdfWithLayout(
  spec: PdfDocumentSpec,
  current: () => boolean,
  signal?: AbortSignal,
): Promise<{ blob: Blob; layout: PdfLayoutReport }> {
  return renderWith(spec, current, signal, true);
}
/** `wantLayout` false is the plain render: the main-thread path then calls the engine's `renderPdf` exactly as before the
 * layout report existed (no layout is recorded); the worker always answers with its layout, which is then dropped. */
async function renderWith(
  spec: PdfDocumentSpec,
  current: () => boolean,
  signal: AbortSignal | undefined,
  wantLayout: boolean,
): Promise<{ blob: Blob; layout: PdfLayoutReport }> {
  const check = () => {
    if (!current() || signal?.aborted)
      throw new Error("Document workspace changed.");
  };
  check();
  const trace = traceOf(signal);
  const fonts = await loadDocumentFonts(signal);
  const prepared = { ...spec, fonts };
  if (canUseRenderWorker()) {
    check();
    // The worker builds its own shaper from the Arabic font bytes; a spec with no Arabic needs no font at all.
    const arabic = specNeedsShaping(prepared)
      ? await loadArabicDocumentFont(signal)
      : undefined;
    check();
    trace?.end("pv:assets");
    trace?.begin("pv:worker");
    const { bytes, layout } = await renderPdfWithLayoutOffMainThread(
      prepared,
      { fonts, ...(arabic ? { arabic } : {}) },
      {
        signal,
        // A failed worker renders here instead, through the same steps as without a worker.
        mainThread: async () => {
          const rendered = await renderOnMainThread(
            prepared,
            check,
            signal,
            wantLayout,
          );
          return {
            bytes: new Uint8Array(await rendered.blob.arrayBuffer()),
            layout: rendered.layout,
          };
        },
      },
    );
    check();
    trace?.end("pv:worker");
    return {
      blob: new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
      layout,
    };
  }
  trace?.end("pv:assets");
  trace?.begin("pv:worker");
  const rendered = await renderOnMainThread(prepared, check, signal, wantLayout);
  trace?.end("pv:worker");
  return rendered;
}
const NO_LAYOUT: PdfLayoutReport = { pages: [], regions: [] };
async function renderOnMainThread(
  prepared: PdfDocumentSpec,
  check: () => void,
  signal: AbortSignal | undefined,
  wantLayout: boolean,
): Promise<{ blob: Blob; layout: PdfLayoutReport }> {
  let shaper:
    | Awaited<
        ReturnType<
          typeof import("../document-engine/browser-text-shaper").createBrowserTextShaper
        >
      >
    | undefined;
  try {
    check();
    // Every text surface of the spec (footer note, watermark, nested cells and all), not a hand-picked few.
    if (specNeedsShaping(prepared)) {
      const { createBrowserTextShaper } =
        await import("../document-engine/browser-text-shaper");
      const arabic = await loadArabicDocumentFont(signal);
      check();
      shaper = await createBrowserTextShaper(arabic);
      prepared.shaper = shaper;
    }
    check();
    const engine = await import("../document-engine");
    check();
    if (!wantLayout) {
      const blob = await engine.renderPdf(prepared);
      check();
      return { blob, layout: NO_LAYOUT };
    }
    const pdf = await engine.renderPdfWithLayout(prepared);
    check();
    return pdf;
  } finally {
    shaper?.dispose();
  }
}
