/* eslint-disable local/feature-policy -- the tests compare user-chosen document colours (user data, not theme colours) */
// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import {
  DEFAULT_TEMPLATE_CONFIG,
  TEMPLATE_PRESETS,
  presetConfig,
  type DocumentTemplateConfig,
} from "../template-customization";
import { deriveLegacyConfig } from "./derive-legacy-config";
import { LAYOUT_SNAPSHOT_KEY, minimalLayout } from "./document-design";
import { mapHeaderLayout, migrateLegacyTemplateToV2 } from "./template-migration";
import {
  LIBRARY_KEY,
  emptyLibrary,
  readLibrary,
  writeLibrary,
  type TemplateKind,
} from "./template-model";
import {
  templateLayoutSchemaValidator,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

const blocksOf = (schema: TemplateLayoutSchema): TemplateBlock[] =>
  schema.rows.flatMap((row) => row.columns.map((column) => column.block));
const kindsOf = (schema: TemplateLayoutSchema) =>
  schema.rows.map((row) => `${row.visible ? "" : "-"}${row.columns.map((c) => c.block.type).join("+")}`);

describe("a flat template design read as a canvas", () => {
  it("is always a valid canvas of the right kind", () => {
    for (const kind of ["quote", "invoice", "letter"] as const) {
      const schema = migrateLegacyTemplateToV2(DEFAULT_TEMPLATE_CONFIG, kind);
      expect(templateLayoutSchemaValidator.safeParse(schema).success).toBe(true);
      expect(schema.kind).toBe(
        kind === "quote" ? "quote" : kind === "invoice" ? "tax_invoice" : "noc_letter",
      );
    }
  });

  it("carries brand, header, title, table, totals, headings and signatory", () => {
    const config: DocumentTemplateConfig = {
      ...DEFAULT_TEMPLATE_CONFIG,
      accentColor: "#aa0000",
      headerLayout: "modern",
      documentTitle: "OFFER",
      referencePrefix: "No.",
      recipientPrefix: "Attn:",
      showLogo: false,
      showTagline: false,
      tableHeaderStyle: "subtle",
      tableGridStyle: "horizontal",
      tableDensity: "relaxed",
      totalsStyle: "inline",
      showRetention: false,
      notesTitle: "Remarks",
      termsTitle: "Conditions",
      showSignatoryBlock: true,
      signatoryName: "A. Person",
      signatoryTitle: "Director",
      showStampBox: true,
      pageMarginsMm: { top: 20, right: 10, bottom: 25, left: 12 },
      pageOrientation: "landscape",
      watermarkText: "DRAFT",
    };
    const schema = migrateLegacyTemplateToV2(config, "invoice");
    expect(schema.brandConfig).toMatchObject({
      accentColor: "#aa0000",
      headerLayout: "split_2col",
      showLogo: false,
      showTagline: false,
    });
    expect(schema.pageConfig).toMatchObject({
      orientation: "landscape",
      marginsMm: { top: 20, right: 10, bottom: 25, left: 12 },
      watermark: { enabled: true, text: "DRAFT" },
    });
    const blocks = blocksOf(schema);
    expect(blocks.find((b) => b.type === "document_title")).toMatchObject({
      title: "OFFER",
      referenceLabel: "No.",
    });
    expect(blocks.find((b) => b.type === "party_card")).toMatchObject({ title: "Attn:" });
    expect(blocks.find((b) => b.type === "dynamic_table")).toMatchObject({
      headerStyle: "subtle",
      gridStyle: "horizontal",
      density: "relaxed",
    });
    const totals = blocks.find((b) => b.type === "waterfall_totals");
    expect(totals).toMatchObject({ layoutStyle: "clean_ruled" });
    expect(totals?.type === "waterfall_totals" && totals.items.find((i) => i.kind === "retention")?.visible).toBe(false);
    expect(blocks.find((b) => b.type === "signature_matrix")).toMatchObject({
      columns: [{ name: "A. Person", designation: "Director", stamp: true }],
    });
    expect(blocks.find((b) => b.type === "rich_text_section")).toMatchObject({ title: "Remarks" });
    expect(blocks.find((b) => b.type === "payment_terms")).toMatchObject({ title: "Conditions" });
  });

  it("keeps the section order, and keeps hidden sections as hidden rows", () => {
    const config: DocumentTemplateConfig = {
      ...DEFAULT_TEMPLATE_CONFIG,
      blockOrder: ["header", "meta", "items", "totals", "terms", "notes", "signatures", "recipient", "scope"],
      hiddenBlocks: ["notes", "scope"],
      showSignatoryBlock: true,
    };
    const rows = kindsOf(migrateLegacyTemplateToV2(config, "quote"));
    expect(rows).toEqual([
      "company_header",
      "document_title",
      "key_value_grid",
      "dynamic_table",
      "waterfall_totals",
      "payment_terms",
      "-rich_text_section",
      "signature_matrix",
      "party_card",
      "-key_value_grid",
    ]);
  });

  it("a section the stored order leaves out stays as a hidden row; a footer note becomes a closing paragraph", () => {
    const schema = migrateLegacyTemplateToV2(
      { ...DEFAULT_TEMPLATE_CONFIG, blockOrder: ["header", "items"], footerNote: "Thanks <b>&</b>" },
      "quote",
    );
    expect(kindsOf(schema).slice(0, 3)).toEqual(["company_header", "document_title", "dynamic_table"]);
    expect(kindsOf(schema).filter((k) => k.startsWith("-")).length).toBeGreaterThanOrEqual(5);
    const last = schema.rows.at(-1)!.columns[0]!.block;
    expect(last).toMatchObject({
      type: "rich_text_section",
      contentHtml: "<p>Thanks &lt;b&gt;&amp;&lt;/b&gt;</p>",
    });
  });

  it("the letterhead header becomes a document-level canvas setting", () => {
    const schema = migrateLegacyTemplateToV2(presetConfig("letterhead", "quote")!, "quote");
    expect(schema.pageConfig.isPreprintedLetterhead).toBe(true);
    expect(schema.brandConfig.showLogo).toBe(false);
    expect(mapHeaderLayout("letterhead")).toBe("banner_full");
    expect(mapHeaderLayout()).toBe("bilingual_3col");
  });

  it("an invoice keeps its bank block and balance line, a quote does not", () => {
    const invoice = blocksOf(migrateLegacyTemplateToV2(DEFAULT_TEMPLATE_CONFIG, "invoice"));
    expect(invoice.some((b) => b.type === "bank_details")).toBe(true);
    const totals = invoice.find((b) => b.type === "waterfall_totals");
    expect(totals?.type === "waterfall_totals" && totals.items.some((i) => i.kind === "balance_due")).toBe(true);
    const quote = blocksOf(migrateLegacyTemplateToV2(DEFAULT_TEMPLATE_CONFIG, "quote"));
    expect(quote.some((b) => b.type === "bank_details")).toBe(false);
  });

  it("deriving the flat settings from the migrated canvas gives the settings back", () => {
    for (const preset of TEMPLATE_PRESETS) {
      for (const kind of ["quote", "invoice"] as const) {
        const config = presetConfig(preset.id, kind)!;
        const back = deriveLegacyConfig(migrateLegacyTemplateToV2(config, kind), kind);
        expect(back).toMatchObject({
          accentColor: config.accentColor.toLowerCase() === back.accentColor.toLowerCase() ? back.accentColor : config.accentColor,
          documentTitle: config.documentTitle,
          referencePrefix: config.referencePrefix,
          recipientPrefix: config.recipientPrefix,
          showLogo: config.showLogo,
          tableHeaderStyle: config.tableHeaderStyle,
          tableGridStyle: config.tableGridStyle,
          tableDensity: config.tableDensity,
          totalsStyle: config.totalsStyle,
          showSubtotal: config.showSubtotal,
          showTaxBreakdown: config.showTaxBreakdown,
          showRetention: config.showRetention,
          notesTitle: config.notesTitle,
          termsTitle: config.termsTitle,
          showSignatoryBlock: config.showSignatoryBlock,
          showStampBox: config.showStampBox,
        });
        expect(back.blockOrder).toEqual(
          expect.arrayContaining(["header", "items", "totals", "terms", "notes"]),
        );
        // the section order survives as far as the canvas can say it
        const wanted = (config.blockOrder ?? []).filter((id) =>
          ["meta", "recipient", "items", "totals", "terms", "notes", "signatures"].includes(id),
        );
        const got = (back.blockOrder ?? []).filter((id) => wanted.includes(id));
        expect(got).toEqual(wanted);
      }
    }
  });
});

describe("stored templates open as canvas designs", () => {
  const stored = (item: Record<string, unknown>) => ({
    [LIBRARY_KEY]: { v: 1, defaultByKind: {}, items: [item] },
  });
  const base = { id: "t1", name: "Mine", kind: "invoice", updatedAt: "2026-10-01T00:00:00.000Z" };

  it("a starter plus overrides becomes the same design as a canvas", () => {
    const library = readLibrary(
      stored({
        ...base,
        basePreset: "construction_subcontractor",
        overrides: { accentColor: "#112233", tableDensity: "relaxed", notesTitle: "Remarks", bogus: 1, showLogo: "yes" },
      }),
    );
    const item = library.items[0]!;
    expect(item.name).toBe("Mine");
    expect(item.layoutSchemaV2.brandConfig.accentColor.toLowerCase()).toBe("#112233");
    const config = deriveLegacyConfig(item.layoutSchemaV2, "invoice");
    expect(config).toMatchObject({
      tableDensity: "relaxed",
      notesTitle: "Remarks",
      tableHeaderStyle: "charcoal",
      showSignatoryBlock: true,
      signatoryName: "Project Director",
      showStampBox: true,
      showLogo: true,
    });
    expect("overrides" in item).toBe(false);
    expect("basePreset" in item).toBe(false);
  });

  it("the canvas of a template that has one wins over its old settings", () => {
    const own = migrateLegacyTemplateToV2({ ...DEFAULT_TEMPLATE_CONFIG, accentColor: "#00ff00" }, "invoice");
    const item = readLibrary(
      stored({ ...base, basePreset: "classic_corporate", overrides: { accentColor: "#ff0000" }, layoutSchemaV2: own }),
    ).items[0]!;
    expect(item.layoutSchemaV2.brandConfig.accentColor).toBe("#00ff00");
  });

  it("a stored page layout of letterhead turns the canvas setting on", () => {
    const item = readLibrary(
      stored({ ...base, basePreset: "letterhead", overrides: {}, pdfLayout: "letterhead" }),
    ).items[0]!;
    expect(item.pdfLayout).toBe("letterhead");
    expect(item.layoutSchemaV2.pageConfig.isPreprintedLetterhead).toBe(true);
  });

  it("an invalid canvas falls back to the old settings; with nothing to go on the template is skipped", () => {
    const fallback = readLibrary(
      stored({ ...base, basePreset: "clean_minimal", overrides: {}, layoutSchemaV2: { version: 3 } }),
    );
    expect(fallback.items).toHaveLength(1);
    expect(fallback.items[0]!.layoutSchemaV2.version).toBe(2);
    expect(readLibrary(stored({ ...base, layoutSchemaV2: { version: 3 } })).items).toHaveLength(0);
    // an unknown starter still opens, from the plain defaults
    expect(readLibrary(stored({ ...base, basePreset: "gone", overrides: {} })).items).toHaveLength(1);
  });

  it("is written back as a canvas only, and reads the same", () => {
    const library = readLibrary(
      stored({ ...base, basePreset: "modern_agency", overrides: { showLogo: false } }),
    );
    const written = writeLibrary({}, library)[LIBRARY_KEY] as { items: Record<string, unknown>[] };
    expect(Object.keys(written.items[0]!).sort()).toEqual(["id", "kind", "layoutSchemaV2", "name", "updatedAt"]);
    const again = readLibrary({ [LIBRARY_KEY]: written });
    expect(again.items[0]!.layoutSchemaV2).toEqual(library.items[0]!.layoutSchemaV2);
    expect(readLibrary({})).toEqual(emptyLibrary());
  });
});

describe("a migrated canvas prints what the flat design printed", () => {
  const org = {
    id: 21,
    name: "Alpha Supplies",
    currency: "AED",
    brand_color: "0F3284",
    address: "12 Main Road",
    email: "billing@alpha.test",
    phone: "+000 111 2222",
    tax_id: "100200300",
    registration_number: "REG-1",
    meta_json: {},
  };
  function draft(kind: "quote" | "invoice", config: DocumentTemplateConfig, schema?: TemplateLayoutSchema) {
    const d = newDocument(org, kind, "2026-10-10");
    d.reference = "DOC-1";
    d.clientName = "Client Co";
    d.clientAddress = "Client Street";
    d.clientEmail = "client@x.test";
    d.project = "Tower";
    d.subject = "Cable works";
    d.notes = "Note one";
    d.paymentTerms = "Net 30";
    d.bankDetails = "IBAN 0000";
    d.retentionPercent = 5;
    d.taxPercent = 5;
    d.showSubtotal = config.showSubtotal;
    d.items = [{ description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" }];
    d.metaJson.template_customization = config;
    if (schema) d.metaJson[LAYOUT_SNAPSHOT_KEY] = minimalLayout(schema);
    return d;
  }
  const flat = (b: PdfBlock): string[] =>
    b.type === "text"
      ? b.text.split("\n")
      : b.type === "money"
        ? [b.label]
        : b.type === "table"
          ? ["TABLE"]
          : b.type === "columns"
            ? b.cells.flatMap((cell) => cell.blocks.flatMap(flat))
            : [];
  const lines = (spec: PdfDocumentSpec) => spec.blocks.flatMap(flat);
  /** The sections the page shows, in the order it shows them. */
  const sections = (spec: PdfDocumentSpec, config: DocumentTemplateConfig) => {
    const all = lines(spec);
    const find = (needle: string | RegExp) =>
      all.findIndex((l) => (typeof needle === "string" ? l.includes(needle) : needle.test(l)));
    const marks: [string, number][] = [
      ["recipient", find("Client Co")],
      ["items", find("TABLE")],
      ["totals", find(/^Total$/)],
      ["notes", find(config.notesTitle)],
      ["terms", find(config.termsTitle)],
      ["signatures", find("____")],
    ];
    return marks.filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1]).map(([name]) => name);
  };

  for (const preset of TEMPLATE_PRESETS) {
    for (const kind of ["quote", "invoice"] as const) {
      it(`${preset.id} / ${kind}: same sections in the same order, same brand colour and title`, () => {
        const config = presetConfig(preset.id, kind as TemplateKind)!;
        const before = documentPdfSpec(org, draft(kind, config));
        const schema = migrateLegacyTemplateToV2(config, kind);
        const after = documentPdfSpec(org, draft(kind, deriveLegacyConfig(schema, kind), schema));
        expect(sections(after, config)).toEqual(sections(before, config));
        expect(after.branding.color).toBe(before.branding.color);
        expect(after.title).toBe(before.title);
        expect(after.tableStyle).toEqual(before.tableStyle);
        // A letterhead page carries the company details itself; every other design prints the same details.
        if (preset.id !== "letterhead") expect(after.branding.details).toEqual(before.branding.details);
      });
    }
  }
});
