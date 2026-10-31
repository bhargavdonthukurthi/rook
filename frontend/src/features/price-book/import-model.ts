import {
  IMPORT_BATCH_SIZE,
  type ImportAction,
  type ImportReport,
  type ItemPayload,
} from "../../api/items";
import { parseMoneyText } from "../../design-system";
import { exponentForCurrency } from "../../domain/money";
import { parseQuantityInput } from "../../domain/quantity";
import { normalizeUnit } from "./item-options";

/** Pure logic behind the item import dialog: column matching, row parsing, batching and report merging. */

export const importFieldKeys = [
  "name",
  "sku",
  "barcode",
  "unit",
  "category",
  "price",
  "cost",
  "tax",
  "track_stock",
  "opening_stock",
] as const;
export type ImportFieldKey = (typeof importFieldKeys)[number];
export type ColumnMapping = Record<ImportFieldKey, number | null>;

export const importFields: readonly {
  key: ImportFieldKey;
  label: string;
  required: boolean;
  synonyms: readonly string[];
}[] = [
  {
    key: "name",
    label: "Name",
    required: true,
    synonyms: ["name", "item", "item name", "product", "product name", "title"],
  },
  {
    key: "price",
    label: "Price",
    required: true,
    synonyms: [
      "price",
      "selling price",
      "sale price",
      "sales price",
      "unit price",
      "retail price",
      "rate",
      "mrp",
    ],
  },
  {
    key: "sku",
    label: "SKU",
    required: false,
    synonyms: [
      "sku",
      "item code",
      "product code",
      "code",
      "item no",
      "item number",
      "part number",
      "part no",
    ],
  },
  {
    key: "barcode",
    label: "Barcode",
    required: false,
    synonyms: ["barcode", "bar code", "ean", "upc", "gtin"],
  },
  {
    key: "unit",
    label: "Unit",
    required: false,
    synonyms: ["unit", "uom", "unit of measure", "units"],
  },
  {
    key: "category",
    label: "Category",
    required: false,
    synonyms: ["category", "group", "department", "item group"],
  },
  {
    key: "cost",
    label: "Cost price",
    required: false,
    synonyms: [
      "cost",
      "cost price",
      "purchase price",
      "buying price",
      "unit cost",
    ],
  },
  {
    key: "tax",
    label: "Tax rate (%)",
    required: false,
    synonyms: [
      "tax",
      "tax rate",
      "tax percent",
      "tax percentage",
      "gst",
      "vat",
      "vat rate",
    ],
  },
  {
    key: "track_stock",
    label: "Track stock",
    required: false,
    synonyms: [
      "track stock",
      "stock tracking",
      "track inventory",
      "track",
      "tracked",
      "stocked",
      "inventory",
    ],
  },
  {
    key: "opening_stock",
    label: "Opening stock",
    required: false,
    synonyms: [
      "opening stock",
      "opening quantity",
      "opening qty",
      "stock",
      "stock on hand",
      "on hand",
      "quantity",
      "qty",
      "current stock",
    ],
  },
];

/** The Opening stock column belongs to the inventory module: with it off the column is not offered or read. */
export function withoutOpeningStock(mapping: ColumnMapping): ColumnMapping {
  return { ...mapping, opening_stock: null };
}

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Match each field to the first column whose heading is a known synonym; a column is used once. */
export function matchColumns(headers: readonly string[]): ColumnMapping {
  const mapping = Object.fromEntries(
    importFieldKeys.map((key) => [key, null]),
  ) as ColumnMapping;
  const taken = new Set<number>();
  const normalized = headers.map(normalizeHeader);
  for (const field of importFields) {
    const index = normalized.findIndex(
      (heading, column) =>
        !taken.has(column) && field.synonyms.includes(heading),
    );
    if (index >= 0) {
      mapping[field.key] = index;
      taken.add(index);
    }
  }
  return mapping;
}

export type ImportRow = {
  /** 1-based spreadsheet row number (the heading row is row 1). */
  rowNumber: number;
  name: string;
  payload: ItemPayload | null;
  /** The opening stock in the file, in thousandths of the item's unit; null when the row has none. */
  openingStockMilli: number | null;
  errors: { field: string; message: string }[];
};

const TRUE_VALUES = new Set(["yes", "y", "true", "1", "tracked", "x"]);
const FALSE_VALUES = new Set(["no", "n", "false", "0", ""]);

/** Money text from a spreadsheet to minor units without floats; a leading currency code or symbol is tolerated. */
export function parsePrice(
  raw: string,
  exponent: number,
): { minor: number } | { error: string } {
  const text = raw.trim().replace(/^(?:[A-Za-z]{1,3}\.?|[$€£₹¥])\s*/, "");
  const parsed = parseMoneyText(text, exponent, false);
  if (!parsed.ok || parsed.minor === null)
    return {
      error:
        exponent === 0
          ? "Use a whole number"
          : `Use a number with at most ${exponent} decimal places`,
    };
  return { minor: parsed.minor };
}

/**
 * Turn the data rows (everything under the heading row) into API payloads. Rows with nothing in any mapped column
 * are ignored. Prices are major units in the file and become minor units here.
 */
export function buildImportRows(
  dataRows: readonly (readonly string[])[],
  mapping: ColumnMapping,
  currency: string,
): ImportRow[] {
  const exponent = exponentForCurrency(currency);
  const cell = (row: readonly string[], key: ImportFieldKey) => {
    const column = mapping[key];
    return column === null ? "" : (row[column] ?? "").trim();
  };
  const rows: ImportRow[] = [];
  dataRows.forEach((row, offset) => {
    if (importFieldKeys.every((key) => cell(row, key) === "")) return;
    const errors: ImportRow["errors"] = [];
    const name = cell(row, "name");
    if (!name) errors.push({ field: "name", message: "Name is required" });
    else if (name.length > 200)
      errors.push({
        field: "name",
        message: "Name is longer than 200 characters",
      });
    const payload: ItemPayload = { name, price_minor: 0 };

    const priceText = cell(row, "price");
    if (!priceText)
      errors.push({ field: "price", message: "Price is required" });
    else {
      const price = parsePrice(priceText, exponent);
      if ("error" in price)
        errors.push({ field: "price", message: `Price: ${price.error}` });
      else payload.price_minor = price.minor;
    }
    const costText = cell(row, "cost");
    if (costText) {
      const cost = parsePrice(costText, exponent);
      if ("error" in cost)
        errors.push({ field: "cost", message: `Cost price: ${cost.error}` });
      else payload.cost_price_minor = cost.minor;
    }
    const taxText = cell(row, "tax").replace(/%$/, "").trim();
    if (taxText) {
      if (/^\d{1,3}(?:\.\d{1,4})?$/.test(taxText) && Number(taxText) <= 100)
        payload.tax_rate = Number(taxText);
      else
        errors.push({
          field: "tax",
          message: "Tax rate must be a number from 0 to 100",
        });
    }
    const trackText = cell(row, "track_stock").toLowerCase();
    if (TRUE_VALUES.has(trackText) && trackText !== "")
      payload.track_stock = true;
    // An explicit "no" is sent, so the server can say that an opening stock on the same row is ignored.
    else if (FALSE_VALUES.has(trackText) && trackText !== "")
      payload.track_stock = false;
    else if (!FALSE_VALUES.has(trackText))
      errors.push({
        field: "track_stock",
        message: "Track stock must be yes or no",
      });
    let openingStockMilli: number | null = null;
    const stockText = cell(row, "opening_stock");
    if (stockText) {
      const stock = parseQuantityInput(stockText);
      if (!stock.ok || "ambiguous" in stock)
        errors.push({
          field: "opening_stock",
          message: `Opening stock: ${stock.hint}`,
        });
      else if (stock.milli !== null) {
        openingStockMilli = stock.milli;
        // The exact decimal text (at most 3 decimals); the server reads a decimal string exactly, a float would not be.
        payload.opening_stock = stock.text;
      }
    }
    const sku = cell(row, "sku");
    if (sku) payload.sku = sku;
    const barcode = cell(row, "barcode");
    if (barcode) payload.barcode = barcode;
    const unit = cell(row, "unit");
    // "Kg", "kilogram", "piece" and similar become the stored unit ("kg", "pcs"); unknown text is kept as given.
    if (unit) payload.unit = normalizeUnit(unit);
    const category = cell(row, "category");
    if (category) payload.category = category;
    rows.push({
      rowNumber: offset + 2,
      name,
      payload: errors.length === 0 ? payload : null,
      openingStockMilli,
      errors,
    });
  });
  return rows;
}

export function chunk<T>(
  values: readonly T[],
  size = IMPORT_BATCH_SIZE,
): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < values.length; start += size)
    batches.push(values.slice(start, start + size));
  return batches;
}

export type MergedReport = {
  created: number;
  updated: number;
  skipped: number;
  /** Rows whose opening stock will be recorded (always 0 unless some row carries one). */
  openingStockSet: number;
  /** Indexes are positions in the full list of payloads that were sent, not within a batch. */
  errors: { index: number; field: string; message: string }[];
  /** Opening stock that is ignored for a row (inventory off, item already has stock, ...); not an error. */
  warnings: { index: number; field: string; message: string }[];
  actions: Map<number, ImportAction>;
};

/** The server's reasons for ignoring a row's opening stock, in plain words. Anything else is not shown as it is. */
const OPENING_STOCK_NOTES: Readonly<Record<string, string>> = {
  "Opening stock was ignored: the inventory module is off":
    "Opening stock ignored: stock tracking is off",
  "Opening stock was ignored: this item already exists and was skipped":
    "Opening stock ignored: the item already exists and is skipped",
  "Opening stock was ignored: this row says the item does not track stock":
    "Opening stock ignored: the row says the item does not track stock",
  "Opening stock was ignored: this item already has stock movements":
    "Opening stock ignored: the item already has stock history",
};
export function plainOpeningStockNote(message: string): string | null {
  return OPENING_STOCK_NOTES[message] ?? null;
}

/** Combine per-batch dry-run reports (batches of `size` payloads, in order) into one report with global indexes. */
export function mergeReports(
  reports: readonly ImportReport[],
  size = IMPORT_BATCH_SIZE,
): MergedReport {
  const merged: MergedReport = {
    created: 0,
    updated: 0,
    skipped: 0,
    openingStockSet: 0,
    errors: [],
    warnings: [],
    actions: new Map(),
  };
  reports.forEach((report, batch) => {
    merged.created += report.created;
    merged.updated += report.updated;
    merged.skipped += report.skipped;
    merged.openingStockSet += report.opening_stock_set ?? 0;
    for (const error of report.errors)
      merged.errors.push({ ...error, index: batch * size + error.index });
    for (const warning of report.warnings ?? [])
      merged.warnings.push({ ...warning, index: batch * size + warning.index });
    for (const result of report.results)
      merged.actions.set(batch * size + result.index, result.action);
  });
  return merged;
}

/** The template when the inventory module is on: the same rows with an Opening stock column at the end. */
export const importTemplateWithStockCsv = [
  "Name,SKU,Barcode,Unit,Category,Price,Cost,Tax rate,Track stock,Opening stock",
  "Basmati rice 5 kg,RICE-5,8901234567890,bag,Groceries,12.50,9.80,5,yes,40",
  "Carrier bag,BAG-1,,each,Supplies,0.10,,,no,",
].join("\r\n");

/** A downloadable starting point; headings are the names the importer matches automatically. */
export const importTemplateCsv = [
  "Name,SKU,Barcode,Unit,Category,Price,Cost,Tax rate,Track stock",
  "Basmati rice 5 kg,RICE-5,8901234567890,bag,Groceries,12.50,9.80,5,yes",
  "Carrier bag,BAG-1,,each,Supplies,0.10,,,no",
].join("\r\n");
