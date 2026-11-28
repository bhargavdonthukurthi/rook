import { documentDraft, type DocumentDraft } from "../../../domain/document";
import { calendarToday, newDocument } from "../model";
import type { DocumentTemplateConfig } from "../template-customization";
import { LAYOUT_SNAPSHOT_KEY, minimalLayout } from "./document-design";
import type { TemplateLayoutSchema } from "./types/template-schema";
import { sampleVariableContext } from "./variables";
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
 */

export const SAMPLE_REFERENCE = "SAMPLE-001";

/** Whole major units, so a sample total is exact in any currency exponent (JPY 0, AED 2, KWD 3). */
const SAMPLE_LINES = [
  { description: "Sample item 1", quantity: 2, unitPrice: 1500 },
  { description: "Sample item 2", quantity: 1, unitPrice: 800 },
  { description: "Sample item 3", quantity: 4, unitPrice: 250 },
] as const;

const SAMPLE_TAX_PERCENT = 5;
const SAMPLE_RETENTION_PERCENT = 5;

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
      : "Sample note for the customer.",
    taxPercent: isLetter ? 0 : SAMPLE_TAX_PERCENT,
    retentionPercent: isLetter ? 0 : (base.retentionPercent || SAMPLE_RETENTION_PERCENT),
    items: isLetter
      ? []
      : SAMPLE_LINES.map((line) => ({ ...line, type: "standard" as const })),
  });
}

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
): DocumentDraft {
  const base = sampleDraft(org, kind, today);
  const layout = minimalLayout(template.layoutSchemaV2);
  const samples = sampleVariableContext(kind);
  const config = structuredClone(template.config);
  return {
    ...base,
    // A design for a letterhead page asks for it itself; otherwise the organization's default layout applies.
    pdfLayout:
      template.pdfLayout ??
      (layout?.pageConfig.isPreprintedLetterhead ? "letterhead" : null) ??
      orgDefaultLayout(org) ??
      base.pdfLayout,
    hideTableHeaders: config.hideTableHeaders,
    // A preview of a canvas design prints ONLY that design's own blocks. The sample note and the organization's default
    // payment terms would otherwise appear under an empty Notes or terms block (a Blank starter would not be blank).
    // A block with its own text still prints it, and a design with no such block prints neither (see `schema-to-pdf`).
    ...(layout ? { notes: "", paymentTerms: "" } : {}),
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
            valuation_period: samples["doc.valuation_period"],
            contract_ref: samples["doc.contract_ref"],
            plot_number: samples["project.plot_number"],
            consultant: samples["project.consultant"],
          }
        : {}),
    },
  };
}
