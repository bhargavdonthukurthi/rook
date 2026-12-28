import type { ColumnDef, ColumnMeta, RowData } from "@tanstack/react-table";
import type { ListingColumnKind } from "./operational-table-preferences";

export type TableTokenVariant =
  | "token"
  | "identity"
  | "reference"
  | "date"
  | "status"
  | "currency"
  | "actions"
  | "actions-inline";

/* Classes mark semantics only. Pixel widths are computed by the shared operational layout. */
export const TABLE_COLUMN_CLASSES = {
  tokenHeader: "data-table-col-token whitespace-nowrap",
  tokenCell: "data-table-col-token whitespace-nowrap",
  identityHeader: "data-table-col-text-header whitespace-nowrap",
  identityCell: "data-table-col-text break-words leading-snug",
  referenceHeader: "data-table-col-reference whitespace-nowrap",
  referenceCell: "data-table-col-reference whitespace-nowrap",
  dateHeader: "data-table-col-token whitespace-nowrap",
  dateCell: "data-table-col-token whitespace-nowrap",
  statusHeader: "data-table-col-token whitespace-nowrap",
  statusCell: "data-table-col-token whitespace-nowrap",
  actionsHeader: "data-table-col-actions whitespace-nowrap",
  actionsCell: "data-table-col-actions whitespace-nowrap data-table-actions-cell",
  textHeader: "data-table-col-text-header whitespace-nowrap",
  textCell: "data-table-col-text break-words leading-snug",
  amountHeader: "data-table-col-amount-header whitespace-nowrap",
  amountCell: "data-table-col-amount tabular-nums",
} as const;

const KIND_BY_VARIANT: Record<TableTokenVariant, ListingColumnKind> = {
  token: "default",
  identity: "identity",
  reference: "reference",
  date: "date",
  status: "status",
  currency: "currency",
  actions: "actions",
  "actions-inline": "actions-inline",
};

export function tableColumnMeta<
  TData extends RowData = RowData,
  TValue = unknown,
>(
  tier: TableTokenVariant | "text" | "amount",
  existing?: ColumnMeta<TData, TValue>,
): ColumnMeta<TData, TValue> {
  const kind: ListingColumnKind = tier === "text" ? "text" : tier === "amount" ? "currency" : KIND_BY_VARIANT[tier];
  const base: ColumnMeta<TData, TValue> = { ...existing, listingKind: existing?.listingKind ?? kind };
  switch (tier) {
    case "reference":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.referenceHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.referenceCell,
      };
    case "actions":
    case "actions-inline":
      return {
        ...base,
        align: existing?.align ?? "right",
        sticky: existing?.sticky ?? "right",
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.actionsHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.actionsCell,
      };
    case "identity":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.identityHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.identityCell,
      };
    case "date":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.dateHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.dateCell,
      };
    case "status":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.statusHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.statusCell,
      };
    case "token":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.tokenHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.tokenCell,
      };
    case "text":
      return {
        ...base,
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.textHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.textCell,
      };
    case "amount":
    case "currency":
      return {
        ...base,
        align: existing?.align ?? "right",
        headerClassName: existing?.headerClassName ?? TABLE_COLUMN_CLASSES.amountHeader,
        cellClassName: existing?.cellClassName ?? TABLE_COLUMN_CLASSES.amountCell,
      };
  }
}

/** Tier 1: Fixed-format semantic columns (identity, reference, dates, status, money, actions). */
export function tableTokenColumn<TData extends RowData>(
  column: ColumnDef<NoInfer<TData>>,
  variant?: TableTokenVariant,
): ColumnDef<TData> {
  const id = column.id ?? ("accessorKey" in column ? String(column.accessorKey) : "");
  const semanticFields: Readonly<Record<string, TableTokenVariant>> = {
    reference: "reference", employee_code: "reference", account_code: "reference", sku: "reference",
    run_number: "reference", application_number: "reference", receipt_number: "reference",
    invoice_reference: "reference", document_reference: "reference", code: "reference",
    issue_date: "date", due_date: "date", start_date: "date", end_date: "date",
    joining_date: "date", created_at: "date", updated_at: "date", payment_date: "date",
    pay_date: "date", period_start: "date", period_end: "date", effective_date: "date",
    next_run_date: "date", date: "date", received_at: "date", last_payment_date: "date",
    status: "status", worker_type: "status", role: "status", category: "status", unit: "status",
    currency: "status", type: "status", method: "status", payment_method: "status",
  };
  return {
    ...column,
    meta: tableColumnMeta(variant ?? ((Object.hasOwn(semanticFields, id) ? semanticFields[id] : undefined) ?? "token"), column.meta),
  };
}

/** Tier 2: Entity names and multi-word descriptions that wrap across balanced lines with zero truncation. */
export function tableTextColumn<TData extends RowData>(
  column: ColumnDef<NoInfer<TData>>,
): ColumnDef<TData> {
  return {
    ...column,
    meta: tableColumnMeta(column.enableHiding === false ? "identity" : "text", column.meta),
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
