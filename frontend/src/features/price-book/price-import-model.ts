import {
  PRICE_BATCH_SIZE,
  type PriceUpdateAction,
  type PriceUpdateReport,
  type PriceUpdateRow,
} from "../../api/price-lists";
import { exponentForCurrency } from "../../domain/money";
import { matchColumns, parsePrice } from "./import-model";

/**
 * Pure logic behind "Import prices": which columns hold the SKU and the price, the rows to send, and the merged result of
 * the per-batch dry runs. Column headings are matched with the same synonyms the item import uses.
 */

export type PriceColumns = { sku: number | null; price: number | null };

/** Reuse the item importer's heading synonyms ("SKU", "item code", ... and "price", "selling price", ...). */
export function matchPriceColumns(headers: readonly string[]): PriceColumns {
  const mapping = matchColumns(headers);
  return { sku: mapping.sku, price: mapping.price };
}

export type PriceImportRow = {
  /** 1-based spreadsheet row number (the heading row is row 1). */
  rowNumber: number;
  sku: string;
  /** Minor units; null when the row has no usable price. */
  price: number | null;
  /** What goes to the server; null when the row cannot be sent (see `errors`, or `leftOut`). */
  payload: PriceUpdateRow | null;
  /** True for a row with no price: it is left out rather than removing the list's price. */
  leftOut: boolean;
  errors: string[];
};

/**
 * Turn the data rows into rows for the bulk price update. Rows with nothing in the mapped columns are ignored. A row
 * with a SKU but an empty price is left out (an empty cell never silently removes a price). Prices are major units in
 * the file and become minor units here.
 */
export function buildPriceRows(
  dataRows: readonly (readonly string[])[],
  columns: PriceColumns,
  currency: string,
): PriceImportRow[] {
  const exponent = exponentForCurrency(currency);
  const cell = (row: readonly string[], column: number | null) =>
    column === null ? "" : (row[column] ?? "").trim();
  const rows: PriceImportRow[] = [];
  dataRows.forEach((row, offset) => {
    const sku = cell(row, columns.sku);
    const priceText = cell(row, columns.price);
    if (!sku && !priceText) return;
    const errors: string[] = [];
    let price: number | null = null;
    if (!sku) errors.push("SKU is required");
    else if (sku.length > 100) errors.push("SKU is longer than 100 characters");
    if (priceText) {
      const parsed = parsePrice(priceText, exponent);
      if ("error" in parsed) errors.push(`Price: ${parsed.error}`);
      else price = parsed.minor;
    }
    const leftOut = !priceText && errors.length === 0;
    rows.push({
      rowNumber: offset + 2,
      sku,
      price,
      payload:
        errors.length === 0 && price !== null
          ? { sku, price_minor: price }
          : null,
      leftOut,
      errors,
    });
  });
  return rows;
}

export type MergedPriceReport = {
  created: number;
  updated: number;
  removed: number;
  unchanged: number;
  /** Indexes are positions in the full list of rows that were sent, not within a batch. */
  errors: { index: number; field: string; message: string }[];
  actions: Map<number, PriceUpdateAction>;
};

/** Combine per-batch dry-run reports (batches of `size` rows, in order) into one with global indexes. */
export function mergePriceReports(
  reports: readonly PriceUpdateReport[],
  size = PRICE_BATCH_SIZE,
): MergedPriceReport {
  const merged: MergedPriceReport = {
    created: 0,
    updated: 0,
    removed: 0,
    unchanged: 0,
    errors: [],
    actions: new Map(),
  };
  reports.forEach((report, batch) => {
    merged.created += report.created;
    merged.updated += report.updated;
    merged.removed += report.removed;
    merged.unchanged += report.unchanged;
    for (const error of report.errors)
      merged.errors.push({ ...error, index: batch * size + error.index });
    for (const result of report.results)
      merged.actions.set(batch * size + result.index, result.action);
  });
  return merged;
}

/** A downloadable starting point; the headings are names the importer matches automatically. */
export const priceTemplateCsv = [
  "SKU,Price",
  "RICE-5,11.25",
  "BAG-1,0.08",
].join("\r\n");
