import {
  customTable,
  hasAutoAmount,
  type CustomTable,
} from "../domain/custom-table";
import { ImportError, rectangular } from "./limits";
const header = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function detectColumns(headers: string[]): {
  amountIndex: number | null;
  quantityIndex: number | null;
  rateIndex: number | null;
} {
  let amountIndex: number | null = null,
    quantityIndex: number | null = null,
    rateIndex: number | null = null;
  headers.forEach((value, i) => {
    const h = header(value);
    if (
      [
        "amount",
        "total",
        "total amount",
        "net amount",
        "net total",
        "line total",
      ].includes(h)
    )
      amountIndex ??= i;
    else if (
      [
        "rate",
        "unit rate",
        "price",
        "unit price",
        "cost",
        "unit cost",
      ].includes(h)
    )
      rateIndex ??= i;
    else if (["qty", "quantity", "count", "nos", "units", "pcs"].includes(h))
      quantityIndex ??= i;
  });
  return { amountIndex, quantityIndex, rateIndex };
}
export function hasMergedFirstRow(rows: string[][]): boolean {
  return (
    !!rows.length &&
    (rows[0]!.includes("<<") || (rows[1]?.includes("^^") ?? false))
  );
}
export function buildCustomTable({
  rawRows,
  firstRowIsHeader,
  label,
  existingTable,
  appendOnly = false,
}: {
  rawRows: string[][];
  firstRowIsHeader: boolean;
  label?: string;
  existingTable?: CustomTable;
  appendOnly?: boolean;
}): CustomTable {
  if (!rawRows.length) throw new ImportError("The selected sheet is empty.");
  if (firstRowIsHeader && hasMergedFirstRow(rawRows))
    throw new ImportError(
      "The first row contains merged cells. Turn off the column headers option to preserve them as table content.",
    );
  const rows = rectangular(rawRows),
    width = rows[0]!.length;
  if (!width) throw new ImportError("The selected sheet has no columns.");
  const headers = Array.from({ length: width }, (_, c) =>
      firstRowIsHeader
        ? rows[0]![c]!.trim() || `Column ${c + 1}`
        : `Column ${c + 1}`,
    ),
    data = rows.slice(firstRowIsHeader ? 1 : 0);
  if (!data.length) throw new ImportError("There are no data rows to import.");
  const append = appendOnly && !!existingTable;
  if (append) {
    if (
      width !== existingTable.headers.length ||
      (firstRowIsHeader &&
        headers.some((h, i) => header(h) !== header(existingTable.headers[i]!)))
    )
      throw new ImportError(
        "To append, the columns must match the existing table in count and order. Reorder the spreadsheet columns or use Replace.",
      );
    if (hasAutoAmount(existingTable))
      throw new ImportError(
        "Turn off automatic amount calculation in the table settings before appending, so imported amounts remain unchanged.",
      );
  }
  const combined = [
    ...(append ? existingTable.rows.map((row) => [...row]) : []),
    ...data,
  ];
  rectangular(combined);
  return customTable({
    headers: append ? [...existingTable.headers] : headers,
    rows: combined,
    amountColumnIndex: append
      ? existingTable.amountColumnIndex
      : detectColumns(headers).amountIndex,
    quantityColumnIndex: null,
    rateColumnIndex: null,
    label: label === undefined ? existingTable?.label : label.trim() || null,
    columnWidths:
      append && existingTable.columnWidths
        ? [...existingTable.columnWidths]
        : null,
    rowHeights:
      append && existingTable.rowHeights?.length === existingTable.rows.length
        ? [...existingTable.rowHeights, ...data.map(() => 36)]
        : null,
    showSubtotal: existingTable?.showSubtotal ?? true,
    showTotal: existingTable?.showTotal ?? true,
    boxedTotal: existingTable?.boxedTotal ?? false,
    fontSize: existingTable?.fontSize,
    cellPadding: existingTable?.cellPadding,
    orientation: existingTable?.orientation,
    centerMergedCells: existingTable?.centerMergedCells ?? true,
  });
}
