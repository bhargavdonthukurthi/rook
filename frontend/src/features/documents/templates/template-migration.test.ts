/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
import { describe, expect, it } from "vitest";
import {
  migrateLegacyTemplateToV2,
  UAE_STARTER_PRESETS_V2,
  getPresetSchemaV2,
} from "./template-migration";
import {
  templateLayoutSchemaValidator,
  type DynamicTableBlock,
} from "./types/template-schema";
import type { DocumentTemplateConfig } from "../template-customization";

describe("Legacy Template Migration Adapter & UAE Starters", () => {
  it("migrates empty legacy config to valid default v2 schema", () => {
    const v2 = migrateLegacyTemplateToV2(undefined, "quote");
    expect(v2.version).toBe(2);
    expect(v2.kind).toBe("quote");
    const parsed = templateLayoutSchemaValidator.safeParse(v2);
    expect(parsed.success).toBe(true);
  });

  it("migrates legacy custom branding colors and titles", () => {
    const legacy: Partial<DocumentTemplateConfig> = {
      accentColor: "#1E3A8A",
      headerLayout: "modern",
      documentTitle: "COMMERCIAL PROPOSAL",
      showArabicName: true,
      showTaxId: true,
      tableDensity: "compact",
      tableGridStyle: "horizontal",
      tableHeaderStyle: "charcoal",
      showRetention: true,
      signatoryName: "Ahmed Al Mansoori",
      signatoryTitle: "Commercial Director",
      showStampBox: true,
      stampBoxLabel: "Official Stamp",
    };

    const v2 = migrateLegacyTemplateToV2(legacy, "quote");
    expect(v2.brandConfig.accentColor).toBe("#1E3A8A");
    expect(v2.brandConfig.showArabicName).toBe(true);
    expect(v2.brandConfig.showTrn).toBe(true);

    // Check title block
    const titleRow = v2.rows.find((r) =>
      r.columns.some((c) => c.block.type === "document_title"),
    );
    expect(titleRow).toBeDefined();
    const titleBlock = titleRow!.columns[0]!.block;
    if (titleBlock.type === "document_title") {
      expect(titleBlock.title).toBe("COMMERCIAL PROPOSAL");
    }

    // Check table styles
    const tableRow = v2.rows.find((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table"),
    );
    expect(tableRow).toBeDefined();
    const tableBlock = tableRow!.columns[0]!.block;
    if (tableBlock.type === "dynamic_table") {
      expect(tableBlock.density).toBe("compact");
      expect(tableBlock.gridStyle).toBe("horizontal");
      expect(tableBlock.headerStyle).toBe("charcoal");
    }

    // Check signature matrix
    const sigRow = v2.rows.find((r) =>
      r.columns.some((c) => c.block.type === "signature_matrix"),
    );
    expect(sigRow).toBeDefined();
    const sigBlock = sigRow!.columns[0]!.block;
    if (sigBlock.type === "signature_matrix") {
      const sigCol = sigBlock.columns.find((c) => c.name === "Ahmed Al Mansoori");
      expect(sigCol).toBeDefined();
      expect(sigCol?.designation).toBe("Commercial Director");
      expect(sigCol?.stamp).toBe(true);
    }

    const parsed = templateLayoutSchemaValidator.safeParse(v2);
    expect(parsed.success).toBe(true);
  });

  it("migrates hidden blocks by marking matching v2 rows as visible: false", () => {
    const legacy: Partial<DocumentTemplateConfig> = {
      hiddenBlocks: ["signatures", "terms"],
    };
    const v2 = migrateLegacyTemplateToV2(legacy, "quote");

    const sigRow = v2.rows.find((r) =>
      r.columns.some((c) => c.block.type === "signature_matrix"),
    );
    expect(sigRow?.visible).toBe(false);
  });

  it("provides all UAE starter presets adhering strictly to TemplateLayoutSchema v2", () => {
    const presetKeys = Object.keys(UAE_STARTER_PRESETS_V2);
    expect(presetKeys).toContain("subcontractor_boq_quote");
    expect(presetKeys).toContain("subcontractor_ipc");
    expect(presetKeys).toContain("uae_tax_invoice");
    expect(presetKeys).toContain("formal_offer_letter");

    for (const [key, preset] of Object.entries(UAE_STARTER_PRESETS_V2)) {
      const parsed = templateLayoutSchemaValidator.safeParse(preset.schema);
      if (!parsed.success) {
        console.error(`Validation failed for preset ${key}:`, parsed.error);
      }
      expect(parsed.success).toBe(true);
    }
  });

  it("verifies 10-column Interim Payment Application preset structure", () => {
    const ipc = getPresetSchemaV2("subcontractor_ipc");
    expect(ipc.kind).toBe("ipc_payment_app");

    const tableRow = ipc.rows.find((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table"),
    );
    expect(tableRow).toBeDefined();
    const tableBlock = tableRow!.columns[0]!.block;
    if (tableBlock.type === "dynamic_table") {
      expect(tableBlock.isProgressValuation).toBe(true);
      expect(tableBlock.columns.length).toBeGreaterThanOrEqual(10);
      const keys = tableBlock.columns.map((c) => c.key);
      expect(keys).toContain("contract_qty");
      expect(keys).toContain("previous_qty");
      expect(keys).toContain("current_qty");
      expect(keys).toContain("cumulative_qty");
      expect(keys).toContain("work_done_pct");
    }
  });

  it("verifies table-free Offer Letter preset structure", () => {
    const offer = getPresetSchemaV2("formal_offer_letter");
    expect(offer.kind).toBe("offer_letter");

    // Must NOT contain a dynamic_table block
    const hasTable = offer.rows.some((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table"),
    );
    expect(hasTable).toBe(false);

    // Must contain rich_text_section and signature_matrix
    const hasRichText = offer.rows.some((r) =>
      r.columns.some((c) => c.block.type === "rich_text_section"),
    );
    const hasSig = offer.rows.some((r) =>
      r.columns.some((c) => c.block.type === "signature_matrix"),
    );
    expect(hasRichText).toBe(true);
    expect(hasSig).toBe(true);
  });

  it("uae_tax_invoice preset contains the full 6-column progress valuation table, terms, and bank details matching INV-2026-0006", () => {
    const schema = getPresetSchemaV2("uae_tax_invoice");
    expect(schema.kind).toBe("tax_invoice");

    const table = schema.rows
      .flatMap((r) => r.columns.map((c) => c.block))
      .find((b) => b.type === "dynamic_table") as DynamicTableBlock;

    expect(table).toBeDefined();
    expect(table.columns.map((c) => c.header)).toEqual([
      "S.N",
      "DESCRIPTION",
      "CONTRACT VALUE",
      "CERTIFIED AMOUNT",
      "PREVIOUS",
      "CERTIFIED CURRENT AMOUNT",
    ]);
    const widthSum = table.columns.reduce((sum, c) => sum + c.widthPct, 0);
    expect(widthSum).toBe(100);

    const terms = schema.rows
      .flatMap((r) => r.columns.map((c) => c.block))
      .find((b) => b.type === "payment_terms");
    expect(terms).toBeDefined();

    const bank = schema.rows
      .flatMap((r) => r.columns.map((c) => c.block))
      .find((b) => b.type === "bank_details");
    expect(bank).toBeDefined();
  });
});
