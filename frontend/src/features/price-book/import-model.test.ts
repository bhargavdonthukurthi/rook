import { describe, expect, test } from "vitest";
import {
  buildImportRows,
  chunk,
  matchColumns,
  mergeReports,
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
    });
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
    expect(rows[1]?.payload).toEqual({ name: "Bag", price_minor: 10 });
    expect(rows[2]?.errors.map((e) => e.field)).toEqual(["tax", "track_stock"]);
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
