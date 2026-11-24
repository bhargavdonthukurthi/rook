import type { PdfDocumentSpec } from "../document-engine/types";
import { specNeedsShaping } from "../document-engine/spec-text";
import { loadDocumentFonts, loadArabicDocumentFont } from "./document-fonts";
/** Shared native raster shaping boundary. Caller retains record/session ownership;
 * this adapter owns fonts/shaper lifetime and never adds branding assets. */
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
  const prepared = { ...spec, fonts: await loadDocumentFonts(signal) };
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
