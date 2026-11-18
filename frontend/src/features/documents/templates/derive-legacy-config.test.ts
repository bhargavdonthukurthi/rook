/* eslint-disable local/feature-policy -- brand colours used as test data */
import { describe, expect, test } from "vitest";
import { DEFAULT_TEMPLATE_CONFIG, getTemplateConfig } from "../template-customization";
import { deriveLegacyConfig, templateKindOfSchema } from "./derive-legacy-config";
import { designSchema } from "./template-model";
import type { TemplateBlock, TemplateLayoutSchema } from "./types/template-schema";

function editBlocks(
  schema: TemplateLayoutSchema,
  change: (block: TemplateBlock) => TemplateBlock,
): TemplateLayoutSchema {
  return {
    ...schema,
    rows: schema.rows.map((row) => ({
      ...row,
      columns: row.columns.map((c) => ({ ...c, block: change(c.block) })),
    })),
  };
}

describe("deriveLegacyConfig", () => {
  test("is pure: the same canvas gives the same settings and the canvas is not changed", () => {
    const schema = designSchema("tax_invoice");
    const before = structuredClone(schema);
    expect(deriveLegacyConfig(schema, "invoice")).toEqual(deriveLegacyConfig(schema, "invoice"));
    expect(schema).toEqual(before);
  });

  test("brand, headings, table look and totals come from the canvas", () => {
    const config = deriveLegacyConfig(designSchema("boq_quote"), "quote");
    expect(config).toMatchObject({
      accentColor: "#B45309",
      documentTitle: "BILL OF QUANTITIES",
      referencePrefix: "Ref:",
      recipientPrefix: "Client",
      tableHeaderStyle: "charcoal",
      tableGridStyle: "bordered",
      tableDensity: "compact",
      totalsStyle: "boxed",
      showSubtotal: true,
      showTaxBreakdown: true,
      showRetention: true,
      termsTitle: "Commercial terms",
      notesTitle: "Notes and exclusions",
      showSignatoryBlock: true,
      showStampBox: true,
      footerNote: "",
      hideTableHeaders: false,
    });
    expect(config.pageMarginsMm).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
    expect(config.pageOrientation).toBe("portrait");
  });

  test("a clean ruled totals block is the plain list; a block that names no style is boxed", () => {
    expect(deriveLegacyConfig(designSchema("commercial_invoice"), "invoice").totalsStyle).toBe("inline");
    const unstyled = editBlocks(designSchema("quotation"), (b) =>
      b.type === "waterfall_totals" ? { ...b, layoutStyle: undefined } : b,
    );
    expect(deriveLegacyConfig(unstyled, "quote").totalsStyle).toBe("boxed");
  });

  test("a totals line the design does not show is off in the settings", () => {
    const noRetention = deriveLegacyConfig(designSchema("quotation"), "quote");
    expect(noRetention.showRetention).toBe(false);
    const noSubtotal = editBlocks(designSchema("quotation"), (b) =>
      b.type === "waterfall_totals"
        ? { ...b, items: b.items.filter((i) => i.kind !== "subtotal") }
        : b,
    );
    expect(deriveLegacyConfig(noSubtotal, "quote").showSubtotal).toBe(false);
  });

  test("landscape, margins and the watermark text come from the page", () => {
    const schema = designSchema("ipc_payment_application");
    schema.pageConfig.watermark = { enabled: true, text: "DRAFT", opacityPct: 6 };
    const config = deriveLegacyConfig(schema, "invoice");
    expect(config.pageOrientation).toBe("landscape");
    expect(config.watermarkText).toBe("DRAFT");
    schema.pageConfig.watermark = { enabled: false, text: "DRAFT", opacityPct: 6 };
    expect(deriveLegacyConfig(schema, "invoice").watermarkText).toBeUndefined();
  });

  test("hidden rows hide their sections; a section with no block is not hidden", () => {
    const schema = designSchema("tax_invoice");
    const hidden = {
      ...schema,
      rows: schema.rows.map((row) =>
        row.columns.some((c) => c.block.type === "signature_matrix") ? { ...row, visible: false } : row,
      ),
    };
    const config = deriveLegacyConfig(hidden, "invoice");
    expect(config.hiddenBlocks).toContain("signatures");
    expect(config.hiddenBlocks).not.toContain("notes");
    // a canvas with no notes block at all leaves the document's own notes printing
    const bare = { ...schema, rows: schema.rows.filter((r) => !r.columns.some((c) => c.block.id === "rich_text_notes")) };
    expect(deriveLegacyConfig(bare, "invoice").hiddenBlocks).not.toContain("notes");
  });

  test("the section order follows the reading order of the canvas", () => {
    const order = deriveLegacyConfig(designSchema("tax_invoice"), "invoice").blockOrder!;
    expect(order[0]).toBe("header");
    expect(order.indexOf("recipient")).toBeLessThan(order.indexOf("items"));
    expect(order.indexOf("items")).toBeLessThan(order.indexOf("totals"));
    expect(order.indexOf("totals")).toBeLessThan(order.indexOf("signatures"));
    expect(new Set(order).size).toBe(order.length);
  });

  test("the preprinted letterhead page reads as the letterhead header", () => {
    const schema = designSchema("quotation");
    schema.pageConfig.isPreprintedLetterhead = true;
    expect(deriveLegacyConfig(schema, "quote").headerLayout).toBe("letterhead");
  });

  test("a canvas with no title, table or totals falls back to the defaults of its kind", () => {
    const config = deriveLegacyConfig(designSchema("blank_quote"), "quote");
    expect(config.documentTitle).toBe("QUOTATION");
    expect(config.tableHeaderStyle).toBe(DEFAULT_TEMPLATE_CONFIG.tableHeaderStyle);
    expect(deriveLegacyConfig(designSchema("blank_invoice"), "invoice").documentTitle).toBe("TAX INVOICE");
    expect(config.showRetention).toBe(true);
    expect(deriveLegacyConfig(designSchema("blank_letter"), "letter").documentTitle).toBe("OFFICIAL LETTER");
  });

  test("the settings stay readable by the compatibility layer a stored document uses", () => {
    const config = deriveLegacyConfig(designSchema("tax_invoice"), "invoice", { presetId: "tax_invoice" });
    expect(getTemplateConfig({ template_customization: config }, null, "invoice")).toMatchObject({
      presetId: "tax_invoice",
      accentColor: config.accentColor,
      documentTitle: "TAX INVOICE",
    });
  });

  test("the template kind of every canvas kind", () => {
    expect(templateKindOfSchema(designSchema("tax_invoice"))).toBe("invoice");
    expect(templateKindOfSchema(designSchema("delivery_note"))).toBe("invoice");
    expect(templateKindOfSchema(designSchema("purchase_order"))).toBe("quote");
    expect(templateKindOfSchema(designSchema("completion_certificate"))).toBe("letter");
  });
});
