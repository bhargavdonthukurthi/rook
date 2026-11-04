import { expect, test } from "vitest";
import { customTable } from "./custom-table";
import { isRatesOnly, ratesOnlyTable } from "./quote-pricing";

test("rates-only is explicit quote metadata, never inferred from zero or invoice metadata", () => {
  expect(isRatesOnly("quote", { quote_pricing_mode: "rates_only" })).toBe(true);
  expect(isRatesOnly("invoice", { quote_pricing_mode: "rates_only" })).toBe(
    false,
  );
  expect(isRatesOnly("quote", {})).toBe(false);
});
test("display projection removes only mapped amount and shifts roles and widths without mutating source", () => {
  const source = customTable({
    headers: ["Description", "Amount", "Qty", "Rate"],
    rows: [["Cable", "20", "2", "10"]],
    amountColumnIndex: 1,
    quantityColumnIndex: 2,
    rateColumnIndex: 3,
    columnWidths: [200, 80, 70, 90],
  });
  const before = structuredClone(source);
  const table = ratesOnlyTable(source);
  expect(table.headers).toEqual(["Description", "Qty", "Rate"]);
  expect(table.rows).toEqual([["Cable", "2", "10"]]);
  expect(table).toMatchObject({
    amountColumnIndex: null,
    quantityColumnIndex: 1,
    rateColumnIndex: 2,
    columnWidths: [200, 70, 90],
    showTotal: false,
    showSubtotal: false,
  });
  expect(source).toEqual(before);
});
test("heading and horizontal merge anchors survive removal of the first column", () => {
  const table = ratesOnlyTable(
    customTable({
      headers: ["Amount", "Description", "Rate"],
      rows: [
        ["Section A", "<<", "<<"],
        ["20", "Cable", "10"],
      ],
      amountColumnIndex: 0,
      rateColumnIndex: 2,
    }),
  );
  expect(table.rows).toEqual([
    ["Section A", "<<"],
    ["Cable", "10"],
  ]);
});
test.each([null, -1, 99])(
  "missing or invalid amount mapping %s never guesses by label",
  (amountColumnIndex) => {
    const source = customTable({
      headers: ["Amount", "Rate"],
      rows: [["20", "10"]],
      amountColumnIndex,
    });
    expect(ratesOnlyTable(source)).toMatchObject({
      headers: source.headers,
      rows: source.rows,
      showTotal: false,
      showSubtotal: false,
    });
  },
);

test("removing an interior merged column preserves other horizontal and vertical merge sentinels", () => {
  const source = customTable({
    headers: ["Description", "Amount", "Qty", "Rate"],
    rows: [
      ["Section", "<<", "<<", "<<"],
      ["Cable", "50", "2", "25"],
      ["^^", "75", "3", "25"],
    ],
    amountColumnIndex: 1,
    quantityColumnIndex: 2,
    rateColumnIndex: 3,
  });
  expect(ratesOnlyTable(source).rows).toEqual([
    ["Section", "<<", "<<"],
    ["Cable", "2", "25"],
    ["^^", "3", "25"],
  ]);
});
