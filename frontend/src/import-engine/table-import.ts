import {
  customTable,
  hasAutoAmount,
  subtotalMinor,
  type CustomTable,
} from "../domain/custom-table";
import { exponentForCurrency } from "../domain/money";
import { ImportError, rectangular } from "./limits";
import type { SpreadsheetSheets } from "./parser";

const STRICT_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

const isStrictNumericCell = (raw: string) => {
  const cleaned = raw.replace(/[\s,]+/g, "");
  return cleaned !== "" && STRICT_NUMBER.test(cleaned);
};

const isBannerRow = (row: string[]) =>
  row.length > 1 && row.slice(1).every((cell) => cell.trim() === "<<");

const header = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function detectColumns(
  headers: string[],
  rows?: string[][],
): {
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

  if (rows && quantityIndex !== null && rateIndex !== null && amountIndex !== null) {
    for (const row of rows) {
      if (isBannerRow(row)) continue;
      const qtyCell = row[quantityIndex]?.trim() ?? "";
      const rateCell = row[rateIndex]?.trim() ?? "";
      const invalidQty =
        qtyCell !== "" &&
        qtyCell !== "^^" &&
        qtyCell !== "<<" &&
        !isStrictNumericCell(qtyCell);
      const mergedOrInvalidRate =
        rateCell === "^^" ||
        (rateCell !== "" && rateCell !== "<<" && !isStrictNumericCell(rateCell));
      if (invalidQty || mergedOrInvalidRate) {
        return { amountIndex, quantityIndex: null, rateIndex: null };
      }
    }
  }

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
      : detectColumns(headers, data).amountIndex,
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

export interface SheetSectionCheck {
  index: number;
  label: string;
  rowCount: number;
  amountColumnIndex: number | null;
  subtotalMinor: number;
}

export function buildCustomTablesFromWorkbook(
  sheets: SpreadsheetSheets,
  options: {
    firstRowIsHeader?: boolean;
    currency?: string;
  } = {},
): { tables: CustomTable[]; reconciliation: SheetSectionCheck[] } {
  const { firstRowIsHeader = true, currency = "AED" } = options;
  const entries = Object.entries(sheets).filter(([, rows]) => rows.length > 0);
  if (!entries.length) {
    throw new ImportError("The selected workbook has no non-empty sheets.");
  }
  const exponent = exponentForCurrency(currency);
  const tables: CustomTable[] = [];
  const reconciliation: SheetSectionCheck[] = [];

  entries.forEach(([sheetName, rawRows], index) => {
    const built = buildCustomTable({
      rawRows,
      firstRowIsHeader,
      label: sheetName,
    });
    const table: CustomTable = {
      ...built,
      showSubtotal: true,
      showTotal: index === entries.length - 1,
    };
    tables.push(table);
    reconciliation.push({
      index,
      label: table.label ?? sheetName,
      rowCount: table.rows.length,
      amountColumnIndex: table.amountColumnIndex,
      subtotalMinor: subtotalMinor(table, exponent),
    });
  });

  return { tables, reconciliation };
}
