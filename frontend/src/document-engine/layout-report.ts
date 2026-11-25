/**
 * Where the engine put things on the pages it drew. The "page" editor draws the real PDF and lays clickable regions over
 * it from this report, so the editor can never disagree with the PDF.
 *
 * Coordinates are PDF points measured from the TOP-LEFT of the page (the engine's own y grows upwards: the report
 * converts), so a region can be scaled straight to CSS pixels: `px = pt * zoom`.
 */
export type LayoutRegionKind =
  /** One design block (a column's block in the template schema). */
  | "block"
  /** A whole design row (all its columns): used to select or reorder rows. */
  | "row"
  /** The page header the engine draws on every page (classic chrome) or the company header on page 1. */
  | "header"
  /** The page footer (rule, contact line, page label). */
  | "footer"
  /** The title strip (reference, title, date). */
  | "title"
  /** One printed row of a table (a body row, a banner row or a subtotal row); `rowIndex` is its index in the table. */
  | "table_row";

export interface LayoutRegion {
  /** The schema id this region belongs to: a block id for "block"/"table_row", a row id for "row", else the kind. */
  id: string;
  kind: LayoutRegionKind;
  /** Zero-based page the region is on. A block that spans pages yields one region per page. */
  page: number;
  /** Left edge, points from the left of the page. */
  x: number;
  /** Top edge, points from the TOP of the page. */
  y: number;
  /** Width in points. */
  w: number;
  /** Height in points. */
  h: number;
  /** For "table_row": the printed row's index in its table (0 = first body row). */
  rowIndex?: number;
  /** For "block"/"table_row": the design row id that holds the block, when known. */
  rowId?: string;
}

export interface LayoutPage {
  /** Page width in points. */
  width: number;
  /** Page height in points. */
  height: number;
}

export interface PdfLayoutReport {
  pages: LayoutPage[];
  /** In drawing order (later regions are on top for hit testing: blocks after rows, table rows after their block). */
  regions: LayoutRegion[];
}

/** The regions on one page, in hit-test order: the topmost (smallest, drawn last) first. */
export function regionsOnPage(report: PdfLayoutReport, page: number): LayoutRegion[] {
  return report.regions.filter((region) => region.page === page).reverse();
}

/** The region under a point (points from the top-left of the page), preferring `kinds` when given. */
export function regionAt(
  report: PdfLayoutReport,
  page: number,
  x: number,
  y: number,
  kinds?: readonly LayoutRegionKind[],
): LayoutRegion | undefined {
  return regionsOnPage(report, page).find(
    (region) =>
      (!kinds || kinds.includes(region.kind)) &&
      x >= region.x &&
      x <= region.x + region.w &&
      y >= region.y &&
      y <= region.y + region.h,
  );
}
