// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { specNeedsShaping } from "../../../document-engine/spec-text";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import {
  LABELS,
  LABEL_LANGUAGES,
  fixedText,
  fixedTexts,
  labelLanguageOf,
  type LabelKey,
} from "./label-dictionary";
import { DESIGN_DEFS } from "./template-designs";
import {
  createDefaultTemplateSchema,
  type LayoutGridRow,
  type PageConfig,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import {
  PICKER_VARIABLES,
  TEMPLATE_VARIABLES,
  buildVariableContext,
  customFieldSlug,
  resolveDroppingEmptyLines,
  resolveVariables,
  sampleVariableContext,
} from "./variables";

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tagline: "We build",
  tax_id: "100200300",
  registration_number: "CR-1",
  meta_json: {},
};

const row = (id: string, block: TemplateBlock): LayoutGridRow => ({
  id: `row_${id}`,
  visible: true,
  columns: [{ id: `col_${id}`, widthPct: 100, block }],
});
const details: TemplateBlock = {
  type: "key_value_grid",
  id: "kv",
  pairs: [{ label: "Project", value: "{{project.name}}" }],
};
const notes: TemplateBlock = {
  type: "rich_text_section",
  id: "rich_text_notes",
  title: "Notes",
  contentHtml: "<p>Notes body</p>",
};
const signatures: TemplateBlock = {
  type: "signature_matrix",
  id: "sig",
  columns: [{ label: "Approved", name: "Dana", date: true }],
};
const bank: TemplateBlock = {
  type: "bank_details",
  id: "bank",
  accountName: "Alpha LLC",
  accountNumber: "123",
  iban: "AE00",
  bankName: "First Bank",
};
const text = (value: string, id = "t"): TemplateBlock => ({
  type: "text",
  id,
  text: value,
});

function schemaOf(
  blocks: TemplateBlock[],
  page: Partial<PageConfig> = {},
): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    rows: blocks.map((block, i) => row(`${block.id}${i}`, block)),
    pageConfig: { ...base.pageConfig, ...page },
  };
}

function specOf(
  schema: TemplateLayoutSchema,
  edit: (d: ReturnType<typeof newDocument>) => void = () => {},
): PdfDocumentSpec {
  const d = newDocument(org, "quote", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.project = "Tower";
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  edit(d);
  return documentPdfSpec(org, d);
}

/** Every string the blocks print, in order (text, money labels, the cells of side-by-side columns). */
function lines(blocks: readonly PdfBlock[]): string[] {
  const out: string[] = [];
  const visit = (block: PdfBlock) => {
    if (block.type === "text") out.push(block.text);
    else if (block.type === "money") out.push(block.label);
    else if (block.type === "columns")
      for (const cell of block.cells) cell.blocks.forEach(visit);
  };
  blocks.forEach(visit);
  return out;
}

const customFields = (...pairs: [string, string][]) => (
  d: ReturnType<typeof newDocument>,
) => {
  d.metaJson = {
    ...d.metaJson,
    custom_fields: pairs.map(([label, value]) => ({ label, value })),
  };
};

describe("custom fields print on a canvas document", () => {
  it("prints an Additional details block listing label: value, skipping empty values", () => {
    const spec = specOf(
      schemaOf([details, notes]),
      customFields(["PO number", "PO-77"], ["Empty one", ""], ["Site", "Marina"]),
    );
    const printed = lines(spec.blocks);
    const at = printed.indexOf("Additional details");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(printed[at + 1]).toBe("PO number: PO-77\nSite: Marina");
    expect(printed.join("\n")).not.toContain("Empty one");
  });

  it("goes after the details grid; with no grid, before the notes; with neither, before the signatures", () => {
    const withGrid = lines(
      specOf(schemaOf([details, notes, signatures]), customFields(["A", "1"])).blocks,
    );
    expect(withGrid.indexOf("Additional details")).toBe(
      withGrid.indexOf("Project: Tower") + 1,
    );
    expect(withGrid.indexOf("Additional details")).toBeLessThan(
      withGrid.indexOf("Notes"),
    );

    const noGrid = lines(
      specOf(schemaOf([notes, signatures]), customFields(["A", "1"])).blocks,
    );
    expect(noGrid.indexOf("Additional details")).toBeLessThan(noGrid.indexOf("Notes"));

    const neither = lines(
      specOf(schemaOf([text("Body"), signatures]), customFields(["A", "1"])).blocks,
    );
    expect(neither.indexOf("Additional details")).toBeGreaterThan(
      neither.indexOf("Body"),
    );
    expect(neither.indexOf("Additional details")).toBeLessThan(
      neither.indexOf("Approved"),
    );
  });

  it("prints nothing extra when the document has none, or when the design switches them off", () => {
    const schema = schemaOf([details, notes]);
    const none = specOf(schema);
    expect(lines(none.blocks)).not.toContain("Additional details");
    // An empty list and a list of blank values are the same as no list.
    expect(specOf(schema, customFields(["A", ""])).blocks).toEqual(none.blocks);
    expect(specOf(schema, (d) => (d.metaJson.custom_fields = [])).blocks).toEqual(
      none.blocks,
    );
    const off = specOf(
      schemaOf([details, notes], { printCustomFields: false }),
      customFields(["A", "1"]),
    );
    expect(off.blocks).toEqual(none.blocks);
    // Switched on explicitly is the same as absent.
    expect(
      specOf(
        schemaOf([details, notes], { printCustomFields: true }),
        customFields(["A", "1"]),
      ).blocks,
    ).toEqual(specOf(schema, customFields(["A", "1"])).blocks);
  });
});

describe("a line whose variables are all empty is dropped", () => {
  const ctx = { "doc.reference": "R1", "doc.contract_ref": "", "project.name": "  " };

  it("drops only lines that hold variables and no value", () => {
    expect(resolveDroppingEmptyLines("Contract: {{doc.contract_ref}}", ctx)).toBe("");
    expect(resolveDroppingEmptyLines("Plain line", ctx)).toBe("Plain line");
    expect(
      resolveDroppingEmptyLines("Ref {{doc.reference}} / {{doc.contract_ref}}", ctx),
    ).toBe("Ref R1 / ");
    expect(
      resolveDroppingEmptyLines(
        "Top\nContract: {{doc.contract_ref}}\nRef: {{doc.reference}}\n\nEnd",
        ctx,
      ),
    ).toBe("Top\nRef: R1\n\nEnd");
    // An unknown variable stays as written, so its line is kept.
    expect(resolveDroppingEmptyLines("X {{nope.x}}", ctx)).toBe("X {{nope.x}}");
  });

  it("returns exactly resolveVariables when nothing is dropped", () => {
    const text = "A {{doc.reference}}\r\nB {{doc.contract_ref}} {{doc.reference}}\r\n";
    expect(resolveDroppingEmptyLines(text, ctx)).toBe(resolveVariables(text, ctx));
  });

  it("leaves a dangling label out of a text block and of the title subtitle", () => {
    const label = "Valuation period: {{doc.valuation_period}}";
    const spec = specOf(
      schemaOf([
        {
          type: "document_title",
          id: "title",
          title: "IPC",
          subtitle: label,
          showDate: false,
        },
        text(`Intro\n${label}\nEnd`),
      ]),
    );
    const printed = lines(spec.blocks).join("\n");
    expect(printed).not.toContain("Valuation period");
    expect(printed).toContain("Intro\nEnd");

    const filled = specOf(
      schemaOf([
        {
          type: "document_title",
          id: "title",
          title: "IPC",
          subtitle: label,
          showDate: false,
        },
        text(label),
      ]),
      (d) => (d.metaJson.valuation_period = "Nov 2026"),
    );
    expect(lines(filled.blocks).filter((l) => l === "Valuation period: Nov 2026")).toHaveLength(
      2,
    );
  });
});

describe("custom.<label> variables and the picker", () => {
  it("slugifies a label in any script", () => {
    expect(customFieldSlug("Valuation period")).toBe("valuation_period");
    expect(customFieldSlug("  PO / Ref #2 ")).toBe("po_ref_2");
    expect(customFieldSlug("رقم العقد")).toBe("رقم_العقد");
    expect(customFieldSlug("!!!")).toBe("");
  });

  it("resolves a document's custom field, empty when the document has none of that label", () => {
    const d = newDocument(org, "quote", "2026-10-10");
    customFields(["Valuation period", "Nov 2026"], ["رقم العقد", "C-9"])(d);
    const ctx = buildVariableContext(org, d);
    expect(resolveVariables("{{custom.valuation_period}}", ctx)).toBe("Nov 2026");
    expect(resolveVariables("{{ custom.رقم_العقد }}", ctx)).toBe("C-9");
    expect(resolveVariables("[{{custom.nothing_here}}]", ctx)).toBe("[]");
    // The first of two equal labels wins.
    customFields(["Site", "A"], ["site", "B"])(d);
    expect(resolveVariables("{{custom.site}}", buildVariableContext(org, d))).toBe("A");
    // The canvas sample context has no such field: the token shows as written.
    expect(resolveVariables("{{custom.nothing_here}}", sampleVariableContext("quote"))).toBe(
      "{{custom.nothing_here}}",
    );
  });

  it("prints a line that uses a custom variable, and drops it when the document lacks the field", () => {
    const schema = schemaOf([text("PO: {{custom.po_number}}")]);
    expect(lines(specOf(schema, customFields(["PO number", "PO-77"])).blocks)).toContain(
      "PO: PO-77",
    );
    expect(lines(specOf(schema).blocks).join("\n")).not.toContain("PO:");
  });

  it("keeps the unbacked keys resolvable but out of the picker, and lists the generic custom entry", () => {
    const hidden = ["doc.valuation_period", "doc.contract_ref", "project.plot_number", "project.consultant"];
    const catalogue = TEMPLATE_VARIABLES.map((v) => v.key);
    const picker = PICKER_VARIABLES.map((v) => v.key);
    for (const key of hidden) {
      expect(catalogue).toContain(key);
      expect(picker).not.toContain(key);
    }
    expect(picker).toContain("custom.field_name");
    // Old templates still resolve them from the document's meta.
    const d = newDocument(org, "quote", "2026-10-10");
    d.metaJson = { ...d.metaJson, valuation_period: "VP", plot_number: "P-1" };
    const ctx = buildVariableContext(org, d);
    expect(resolveVariables("{{doc.valuation_period}} {{project.plot_number}}", ctx)).toBe(
      "VP P-1",
    );
  });
});

describe("page footer text", () => {
  it("maps pageConfig.footerText, with variables resolved, to the page footer", () => {
    const spec = specOf(
      schemaOf([text("Body")], { footerText: "Thank you - {{company.name}} {{company.phone}}" }),
    );
    expect(spec.footerNote).toBe("Thank you - Alpha Contracting +971 4 000 0000");
  });

  it("prints no footer when absent, blank or all variables are empty; the template's footer note still applies", () => {
    expect(specOf(schemaOf([text("Body")])).footerNote).toBeUndefined();
    expect(specOf(schemaOf([text("Body")], { footerText: "   " })).footerNote).toBeUndefined();
    expect(
      specOf(schemaOf([text("Body")], { footerText: "Tax: {{doc.contract_ref}}" })).footerNote,
    ).toBeUndefined();
    const legacy = (d: ReturnType<typeof newDocument>) => {
      d.metaJson = { ...d.metaJson, template_customization: { footerNote: "Legacy note" } };
    };
    expect(specOf(schemaOf([text("Body")]), legacy).footerNote).toBe("Legacy note");
    expect(
      specOf(schemaOf([text("Body")], { footerText: "Own" }), legacy).footerNote,
    ).toBe("Own");
  });
});

describe("fixed label dictionary", () => {
  it("has English and Arabic for every key, with the same placeholders", () => {
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    for (const key of Object.keys(LABELS) as LabelKey[]) {
      const entry = LABELS[key];
      expect(entry.en.trim(), key).not.toBe("");
      expect(entry.ar.trim(), key).not.toBe("");
      expect(/[؀-ۿ]/.test(entry.ar), `${key} Arabic`).toBe(true);
      expect(/[A-Za-z]{3,}/.test(entry.en), `${key} English`).toBe(true);
      expect(placeholders(entry.ar), key).toEqual(placeholders(entry.en));
    }
    expect(LABEL_LANGUAGES).toEqual(["en", "ar", "both"]);
  });

  it("formats English, Arabic and both", () => {
    expect(fixedText("en", "date")).toBe("Date");
    expect(fixedText("ar", "date")).toBe("التاريخ");
    expect(fixedText("both", "date")).toBe("Date / التاريخ");
    expect(fixedText("en", "rates_unit", { currency: "AED" })).toBe("Unit rates in AED.");
    expect(
      fixedTexts("en", [["rates_unit", { currency: "AED" }], ["rates_exclude_tax", { percent: 5 }]]),
    ).toBe("Unit rates in AED. Rates exclude tax (5%).");
    expect(fixedTexts("both", [["rates_no_tax"]])).toBe(
      "No tax applied to rates. / لا تُطبَّق ضريبة على الأسعار.",
    );
    expect(labelLanguageOf({})).toBe("en");
    expect(labelLanguageOf({ labelLanguage: "both" })).toBe("both");
  });
});

describe("label language on the printed document", () => {
  const body = [
    {
      type: "document_title" as const,
      id: "title",
      title: "Quote",
      showDate: true,
    },
    bank,
    signatures,
  ];
  const withRetention = (d: ReturnType<typeof newDocument>) => {
    d.retentionPercent = 5;
    d.retentionReleaseDate = "2027-01-01" as typeof d.retentionReleaseDate;
    d.metaJson = { ...d.metaJson, quote_pricing_mode: undefined };
  };
  const retentionTotals: TemplateBlock = {
    type: "waterfall_totals",
    id: "w",
    items: [
      { id: "r", label: "Retention", kind: "retention", visible: true },
      { id: "g", label: "Total", kind: "grand_total", visible: true },
    ],
  };
  const retentionDesign = (page: Partial<PageConfig>) =>
    schemaOf([...body, retentionTotals], page);

  it("absent is English and prints exactly what English prints", () => {
    const absent = specOf(retentionDesign({}), withRetention);
    const english = specOf(retentionDesign({ labelLanguage: "en" }), withRetention);
    expect(english).toEqual(absent);
    const printed = lines(absent.blocks).join("\n");
    expect(printed).toContain("Date: 2026-10-10");
    expect(printed).toContain("Account name: Alpha LLC");
    expect(printed).toContain("Bank Details");
    expect(printed).toContain("Retention release: 2027-01-01");
    expect(printed).toMatch(/Date: _+/);
    expect(specNeedsShaping(absent)).toBe(false);
  });

  it("Arabic and both print the dictionary wording, and an Arabic label alone triggers the shaper", () => {
    const arabic = specOf(retentionDesign({ labelLanguage: "ar" }), withRetention);
    const printed = lines(arabic.blocks).join("\n");
    expect(printed).toContain("التاريخ: 2026-10-10");
    expect(printed).toContain("اسم الحساب: Alpha LLC");
    expect(printed).toContain("رقم الآيبان: AE00");
    expect(printed).toContain("استرداد المحتجزات: 2027-01-01");
    expect(printed).not.toContain("Account name");
    expect(specNeedsShaping(arabic)).toBe(true);

    const both = lines(
      specOf(retentionDesign({ labelLanguage: "both" }), withRetention).blocks,
    ).join("\n");
    expect(both).toContain("Date / التاريخ: 2026-10-10");
    expect(both).toContain("Account name / اسم الحساب: Alpha LLC");
    expect(both).toContain("Retention release / استرداد المحتجزات: 2027-01-01");
    expect(both).toContain("Bank Details / التفاصيل المصرفية");
  });

  it("an English-only design never needs the shaper, an Arabic label alone does", () => {
    const plain: PdfDocumentSpec = { ...specOf(schemaOf([text("Body")])), blocks: [{ type: "text", text: "Hello" }] };
    expect(specNeedsShaping(plain)).toBe(false);
    expect(
      specNeedsShaping({ ...plain, blocks: [{ type: "text", text: fixedText("ar", "date") }] }),
    ).toBe(true);
  });

  it("translates the rates-only introduction but not the user's own text", () => {
    const rates = (page: Partial<PageConfig>) =>
      lines(
        specOf(
          schemaOf([text("Own heading: stays")], page),
          (d) => {
            d.metaJson = { ...d.metaJson, quote_pricing_mode: "rates_only" };
            d.taxPercent = 5;
          },
        ).blocks,
      );
    expect(rates({}).slice(0, 3)).toEqual([
      "Rates only",
      "Final value depends on measured quantities.",
      "Unit rates in AED. Rates exclude tax (5%).",
    ]);
    const both = rates({ labelLanguage: "both" });
    expect(both[0]).toBe("Rates only / الأسعار فقط");
    expect(both[2]).toBe(
      "Unit rates in AED. Rates exclude tax (5%). / أسعار الوحدة بعملة AED. الأسعار لا تشمل الضريبة (5%).",
    );
    expect(both).toContain("Own heading: stays");
  });
});

describe("every built-in design prints as before with the new settings at their defaults", () => {
  it("switching the new settings to their default values changes nothing, and no design has custom fields to print", () => {
    for (const def of DESIGN_DEFS) {
      const plain = def.build();
      const explicit = def.build();
      explicit.pageConfig = {
        ...explicit.pageConfig,
        printCustomFields: true,
        labelLanguage: "en",
        footerText: "",
      };
      const kind = def.kind === "quote" ? "quote" : "invoice";
      const make = (schema: TemplateLayoutSchema) => {
        const d = newDocument(org, kind, "2026-10-10");
        d.reference = "DOC-1";
        d.clientName = "Client Co";
        d.notes = "N";
        d.bankDetails = "";
        d.retentionPercent = 5;
        d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
        return documentPdfSpec(org, d);
      };
      const before = make(plain);
      expect(make(explicit), def.id).toEqual(before);
      expect(lines(before.blocks), def.id).not.toContain("Additional details");
      expect(before.footerNote, def.id).toBeUndefined();
    }
  });
});
