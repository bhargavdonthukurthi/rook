import type { PdfDocumentSpec } from "./types";
import type { PdfLayoutReport } from "./layout-report";
export type {
  PdfDocumentSpec,
  PdfBranding,
  PdfBlock,
  PdfFontFamily,
  PdfFonts,
  PdfHeaderStyle,
  PdfImage,
  PdfOverlay,
  PdfRichText,
  PdfRun,
  PdfSource,
  PdfTextShaper,
  PdfTextStyle,
} from "./types";
export type {
  LayoutPage,
  LayoutRegion,
  LayoutRegionKind,
  PdfLayoutReport,
} from "./layout-report";
export { regionAt, regionsOnPage } from "./layout-report";
export { DocumentEngineError } from "./types";
export async function renderPdf(spec: PdfDocumentSpec): Promise<Blob> {
  const { renderPdfBytes } = await import("./renderer");
  const bytes = await renderPdfBytes(spec);
  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
/** `renderPdf` and the layout report of the same render (where every block, row, header and footer landed). */
export async function renderPdfWithLayout(
  spec: PdfDocumentSpec,
): Promise<{ blob: Blob; layout: PdfLayoutReport }> {
  const { renderPdfWithLayout: render } = await import("./renderer");
  const { bytes, layout } = await render(spec);
  return {
    blob: new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    layout,
  };
}
export async function mergePdfs(sources: readonly Uint8Array[]): Promise<Blob> {
  const { mergePdfBytes } = await import("./renderer");
  const bytes = await mergePdfBytes(sources);
  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
