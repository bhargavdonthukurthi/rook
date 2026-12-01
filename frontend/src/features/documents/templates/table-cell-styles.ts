import type { PdfCellStyle } from "../../../document-engine/types";
import type { CellStyle, CustomTableBlock } from "./types/template-schema";

/**
 * Table cell formatting, from the design's maps (keyed by row and column id, so a style follows its row or column when the
 * table is reordered) to what the PDF engine takes (keyed by position in the printed grid). Pure; a table that carries no
 * formatting maps to nothing at all, which is what keeps a design without any printing exactly as before.
 */

/** What a style asks of the engine: every key but `colSpan` (a merge is written into the cells instead). */
export function enginePdfCellStyle(
  style: CellStyle | undefined,
  /** False drops `valign` (a column of data rows has none). */
  vertical = true,
): PdfCellStyle | null {
  if (!style) return null;
  const out: PdfCellStyle = {};
  if (style.fill !== undefined) out.fill = style.fill;
  if (style.bold !== undefined) out.bold = style.bold;
  if (style.italic !== undefined) out.italic = style.italic;
  if (style.color !== undefined) out.color = style.color;
  if (style.align !== undefined) out.align = style.align;
  if (vertical && style.valign !== undefined) out.valign = style.valign;
  return Object.keys(out).length ? out : null;
}

export interface PrintedCellFormat {
  /** The rows with the merge markers (`<<`) a `colSpan` asks for; the same array when there is none. */
  rows: string[][];
  cellStyles?: Record<string, PdfCellStyle>;
  columnStyles?: Record<string, PdfCellStyle>;
  rowStyles?: Record<string, PdfCellStyle>;
}

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

/**
 * The formatting of a `custom_table` as the engine takes it. `rows` are the table's printed body rows (one per
 * `block.rows`, any Subtotal row after them is not formatted). `tableCellStyle` is folded in as the lowest layer of every
 * column, so the engine only knows cell > row > column.
 */
export function customTableFormat(block: CustomTableBlock, rows: string[][]): PrintedCellFormat {
  const columns = block.columns;
  let merged: string[][] | null = null;
  const cellStyles: Record<string, PdfCellStyle> = {},
    rowStyles: Record<string, PdfCellStyle> = {},
    columnStyles: Record<string, PdfCellStyle> = {};
  block.rows.forEach((row, r) => {
    const rowStyle = enginePdfCellStyle(own(block.rowStyles, row.id));
    if (rowStyle) rowStyles[String(r)] = rowStyle;
    let covered = -1;
    columns.forEach((column, c) => {
      const style = own(own(block.cellStyles, row.id), column.id);
      const engine = enginePdfCellStyle(style);
      if (engine) cellStyles[`${r}:${c}`] = engine;
      const span = Math.min(style?.colSpan ?? 1, columns.length - c);
      // A cell inside an earlier merge cannot start one; a cell whose own text is a merge marker is left alone.
      if (span < 2 || c <= covered || rows[r]?.[c] === "<<" || rows[r]?.[c] === "^^") return;
      merged ??= rows.map((line) => [...line]);
      for (let k = 1; k < span; k++) merged[r]![c + k] = "<<";
      covered = c + span - 1;
    });
  });
  columns.forEach((column, c) => {
    const layered = {
      ...enginePdfCellStyle(block.tableCellStyle),
      ...enginePdfCellStyle(own(block.columnStyles, column.id)),
    };
    if (Object.keys(layered).length) columnStyles[String(c)] = layered;
  });
  return {
    rows: merged ?? rows,
    ...(Object.keys(cellStyles).length ? { cellStyles } : {}),
    ...(Object.keys(rowStyles).length ? { rowStyles } : {}),
    ...(Object.keys(columnStyles).length ? { columnStyles } : {}),
  };
}

/** The `columnStyles` of a `dynamic_table` for the columns it printed, in printed order (`ids` = the printed columns' ids). */
export function dynamicColumnFormat(
  columnStyles: Record<string, CellStyle> | undefined,
  ids: readonly string[] | undefined,
): Record<string, PdfCellStyle> | undefined {
  if (!columnStyles || !ids) return undefined;
  const out: Record<string, PdfCellStyle> = {};
  ids.forEach((id, index) => {
    // Alignment, weight, slant, colour and fill apply; the rows are data, so there is no vertical alignment or merge.
    const engine = enginePdfCellStyle(own(columnStyles, id), false);
    if (engine) out[String(index)] = engine;
  });
  return Object.keys(out).length ? out : undefined;
}
