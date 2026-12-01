import type { CellStyle, CustomTableBlock, DynamicTableBlock } from "./types/template-schema";

/**
 * Reading and writing the cell style maps of a table block (pure). A scope says where a style sits: the whole table, one
 * column, one row, or one cell. Every write returns only the keys of the block that changed, so the inspector can pass it
 * straight to `set`; an emptied style, row map or map is removed (a table nobody formatted keeps none of the keys).
 */

export type CellScope =
  | { kind: "table" }
  | { kind: "column"; columnId: string }
  | { kind: "row"; rowId: string }
  | { kind: "cell"; rowId: string; columnId: string };

type CustomMaps = Pick<
  CustomTableBlock,
  "cellStyles" | "rowStyles" | "columnStyles" | "tableCellStyle"
>;

const nonEmpty = (style: CellStyle | undefined): CellStyle | undefined =>
  style && Object.keys(style).length ? style : undefined;

const emptyToUndefined = <T extends object>(map: T): T | undefined =>
  Object.keys(map).length ? map : undefined;

/** The style written at exactly this scope (not what the cell resolves to). */
export function styleAt(block: CustomTableBlock, scope: CellScope): CellStyle | undefined {
  switch (scope.kind) {
    case "table":
      return block.tableCellStyle;
    case "column":
      return block.columnStyles?.[scope.columnId];
    case "row":
      return block.rowStyles?.[scope.rowId];
    case "cell":
      return block.cellStyles?.[scope.rowId]?.[scope.columnId];
  }
}

/** Sets the style at a scope (an empty or undefined style removes it). */
export function withStyle(
  block: CustomTableBlock,
  scope: CellScope,
  style: CellStyle | undefined,
): Partial<CustomMaps> {
  const next = nonEmpty(style);
  switch (scope.kind) {
    case "table":
      return { tableCellStyle: next };
    case "column": {
      const map = { ...block.columnStyles };
      if (next) map[scope.columnId] = next;
      else delete map[scope.columnId];
      return { columnStyles: emptyToUndefined(map) };
    }
    case "row": {
      const map = { ...block.rowStyles };
      if (next) map[scope.rowId] = next;
      else delete map[scope.rowId];
      return { rowStyles: emptyToUndefined(map) };
    }
    case "cell": {
      const map = { ...block.cellStyles };
      const row = { ...map[scope.rowId] };
      if (next) row[scope.columnId] = next;
      else delete row[scope.columnId];
      if (Object.keys(row).length) map[scope.rowId] = row;
      else delete map[scope.rowId];
      return { cellStyles: emptyToUndefined(map) };
    }
  }
}

/** The keys to write when a column is removed: its column style and its cell styles go (nothing when it had none). */
export function pruneColumn(block: CustomTableBlock, columnId: string): Partial<CustomMaps> {
  const patch: Partial<CustomMaps> = {};
  if (block.columnStyles && columnId in block.columnStyles) {
    const map = { ...block.columnStyles };
    delete map[columnId];
    patch.columnStyles = emptyToUndefined(map);
  }
  if (block.cellStyles && Object.values(block.cellStyles).some((row) => columnId in row)) {
    const map: Record<string, Record<string, CellStyle>> = {};
    for (const [rowId, row] of Object.entries(block.cellStyles)) {
      const rest = { ...row };
      delete rest[columnId];
      if (Object.keys(rest).length) map[rowId] = rest;
    }
    patch.cellStyles = emptyToUndefined(map);
  }
  return patch;
}

/** The keys to write when a row is removed: its row style and its cell styles go (nothing when it had none). */
export function pruneRow(block: CustomTableBlock, rowId: string): Partial<CustomMaps> {
  const patch: Partial<CustomMaps> = {};
  if (block.rowStyles && rowId in block.rowStyles) {
    const map = { ...block.rowStyles };
    delete map[rowId];
    patch.rowStyles = emptyToUndefined(map);
  }
  if (block.cellStyles && rowId in block.cellStyles) {
    const map = { ...block.cellStyles };
    delete map[rowId];
    patch.cellStyles = emptyToUndefined(map);
  }
  return patch;
}

/** The style of one column of a `dynamic_table`. */
export const columnStyleOf = (block: DynamicTableBlock, columnId: string): CellStyle | undefined =>
  block.columnStyles?.[columnId];

/** Sets (or, when empty, removes) the style of one column of a `dynamic_table`. */
export function withColumnStyle(
  block: DynamicTableBlock,
  columnId: string,
  style: CellStyle | undefined,
): Pick<DynamicTableBlock, "columnStyles"> {
  const map = { ...block.columnStyles };
  const next = nonEmpty(style);
  if (next) map[columnId] = next;
  else delete map[columnId];
  return { columnStyles: emptyToUndefined(map) };
}
