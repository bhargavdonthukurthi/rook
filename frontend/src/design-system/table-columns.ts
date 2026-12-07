import type { ColumnDef, ColumnMeta, RowData } from "@tanstack/react-table";

export type TableTokenVariant = "token" | "reference" | "actions";

export const TABLE_COLUMN_CLASSES = {
  tokenHeader: "data-table-col-token whitespace-nowrap",
  tokenCell: "data-table-col-token whitespace-nowrap",
  referenceHeader: "data-table-col-reference min-w-[105px] whitespace-nowrap",
  referenceCell: "data-table-col-reference min-w-[105px] whitespace-nowrap",
  actionsHeader: "data-table-col-actions min-w-[116px] whitespace-nowrap",
  actionsCell:
    "data-table-col-actions min-w-[116px] whitespace-nowrap data-table-actions-cell",
  textHeader: "data-table-col-text-header whitespace-nowrap",
  textCell: "data-table-col-text min-w-[140px] max-w-[220px] break-words leading-snug",
  amountHeader: "data-table-col-amount-header whitespace-nowrap",
  amountCell: "data-table-col-amount tabular-nums",
} as const;

export function tableColumnMeta<
  TData extends RowData = RowData,
  TValue = unknown,
>(
  tier: TableTokenVariant | "text" | "amount",
  existing?: ColumnMeta<TData, TValue>,
): ColumnMeta<TData, TValue> {
  switch (tier) {
    case "reference":
      return {
        ...existing,
        headerClassName:
          existing?.headerClassName ?? TABLE_COLUMN_CLASSES.referenceHeader,
        cellClassName:
          existing?.cellClassName ?? TABLE_COLUMN_CLASSES.referenceCell,
      };
    case "actions":
      return {
        ...existing,
        align: existing?.align ?? "right",
        sticky: existing?.sticky ?? "right",
        headerClassName:
          existing?.headerClassName ?? TABLE_COLUMN_CLASSES.actionsHeader,
        cellClassName:
          existing?.cellClassName ?? TABLE_COLUMN_CLASSES.actionsCell,
      };
    case "token":
      return {
        ...existing,
        headerClassName:
          existing?.headerClassName ?? TABLE_COLUMN_CLASSES.tokenHeader,
        cellClassName:
          existing?.cellClassName ?? TABLE_COLUMN_CLASSES.tokenCell,
      };
    case "text":
      return {
        ...existing,
        headerClassName:
          existing?.headerClassName ?? TABLE_COLUMN_CLASSES.textHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.textCell,
      };
    case "amount":
      return {
        ...existing,
        align: existing?.align ?? "right",
        headerClassName:
          existing?.headerClassName ?? TABLE_COLUMN_CLASSES.amountHeader,
        cellClassName:
          existing?.cellClassName ?? TABLE_COLUMN_CLASSES.amountCell,
      };
  }
}

/** Tier 1: Fixed-format token columns (Reference, Dates, Status badges, Code/ID, sticky Actions). */
export function tableTokenColumn<TData extends RowData>(
  column: ColumnDef<NoInfer<TData>>,
  variant: TableTokenVariant = "token",
): ColumnDef<TData> {
  return {
    ...column,
    meta: tableColumnMeta(variant, column.meta),
  };
}

/** Tier 2: Entity names and multi-word descriptions that wrap across balanced lines with zero truncation. */
export function tableTextColumn<TData extends RowData>(
  column: ColumnDef<NoInfer<TData>>,
): ColumnDef<TData> {
  return {
    ...column,
    meta: tableColumnMeta("text", column.meta),
  };
}

/** Tier 3: Right-aligned tabular monetary & numeric columns (pair cells with `<CurrencyAmount />`). */
export function tableAmountColumn<TData extends RowData>(
  column: ColumnDef<NoInfer<TData>>,
): ColumnDef<TData> {
  return {
    ...column,
    meta: tableColumnMeta("amount", column.meta),
  };
}
