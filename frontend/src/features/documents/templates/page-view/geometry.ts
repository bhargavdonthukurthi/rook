import type {
  LayoutRegion,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import { blockLabel, rowLabel } from "../studio/block-catalog";
import { rowOfBlock, type StudioSelection } from "../studio/studio-actions";
import type {
  TemplateBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";

/**
 * Pure geometry and naming for the page view. Regions come from the engine in PDF points from the TOP-LEFT of the page,
 * so a region's box is its points times `zoom` (CSS pixels per point); nothing here touches the DOM.
 */

/** CSS pixels in one PDF point (96 per inch over 72): the editor's "100%" is real size, which is this many pixels per point. */
export const PX_PER_PT = 96 / 72;
/** The page view zooms between half and double size (the classic canvas goes down to 25%). */
export const PAGE_MIN_SCALE = 0.5;
export const PAGE_MAX_SCALE = 2;
export const PAGE_ZOOM_STEP = 0.1;

/** The editor's zoom (1 = real size) kept in the page view's range. */
export function clampPageScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(
    PAGE_MAX_SCALE,
    Math.max(PAGE_MIN_SCALE, Math.round(scale * 100) / 100),
  );
}

/** CSS pixels per PDF point at the editor's zoom `scale` (the unit `PageView` draws in). */
export function zoomOf(scale: number): number {
  return clampPageScale(scale) * PX_PER_PT;
}

export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A region (or any point box) in CSS pixels inside its page frame. */
export function regionBox(
  region: Pick<LayoutRegion, "x" | "y" | "w" | "h">,
  zoom: number,
): PixelBox {
  return {
    left: region.x * zoom,
    top: region.y * zoom,
    width: region.w * zoom,
    height: region.h * zoom,
  };
}

/** Regions a person can focus and select (the others, rows and table rows, only back drags and hover). */
export function isFocusableRegion(region: LayoutRegion): boolean {
  return (
    region.kind === "block" ||
    region.kind === "header" ||
    region.kind === "title" ||
    region.kind === "footer"
  );
}

/** Page by page, top to bottom, then left to right: the order Tab and the arrow keys walk. */
export function byReadingOrder(a: LayoutRegion, b: LayoutRegion): number {
  return a.page - b.page || a.y - b.y || a.x - b.x;
}

/** The regions in reading order (a stable sort: regions at the same spot keep their drawing order). */
export function readingOrder(regions: readonly LayoutRegion[]): LayoutRegion[] {
  return [...regions].sort(byReadingOrder);
}

/** A key that stays the same for the same region across re-renders (and so across a refreshed report). */
export function regionKey(region: LayoutRegion): string {
  return `${region.kind}:${region.id}:${region.page}${
    region.rowIndex === undefined ? "" : `:${region.rowIndex}`
  }`;
}

/** The design block with this id. */
export function findBlock(
  schema: TemplateLayoutSchema,
  id: string,
): TemplateBlock | undefined {
  for (const row of schema.rows)
    for (const column of row.columns)
      if (column.block.id === id) return column.block;
  return undefined;
}

/** The first block of `type` in the design (the company header or the title block that a page chrome region stands for). */
function firstBlockOfType(
  schema: TemplateLayoutSchema,
  type: TemplateBlock["type"],
): { rowId: string; blockId: string } | undefined {
  for (const row of schema.rows)
    for (const column of row.columns)
      if (column.block.type === type)
        return { rowId: row.id, blockId: column.block.id };
  return undefined;
}

/**
 * What clicking a region selects, or `null` when it selects nothing (the footer, or a region of a block that has since
 * been deleted: the report can be one render behind the design). `row` is Shift or Alt+click: the row instead of the block.
 */
export function selectionForRegion(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
  row = false,
): StudioSelection | null {
  switch (region.kind) {
    case "row":
      return schema.rows.some((candidate) => candidate.id === region.id)
        ? { rowId: region.id, blockId: null }
        : null;
    case "block":
    case "table_row": {
      const holder = rowOfBlock(schema, region.id);
      if (!holder) return null;
      return row
        ? { rowId: holder.id, blockId: null }
        : { rowId: holder.id, blockId: region.id };
    }
    case "header":
    case "title": {
      const found = firstBlockOfType(
        schema,
        region.kind === "header" ? "company_header" : "document_title",
      );
      if (!found) return null;
      return row
        ? { rowId: found.rowId, blockId: null }
        : { rowId: found.rowId, blockId: found.blockId };
    }
    default:
      return null;
  }
}

/** Whether the region is what `selection` points at (a block region for a block, a row region for a row on its own). */
export function isRegionSelected(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
  selection: StudioSelection,
): boolean {
  if (!selection.rowId) return false;
  if (region.kind === "row")
    return selection.blockId === null && selection.rowId === region.id;
  if (!selection.blockId) return false;
  if (region.kind === "footer") return false;
  const target = selectionForRegion(schema, region);
  return target?.blockId === selection.blockId;
}

/** The design row a region belongs to, for `data-row-id` (the keyboard shortcuts act on the row holding the focus). */
export function rowIdOfRegion(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
): string | null {
  return selectionForRegion(schema, region)?.rowId ?? null;
}

/** "Item table", "Company header", "Page footer": what the region is, without its page. */
export function regionName(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
): string {
  switch (region.kind) {
    case "row": {
      const row = schema.rows.find((candidate) => candidate.id === region.id);
      return row ? rowLabel(row) : "Row";
    }
    case "block": {
      const block = findBlock(schema, region.id);
      return block ? blockLabel(block.type) : "Block";
    }
    case "table_row": {
      const block = findBlock(schema, region.id);
      const name = block ? blockLabel(block.type) : "Table";
      return `${name} row ${(region.rowIndex ?? 0) + 1}`;
    }
    case "header":
      return firstBlockOfType(schema, "company_header")
        ? blockLabel("company_header")
        : "Page header";
    case "title":
      return firstBlockOfType(schema, "document_title")
        ? blockLabel("document_title")
        : "Title";
    case "footer":
      return "Page footer";
  }
}

/** The accessible name: "Item table, page 1". */
export function regionLabel(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
): string {
  return `${regionName(schema, region)}, page ${region.page + 1}`;
}

/** The (1-based) page the selection is on, or 1 when nothing is selected or the report does not know it yet. */
export function pageOfSelection(
  layout: PdfLayoutReport | null,
  selection: StudioSelection,
): number {
  if (!layout) return 1;
  const wanted = selection.blockId
    ? layout.regions.find(
        (region) => region.kind === "block" && region.id === selection.blockId,
      )
    : selection.rowId
      ? layout.regions.find(
          (region) => region.kind === "row" && region.id === selection.rowId,
        )
      : undefined;
  return (wanted?.page ?? 0) + 1;
}

/* ----------------------------------------------------------------- drop line */

/** An insertion line: where on which page (points from the top) a row dropped now would start. */
export interface BoundaryLine {
  /** Row position the line stands for: 0 above the first row, `rows.length` below the last. */
  index: number;
  page: number;
  /** Points from the top of the page. */
  y: number;
}

/** The drawn extent of each design row: its first and last row region (a row that breaks across pages has several). */
function rowExtents(layout: PdfLayoutReport, schema: TemplateLayoutSchema) {
  return schema.rows.map((row) => {
    const own = layout.regions.filter(
      (region) => region.kind === "row" && region.id === row.id,
    );
    return { first: own[0], last: own[own.length - 1] };
  });
}

/**
 * Where the insertion line for row position `index` is drawn: halfway through the gap between the row above and the row
 * below when they sit on one page, otherwise at the top of the row below (or the bottom of the row above, for the end).
 * `null` when the report has no row around the position (an empty or hidden design).
 */
export function boundaryLine(
  layout: PdfLayoutReport,
  schema: TemplateLayoutSchema,
  index: number,
): BoundaryLine | null {
  const extents = rowExtents(layout, schema);
  let above: LayoutRegion | undefined;
  for (let at = Math.min(index, extents.length) - 1; at >= 0 && !above; at -= 1)
    above = extents[at]!.last;
  let below: LayoutRegion | undefined;
  for (let at = Math.max(index, 0); at < extents.length && !below; at += 1)
    below = extents[at]!.first;
  if (above && below) {
    if (above.page === below.page)
      return {
        index,
        page: below.page,
        y: (above.y + above.h + below.y) / 2,
      };
    return { index, page: below.page, y: below.y };
  }
  if (below) return { index, page: below.page, y: below.y };
  if (above) return { index, page: above.page, y: above.y + above.h };
  return null;
}

/**
 * The row boundary nearest a point on a page (points from the top): the line a row dragged there would be dropped at.
 * Only boundaries drawn on that page compete, so dragging down a long document moves page by page. `null` when the page
 * has no row.
 */
export function nearestBoundary(
  layout: PdfLayoutReport,
  schema: TemplateLayoutSchema,
  page: number,
  y: number,
): BoundaryLine | null {
  let best: BoundaryLine | null = null;
  for (let index = 0; index <= schema.rows.length; index += 1) {
    const line = boundaryLine(layout, schema, index);
    if (!line || line.page !== page) continue;
    // On a tie the later position wins: rows the engine draws no region for (the company header and title rows are
    // page chrome) put several positions on one line, and a row dropped there belongs after them, not before them.
    if (!best || Math.abs(line.y - y) <= Math.abs(best.y - y)) best = line;
  }
  return best;
}

/**
 * The row position a row at `from` ends up at when dropped on boundary `index` (the same rule as the classic canvas:
 * dropping below its own place moves it one less, because it leaves the list first). `null` when nothing would change.
 */
export function moveTarget(from: number, boundary: number): number | null {
  const to = boundary > from ? boundary - 1 : boundary;
  return to === from ? null : to;
}
