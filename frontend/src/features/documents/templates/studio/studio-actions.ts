import { addColumn, insertRow, newBlock, setPageBreak } from "../layout-ops";
import type {
  GridColumn,
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";

/** What the user has selected on the canvas: a row, and optionally one block of it. */
export interface StudioSelection {
  rowId: string | null;
  blockId: string | null;
}

export const NO_SELECTION: StudioSelection = { rowId: null, blockId: null };

export function findRow(
  schema: TemplateLayoutSchema | undefined,
  rowId: string | null | undefined,
): LayoutGridRow | undefined {
  if (!schema || !rowId) return undefined;
  return schema.rows.find((row) => row.id === rowId);
}

export function rowOfBlock(
  schema: TemplateLayoutSchema | undefined,
  blockId: string | null | undefined,
): LayoutGridRow | undefined {
  if (!schema || !blockId) return undefined;
  return schema.rows.find((row) =>
    row.columns.some((column) => column.block.id === blockId),
  );
}

export function columnOfBlock(
  row: LayoutGridRow | undefined,
  blockId: string | null | undefined,
): GridColumn | undefined {
  if (!row || !blockId) return undefined;
  return row.columns.find((column) => column.block.id === blockId);
}

/** Drops ids that no longer exist (a deleted or undone row/block), so nothing stale stays selected. */
export function liveSelection(
  schema: TemplateLayoutSchema | undefined,
  selection: StudioSelection,
): StudioSelection {
  const block = rowOfBlock(schema, selection.blockId);
  if (block) return { rowId: block.id, blockId: selection.blockId };
  const row = findRow(schema, selection.rowId);
  return row ? { rowId: row.id, blockId: null } : NO_SELECTION;
}

export interface Insertion {
  schema: TemplateLayoutSchema;
  rowId: string;
  blockId: string;
}

/** A new single-block row of `type` at row position `index`. */
export function addBlockAt(
  schema: TemplateLayoutSchema,
  index: number,
  type: TemplateBlock["type"],
): Insertion {
  const block = newBlock(type);
  const at = Math.min(Math.max(index, 0), schema.rows.length);
  const next = insertRow(schema, at, block);
  return { schema: next, rowId: next.rows[at]!.id, blockId: block.id };
}

/** A new row with two side-by-side text sections (the starting point of every multi-column design). */
export function addTwoColumnRowAt(
  schema: TemplateLayoutSchema,
  index: number,
): Insertion {
  const first = addBlockAt(schema, index, "rich_text_section");
  const next = addColumn(
    first.schema,
    first.rowId,
    newBlock("rich_text_section"),
  );
  return { schema: next, rowId: first.rowId, blockId: first.blockId };
}

/** A new page: a text row at the end that starts on a new page. */
export function addPageAt(schema: TemplateLayoutSchema): Insertion {
  const added = addBlockAt(schema, schema.rows.length, "rich_text_section");
  return { ...added, schema: setPageBreak(added.schema, added.rowId, true) };
}

/**
 * Where a block picked in the palette goes: at the open "+" handle if there is one, otherwise right after the selected
 * row, otherwise at the end.
 */
export function insertionIndex(
  schema: TemplateLayoutSchema,
  selection: StudioSelection,
  insertAt: number | null,
): number {
  if (insertAt !== null)
    return Math.min(Math.max(insertAt, 0), schema.rows.length);
  const at = schema.rows.findIndex((row) => row.id === selection.rowId);
  return at >= 0 ? at + 1 : schema.rows.length;
}

/** Page number (from 1) a row prints on, counting only the page breaks of visible rows before it. */
export function pageOfRow(
  schema: TemplateLayoutSchema,
  rowId: string | null,
): number {
  let page = 1;
  for (const row of schema.rows) {
    if (row.visible !== false && row.pageBreakBefore) page += 1;
    if (row.id === rowId) return page;
    if (row.visible !== false) page += pageBreakBlocksIn(row);
  }
  return 1;
}

/** Page break blocks of a row that always break (a conditional one may not, so it is not counted). */
function pageBreakBlocksIn(row: LayoutGridRow): number {
  return row.columns.filter(
    (column) =>
      column.block.type === "page_break" && !column.block.minRemainingMm,
  ).length;
}

export function pageCountOf(schema: TemplateLayoutSchema): number {
  return (
    1 +
    schema.rows.filter((row) => row.visible !== false && row.pageBreakBefore)
      .length +
    schema.rows.reduce(
      (sum, row) => sum + (row.visible !== false ? pageBreakBlocksIn(row) : 0),
      0,
    )
  );
}

/** Where a palette block dropped on a row goes: before it when released over its upper half, after it otherwise. */
export function dropIndex(
  overIndex: number,
  pointerY: number | null,
  over: { top: number; height: number } | null,
): number {
  if (pointerY === null || !over) return overIndex;
  return pointerY > over.top + over.height / 2 ? overIndex + 1 : overIndex;
}

/** What is being dragged: a block from the palette, or the row at `index`. */
export type DropSource = { kind: "palette" } | { kind: "row"; index: number };
/** What it is over: the strip below the last row, or the row at `index` with its on-screen box. */
export type DropOver =
  | { kind: "end" }
  | { kind: "row"; index: number; top: number; height: number };

/**
 * The row position (0 = above the first row, `rowCount` = below the last) where a drag would land if it were released
 * now, or `null` when releasing it would change nothing. One definition for the insertion line, the live announcement
 * and the drop itself, so what is drawn, said and done always agree.
 */
export function dropLineIndex(
  rowCount: number,
  source: DropSource,
  over: DropOver | null,
  pointerY: number | null,
): number | null {
  if (!over) return null;
  if (source.kind === "palette") {
    if (over.kind === "end") return rowCount;
    return dropIndex(over.index, pointerY, over);
  }
  if (over.kind === "end" || over.index === source.index) return null;
  return over.index > source.index ? over.index + 1 : over.index;
}
