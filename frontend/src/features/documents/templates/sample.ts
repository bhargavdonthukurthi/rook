import { documentDraft, type DocumentDraft } from "../../../domain/document";
import { customTable, type CustomTable } from "../../../domain/custom-table";
import {
  decimalMoney,
  exponentForCurrency,
  lineTotalMinor,
} from "../../../domain/money";
import { calendarToday, newDocument } from "../model";
import type { DocumentTemplateConfig } from "../template-customization";
import { LAYOUT_SNAPSHOT_KEY, minimalLayout } from "./document-design";
import { wantsLetterhead } from "./letterhead-rules";
import {
  SAMPLE_BANK_TEXT,
  SAMPLE_BANNER,
  SAMPLE_LINES,
  SAMPLE_NOTE,
  SAMPLE_REFERENCE,
  SAMPLE_RETENTION_PERCENT,
  SAMPLE_TAX_PERCENT,
  SAMPLE_TERMS,
} from "./sample-data";
import { sectionOfBlock } from "./section-order";
import type {
  DynamicTableBlock,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";
import {
  customFieldSampleContext,
  sampleVariableContext,
} from "./variables";
import {
  orgDefaultLayout,
  type TemplateKind,
  type TemplateOrg,
} from "./template-model";

/**
 * A sample document for the live template preview (rendered through the real `documentPdfSpec`).
 *
 * Sample data is limited to the CLIENT and the LINE ITEMS (clearly labelled "Sample ...") and a few figures. The
 * organization side is real: its own name, address, tax number and bank details appear only when the organization has
 * set them, and a blank organization field renders nothing. Nothing about the organization is ever invented
 * (AGENTS rule 16). The currency is the organization's own.
 *
 * The sample values themselves (lines, tax, notes, terms, bank text) live in `sample-data.ts`, which the editor canvas
 * reads too: one sample document for the canvas and for this preview.
 */

export { SAMPLE_REFERENCE };

/** What `newDocument` needs from the organization (an `Organization` fits). */
export type SampleOrg = TemplateOrg & {
  id: number;
  currency: string;
  meta_json: Record<string, unknown>;
  [key: string]: unknown;
};

export function sampleDraft(
  org: SampleOrg,
  kind: TemplateKind,
  today: string = calendarToday(),
): DocumentDraft {
  // The organization's own defaults (terms, due days, bank details, currency) come from the same code a new document uses.
  const baseKind = kind === "invoice" || kind === "receipt" ? "invoice" : "quote";
  const base = newDocument(org, baseKind, today);
  const isLetter = kind === "letter";
  return documentDraft({
    ...base,
    reference: isLetter ? "LTR-2026-001" : SAMPLE_REFERENCE,
    clientName: isLetter ? "Sample Recipient LLC" : "Sample Client",
    clientEmail: isLetter ? "recipient@example.com" : "sample.client@example.com",
    clientAddress: "Sample address, Sample city",
    clientTaxId: "100000000000003",
    project: "Sample project",
    subject: isLetter ? "Official Notice & Handover Agreement" : "Sample subject",
    notes: isLetter
      ? "Dear Sir/Madam,\n\nWe hereby submit this official correspondence regarding the referenced project. Please review and acknowledge receipt.\n\nSincerely,\nContracts Administration"
      : SAMPLE_NOTE,
    taxPercent: isLetter ? 0 : SAMPLE_TAX_PERCENT,
    retentionPercent: isLetter ? 0 : (base.retentionPercent || SAMPLE_RETENTION_PERCENT),
    items: isLetter
      ? []
      : SAMPLE_LINES.map((line) => ({ ...line, type: "standard" as const })),
  });
}

/** The blocks of the design that print (a hidden row prints nothing). */
function printedBlocks(layout: TemplateLayoutSchema): TemplateBlock[] {
  return layout.rows
    .filter((row) => row.visible !== false)
    .flatMap((row) => row.columns.map((column) => column.block));
}

const hasText = (html: string) => html.replace(/<[^>]*>/g, "").trim() !== "";

/**
 * A design with nothing in it but the company header and empty text sections (a Blank starter): its preview stays blank,
 * so the sample note and terms are not printed under its empty Notes block.
 */
function isBlankDesign(blocks: readonly TemplateBlock[]): boolean {
  return blocks.every(
    (block) =>
      block.type === "company_header" ||
      block.type === "spacer" ||
      block.type === "divider" ||
      (block.type === "rich_text_section" && !hasText(block.contentHtml)),
  );
}

/** What the canvas columns call the five columns of the standard item table (the same names `schema-to-pdf` reads). */
const COLUMN_NAMES: Record<string, string[]> = {
  sn: ["sn", "sno", "srno", "slno", "itemnumber", "itemno", "number", "no", "#"],
  description: ["description", "desc", "scope", "scopeofjob", "scopeofwork", "item", "itemdescription"],
  quantity: ["quantity", "qty"],
  rate: ["rate", "unitprice", "unitrate", "price"],
  amount: ["amount", "total", "linetotal"],
};

function columnRole(value: string): string | null {
  const name = value.toLowerCase().replace(/[^a-z0-9#]/g, "");
  return Object.keys(COLUMN_NAMES).find((role) => COLUMN_NAMES[role]!.includes(name)) ?? null;
}

/**
 * The sample items as a table that opens with a section banner (a heading row), for a design whose table prints banners.
 * The standard item table cannot hold a heading row, so the sample becomes a custom table with the design's own columns
 * (headings, widths) and the same lines, serials 1..n and plain decimals as the standard table. `null` when the design's
 * table has no quantity, rate and amount columns (the standard table is printed then).
 */
function bannerSampleTable(
  block: DynamicTableBlock,
  currency: string,
  hideHeaders: boolean,
): CustomTable | null {
  const exponent = exponentForCurrency(currency);
  const picked = block.columns
    .filter((column) => column.visible)
    .flatMap((column) => {
      const role = columnRole(column.key) ?? columnRole(column.label);
      return role ? [{ column, role }] : [];
    });
  const at = (role: string) => picked.findIndex((entry) => entry.role === role);
  if (at("quantity") < 0 || at("rate") < 0 || at("amount") < 0) return null;
  const total = picked.reduce((sum, { column }) => sum + Math.max(1, column.widthPct), 0);
  const cell = (role: string, index: number): string => {
    const line = SAMPLE_LINES[index]!;
    switch (role) {
      case "sn":
        return String(index + 1);
      case "description":
        return line.description;
      case "quantity":
        return String(line.quantity);
      case "rate":
        return decimalMoney(lineTotalMinor("flatFee", 1, line.unitPrice, exponent), exponent);
      default:
        return decimalMoney(
          lineTotalMinor("standard", line.quantity, line.unitPrice, exponent),
          exponent,
        );
    }
  };
  return customTable({
    headers: picked.map(({ column }) => column.header?.trim() || column.label),
    rows: [
      picked.map((_, column) => (column === 0 ? SAMPLE_BANNER : "<<")),
      ...SAMPLE_LINES.map((_, index) => picked.map(({ role }) => cell(role, index))),
    ],
    columnWidths: picked.map(({ column }) => (Math.max(1, column.widthPct) / total) * 100),
    amountColumnIndex: at("amount"),
    quantityColumnIndex: at("quantity"),
    rateColumnIndex: at("rate"),
    showSubtotal: true,
    showTotal: true,
    hideHeaders,
  });
}

/**
 * The effective PDF page layout used across gallery card thumbnails, the editor canvas, and Live Preview.
 * With a canvas design, the template's own page setting decides the letterhead: a design whose "Print on my letterhead"
 * is off and names no layout prints a plain page (`modern` when the org default is `letterhead`).
 */
export function effectivePreviewLayout(
  org: SampleOrg,
  template: {
    pdfLayout: string | null;
    layoutSchemaV2?: TemplateLayoutSchema;
  },
  baseLayout = "letterhead",
): string {
  const layout = minimalLayout(template.layoutSchemaV2);
  const fallback = orgDefaultLayout(org) ?? baseLayout;
  if (!layout) return template.pdfLayout ?? fallback;
  return (
    template.pdfLayout ??
    (wantsLetterhead({
      pageConfig: layout.pageConfig,
      pdfLayout: template.pdfLayout,
    })
      ? "letterhead"
      : fallback === "letterhead"
        ? "modern"
        : fallback)
  );
}

/** What record fixture the Studio PDF preview uses. */
export type PreviewDataPreset = "sample" | "full_charges" | "sparse";

/** The sample draft carrying a template's design and page layout, ready for `documentPdfSpec(org, draft)`. */
export function previewDraft(
  org: SampleOrg,
  kind: TemplateKind,
  template: {
    config: DocumentTemplateConfig;
    pdfLayout: string | null;
    /** The editor's live canvas design; the preview prints from it (as a document with that design would). */
    layoutSchemaV2?: TemplateLayoutSchema;
  },
  today?: string,
  preset: PreviewDataPreset = "sample",
): DocumentDraft {
  const base = sampleDraft(org, kind, today);
  const layout = minimalLayout(template.layoutSchemaV2);
  const samples = sampleVariableContext(kind, org, layout);
  const sampleCustomValues = Object.fromEntries(
    Object.entries(customFieldSampleContext(layout)).map(([k, v]) => [
      k.replace(/^custom\./, ""),
      v,
    ]),
  );
  const config = structuredClone(template.config);
  const blocks = layout ? printedBlocks(layout) : [];
  // A document prints its notes, terms and bank text only where the design has the block (see `schema-to-pdf`), so the
  // sample text shows exactly where the design has one. A Blank starter (header and empty text only) stays blank.
  const filled = layout !== null && !isBlankDesign(blocks);
  const hasNotes =
    filled &&
    blocks.some((block) => block.type === "rich_text_section" && sectionOfBlock(block) === "notes");
  const hasTerms =
    filled &&
    blocks.some(
      (block) =>
        block.type === "payment_terms" ||
        (block.type === "rich_text_section" && sectionOfBlock(block) === "terms"),
    );
  const hasBank = filled && blocks.some((block) => block.type === "bank_details");
  const orgBankRaw = (org as Record<string, unknown>).bank_details;
  const orgBank = typeof orgBankRaw === "string" ? orgBankRaw.trim() : "";
  const tableBlock = blocks.find(
    (block): block is DynamicTableBlock => block.type === "dynamic_table",
  );
  const banner =
    tableBlock?.bannerRows === true
      ? bannerSampleTable(tableBlock, base.currencyCode, config.hideTableHeaders)
      : null;
  const presetPatch: Partial<DocumentDraft> =
    preset === "full_charges"
      ? {
          discountIsPercent: true,
          discountValue: 5,
          shippingCharges: 150,
          adjustment: -25,
          roundOff: 0.5,
        }
      : preset === "sparse"
        ? {
            clientEmail: "",
            clientTaxId: "",
            project: "",
            subject: "",
            notes: "",
            taxPercent: 0,
            retentionPercent: 0,
          }
        : {};
  return {
    ...base,
    ...presetPatch,
    pdfLayout: effectivePreviewLayout(org, template, base.pdfLayout),
    hideTableHeaders: config.hideTableHeaders,
    // A preview of a canvas design prints ONLY that design's own blocks: the sample note, the terms (the organization's,
    // else the sample's) and the bank text (the organization's, else the sample's) go to the blocks the design has, and a
    // design without such a block prints none of them. A block with its own text still prints it.
    ...(layout
      ? {
          notes:
            preset === "sparse"
              ? ""
              : hasNotes
                ? base.notes
                : "",
          paymentTerms: hasTerms ? base.paymentTerms.trim() || SAMPLE_TERMS : "",
          bankDetails: hasBank
            ? base.bankDetails.trim() || orgBank || SAMPLE_BANK_TEXT
            : base.bankDetails,
        }
      : {}),
    // A table with section banners cannot be the standard item table: the sample opens with a banner row.
    ...(banner ? { isCustomTable: true, customTable: banner } : {}),
    // `documentPdfSpec` reads the document's own flag for the subtotal line, so the template's choice is copied into it
    // exactly as the old studio did on apply (a quote otherwise defaults to no subtotal whatever the template says).
    showSubtotal: config.showSubtotal,
    metaJson: {
      ...base.metaJson,
      template_customization: config,
      hide_table_headers: config.hideTableHeaders,
      ...(layout
        ? {
            [LAYOUT_SNAPSHOT_KEY]: layout,
            // Sample values for the canvas fields a plain sample document does not hold.
            roster_is_sample: true,
            ...(Object.keys(sampleCustomValues).length > 0
              ? { custom_values: sampleCustomValues }
              : {}),
            valuation_period: samples["doc.valuation_period"],
            contract_ref: samples["doc.contract_ref"],
            plot_number: samples["project.plot_number"],
            consultant: samples["project.consultant"],
          }
        : {}),
    },
  };
}
