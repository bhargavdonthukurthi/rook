// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { schemaBytes } from "./design-compact";
import {
  LAYOUT_SNAPSHOT_KEY,
  LAYOUT_SNAPSHOT_MAX_BYTES,
  layoutSnapshot,
  minimalLayout,
} from "./document-design";
import { sectionOfBlock } from "./section-order";
import { DESIGN_DEFS } from "./template-designs";
import {
  DESIGNS,
  TEMPLATE_KINDS,
  blankDesignForKind,
  designSchema,
  designsForKind,
  type Design,
} from "./template-model";
import {
  createCommercialTaxInvoiceSchema,
  createDefaultTemplateSchema,
  DOCUMENT_KINDS,
  templateLayoutSchemaValidator,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import {
  buildVariableContext,
  resolveVariables,
  sampleVariableContext,
  TEMPLATE_VARIABLES,
} from "./variables";

const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
};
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

function blocksOf(schema: TemplateLayoutSchema): TemplateBlock[] {
  return schema.rows.flatMap((row) => row.columns.map((column) => column.block));
}

/** A notes section (free text named notes or remarks): it prints the document's own notes. */
const hasNotesBlock = (schema: TemplateLayoutSchema) =>
  blocksOf(schema).some((b) => b.type === "rich_text_section" && sectionOfBlock(b) === "notes");
/** A terms block (payment terms, or free text named terms): it prints the document's payment terms. */
const hasTermsBlock = (schema: TemplateLayoutSchema) =>
  blocksOf(schema).some(
    (b) =>
      b.type === "payment_terms" || (b.type === "rich_text_section" && sectionOfBlock(b) === "terms"),
  );

function documentFor(design: Design, schema: TemplateLayoutSchema, currency = "AED") {
  const d = newDocument(org, design.kind === "invoice" ? "invoice" : "quote", "2026-10-10");
  d.reference = "DOC-1";
  d.currencyCode = currency;
  d.clientName = "Client Co";
  d.clientAddress = "Client Street 5";
  d.clientEmail = "client@x.test";
  d.project = "Tower";
  d.notes = "Note one";
  d.paymentTerms = "Net 30";
  d.bankDetails = "IBAN 0000";
  d.taxPercent = 5;
  d.retentionPercent = 10;
  d.showSubtotal = true;
  d.dueDate = "2026-11-10" as typeof d.dueDate;
  d.items = [
    { description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" },
    { description: "Cable", quantity: 1, unitPrice: 5, type: "standard" },
  ];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: minimalLayout(schema) };
  return d;
}

function printed(printedSpec: PdfDocumentSpec): string[] {
  const flat = (b: PdfBlock): string[] =>
    b.type === "text"
      ? [b.text]
      : b.type === "money"
        ? [b.label]
        : b.type === "bullets"
          ? b.items
          : b.type === "box"
            ? [b.intro ?? "", ...b.rows.map((r) => `${r.label ?? ""} ${r.value}`)]
        : b.type === "table"
          ? [`TABLE:${b.table.headers.join("|")}`]
          : b.type === "columns"
            ? b.cells.flatMap((cell) => cell.blocks.flatMap(flat))
            : [];
  return printedSpec.blocks.flatMap(flat);
}
const at = (lines: string[], needle: string | RegExp) =>
  lines.findIndex((l) => (typeof needle === "string" ? l.includes(needle) : needle.test(l)));

describe("the built-in designs", () => {
  it("offer a blank design and purpose-built designs for every document type", () => {
    for (const kind of TEMPLATE_KINDS) {
      expect(designsForKind(kind).filter((d) => d.blank)).toHaveLength(1);
      expect(blankDesignForKind(kind).kind).toBe(kind);
      expect(designsForKind(kind).length).toBeGreaterThanOrEqual(5);
    }
    const names = DESIGNS.map((d) => d.name);
    for (const wanted of [
      "Quotation",
      "Proposal",
      "Tax invoice",
      "Commercial invoice",
      "Interim payment application",
      "Purchase order",
      "Delivery note",
      "Subcontract agreement",
      "Completion certificate",
      "Offer letter",
      "No objection letter",
    ])
      expect(names).toContain(wanted);
    expect(new Set(DESIGNS.map((d) => d.id)).size).toBe(DESIGNS.length);
    expect(DESIGNS.map((d) => d.name).join(" ")).not.toMatch(/starter|preset/i);
  });

  it("every canvas kind has a default design and the old factories still work", () => {
    for (const kind of DOCUMENT_KINDS) {
      const schema = createDefaultTemplateSchema(kind);
      expect(schema.kind).toBe(kind);
      expect(templateLayoutSchemaValidator.safeParse(schema).success).toBe(true);
    }
    expect(createCommercialTaxInvoiceSchema().kind).toBe("tax_invoice");
  });

  for (const design of DESIGNS) {
    describe(design.id, () => {
      const schema = designSchema(design);
      const text = JSON.stringify(schema) + design.name + design.description;

      it("validates and keeps its rows, blocks and ids unique", () => {
        const parsed = templateLayoutSchemaValidator.safeParse(schema);
        expect(parsed.success).toBe(true);
        expect(schema.rows.length).toBeGreaterThan(0);
        const rowIds = schema.rows.map((r) => r.id);
        expect(new Set(rowIds).size).toBe(rowIds.length);
        const blockIds = blocksOf(schema).map((b) => b.id);
        expect(new Set(blockIds).size).toBe(blockIds.length);
      });

      it("invents no company, bank or country content", () => {
        expect(text).not.toMatch(/emirates|al rook|arabtec|uae|dubai|abu dhabi|ajman|nnt|\bAED\b|iban\s*:?\s*[A-Z]{2}\d/i);
        const bank = blocksOf(schema).find((b) => b.type === "bank_details");
        if (bank?.type === "bank_details")
          expect([bank.accountName, bank.accountNumber, bank.iban, bank.bankName]).toEqual(["", "", "", ""]);
        expect(schema.pageConfig.watermark).toBeUndefined();
      });

      it("uses only known merge variables", () => {
        const known = new Set(TEMPLATE_VARIABLES.map((v) => v.key));
        const used = [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]!);
        for (const key of used) expect(known.has(key), key).toBe(true);
      });

      it("fits the document snapshot cap", () => {
        const bytes = schemaBytes(minimalLayout(schema));
        expect(bytes).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
        expect(layoutSnapshot(schema)).not.toBeNull();
      });

      it("prints from the canvas in the designed order and renders with real fonts", async () => {
        const spec = documentPdfSpec(org, documentFor(design, schema, "KWD"));
        const lines = printed(spec);
        if (!design.blank) {
          const party = at(lines, "Client Co");
          expect(party).toBeGreaterThanOrEqual(0);
          const table = at(lines, "TABLE:");
          const sign = at(lines, "____");
          const firstTable = blocksOf(schema).findIndex((b) => b.type === "dynamic_table");
          if (firstTable >= 0) {
            expect(table).toBeGreaterThan(party);
            const total = at(lines, /^(Total|Net certified|Order total|Contract value|Gross total|Balance|Payable Now)/);
            if (blocksOf(schema).some((b) => b.type === "waterfall_totals"))
              expect(total).toBeGreaterThan(table);
          }
          if (blocksOf(schema).some((b) => b.type === "signature_matrix")) {
            expect(sign).toBeGreaterThan(table >= 0 ? table : party);
            expect(sign).toBeGreaterThan(party);
          }
        }
        // the currency of every money line is the document's own
        const moneys = spec.blocks.filter((b) => b.type === "money");
        for (const m of moneys) expect(m.currency).toBe("KWD");
        // the document's notes and payment terms print only where the design has a notes or terms block
        const printedText = lines.join("\n");
        expect(printedText.includes("Note one"), "notes").toBe(hasNotesBlock(schema));
        expect(printedText.includes("Net 30"), "terms").toBe(hasTermsBlock(schema));
        const bytes = await renderPdfBytes({ ...spec, fonts });
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
      }, 30_000);
    });
  }

  it("only the designs that carry a terms block print payment terms: never a payment application, never a blank", () => {
    const withTerms = DESIGN_DEFS.filter((d) => hasTermsBlock(d.build())).map((d) => d.id);
    expect(withTerms).toEqual([
      "quotation",
      "classic_quote",
      "proposal",
      "boq_quote",
      "subcontractor_boq_quote",
      "purchase_order",
      "tax_invoice",
      "classic_invoice",
      "commercial_invoice",
      "subcontract_agreement",
      "offer_letter",
    ]);
    const withoutNotes = DESIGN_DEFS.filter((d) => !hasNotesBlock(d.build())).map((d) => d.id);
    expect(withoutNotes).toEqual(["ipc_payment_application"]);
    for (const blank of DESIGN_DEFS.filter((d) => d.blank))
      expect(hasTermsBlock(blank.build()), blank.id).toBe(false);
  });

  it("has a landscape payment application and distinct looks", () => {
    expect(designSchema("ipc_payment_application").pageConfig.orientation).toBe("landscape");
    const accents = new Set(
      DESIGN_DEFS.filter((d) => !d.blank).map((d) => d.build().brandConfig.accentColor),
    );
    expect(accents.size).toBeGreaterThanOrEqual(10);
  });
});

describe("tax invoice design", () => {
  const design = DESIGNS.find((d) => d.id === "tax_invoice")!;
  const schema = designSchema(design);

  it("prints the standard tax invoice fields", () => {
    const d = documentFor(design, schema);
    d.kind = "invoice";
    const spec = documentPdfSpec(org, d);
    const lines = printed(spec);
    const all = lines.join("\n");
    expect(spec.title).toBe("TAX INVOICE");
    expect(spec.reference).toContain("DOC-1");
    // supplier name, address and tax registration number (printed once in header branding)
    expect(spec.branding.name).toBe("Alpha Supplies");
    const brandingDetails = (spec.branding.details ?? []).join("\n");
    expect(brandingDetails).toContain("12 Main Road");
    expect(brandingDetails).toContain("Tax registration no.: 100200300");
    // recipient name and address
    expect(all).toContain("Recipient");
    expect(all).toContain("Client Co");
    expect(all).toContain("Client Street 5");
    // dates, line items with quantity and unit price, tax %, tax amount, total payable, terms, bank
    expect(all).toContain("Issue date: 2026-10-10");
    expect(all).toContain("Due date: 2026-11-10");
    const header = lines.find((l) => l.startsWith("TABLE:"))!;
    expect(header).toContain("Qty");
    expect(header).toContain("Unit price");
    expect(all).toContain("Tax amount (5%)");
    expect(all).toContain("Total payable");
    expect(all).toContain("Net 30");
    expect(all).toContain("Bank details");
    expect(all).toContain("IBAN 0000");
  });

  it("takes the tax percentage and the currency from the document", () => {
    const d = documentFor(design, schema, "JPY");
    d.kind = "invoice";
    d.taxPercent = 7.5;
    const spec = documentPdfSpec(org, d);
    const lines = printed(spec);
    expect(lines.join("\n")).toContain("Tax amount (7.5%)");
    expect(spec.blocks.filter((b) => b.type === "money").every((b) => b.currency === "JPY")).toBe(true);
  });
});

describe("subcontracting A4 portrait template pack", () => {
  const SUB_IDS = [
    "subcontractor_boq_quote",
    "tm_variation_quote",
    "subcontractor_progress_invoice",
    "tm_change_order_invoice",
    "aia_g702_g703_pay_app",
  ] as const;

  it("uses A4 portrait, fits snapshot limits, and resolves all merge variables without leftover tokens", () => {
    for (const id of SUB_IDS) {
      const schema = designSchema(id);
      expect(schema.pageConfig.size).toBe("A4");
      expect(schema.pageConfig.orientation).toBe("portrait");
      expect(schemaBytes(minimalLayout(schema))).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);

      const sampleCtx = sampleVariableContext(id.includes("quote") ? "quote" : "invoice", org);
      const renderedSample = resolveVariables(JSON.stringify(schema), sampleCtx);
      expect(renderedSample, id).not.toMatch(/\{\{[^}]+\}\}/);

      const draft = newDocument(org, id.includes("quote") ? "quote" : "invoice", "2026-11-15");
      draft.reference = "SUB-001";
      draft.dueDate = "2026-12-15" as typeof draft.dueDate;
      draft.project = "Tower B";
      draft.clientName = "Prime Builder Co";
      draft.clientTaxId = "29ABCDE1234F1Z5";
      draft.metaJson = {
        ...draft.metaJson,
        site_address: "Plot 12, Sector 5",
        subcontract_no: "SC-104",
        billing_period: "Nov 2026",
        variation_ref: "VO-07",
        previous_billed_minor: 250_000,
      };
      const liveCtx = buildVariableContext(org, draft);
      const resolvedLive = resolveVariables(JSON.stringify(schema), liveCtx);
      expect(resolvedLive, id).not.toMatch(/\{\{[^}]+\}\}/);
    }
  });

  it("hides subcontracting templates from Retail/Service workspaces and shows all 5 for Subcontractors", () => {
    const retailCtx = {
      modules: ["dashboard", "clients", "invoices", "payments", "sales", "price_book", "customer_accounts"],
      organization: { meta_json: {} },
    };
    const serviceCtx = {
      modules: ["dashboard", "clients", "quotes", "invoices", "payments"],
      organization: { meta_json: {} },
    };
    const subCtx = {
      modules: ["dashboard", "clients", "projects", "quotes", "invoices", "payment_applications"],
      organization: { meta_json: { features: { milestone_billing: true } } },
    };

    for (const ctx of [retailCtx, serviceCtx]) {
      const visibleIds = [
        ...designsForKind("quote", ctx),
        ...designsForKind("invoice", ctx),
      ].map((d) => d.id);
      for (const id of SUB_IDS) {
        expect(visibleIds, id).not.toContain(id);
      }
    }

    const subQuoteIds = designsForKind("quote", subCtx).map((d) => d.id);
    const subInvoiceIds = designsForKind("invoice", subCtx).map((d) => d.id);
    expect(subQuoteIds).toContain("subcontractor_boq_quote");
    expect(subQuoteIds).toContain("tm_variation_quote");
    expect(subInvoiceIds).toContain("subcontractor_progress_invoice");
    expect(subInvoiceIds).toContain("tm_change_order_invoice");
    expect(subInvoiceIds).toContain("aia_g702_g703_pay_app");
  });
});

describe("the title strip of the built-in designs on the standard page", () => {
  const stripDesigns = ["boq_quote", "commercial_invoice", "subcontract_agreement", "completion_certificate", "noc_letter"];

  it("prints the reference left, the title centred and the date right for every design that has the three-part layout", async () => {
    for (const id of stripDesigns) {
      const design = DESIGNS.find((d) => d.id === id)!;
      const schema = designSchema(design);
      expect(schema.pageConfig.chrome, id).toBeUndefined();
      const spec = documentPdfSpec(org, documentFor(design, schema));
      expect(spec.titleStrip, id).toMatchObject({ align: "center" });
      expect(spec.titleStrip?.left, id).toContain("DOC-1");
      expect(spec.titleStrip?.right, id).toContain("2026-10-10");
      // the date is in the strip, not printed a second time as a line
      expect(printed(spec), id).not.toContain(spec.titleStrip!.right!);
      const bytes = await renderPdfBytes({ ...spec, fonts });
      expect(new TextDecoder().decode(bytes.slice(0, 5)), id).toBe("%PDF-");
    }
  }, 60_000);

  it("leaves the designs with a left title layout, such as the tax invoice, printing the single title line", () => {
    const design = DESIGNS.find((d) => d.id === "tax_invoice")!;
    const d = documentFor(design, designSchema(design));
    d.kind = "invoice";
    const spec = documentPdfSpec(org, d);
    expect("titleStrip" in spec).toBe(false);
    expect(spec.reference).toContain("DOC-1");
  });
});

describe("classic invoice totals & non-zero charge safeguard", () => {
  it("prints non-zero tax, discount, shipping, adjustment, round off and retention on classic_invoice", () => {
    const design = DESIGNS.find((d) => d.id === "classic_invoice")!;
    const d = documentFor(design, designSchema(design));
    d.kind = "invoice";
    d.discountIsPercent = false;
    d.discountValue = 2;
    d.shippingCharges = 3;
    d.adjustment = 1.5;
    d.roundOff = -0.5;
    d.retentionPercent = 10;
    const spec = documentPdfSpec(org, d);
    const labels = printed(spec);
    expect(labels.some((l) => l.startsWith("Subtotal"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Discount"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Tax (5%)"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Shipping Charges"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Adjustment"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Round Off"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Retention (10%)"))).toBe(true);
    expect(labels.some((l) => l.startsWith("Balance Due"))).toBe(true);
  });

  it("auto-inserts non-zero shipping & round off even when a saved template only defines subtotal/tax/total", () => {
    const design = DESIGNS.find((d) => d.id === "tax_invoice")!;
    const minimalSchema = designSchema(design);
    for (const r of minimalSchema.rows) {
      for (const c of r.columns) {
        if (c.block.type === "waterfall_totals") {
          c.block.items = [
            { id: "sub", label: "Subtotal", kind: "subtotal", visible: true },
            { id: "tax", label: "Tax", kind: "tax", visible: true },
            { id: "bal", label: "Balance due", kind: "balance_due", visible: true },
          ];
        }
      }
    }
    const d = documentFor(design, minimalSchema);
    d.kind = "invoice";
    d.shippingCharges = 5;
    d.roundOff = 0.25;
    d.retentionPercent = 0;
    const spec = documentPdfSpec(org, d);
    const labels = printed(spec);
    expect(labels.indexOf("Shipping")).toBeGreaterThan(labels.indexOf("Tax (5%)"));
    expect(labels.indexOf("Round off")).toBeGreaterThan(labels.indexOf("Shipping"));
    expect(labels.indexOf("Balance due")).toBeGreaterThan(labels.indexOf("Round off"));
  });
});
