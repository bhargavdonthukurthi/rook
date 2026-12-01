import type {
  LayoutRegion,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import { mmToPx } from "../canvas/sheet-metrics";
import { htmlToLines } from "../html-text";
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
/** The page view zooms between a quarter and double size, like the classic canvas. */
export const PAGE_MIN_SCALE = 0.25;
export const PAGE_MAX_SCALE = 2;
/**
 * "Fit to width" is not held to the manual minimum: on a very narrow pane the page must still fit, so it may go lower
 * (the manual steps stop at `PAGE_MIN_SCALE`).
 */
export const PAGE_FIT_MIN_SCALE = 0.1;
/** The round zoom steps the + and - buttons and Ctrl+wheel move between (1 = real size). */
export const PAGE_ZOOM_STEPS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
] as const;
/** A zoom this close to a step counts as on it (the fitted zoom is rarely round). */
const STEP_EPSILON = 0.005;

/** A manual zoom (1 = real size) kept in the page view's range. */
export function clampPageScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(
    PAGE_MAX_SCALE,
    Math.max(PAGE_MIN_SCALE, Math.round(scale * 100) / 100),
  );
}

/** The zoom at which the page is exactly as wide as `availableWidthPx` (never held to the manual minimum). */
export function fitPageScale(
  sheetWidthMm: number,
  availableWidthPx: number,
): number {
  if (!Number.isFinite(availableWidthPx) || availableWidthPx <= 0) return 1;
  const raw = availableWidthPx / mmToPx(sheetWidthMm);
  return Math.min(
    PAGE_MAX_SCALE,
    Math.max(PAGE_FIT_MIN_SCALE, Math.floor(raw * 100) / 100),
  );
}

/** The next round step above (`1`) or below (`-1`) `scale`; the end of the range when there is none. */
export function nextZoomStep(scale: number, direction: 1 | -1): number {
  const current = Number.isFinite(scale) ? scale : 1;
  if (direction > 0)
    return (
      PAGE_ZOOM_STEPS.find((step) => step > current + STEP_EPSILON) ??
      PAGE_MAX_SCALE
    );
  for (let at = PAGE_ZOOM_STEPS.length - 1; at >= 0; at -= 1)
    if (PAGE_ZOOM_STEPS[at]! < current - STEP_EPSILON)
      return PAGE_ZOOM_STEPS[at]!;
  return PAGE_MIN_SCALE;
}

/** `steps` round steps from `scale` (positive zooms in, negative out): a burst of wheel ticks applied at once. */
export function stepZoom(scale: number, steps: number): number {
  let next = Number.isFinite(scale) ? scale : 1;
  const direction = steps < 0 ? -1 : 1;
  for (let count = Math.abs(Math.round(steps)); count > 0; count -= 1)
    next = nextZoomStep(next, direction);
  return next;
}

/** CSS pixels per PDF point at the editor's zoom `scale` (the unit `PageView` draws in); a fitted zoom may be below the manual minimum. */
export function zoomOf(scale: number): number {
  if (!Number.isFinite(scale)) return PX_PER_PT;
  return (
    Math.min(PAGE_MAX_SCALE, Math.max(PAGE_FIT_MIN_SCALE, scale)) * PX_PER_PT
  );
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
  // The footer belongs to no block, and a printed table row is never selected on its own: only its table is.
  if (region.kind === "footer" || region.kind === "table_row") return false;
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

/** How much of a text block's own words go into its accessible name. */
const CONTENT_CHARS = 30;

/** The first words of a text or rich text block, for its accessible name ("" when it has none). */
function contentSnippet(block: TemplateBlock | undefined): string {
  if (!block) return "";
  let text = "";
  if (block.type === "text") text = block.text;
  else if (block.type === "rich_text_section")
    text =
      htmlToLines(block.contentHtml).find((line) => line.text.trim() !== "")
        ?.text ??
      block.title ??
      "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > CONTENT_CHARS
    ? `${flat.slice(0, CONTENT_CHARS - 1).trimEnd()}…`
    : flat;
}

/**
 * The accessible name, unique on the page: "Item table, row 3, page 1". A text block adds its first words ("Text: Thank
 * you, row 2, page 1"), a block in a row of several columns that share a label adds its column, and a printed table row
 * says which row of the table it is ("Item table, row 3, table row 2, page 1"). The footer belongs to no row.
 */
export function regionLabel(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
): string {
  const parts: string[] = [];
  const block =
    region.kind === "block" || region.kind === "table_row"
      ? findBlock(schema, region.id)
      : undefined;
  const holder = schema.rows.find(
    (row) => row.id === selectionForRegion(schema, region)?.rowId,
  );
  const snippet = region.kind === "block" ? contentSnippet(block) : "";
  const name =
    region.kind === "table_row"
      ? block
        ? blockLabel(block.type)
        : "Table"
      : regionName(schema, region);
  parts.push(snippet ? `${name}: ${snippet}` : name);
  if (holder) {
    parts.push(`row ${schema.rows.indexOf(holder) + 1}`);
    if (region.kind === "block" && holder.columns.length > 1) {
      const own = holder.columns.findIndex((column) => column.block.id === region.id);
      const twins = holder.columns.filter(
        (column) => block && column.block.type === block.type,
      );
      if (own >= 0 && twins.length > 1) parts.push(`column ${own + 1}`);
    }
  }
  if (region.kind === "table_row")
    parts.push(`table row ${(region.rowIndex ?? 0) + 1}`);
  parts.push(`page ${region.page + 1}`);
  return parts.join(", ");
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

/* -------------------------------------------------------------- touch targets */

/** The smallest touch target (CSS pixels) a region is given on a touch screen. */
export const MIN_HIT_PX = 44;

export interface HitBox {
  id: string;
  box: PixelBox;
}

/** Invisible hit padding (CSS pixels) added around a region on each side. */
export interface HitPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const overlapsOn = (a0: number, a1: number, b0: number, b1: number) =>
  Math.min(a1, b1) - Math.max(a0, b0) > 0;
const contains = (outer: PixelBox, inner: PixelBox) =>
  outer.left <= inner.left &&
  outer.top <= inner.top &&
  outer.left + outer.width >= inner.left + inner.width &&
  outer.top + outer.height >= inner.top + inner.height;
const round = (value: number) => Math.round(value * 100) / 100;

/** Splits `need` over the two sides of one axis, giving what one side cannot take to the other. */
function share(need: number, roomBefore: number, roomAfter: number) {
  let before = Math.min(need / 2, roomBefore);
  const after = Math.min(need - before, roomAfter);
  before = Math.min(need - after, roomBefore);
  return { before: round(before), after: round(after) };
}

/**
 * The invisible padding that makes every region at least `min` CSS pixels each way to hit with a finger. Padding never
 * crosses the midpoint between a region and its neighbour (the one that would be hit instead), never leaves the page,
 * and regions nested in one another (a table's rows) are not neighbours. Regions that need none are left out.
 */
export function hitPaddings(
  boxes: readonly HitBox[],
  page: { width: number; height: number },
  min: number = MIN_HIT_PX,
): Map<string, HitPadding> {
  const result = new Map<string, HitPadding>();
  for (const { id, box } of boxes) {
    const needY = Math.max(0, min - box.height);
    const needX = Math.max(0, min - box.width);
    if (needX === 0 && needY === 0) continue;
    const right = box.left + box.width;
    const bottom = box.top + box.height;
    const room = {
      top: Math.max(0, box.top),
      bottom: Math.max(0, page.height - bottom),
      left: Math.max(0, box.left),
      right: Math.max(0, page.width - right),
    };
    for (const other of boxes) {
      if (other.id === id) continue;
      const o = other.box;
      if (contains(box, o) || contains(o, box)) continue;
      const oRight = o.left + o.width;
      const oBottom = o.top + o.height;
      if (overlapsOn(box.left, right, o.left, oRight)) {
        if (o.top + o.height / 2 < box.top + box.height / 2)
          room.top = Math.min(room.top, Math.max(0, box.top - oBottom) / 2);
        else room.bottom = Math.min(room.bottom, Math.max(0, o.top - bottom) / 2);
      }
      if (overlapsOn(box.top, bottom, o.top, oBottom)) {
        if (o.left + o.width / 2 < box.left + box.width / 2)
          room.left = Math.min(room.left, Math.max(0, box.left - oRight) / 2);
        else room.right = Math.min(room.right, Math.max(0, o.left - right) / 2);
      }
    }
    const y = share(needY, room.top, room.bottom);
    const x = share(needX, room.left, room.right);
    if (y.before + y.after + x.before + x.after > 0)
      result.set(id, { top: y.before, bottom: y.after, left: x.before, right: x.after });
  }
  return result;
}

/**
 * Whether a region is too small to hit with a finger even with its hit padding (the padding stops at the midpoint to a
 * neighbour, so a stack of small rows cannot all reach `min`). A tap on such a region selects its row instead, and the
 * row's blocks are picked from a list.
 */
export function isSmallTarget(
  box: Pick<PixelBox, "width" | "height">,
  padding: HitPadding | undefined,
  min: number = MIN_HIT_PX,
): boolean {
  const width = box.width + (padding ? padding.left + padding.right : 0);
  const height = box.height + (padding ? padding.top + padding.bottom : 0);
  // Padding is rounded to hundredths: a sliver under that is not "small".
  return width < min - 0.05 || height < min - 0.05;
}

/** One stop of the "previous / next block" walk: a block, in reading order, once. */
export interface WalkStop {
  rowId: string;
  blockId: string;
  /** The key of the region that stands for it (to scroll it into view). */
  key: string;
}

/**
 * The stops before and after the selection in a reading-order walk of blocks. With a block selected they are its
 * neighbours; with only a row selected, "next" is the row's first block and "previous" the block before it; with nothing
 * selected "next" is the first block and there is no "previous". Never wraps.
 */
export function walkTargets(
  stops: readonly WalkStop[],
  selection: StudioSelection,
): { previous: WalkStop | null; next: WalkStop | null } {
  const at = selection.blockId
    ? stops.findIndex((stop) => stop.blockId === selection.blockId)
    : -1;
  if (at >= 0) return { previous: stops[at - 1] ?? null, next: stops[at + 1] ?? null };
  if (selection.rowId) {
    const first = stops.findIndex((stop) => stop.rowId === selection.rowId);
    if (first >= 0)
      return { previous: stops[first - 1] ?? null, next: stops[first] ?? null };
  }
  return { previous: null, next: stops[0] ?? null };
}

/* ------------------------------------------------------------ quick actions */

/** A region at least this tall (CSS pixels) holds the quick actions inside its outline, at the top right. */
export const ACTIONS_INSIDE_MIN_HEIGHT_PX = 90;

/**
 * Where the floating quick-actions bar goes for a selected region, so it never covers the block above: inside the
 * outline at the top right when the region is tall enough, otherwise beside it on the right (or the left when the
 * right has no room on the page), and as a last resort at the page's right edge level with the region's top. The
 * bar's top is never above the region's top.
 */
export function quickActionsPlacement(
  box: PixelBox,
  page: { width: number; height: number },
  size: { width: number; height: number },
  gap = 4,
): { left: number; top: number } {
  const clampTop = (top: number) =>
    Math.max(0, Math.min(top, Math.max(0, page.height - size.height)));
  const clampLeft = (left: number) =>
    Math.max(0, Math.min(left, Math.max(0, page.width - size.width)));
  const right = box.left + box.width;
  if (
    box.height >= ACTIONS_INSIDE_MIN_HEIGHT_PX &&
    box.width >= size.width + 2 * gap
  )
    return { left: right - size.width - gap, top: clampTop(box.top + gap) };
  if (right + gap + size.width <= page.width)
    return { left: right + gap, top: clampTop(box.top) };
  if (box.left - gap - size.width >= 0)
    return { left: box.left - gap - size.width, top: clampTop(box.top) };
  return { left: clampLeft(right - size.width), top: clampTop(box.top) };
}

/* --------------------------------------------------------------- drop target */

/** Which page frame a screen point is on (the nearest one above or below when it is between pages) and the point's y in points. */
export function pageAtPoint(
  frames: ReadonlyMap<number, HTMLElement>,
  clientY: number,
  zoom: number,
): { page: number; y: number } | null {
  let best: { page: number; y: number; distance: number } | null = null;
  for (const [page, element] of frames) {
    const rect = element.getBoundingClientRect();
    const distance =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (!best || distance < best.distance)
      best = { page, y: (clientY - rect.top) / zoom, distance };
  }
  return best ? { page: best.page, y: best.y } : null;
}

/** The row boundary a block dropped at screen height `clientY` lands on, from where the pointer is, not from any earlier collision. */
export function dropBoundaryAt(
  frames: ReadonlyMap<number, HTMLElement>,
  layout: PdfLayoutReport,
  schema: TemplateLayoutSchema,
  clientY: number,
  zoom: number,
): BoundaryLine | null {
  const at = pageAtPoint(frames, clientY, zoom);
  return at ? nearestBoundary(layout, schema, at.page, at.y) : null;
}
