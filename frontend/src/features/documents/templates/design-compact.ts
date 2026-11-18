import type { TemplateLayoutSchema } from "./types/template-schema";

/**
 * The canvas without the sample rows of its table blocks (they only fill the editor canvas; a printed document uses its
 * own lines). Used for what is stored on a document and in the template library, both of which are size-capped.
 * Returns the same object when there is nothing to remove.
 */
export function withoutSampleRows(
  schema: TemplateLayoutSchema,
): TemplateLayoutSchema {
  let changed = false;
  const rows = schema.rows.map((row) => {
    let rowChanged = false;
    const columns = row.columns.map((column) => {
      if (column.block.type !== "dynamic_table" || !column.block.sampleRows)
        return column;
      const { sampleRows: _sampleRows, ...block } = column.block;
      void _sampleRows;
      rowChanged = true;
      return { ...column, block };
    });
    if (!rowChanged) return row;
    changed = true;
    return { ...row, columns };
  });
  return changed ? { ...schema, rows } : schema;
}

/** Serialized size in bytes, the unit of every size cap on a design. */
export function schemaBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
