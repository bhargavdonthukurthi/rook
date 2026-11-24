import type { PdfDocumentSpec } from "../document-engine/types";
import { specNeedsShaping } from "../document-engine/spec-text";
import {
  canUseRenderWorker,
  renderPdf as renderPdfOffMainThread,
} from "../document-engine/render-client";
import { loadDocumentFonts, loadArabicDocumentFont } from "./document-fonts";
/** Shared native raster shaping boundary. Caller retains record/session ownership;
 * this adapter owns fonts/shaper lifetime and never adds branding assets.
 * The render itself runs in the PDF worker when the browser has one (`render-client.ts`); the main-thread path below is
 * the fallback (no Worker, a failed worker) and produces the same bytes. */
export async function renderDocumentPdf(
  spec: PdfDocumentSpec,
  current: () => boolean,
  signal?: AbortSignal,
): Promise<Blob> {
  const check = () => {
    if (!current() || signal?.aborted)
      throw new Error("Document workspace changed.");
  };
  check();
  const fonts = await loadDocumentFonts(signal);
  const prepared = { ...spec, fonts };
  if (canUseRenderWorker()) {
    check();
    // The worker builds its own shaper from the Arabic font bytes; a spec with no Arabic needs no font at all.
    const arabic = specNeedsShaping(prepared)
      ? await loadArabicDocumentFont(signal)
      : undefined;
    check();
    const bytes = await renderPdfOffMainThread(
      prepared,
      { fonts, ...(arabic ? { arabic } : {}) },
      {
        signal,
        // A failed worker renders here instead, through the same steps as without a worker.
        mainThread: async () =>
          new Uint8Array(
            await (await renderOnMainThread(prepared, check, signal)).arrayBuffer(),
          ),
      },
    );
    check();
    return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
  }
  return renderOnMainThread(prepared, check, signal);
}
async function renderOnMainThread(
  prepared: PdfDocumentSpec,
  check: () => void,
  signal?: AbortSignal,
): Promise<Blob> {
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
    const { renderPdf } = await import("../document-engine");
    check();
    const pdf = await renderPdf(prepared);
    check();
    return pdf;
  } finally {
    shaper?.dispose();
  }
}
