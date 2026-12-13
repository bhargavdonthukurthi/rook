import { test, expect } from "vitest";
import { newDocument } from "./model";
import { defaultTable } from "../../domain/custom-table";
import {
  sourceBrandColor,
  engineBrandColor,
} from "../../test/document-fixtures";
import { documentPdfSpec } from "./pdf";
test("PDF supplier identity uses legal name and canonical registration details without workspace aliases", () => {
  const draft = newDocument(
    { id: 21, currency: "AED", meta_json: {} },
    "invoice",
    "2026-10-22",
  );
  const spec = documentPdfSpec(
    {
      id: 21,
      name: "Legal Trading LLC",
      address: "Office 2, Dubai, United Arab Emirates",
      tax_id: " 100123456789003 ",
      registration_number: " LIC-123 ",
      meta_json: { display_name: "Private workspace alias" },
    },
    draft,
  );
  expect(spec.branding.name).toBe("Legal Trading LLC");
  expect(spec.branding.details).toContain("TRN: 100123456789003");
  expect(spec.branding.details).toContain("CR: LIC-123");
  expect(spec.branding.details).toContain(
    "Office 2, Dubai, United Arab Emirates",
  );
  expect(JSON.stringify(spec.branding)).not.toContain(
    "Private workspace alias",
  );
  expect(
    documentPdfSpec(
      {
        id: 21,
        name: "Legal Trading LLC",
        tax_id: "  ",
        registration_number: null,
      },
      draft,
    ).branding.details,
  ).toEqual([]);
});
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
test("PDF labels line-level tax without implying the document tax rate", () => {
  const d = newDocument(
    { id: 21, currency: "USD", meta_json: {} },
    "invoice",
    "2026-10-10",
  );
  d.taxPercent = 5;
  d.items = [
    { description: "Service", quantity: 1, unitPrice: 100, type: "standard", taxRate: 10 },
  ];
  const spec = documentPdfSpec({ id: 21, name: "Alpha" }, d);
  expect(spec.blocks).toContainEqual(
    expect.objectContaining({ type: "money", label: "Tax", minor: 1000 }),
  );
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
test("PDF spec honors hideTableHeaders option for standard line items and custom tables", () => {
  const d = newDocument(
    { id: 21, currency: "USD", meta_json: {} },
    "invoice",
    "2026-10-10",
  );
  d.hideTableHeaders = true;
  d.items = [{ description: "Consulting", quantity: 1, unitPrice: 100, type: "standard" }];
  const spec = documentPdfSpec({ id: 21, name: "Alpha" }, d);
  const tableBlock = spec.blocks.find((b) => b.type === "table");
  expect(tableBlock).toBeDefined();
  expect(tableBlock?.table.hideHeaders).toBe(true);

  // Custom table inherits document hideTableHeaders even if table default is false
  d.isCustomTable = true;
  d.customTable = defaultTable();
  const inheritedSpec = documentPdfSpec({ id: 21, name: "Alpha" }, d);
  const inheritedBlock = inheritedSpec.blocks.find((b) => b.type === "table");
  expect(inheritedBlock?.table.hideHeaders).toBe(true);

  // Custom table with explicit hideHeaders
  d.hideTableHeaders = false;
  d.customTable = { ...defaultTable(), hideHeaders: true };
  const customSpec = documentPdfSpec({ id: 21, name: "Alpha" }, d);
  const customTableBlock = customSpec.blocks.find((b) => b.type === "table");
  expect(customTableBlock?.table.hideHeaders).toBe(true);
});
test("fixed-layout PDF prints the client's tax number in the recipient block, and nothing when the client has none", () => {
  const d = newDocument(
    { id: 21, currency: "AED", meta_json: {} },
    "invoice",
    "2026-10-10",
  );
  d.clientName = "Acme LLC";
  const texts = (draft: typeof d) =>
    documentPdfSpec({ id: 21, name: "Alpha" }, draft).blocks.flatMap((b) =>
      b.type === "text" ? [b.text] : [],
    );
  expect(texts(d).some((t) => t.startsWith("TRN:"))).toBe(false);
  expect(texts({ ...d, clientTaxId: "   " }).some((t) => t.startsWith("TRN:"))).toBe(false);
  const printed = texts({ ...d, clientTaxId: " 100999888777003 " });
  expect(printed).toContain("TRN: 100999888777003");
  // It sits in the client block: right after the recipient line, before the date/scope blocks that follow it.
  expect(printed.indexOf("TRN: 100999888777003")).toBe(
    printed.findIndex((t) => t.includes("Acme LLC")) + 1,
  );
});
