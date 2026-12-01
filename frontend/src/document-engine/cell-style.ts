import type { PdfCellStyle, PdfTable } from "./types";
import { CELL_ALIGNS, CELL_VALIGNS } from "./text-style-limits";
import { hexInk } from "./text-style";

/**
 * Formatting of table body cells (`PdfTable.cellStyles`, `columnStyles`, `rowStyles`), checked and shaped for the
 * renderer. Pure, and never an error: a colour that is not `#RRGGBB` or a value of the wrong kind is ignored, and a table
 * that carries no usable style resolves to `undefined` for every cell, which the renderer treats exactly like no styling at
 * all (so a design without cell formatting prints byte for byte what it printed before).
 */

export type CellLook = {
  fill?: ReturnType<typeof hexInk>;
  bold?: boolean;
  italic?: boolean;
  ink?: ReturnType<typeof hexInk>;
  align?: (typeof CELL_ALIGNS)[number];
  valign?: (typeof CELL_VALIGNS)[number];
};

/** The usable part of one style, or null when it holds nothing the renderer would act on. */
export function normalizeCellStyle(style: PdfCellStyle | undefined | null): CellLook | null {
  if (!style || typeof style !== "object") return null;
  const out: CellLook = {};
  const fill = hexInk(style.fill);
  if (fill) out.fill = fill;
  if (typeof style.bold === "boolean") out.bold = style.bold;
  if (typeof style.italic === "boolean") out.italic = style.italic;
  const ink = hexInk(style.color);
  if (ink) out.ink = ink;
  if ((CELL_ALIGNS as readonly string[]).includes(style.align as string)) out.align = style.align;
  if ((CELL_VALIGNS as readonly string[]).includes(style.valign as string)) out.valign = style.valign;
  return Object.keys(out).length ? out : null;
}

/** Looks up one cell's resolved look: its column's style, overlaid by its row's, overlaid by its own (cell > row > column). */
export function cellLookResolver(
  table: Pick<PdfTable, "cellStyles" | "columnStyles" | "rowStyles">,
): ((row: number, column: number) => CellLook | undefined) | null {
  const { cellStyles, columnStyles, rowStyles } = table;
  if (!cellStyles && !columnStyles && !rowStyles) return null;
  const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
    map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  return (row, column) => {
    const merged: CellLook = {
      ...normalizeCellStyle(own(columnStyles, String(column))),
      ...normalizeCellStyle(own(rowStyles, String(row))),
      ...normalizeCellStyle(own(cellStyles, `${row}:${column}`)),
    };
    return Object.keys(merged).length ? merged : undefined;
  };
}
