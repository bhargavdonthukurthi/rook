import {
  PDFDocument,
  degrees,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import type { PdfImage } from "../../document-engine";
import {
  clampOpacity,
  markRect,
  type PageMarks,
  type PerPagePlacements,
  type Placement,
} from "./model";
export type RasterPage = { image: PdfImage; width: number; height: number };
/** Which pages receive the marks: the previewed page (default), custom pages, independent per-page, every page, or only the last. */
export type StampScope = "selected" | "custom" | "perPage" | "all" | "last";
export type StampExportOptions = {
  customPages?: number[];
  perPage?: PerPagePlacements;
};
/** Zero-based indexes of the pages a scope stamps. Used by export and by the UI summary. */
export function stampedPages(
  pageCount: number,
  pageIndex: number,
  scope: StampScope,
  options?: StampExportOptions,
): number[] {
  if (pageCount <= 0) return [];
  if (scope === "all") return Array.from({ length: pageCount }, (_, i) => i);
  if (scope === "last") return [pageCount - 1];
  if (scope === "custom") {
    return [
      ...new Set(
        (options?.customPages ?? []).filter(
          (i) => Number.isInteger(i) && i >= 0 && i < pageCount,
        ),
      ),
    ].sort((a, b) => a - b);
  }
  if (scope === "perPage") {
    const perPage = options?.perPage ?? {};
    return Array.from({ length: pageCount }, (_, i) => i).filter((i) => {
      const entry = perPage[i];
      return Boolean(entry && (entry.stamp.show || entry.signature.show));
    });
  }
  return pageIndex >= 0 && pageIndex < pageCount ? [pageIndex] : [];
}
function pageMarksFor(
  index: number,
  stamped: Set<number>,
  placement: Placement,
  scope: StampScope,
  options?: StampExportOptions,
): PageMarks | undefined {
  if (!stamped.has(index)) return undefined;
  if (scope === "perPage") return options?.perPage?.[index];
  return { stamp: placement.stamp, signature: placement.signature };
}
function fitMarkBox(image: PDFImage, box: ReturnType<typeof markRect>) {
  const scale = Math.min(box.width / image.width, box.height / image.height),
    width = image.width * scale,
    height = image.height * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}
function visiblePageBox(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  const right = Math.min(media.x + media.width, crop.x + crop.width);
  const top = Math.min(media.y + media.height, crop.y + crop.height);
  if (right > left && top > bottom) {
    return { x: left, y: bottom, width: right - left, height: top - bottom };
  }
  return media;
}
function drawVisualMark(
  page: PDFPage,
  embedded: PDFImage,
  box: ReturnType<typeof fitMarkBox>,
  pageBox: { x: number; y: number; width: number; height: number },
  quarter: 0 | 1 | 2 | 3,
  opacity: number,
) {
  if (quarter === 1) {
    page.drawImage(embedded, {
      x: pageBox.x + box.y + box.height,
      y: pageBox.y + box.x,
      width: box.width,
      height: box.height,
      rotate: degrees(90),
      opacity,
    });
    return;
  }
  if (quarter === 2) {
    page.drawImage(embedded, {
      x: pageBox.x + pageBox.width - box.x,
      y: pageBox.y + box.y + box.height,
      width: box.width,
      height: box.height,
      rotate: degrees(180),
      opacity,
    });
    return;
  }
  if (quarter === 3) {
    page.drawImage(embedded, {
      x: pageBox.x + pageBox.width - box.y - box.height,
      y: pageBox.y + pageBox.height - box.x,
      width: box.width,
      height: box.height,
      rotate: degrees(-90),
      opacity,
    });
    return;
  }
  page.drawImage(embedded, {
    x: pageBox.x + box.x,
    y: pageBox.y + pageBox.height - box.y - box.height,
    width: box.width,
    height: box.height,
    opacity,
  });
}
async function createMarkEmbedder(
  pdf: PDFDocument,
  marks: { stamp?: PdfImage; signature?: PdfImage },
) {
  const cache: { stamp?: PDFImage; signature?: PDFImage } = {};
  return async (key: "stamp" | "signature"): Promise<PDFImage | undefined> => {
    if (cache[key]) return cache[key];
    const image = marks[key];
    if (!image) return undefined;
    const embedded =
      image.format === "png"
        ? await pdf.embedPng(image.bytes)
        : await pdf.embedJpg(image.bytes);
    cache[key] = embedded;
    return embedded;
  };
}
function validateScope(
  pageCount: number,
  placement: Placement,
  scope: StampScope,
  options?: StampExportOptions,
) {
  if (
    !pageCount ||
    (scope === "selected" &&
      (!Number.isInteger(placement.pageIndex) ||
        placement.pageIndex < 0 ||
        placement.pageIndex >= pageCount))
  )
    throw Error("Select a valid page.");
  const stampedList = stampedPages(
    pageCount,
    placement.pageIndex,
    scope,
    options,
  );
  if (scope === "custom" && !stampedList.length)
    throw Error("Select at least one page.");
  return new Set(stampedList);
}
/** Vector-preserving PDF export: overlays deduplicated mark images onto original PDF pages. */
export async function stampPdfDocument(
  sourceBytes: Uint8Array,
  placement: Placement,
  marks: { stamp?: PdfImage; signature?: PdfImage },
  scope: StampScope = "selected",
  options?: StampExportOptions,
): Promise<Blob> {
  const pdf = await PDFDocument.load(sourceBytes, { updateMetadata: false });
  const pageCount = pdf.getPageCount();
  if (pageCount > 100) throw Error("Document exceeds export limits.");
  const stamped = validateScope(pageCount, placement, scope, options);
  const getEmbedded = await createMarkEmbedder(pdf, marks);
  for (const index of stamped) {
    const targetMarks = pageMarksFor(
      index,
      stamped,
      placement,
      scope,
      options,
    );
    if (!targetMarks) continue;
    const page = pdf.getPage(index);
    const pageBox = visiblePageBox(page);
    const angle = page.getRotation().angle;
    const quarter = (
      angle % 90 === 0 ? (((angle / 90) % 4) + 4) % 4 : 0
    ) as 0 | 1 | 2 | 3;
    const visualWidth =
      quarter === 1 || quarter === 3 ? pageBox.height : pageBox.width;
    const visualHeight =
      quarter === 1 || quarter === 3 ? pageBox.width : pageBox.height;
    if (!visualWidth || !visualHeight) throw Error("Invalid page dimensions");
    for (const key of ["stamp", "signature"] as const) {
      const mark = targetMarks[key];
      if (!mark.show) continue;
      const embedded = await getEmbedded(key);
      if (!embedded) continue;
      const rect = markRect(mark, visualWidth, visualHeight);
      const box = fitMarkBox(embedded, rect);
      drawVisualMark(
        page,
        embedded,
        box,
        pageBox,
        quarter,
        clampOpacity(mark.opacity),
      );
    }
  }
  return new Blob(
    [new Uint8Array(await pdf.save({ useObjectStreams: true }))],
    { type: "application/pdf" },
  );
}
/** Source-compatible raster export: pixel dimensions become PDF page units at 150 DPI. */
export async function stampRasterPages(
  pages: RasterPage[],
  placement: Placement,
  marks: { stamp?: PdfImage; signature?: PdfImage },
  scope: StampScope = "selected",
  options?: StampExportOptions,
): Promise<Blob> {
  // Only the "selected" scope depends on pageIndex, so only it is validated against the page count.
  const stamped = validateScope(pages.length, placement, scope, options);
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
  const getEmbedded = await createMarkEmbedder(pdf, marks);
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
    const targetMarks = pageMarksFor(
      index,
      stamped,
      placement,
      scope,
      options,
    );
    if (!targetMarks) continue;
    for (const key of ["stamp", "signature"] as const) {
      const mark = targetMarks[key];
      if (!mark.show) continue;
      const embedded = await getEmbedded(key);
      if (!embedded) continue;
      const rect = markRect(mark, source.width, source.height),
        box = fitMarkBox(embedded, rect);
      page.drawImage(embedded, {
        ...box,
        y: source.height - box.y - box.height,
        opacity: clampOpacity(mark.opacity),
      });
    }
  }
  return new Blob(
    [new Uint8Array(await pdf.save({ useObjectStreams: true }))],
    { type: "application/pdf" },
  );
}
