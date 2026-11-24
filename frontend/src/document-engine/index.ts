import type { PdfDocumentSpec } from "./types";
export type {
  PdfDocumentSpec,
  PdfBranding,
  PdfBlock,
  PdfFonts,
  PdfHeaderStyle,
  PdfImage,
  PdfOverlay,
  PdfRichText,
  PdfRun,
  PdfTextShaper,
} from "./types";
export { DocumentEngineError } from "./types";
export async function renderPdf(spec: PdfDocumentSpec): Promise<Blob> {
  const { renderPdfBytes } = await import("./renderer");
  const bytes = await renderPdfBytes(spec);
  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
export async function mergePdfs(sources: readonly Uint8Array[]): Promise<Blob> {
  const { mergePdfBytes } = await import("./renderer");
  const bytes = await mergePdfBytes(sources);
  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
