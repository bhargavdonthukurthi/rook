import { PDFDocument, type PDFImage } from "pdf-lib";
import type { PdfImage } from "../../document-engine";
import { markRect, type Placement } from "./model";
export type RasterPage = { image: PdfImage; width: number; height: number };
/** Which pages receive the marks: the previewed page (default), every page, or only the last. */
export type StampScope = "selected" | "all" | "last";
/** Zero-based indexes of the pages a scope stamps. Used by export and by the UI summary. */
export function stampedPages(
  pageCount: number,
  pageIndex: number,
  scope: StampScope,
): number[] {
  if (scope === "all") return Array.from({ length: pageCount }, (_, i) => i);
  if (scope === "last") return pageCount > 0 ? [pageCount - 1] : [];
  return pageIndex >= 0 && pageIndex < pageCount ? [pageIndex] : [];
}
/** Source-compatible raster export: pixel dimensions become PDF page units at 150 DPI. */
export async function stampRasterPages(
  pages: RasterPage[],
  placement: Placement,
  marks: { stamp?: PdfImage; signature?: PdfImage },
  scope: StampScope = "selected",
): Promise<Blob> {
  // Only the "selected" scope depends on pageIndex, so only it is validated against the page count.
  if (
    !pages.length ||
    (scope === "selected" &&
      (!Number.isInteger(placement.pageIndex) ||
        placement.pageIndex < 0 ||
        placement.pageIndex >= pages.length))
  )
    throw Error("Select a valid page.");
  const stamped = new Set(
    stampedPages(pages.length, placement.pageIndex, scope),
  );
  if (
    pages.length > 100 ||
    pages.reduce((n, p) => n + p.width * p.height, 0) > 60_000_000
  )
    throw Error("Document exceeds export limits.");
  const pdf = await PDFDocument.create();
  const embed = (image: PdfImage) =>
    image.format === "png"
      ? pdf.embedPng(image.bytes)
      : pdf.embedJpg(image.bytes);
  const fit = (image: PDFImage, box: ReturnType<typeof markRect>) => {
    const scale = Math.min(box.width / image.width, box.height / image.height),
      width = image.width * scale,
      height = image.height * scale;
    return {
      x: box.x + (box.width - width) / 2,
      y: box.y + (box.height - height) / 2,
      width,
      height,
    };
  };
  for (const [index, source] of pages.entries()) {
    if (
      !source.width ||
      !source.height ||
      !Number.isFinite(source.width + source.height)
    )
      throw Error("Invalid page dimensions");
    const page = pdf.addPage([source.width, source.height]);
    page.drawImage(await embed(source.image), {
      x: 0,
      y: 0,
      width: source.width,
      height: source.height,
    });
    if (!stamped.has(index)) continue;
    for (const key of ["stamp", "signature"] as const) {
      const mark = placement[key],
        image = marks[key];
      if (!mark.show || !image) continue;
      const rect = markRect(mark, source.width, source.height),
        embedded = await embed(image),
        box = fit(embedded, rect);
      page.drawImage(embedded, {
        ...box,
        y: source.height - box.y - box.height,
      });
    }
  }
  return new Blob([new Uint8Array(await pdf.save())], {
    type: "application/pdf",
  });
}
