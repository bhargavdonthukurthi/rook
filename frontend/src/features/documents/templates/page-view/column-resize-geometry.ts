import type { LayoutRegion } from "../../../../document-engine/layout-report";
import { MIN_COLUMN_PCT } from "../layout-ops";
import type {
  CustomTableBlock,
  DynamicTableBlock,
  TemplateBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";

/**
 * The geometry of dragging a table's column boundaries on the page (pure). A boundary sits between two neighbouring
 * columns; moving it changes just those two columns' `widthPct` and keeps their sum, so no other column moves. The widths
 * the engine prints are the stored `widthPct` values as shares of their total, so everything here is in those shares
 * ("percent of the table") and converted back to the stored unit on the way out.
 */

/** The narrowest a column may be dragged to, as a percent of the table (the same 5 the studio's column splitter keeps). */
export { MIN_COLUMN_PCT };
/** A keyboard step of a handle, and the larger one with Shift (percent of the table). */
export const KEY_STEP_PCT = 1;
export const KEY_STEP_SHIFT_PCT = 5;

export interface ColumnWidth {
  id: string;
  /** The stored `widthPct`. */
  widthPct: number;
}

/** A table block this feature can resize: its printed columns' ids and stored widths, in print order. */
export type ResizableTable = CustomTableBlock | DynamicTableBlock;

/** The columns that print: every column of a custom table, the visible ones of an item table. */
export function printedColumns(block: ResizableTable): ColumnWidth[] {
  return block.type === "custom_table"
    ? block.columns.map(({ id, widthPct }) => ({ id, widthPct }))
    : block.columns.filter((c) => c.visible).map(({ id, widthPct }) => ({ id, widthPct }));
}

export const isResizableTable = (block: TemplateBlock | undefined): block is ResizableTable =>
  block?.type === "custom_table" || block?.type === "dynamic_table";

const total = (columns: readonly ColumnWidth[]) =>
  columns.reduce((sum, c) => sum + Math.max(1, c.widthPct), 0) || 1;

/** Each column's share of the table, in percent (they add up to 100). */
export function sharesOf(columns: readonly ColumnWidth[]): number[] {
  const all = total(columns);
  return columns.map((c) => (Math.max(1, c.widthPct) / all) * 100);
}

/** The positions of the boundaries between columns, as a percent of the table from its left edge (one fewer than columns). */
export function boundariesOf(columns: readonly ColumnWidth[]): number[] {
  const shares = sharesOf(columns);
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < shares.length - 1; i++) {
    at += shares[i]!;
    out.push(at);
  }
  return out;
}

/** Where the table sits on one page: its printed rows' extent when they are on the page, else the block's own box. */
export function tableSpan(
  regions: readonly LayoutRegion[],
  blockId: string,
  page: number,
): { x: number; w: number; y: number; h: number } | null {
  const block = regions.find((r) => r.kind === "block" && r.id === blockId && r.page === page);
  const rows = regions.filter((r) => r.kind === "table_row" && r.id === blockId && r.page === page);
  const base = rows.length ? rows : block ? [block] : [];
  if (!base.length || !block) return null;
  const left = Math.min(...base.map((r) => r.x));
  const right = Math.max(...base.map((r) => r.x + r.w));
  return { x: left, w: right - left, y: block.y, h: block.h };
}

/** A boundary's left edge in CSS pixels. */
export const boundaryLeftPx = (span: { x: number; w: number }, pct: number, zoom: number) =>
  (span.x + (span.w * pct) / 100) * zoom;

/** A pointer movement of `dxPx` CSS pixels as a percent of the table. */
export const pctOfPixels = (dxPx: number, span: { w: number }, zoom: number) =>
  span.w > 0 ? (dxPx / (span.w * zoom)) * 100 : 0;

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The columns after moving boundary `index` (the one between column `index` and `index + 1`) by `deltaPct` of the table.
 * The pair keeps its stored sum; neither goes under {@link MIN_COLUMN_PCT} of the table (nor under the schema's own 5). The
 * same array comes back when nothing changes.
 */
export function resizeBoundary(
  columns: readonly ColumnWidth[],
  index: number,
  deltaPct: number,
): ColumnWidth[] {
  const left = columns[index];
  const right = columns[index + 1];
  if (!left || !right || !Number.isFinite(deltaPct)) return columns as ColumnWidth[];
  const all = total(columns);
  const unit = all / 100;
  const sum = left.widthPct + right.widthPct;
  // The least a column may be in the stored unit: 5% of the table, and never below the schema's own minimum of 5.
  const least = Math.max(MIN_COLUMN_PCT, MIN_COLUMN_PCT * unit);
  if (sum < 2 * least) return columns as ColumnWidth[];
  // Each column also stays within the schema's own 100 ceiling.
  const lowest = Math.max(least, sum - 100),
    highest = Math.min(sum - least, 100);
  if (lowest > highest) return columns as ColumnWidth[];
  const nextLeft = round(Math.min(highest, Math.max(lowest, left.widthPct + deltaPct * unit)));
  if (nextLeft === left.widthPct) return columns as ColumnWidth[];
  // The partner takes what is left, so the pair's sum is exact whatever the rounding did.
  const nextRight = round(sum - nextLeft);
  return columns.map((c, i) =>
    i === index ? { ...c, widthPct: nextLeft } : i === index + 1 ? { ...c, widthPct: nextRight } : c,
  );
}

/** The values a handle announces: the left column's share, and the least and most it may take. */
export function handleValues(
  columns: readonly ColumnWidth[],
  index: number,
): { now: number; min: number; max: number } {
  const shares = sharesOf(columns);
  const pair = (shares[index] ?? 0) + (shares[index + 1] ?? 0);
  const oneDecimal = (value: number) => Math.round(value * 10) / 10;
  return {
    now: oneDecimal(shares[index] ?? 0),
    min: MIN_COLUMN_PCT,
    max: oneDecimal(Math.max(MIN_COLUMN_PCT, pair - MIN_COLUMN_PCT)),
  };
}

/** The schema with the printed columns of table `blockId` set to `widths` (by id). The same schema when nothing differs. */
export function withColumnWidths(
  schema: TemplateLayoutSchema,
  blockId: string,
  widths: readonly ColumnWidth[],
): TemplateLayoutSchema {
  const byId = new Map(widths.map((w) => [w.id, w.widthPct]));
  let changed = false;
  const rows = schema.rows.map((row) => {
    let rowChanged = false;
    const columns = row.columns.map((cell) => {
      const block = cell.block;
      if (block.id !== blockId || !isResizableTable(block)) return cell;
      let cellChanged = false;
      const next = block.columns.map((c) => {
        const width = byId.get(c.id);
        if (width === undefined || width === c.widthPct) return c;
        cellChanged = true;
        return { ...c, widthPct: width };
      });
      if (!cellChanged) return cell;
      rowChanged = true;
      return { ...cell, block: { ...block, columns: next } as TemplateBlock };
    });
    if (!rowChanged) return row;
    changed = true;
    return { ...row, columns };
  });
  return changed ? { ...schema, rows } : schema;
}
