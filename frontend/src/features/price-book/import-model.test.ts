import { describe, expect, test } from "vitest";
import {
  buildImportRows,
  chunk,
  importTemplateCsv,
  importTemplateWithStockCsv,
  matchColumns,
  mergeReports,
  plainOpeningStockNote,
  withoutOpeningStock,
  type ColumnMapping,
} from "./import-model";
import type { ImportReport } from "../../api/items";

const full = (overrides: Partial<ColumnMapping> = {}): ColumnMapping => ({
  name: 0,
  price: 1,
  sku: null,
  barcode: null,
  unit: null,
  category: null,
  cost: null,
  tax: null,
  track_stock: null,
  opening_stock: null,
  ...overrides,
});

describe("matchColumns", () => {
  test("auto-matches common headings regardless of case and punctuation", () => {
    const mapping = matchColumns([
      "Item Name",
      "SKU",
      "Bar code",
      "UOM",
      "Group",
      "Selling Price",
      "Cost price",
      "Tax %",
      "Track stock?",
      "Notes",
    ]);
    expect(mapping).toEqual({
      name: 0,
      sku: 1,
      barcode: 2,
      unit: 3,
      category: 4,
      price: 5,
      cost: 6,
      tax: 7,
      track_stock: 8,
      opening_stock: null,
    });
  });

  test("matches the opening stock column by its common headings", () => {
    for (const heading of [
      "Opening stock",
      "Opening Qty",
      "Stock on hand",
      "Qty",
      "Stock",
    ])
      expect(matchColumns(["Name", "Price", heading]).opening_stock).toBe(2);
    // A tracking flag is not a quantity.
    const mapping = matchColumns([
      "Name",
      "Price",
      "Track stock",
      "Opening stock",
    ]);
    expect([mapping.track_stock, mapping.opening_stock]).toEqual([2, 3]);
  });

  test("leaves unknown headings unmatched and uses a column once", () => {
    const mapping = matchColumns(["Price", "Rate", "Foo"]);
    expect(mapping.price).toBe(0);
    expect(mapping.name).toBeNull();
    expect(Object.values(mapping).filter((v) => v === 1)).toHaveLength(0);
  });
});

describe("buildImportRows", () => {
  test("converts major-unit prices to minor units without floats (3-decimal currency)", () => {
    const [row] = buildImportRows([["Rice", "12.5"]], full(), "KWD");
    expect(row?.payload).toEqual({ name: "Rice", price_minor: 12500 });
    // 0.1 + 0.2 style values stay exact because the text is parsed, never multiplied.
    const [exact] = buildImportRows([["Nail", "1,234.567"]], full(), "KWD");
    expect(exact?.payload?.price_minor).toBe(1234567);
  });

  test("a zero-decimal currency rejects fractions and a 2-decimal one rejects a third decimal", () => {
    const [yen] = buildImportRows([["A", "10.5"]], full(), "JPY");
    expect(yen?.errors[0]?.message).toContain("whole number");
    const [usd] = buildImportRows([["A", "1.005"]], full(), "USD");
    expect(usd?.payload).toBeNull();
    expect(usd?.errors[0]?.field).toBe("price");
  });

  test("tolerates a leading currency symbol or code", () => {
    const rows = buildImportRows(
      [
        ["A", "$3.50"],
        ["B", "Rs. 12"],
        ["C", "USD 7.25"],
      ],
      full(),
      "USD",
    );
    expect(rows.map((r) => r.payload?.price_minor)).toEqual([350, 1200, 725]);
  });

  test("reports row-level problems with the spreadsheet row number and skips blank rows", () => {
    const rows = buildImportRows(
      [
        ["Good", "1.00"],
        ["", ""],
        ["", "2.00"],
        ["No price", ""],
        ["Bad price", "abc"],
      ],
      full(),
      "USD",
    );
    expect(rows.map((r) => r.rowNumber)).toEqual([2, 4, 5, 6]);
    expect(rows[1]?.errors.map((e) => e.message)).toEqual(["Name is required"]);
    expect(rows[2]?.errors[0]?.message).toBe("Price is required");
    expect(rows[3]?.errors[0]?.message).toContain("Price:");
    expect(rows.filter((r) => r.payload)).toHaveLength(1);
  });

  test("maps the optional columns, only sending what is set", () => {
    const mapping = full({
      sku: 2,
      barcode: 3,
      unit: 4,
      category: 5,
      cost: 6,
      tax: 7,
      track_stock: 8,
    });
    const rows = buildImportRows(
      [
        [
          "Rice",
          "12.50",
          "RICE-5",
          "8901",
          "bag",
          "Groceries",
          "9.80",
          "5%",
          "Yes",
        ],
        ["Bag", "0.10", "", "", "", "", "", "", "no"],
        ["Odd", "1", "", "", "", "", "", "150", "maybe"],
      ],
      mapping,
      "USD",
    );
    expect(rows[0]?.payload).toEqual({
      name: "Rice",
      price_minor: 1250,
      sku: "RICE-5",
      barcode: "8901",
      unit: "bag",
      category: "Groceries",
      cost_price_minor: 980,
      tax_rate: 5,
      track_stock: true,
    });
    // An explicit "no" is sent as false; a blank cell sends nothing.
    expect(rows[1]?.payload).toEqual({
      name: "Bag",
      price_minor: 10,
      track_stock: false,
    });
    expect(rows[2]?.errors.map((e) => e.field)).toEqual(["tax", "track_stock"]);
  });
});

describe("opening stock", () => {
  const withStock = full({ opening_stock: 2 });

  test("is read as an exact decimal quantity: commas, up to three decimals", () => {
    const rows = buildImportRows(
      [
        ["Rice", "1", "40"],
        ["Dal", "1", "7.250"],
        ["Oil", "1", "1,200.5"],
        ["Salt", "1", "0"],
        ["Plain", "1", ""],
      ],
      withStock,
      "USD",
    );
    expect(rows.map((r) => r.openingStockMilli)).toEqual([
      40000,
      7250,
      1200500,
      0,
      null,
    ]);
    // Sent as the exact decimal text, never as a float.
    expect(rows.map((r) => r.payload?.opening_stock)).toEqual([
      "40",
      "7.250",
      "1200.5",
      "0",
      undefined,
    ]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  test("a row that says 'no' to Track stock sends track_stock: false next to its opening stock, so the server can warn", () => {
    const rows = buildImportRows(
      [
        ["Nails", "1", "40", "no"],
        ["Bolts", "1", "5", ""],
        ["Screws", "1", "5", "yes"],
      ],
      full({ opening_stock: 2, track_stock: 3 }),
      "USD",
    );
    expect(rows.map((r) => r.payload?.track_stock)).toEqual([
      false,
      undefined,
      true,
    ]);
    expect(rows[0]?.payload?.opening_stock).toBe("40");
  });

  test("a bad quantity is a row problem in plain words", () => {
    const rows = buildImportRows(
      [
        ["A", "1", "1.2345"],
        ["B", "1", "abc"],
        ["C", "1", "-3"],
        ["D", "1", "1,500"],
      ],
      withStock,
      "USD",
    );
    for (const row of rows) {
      expect(row.payload).toBeNull();
      expect(row.errors).toHaveLength(1);
      expect(row.errors[0]?.field).toBe("opening_stock");
      expect(row.errors[0]?.message).toMatch(/^Opening stock: /);
    }
  });

  test("is ignored when the mapping leaves it out, which is what the dialog does without the inventory module", () => {
    const [row] = buildImportRows(
      [["Rice", "1", "40"]],
      withoutOpeningStock(withStock),
      "USD",
    );
    expect(row?.payload).toEqual({ name: "Rice", price_minor: 100 });
    expect(row?.openingStockMilli).toBeNull();
  });

  test("the server's reasons for ignoring it have plain words; anything else is not shown", () => {
    expect(
      plainOpeningStockNote(
        "Opening stock was ignored: this item already has stock movements",
      ),
    ).toBe("Opening stock ignored: the item already has stock history");
    expect(plainOpeningStockNote("Something unexpected")).toBeNull();
  });

  test("the template with stock keeps the plain template's columns and adds Opening stock, which the importer matches", () => {
    const plain = importTemplateCsv.split("\r\n")[0]!;
    const stock = importTemplateWithStockCsv.split("\r\n")[0]!;
    expect(stock).toBe(`${plain},Opening stock`);
    expect(matchColumns(stock.split(",")).opening_stock).toBe(9);
  });

  test("mergeReports sums the opening stock counts and keeps warnings with global indexes", () => {
    const report = (
      set: number | undefined,
      warnings: ImportReport["warnings"],
    ): ImportReport => ({
      dry_run: true,
      created: 1,
      updated: 0,
      skipped: 0,
      errors: [],
      results: [{ index: 0, action: "create", item_id: null }],
      opening_stock_set: set,
      warnings,
    });
    const merged = mergeReports([
      report(2, []),
      report(1, [
        {
          index: 4,
          field: "opening_stock",
          message: "Opening stock was ignored: the inventory module is off",
        },
      ]),
      report(undefined, undefined),
    ]);
    expect(merged.openingStockSet).toBe(3);
    expect(merged.warnings.map((w) => w.index)).toEqual([504]);
  });
});

describe("batching and report merging", () => {
  test("chunk splits into batches of at most 500", () => {
    const batches = chunk(Array.from({ length: 1201 }, (_, i) => i));
    expect(batches.map((b) => b.length)).toEqual([500, 500, 201]);
  });

  test("mergeReports maps batch-relative indexes to global ones and sums the counts", () => {
    const report = (
      created: number,
      errors: ImportReport["errors"],
      action: "create" | "update",
    ): ImportReport => ({
      dry_run: true,
      created,
      updated: 0,
      skipped: 0,
      errors,
      results: [{ index: 0, action, item_id: null }],
    });
    const merged = mergeReports([
      report(2, [], "create"),
      report(
        1,
        [{ index: 3, field: "sku", message: "Duplicate SKU" }],
        "update",
      ),
    ]);
    expect(merged.created).toBe(3);
    expect(merged.errors).toEqual([
      { index: 503, field: "sku", message: "Duplicate SKU" },
    ]);
    expect(merged.actions.get(0)).toBe("create");
    expect(merged.actions.get(500)).toBe("update");
  });
});
