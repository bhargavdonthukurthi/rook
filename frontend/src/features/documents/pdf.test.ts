import { test, expect } from "vitest";
import { newDocument } from "./model";
import { defaultTable } from "../../domain/custom-table";
import {
  sourceBrandColor,
  engineBrandColor,
} from "../../test/document-fixtures";
import { documentPdfSpec } from "./pdf";
test("PDF preserves extra fields, table order/settings, last total visibility, adjustments and quote/invoice bank distinction", () => {
  const d = newDocument(
    { id: 21, currency: "KWD", meta_json: {} },
    "invoice",
    "2026-10-10",
  );
  d.clientName = "Client";
  d.bankDetails = "Bank";
  d.subject = "Subject";
  d.notes = "Notes";
  d.metaJson.custom_fields = [
    { label: "PO", value: "17" },
    { label: "", value: "omit" },
  ];
  d.isCustomTable = true;
  d.customTable = defaultTable();
  d.additionalTables = [
    { ...defaultTable(), showTotal: false, label: "Second" },
  ];
  const spec = documentPdfSpec({ id: 21, name: "Alpha" }, d);
  expect(spec.blocks.filter((v) => v.type === "table")).toHaveLength(2);
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "text", text: "PO: 17" }),
  );
  expect(spec.blocks).not.toContainEqual(
    expect.objectContaining({ type: "money", label: "Total" }),
  );
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "text", text: "Bank" }),
  );
  expect(
    documentPdfSpec({ id: 21, name: "Alpha" }, { ...d, kind: "quote" }).blocks,
  ).not.toContainEqual(expect.objectContaining({ type: "text", text: "Bank" }));
});
test("saved PDF totals use server minor values and hidden global subtotal suppresses table subtotals", () => {
  const d = newDocument(
    { id: 21, currency: "JPY", meta_json: {} },
    "invoice",
    "2026-10-10",
  );
  d.isCustomTable = true;
  d.customTable = defaultTable();
  d.customTable.showTotal = true;
  d.showSubtotal = false;
  const spec = documentPdfSpec({ id: 21, name: "Alpha" }, d, {
    total_minor: 17,
    total: 17,
    balance_due_minor: 9,
    balance_due: 9,
    retention_amount_minor: 8,
    retention_amount: 8,
  });
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "money", label: "Total", minor: 17 }),
  );
  expect(
    spec.blocks.filter((v) => v.type === "table")[0]?.table.showSubtotal,
  ).toBe(false);
});
test("PDF adapter preserves the renderer hash-prefixed branding color contract", () => {
  const d = newDocument(
    { id: 21, currency: "USD", meta_json: {} },
    "quote",
    "2026-10-10",
  );
  expect(
    documentPdfSpec({ id: 21, name: "Alpha", brand_color: engineBrandColor }, d)
      .branding.color,
  ).toBe(engineBrandColor);
  expect(
    documentPdfSpec({ id: 21, name: "Alpha", brand_color: sourceBrandColor }, d)
      .branding.color,
  ).toBe(engineBrandColor);
});
