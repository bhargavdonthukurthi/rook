import { expect, test } from "vitest";
import { documentPdfSpec } from "./pdf";
import { newDocument } from "./model";
import { customTable } from "../../domain/custom-table";

function draft() {
  const d = newDocument(
    { id: 21, currency: "AED", meta_json: {} },
    "quote",
    "2026-10-27",
  );
  d.metaJson.quote_pricing_mode = "rates_only";
  d.taxPercent = 5;
  d.items = [
    {
      description: "Cable",
      quantity: 1000,
      unitPrice: 23.76,
      type: "standard",
    },
  ];
  return d;
}
test("rates-only PDF shows rates and pricing context without amounts or monetary totals", () => {
  const d = draft();
  const spec = documentPdfSpec({ id: 21, name: "Company" }, d, {
    total_minor: 2494800,
  });
  expect(spec.blocks.filter((b) => b.type === "money")).toEqual([]);
  const table = spec.blocks.find((b) => b.type === "table");
  expect(table?.type === "table" && table.table.headers).toEqual([
    "#",
    "Description",
    "Quantity",
    "Rate",
  ]);
  expect(table?.type === "table" && table.table.rows[0]).toEqual([
    "1",
    "Cable",
    "1000",
    "23.76",
  ]);
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "text", text: "Rates only" }),
  );
  expect(JSON.stringify(spec.blocks)).toContain(
    "Final value depends on measured quantities",
  );
  expect(JSON.stringify(spec.blocks)).toContain("AED");
  expect(JSON.stringify(spec.blocks)).toContain("Rates exclude tax (5%)");
});
test("every custom table suppresses subtotal and amount column without changing persisted data", () => {
  const d = draft();
  d.isCustomTable = true;
  d.customTable = customTable({
    headers: ["Description", "Rate", "Amount"],
    rows: [["Cable", "23.76", "23760"]],
    amountColumnIndex: 2,
  });
  d.additionalTables = [structuredClone(d.customTable)];
  const before = structuredClone(d);
  const tables = documentPdfSpec({ id: 21, name: "Company" }, d).blocks.filter(
    (b) => b.type === "table",
  );
  expect(tables).toHaveLength(2);
  for (const block of tables)
    expect(block.table).toMatchObject({
      headers: ["Description", "Rate"],
      showTotal: false,
      showSubtotal: false,
    });
  expect(d).toEqual(before);
});
test("ordinary zero quotes and invoices retain financial presentation", () => {
  const d = draft();
  delete d.metaJson.quote_pricing_mode;
  expect(documentPdfSpec({ id: 21, name: "Company" }, d).blocks).toContainEqual(
    expect.objectContaining({ type: "money", label: "Total" }),
  );
  d.kind = "invoice";
  d.metaJson.quote_pricing_mode = "rates_only";
  expect(documentPdfSpec({ id: 21, name: "Company" }, d).blocks).toContainEqual(
    expect.objectContaining({ type: "money", label: "Balance due" }),
  );
});

test("rates-only pricing note remains visible even when optional template blocks are hidden", () => {
  const d = draft();
  d.taxPercent = 0;
  d.metaJson.template_customization = {
    hiddenBlocks: ["meta", "scope", "totals"],
  };
  const spec = documentPdfSpec({ id: 21, name: "Company" }, d);
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "text", text: "Rates only" }),
  );
  expect(JSON.stringify(spec.blocks)).toContain("No tax applied to rates.");
  expect(spec.blocks.filter((b) => b.type === "money")).toEqual([]);
});

test("a legacy amount-only custom table is omitted rather than producing an unprintable zero-column table", () => {
  const d = draft();
  d.isCustomTable = true;
  d.customTable = customTable({
    headers: ["Amount"],
    rows: [["20"]],
    amountColumnIndex: 0,
  });
  expect(
    documentPdfSpec({ id: 21, name: "Company" }, d).blocks.filter(
      (b) => b.type === "table",
    ),
  ).toEqual([]);
});
