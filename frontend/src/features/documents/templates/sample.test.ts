import { describe, expect, test } from "vitest";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { documentPdfSpec } from "../pdf";
import { brandingSchema } from "../../settings/schemas";
import { PDF_LAYOUT_IDS, pdfLayoutLabel, pdfLayoutLabels } from "./pdf-layouts";
import {
  effectivePreviewLayout,
  previewDraft,
  sampleDraft,
  SAMPLE_REFERENCE,
} from "./sample";
import {
  STARTERS,
  applyTemplateToDocument,
  designSchema,
  type TemplateKind,
} from "./template-model";
import { valueOfSchema } from "./template-value";

const KINDS: TemplateKind[] = ["quote", "invoice"];
const TODAY = "2026-10-22";
const blank = (currency: string) => ({
  id: 5,
  name: "",
  currency,
  meta_json: {},
});

/** Every string a reader would see on the page: heading, reference, branding, text, money labels and table cells. */
function pageText(spec: PdfDocumentSpec): string[] {
  const lines = [
    spec.title,
    spec.reference,
    spec.branding.name,
    ...(spec.branding.details ?? []),
  ];
  const walk = (blocks: PdfBlock[]) => {
    for (const block of blocks) {
      if (block.type === "text") lines.push(block.text);
      else if (block.type === "rich")
        lines.push(block.runs.map((run) => run.text).join(""));
      else if (block.type === "money") lines.push(block.label);
      else if (block.type === "table")
        lines.push(
          ...(block.table.label ? [block.table.label] : []),
          ...block.table.headers,
          ...block.table.rows.flat().map(String),
        );
    }
  };
  walk(spec.blocks);
  return lines;
}

describe("sampleDraft", () => {
  test.each(KINDS)("%s: client and lines are labelled sample data", (kind) => {
    const draft = sampleDraft(blank("AED"), kind, TODAY);
    expect(draft.reference).toBe(SAMPLE_REFERENCE);
    expect(draft.clientName).toBe("Sample Client");
    expect(draft.items.map((i) => i.description)).toEqual([
      "Sample item 1",
      "Sample item 2",
      "Sample item 3",
    ]);
    expect(draft.kind).toBe(kind);
    expect(draft.issueDate).toBe(TODAY);
  });

  test.each(KINDS)("%s: a blank organization shows no identity", (kind) => {
    const spec = documentPdfSpec(blank("AED"), sampleDraft(blank("AED"), kind, TODAY));
    // The sample CLIENT's tax number is sample data, not organization identity: it prints in the client block.
    const lines = pageText(spec);
    expect(lines).toContain(`TRN: ${sampleDraft(blank("AED"), kind, TODAY).clientTaxId}`);
    const text = lines.filter((line) => !line.startsWith("TRN: 1000000000")).join("\n");
    expect(spec.branding.name).toBe("");
    expect(spec.branding.details).toEqual([]);
    expect(text).not.toMatch(/TRN|CR:|IBAN/i);
    expect(text).not.toMatch(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/);
    expect(text).not.toMatch(/Bank Details/);
    expect(text).toContain("Sample Client");
  });

  test("an organization's own fields show up, and only those", () => {
    const org = {
      ...blank("AED"),
      name: "Real Trading LLC",
      address: "Office 2, Dubai",
      tax_id: "100123456789003",
      bank_details: "Real Bank, account 123",
    };
    const spec = documentPdfSpec(org, sampleDraft(org, "invoice", TODAY));
    expect(spec.branding.name).toBe("Real Trading LLC");
    expect(spec.branding.details).toEqual([
      "Office 2, Dubai",
      "TRN: 100123456789003",
    ]);
    expect(pageText(spec).join("\n")).toContain("Real Bank, account 123");
    // a quote never prints bank details, as for a real quote
    expect(
      pageText(documentPdfSpec(org, sampleDraft(org, "quote", TODAY))).join("\n"),
    ).not.toContain("Real Bank");
  });

  test.each([
    ["JPY", 0, "3000"],
    ["KWD", 3, "3000.000"],
    ["USD", 2, "3000.00"],
  ])("uses the organization currency %s with its exponent", (currency, _exp, firstAmount) => {
    for (const kind of KINDS) {
      const draft = sampleDraft(blank(currency), kind, TODAY);
      expect(draft.currencyCode).toBe(currency);
      const spec = documentPdfSpec(blank(currency), draft);
      const money = spec.blocks.filter((b) => b.type === "money");
      expect(money.length).toBeGreaterThan(0);
      for (const block of money) expect(block.currency).toBe(currency);
      const tables = spec.blocks.filter((b) => b.type === "table");
      expect(tables[0]!.table.rows[0]!.at(-1)).toBe(firstAmount);
      expect(JSON.stringify(spec)).not.toContain("AED");
    }
  });

  test("a currency symbol is normalized like a real document's", () => {
    expect(sampleDraft(blank("₹"), "invoice", TODAY).currencyCode).toBe("INR");
  });

  test("totals come from the document code: 5 % tax on the sample subtotal", () => {
    const spec = documentPdfSpec(blank("AED"), sampleDraft(blank("AED"), "invoice", TODAY));
    const total = spec.blocks.find((b) => b.type === "money" && b.label === "Total");
    // subtotal 2*1500 + 800 + 4*250 = 4800.00 -> 480000 minor; tax 5 % = 24000
    expect(total && total.type === "money" && total.minor).toBe(504000);
  });
});

describe("previewDraft renders for every starter", () => {
  describe.each(STARTERS)("$name", (starter) => {
    test.each(KINDS)("%s", (kind) => {
      const org = blank("AED");
      const applied = applyTemplateToDocument(starter, kind);
      const draft = previewDraft(org, kind, applied, TODAY);
      const spec = documentPdfSpec(org, draft);
      // A Blank design prints no body at all; every other design prints something.
      if (!starter.blank) expect(spec.blocks.length).toBeGreaterThan(0);
      expect(spec.title).toBe(applied.config.documentTitle);
      expect(spec.reference).toContain(SAMPLE_REFERENCE);
      // The classic designs print the Flutter table (black or plain heading, classic grid, banners, subtotals): their
      // style comes from the design's own table block, not from the legacy config, so only the density is compared.
      if (applied.layoutSchemaV2?.pageConfig.chrome === "classic")
        expect(spec.tableStyle).toMatchObject({ density: applied.config.tableDensity });
      else
        expect(spec.tableStyle).toEqual({
          header: applied.config.tableHeaderStyle,
          grid: applied.config.tableGridStyle,
          density: applied.config.tableDensity,
        });
      if (applied.pdfLayout) expect(draft.pdfLayout).toBe(applied.pdfLayout);
      // the preview never copies the design by reference
      draft.metaJson.template_customization = null;
      expect(applied.config.accentColor).toBeTruthy();
    });
  });

  test("a template with no layout takes the organization default layout, else letterhead", () => {
    const config = applyTemplateToDocument(STARTERS[2]!, "quote").config;
    expect(
      previewDraft({ ...blank("AED"), default_pdf_template: "compact_clean" }, "quote", { config, pdfLayout: null }, TODAY).pdfLayout,
    ).toBe("compact_clean");
    expect(
      previewDraft(blank("AED"), "quote", { config, pdfLayout: null }, TODAY).pdfLayout,
    ).toBe("letterhead");
  });

  test("hiding the table header follows the template", () => {
    const config = { ...applyTemplateToDocument(STARTERS[0]!, "quote").config, hideTableHeaders: true };
    const draft = previewDraft(blank("AED"), "quote", { config, pdfLayout: null }, TODAY);
    expect(draft.hideTableHeaders).toBe(true);
    const table = documentPdfSpec(blank("AED"), draft).blocks.find((b) => b.type === "table");
    expect(table && table.type === "table" && table.table.hideHeaders).toBe(true);
  });
});

describe("pdfLayoutLabels", () => {
  test("cover exactly the layouts the organization default accepts", () => {
    expect([...PDF_LAYOUT_IDS].sort()).toEqual([...brandingSchema.shape.default_pdf_template.options].sort());
    expect(pdfLayoutLabels.map((l) => l.id).sort()).toEqual([...PDF_LAYOUT_IDS].sort());
    for (const l of pdfLayoutLabels) {
      expect(l.label.length).toBeGreaterThan(2);
      expect(l.description.length).toBeGreaterThan(10);
    }
    expect(pdfLayoutLabel("nope").id).toBe("modern");
  });

  test("the boxed-totals claim is true to the PDF code: only classic and construction box inline totals", () => {
    const org = blank("AED");
    const config = {
      ...applyTemplateToDocument(STARTERS[2]!, "invoice").config,
      totalsStyle: "inline" as const,
    };
    for (const id of PDF_LAYOUT_IDS) {
      const draft = previewDraft(org, "invoice", { config, pdfLayout: id }, TODAY);
      const spec = documentPdfSpec(org, draft);
      const total = spec.blocks.find((b) => b.type === "money" && b.label === "Total");
      const boxed = total?.type === "money" && total.boxed === true;
      const claims = /boxed/i.test(pdfLayoutLabel(id).description);
      expect(boxed, id).toBe(claims);
    }
  });

  test("the margin claims are true to the PDF code: wide, standard and narrow ordering", () => {
    const org = blank("AED");
    // A canvas design carries its own margins; the layout margins only apply to a design that sets none.
    const config = { ...applyTemplateToDocument(STARTERS[2]!, "quote").config, pageMarginsMm: undefined };
    const margin = (id: string) =>
      documentPdfSpec(org, previewDraft(org, "quote", { config, pdfLayout: id }, TODAY)).page!.margin!;
    expect(margin("classic_corporate")).toBeGreaterThan(margin("modern"));
    expect(margin("modern")).toBe(margin("letterhead"));
    expect(margin("construction_subcontractor")).toBeLessThan(margin("modern"));
    expect(margin("creative_studio")).toBeLessThan(margin("modern"));
    expect(margin("compact_clean")).toBeLessThan(margin("creative_studio"));
  });
});

describe("a preview of a canvas design prints only that design's own blocks", () => {
  const org = { ...blank("AED"), default_payment_terms: "Net 30 days from the invoice date." };
  const FIXED = ["Notes", "Commercial & Payment Terms", "Sample note for the customer.", "Net 30 days from the invoice date."];
  const lines = (spec: PdfDocumentSpec) => pageText(spec);

  test.each(["quote", "invoice", "letter"] as const)("the Blank %s design has no notes or terms lines", (kind) => {
    const value = valueOfSchema(designSchema(`blank_${kind}`), kind);
    const draft = previewDraft(org, kind, value, TODAY);
    expect(draft.notes).toBe("");
    expect(draft.paymentTerms).toBe("");
    const text = lines(documentPdfSpec(org, draft));
    for (const fixed of FIXED) expect(text, fixed).not.toContain(fixed);
    // The design's own header is all that is left of it: no body blocks at all.
    expect(documentPdfSpec(org, draft).blocks).toEqual([]);
  });

  test("a design whose block carries its own text still prints it", () => {
    const schema = designSchema("blank_invoice");
    const withText = {
      ...schema,
      rows: schema.rows.map((row) => ({
        ...row,
        columns: row.columns.map((column) =>
          column.block.type === "rich_text_section"
            ? { ...column, block: { ...column.block, contentHtml: "<p>Own text of the design</p>" } }
            : column,
        ),
      })),
    };
    const draft = previewDraft(org, "invoice", valueOfSchema(withText, "invoice"), TODAY);
    const text = lines(documentPdfSpec(org, draft));
    expect(text).toContain("Own text of the design");
    expect(text).not.toContain("Commercial & Payment Terms");
  });

  test("a document made from the Blank design prints what it holds, and nothing when it holds nothing", () => {
    const draft = previewDraft(org, "invoice", valueOfSchema(designSchema("blank_invoice"), "invoice"), TODAY);
    expect(lines(documentPdfSpec(org, draft))).not.toContain("Notes");
    const typed = { ...draft, notes: "Typed note" };
    expect(lines(documentPdfSpec(org, typed))).toEqual(expect.arrayContaining(["Notes", "Typed note"]));
  });

  test("a preview with no canvas design is unchanged: the sample note and terms still print", () => {
    const config = applyTemplateToDocument(STARTERS[0]!, "invoice").config;
    const draft = previewDraft(org, "invoice", { config, pdfLayout: null }, TODAY);
    expect(draft.notes).toBe("Sample note for the customer.");
    expect(draft.paymentTerms).toBe("Net 30 days from the invoice date.");
  });
});

describe("the preview of a classic design shows the design's own sample content", () => {
  const org = blank("AED");
  const specOf = (id: string, kind: TemplateKind = "invoice", forOrg = org) => {
    const value = valueOfSchema(designSchema(id), kind);
    return documentPdfSpec(forOrg, previewDraft(forOrg, kind, value, TODAY));
  };
  const tableOf = (spec: PdfDocumentSpec) => {
    const block = spec.blocks.find((b) => b.type === "table");
    return block && block.type === "table" ? block.table : null;
  };

  test("the banner design opens its table with the heading row, then the numbered sample lines as plain decimals", () => {
    const table = tableOf(specOf("classic_invoice"))!;
    expect(table.headers).toEqual(["S.No", "Scope of Job", "Quantity", "Rate per unit price", "Total"]);
    expect(table.rows).toEqual([
      ["A. First section", "<<", "<<", "<<", "<<"],
      ["1", "Sample item 1", "2", "1500.00", "3000.00"],
      ["2", "Sample item 2", "1", "800.00", "800.00"],
      ["3", "Sample item 3", "4", "250.00", "1000.00"],
    ]);
  });

  test("the totals still come from the sample's lines (4800.00, 5 % tax) and the design's blocks", () => {
    const money = specOf("classic_invoice").blocks.filter((b) => b.type === "money");
    expect(money.some((b) => b.type === "money" && b.minor === 480000)).toBe(true);
    expect(money.some((b) => b.type === "money" && b.minor === 24000)).toBe(true);
  });

  test("a design without banner rows keeps the standard item table, with no heading row", () => {
    const table = tableOf(specOf("quotation", "quote"))!;
    expect(table.rows.map((row) => row[0])).toEqual(["1", "2", "3"]);
  });

  test("the notes, terms and bank blocks of the design show their sample text", () => {
    const lines = (spec: PdfDocumentSpec) => spec.blocks;
    const blocks = lines(specOf("classic_invoice"));
    const bullets = blocks.filter((b) => b.type === "bullets").flatMap((b) => (b.type === "bullets" ? b.items : []));
    expect(bullets).toContain("Sample note for the customer.");
    expect(bullets.length).toBeGreaterThanOrEqual(2);
    const box = blocks.find((b) => b.type === "box");
    expect(box && box.type === "box" && box.rows).toEqual([
      { label: "Bank name", value: "Sample Bank" },
      { label: "Account number", value: "0000000000" },
    ]);
  });

  test("the organization's own bank text wins over the sample's", () => {
    const real = { ...org, bank_details: "Bank name: Real Bank\nIBAN: AE000000000000000000001" };
    const box = specOf("classic_invoice", "invoice", real).blocks.find((b) => b.type === "box");
    expect(box && box.type === "box" && box.rows[0]).toEqual({ label: "Bank name", value: "Real Bank" });
  });

  test("a Blank design still previews blank: no sample note, terms or bank text", () => {
    const draft = previewDraft(org, "invoice", valueOfSchema(designSchema("blank_invoice"), "invoice"), TODAY);
    expect(draft.notes).toBe("");
    expect(draft.paymentTerms).toBe("");
    expect(draft.bankDetails).toBe("");
    expect(draft.isCustomTable).toBe(false);
  });

  test("a design with no notes or terms block prints none", () => {
    const schema = designSchema("classic_invoice");
    const without = {
      ...schema,
      rows: schema.rows.filter((row) => row.columns.every((c) => !["rich_text_section", "payment_terms", "bank_details"].includes(c.block.type))),
    };
    const draft = previewDraft(org, "invoice", valueOfSchema(without, "invoice"), TODAY);
    expect(draft.notes).toBe("");
    expect(draft.paymentTerms).toBe("");
  });
});

describe("the preview's page layout follows the template's own letterhead setting when it has a design", () => {
  const designValue = (preprinted: boolean, pdfLayout: string | null = null) => {
    const schema = designSchema("quotation");
    const value = valueOfSchema(
      { ...schema, pageConfig: { ...schema.pageConfig, isPreprintedLetterhead: preprinted } },
      "quote",
    );
    return { ...value, pdfLayout };
  };
  const letterheadOrg = { ...blank("AED"), default_pdf_template: "letterhead" };

  test("'Print on my letterhead' off prints a plain page even when the organization's default layout is Letterhead", () => {
    const draft = previewDraft(letterheadOrg, "quote", designValue(false), TODAY);
    expect(draft.pdfLayout).toBe("modern");
  });

  test("'Print on my letterhead' on prints on the letterhead", () => {
    expect(previewDraft(letterheadOrg, "quote", designValue(true), TODAY).pdfLayout).toBe("letterhead");
  });

  test("a layout the template names itself wins, and another organization default still applies to a plain page", () => {
    expect(previewDraft(letterheadOrg, "quote", designValue(false, "compact_clean"), TODAY).pdfLayout).toBe("compact_clean");
    expect(previewDraft({ ...blank("AED"), default_pdf_template: "compact_clean" }, "quote", designValue(false), TODAY).pdfLayout).toBe("compact_clean");
    expect(effectivePreviewLayout(letterheadOrg, designValue(false))).toBe("modern");
    expect(effectivePreviewLayout(letterheadOrg, designValue(true))).toBe("letterhead");
  });
});
