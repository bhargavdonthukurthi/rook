/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
import type { DocumentTemplateConfig } from "../template-customization";
import {
  createDefaultTemplateSchema,
  createCommercialTaxInvoiceSchema,
  type DocumentKind,
  type TemplateLayoutSchema,
  type DocumentTitleBlock,
  type DynamicTableBlock,
  type WaterfallTotalsBlock,
  type WaterfallItem,
  type SignatureMatrixBlock,
  type RichTextSectionBlock,
} from "./types/template-schema";

export interface StarterPresetV2 {
  id: string;
  name: string;
  description: string;
  icon: string;
  kind: DocumentKind;
  schema: TemplateLayoutSchema;
}

export function mapHeaderLayout(
  legacy?: "standard" | "modern" | "letterhead" | "minimal",
): "bilingual_3col" | "split_2col" | "banner_full" | "minimal_left" {
  switch (legacy) {
    case "modern":
      return "split_2col";
    case "letterhead":
      return "banner_full";
    case "minimal":
      return "minimal_left";
    case "standard":
    default:
      return "bilingual_3col";
  }
}

/**
 * Migrates a legacy DocumentTemplateConfig v1 to a full 2D TemplateLayoutSchema v2.
 */
export function migrateLegacyTemplateToV2(
  legacy?: Partial<DocumentTemplateConfig>,
  kind: DocumentKind | "invoice" | "letter" = "quote",
): TemplateLayoutSchema {
  const normalizedKind: DocumentKind =
    kind === "invoice"
      ? "tax_invoice"
      : kind === "letter"
        ? "noc_letter"
        : kind;
  const base = createDefaultTemplateSchema(normalizedKind);
  if (!legacy) return base;

  // 1. Brand Config
  if (legacy.accentColor) base.brandConfig.accentColor = legacy.accentColor;
  if (legacy.headerLayout)
    base.brandConfig.headerLayout = mapHeaderLayout(legacy.headerLayout);
  if (legacy.showLogo !== undefined) base.brandConfig.showLogo = legacy.showLogo;
  if (legacy.showArabicName !== undefined)
    base.brandConfig.showArabicName = legacy.showArabicName;
  if (legacy.showTagline !== undefined)
    base.brandConfig.showTagline = legacy.showTagline;
  if (legacy.showContactInfo !== undefined)
    base.brandConfig.showContactDetails = legacy.showContactInfo;
  if (legacy.showTaxId !== undefined)
    base.brandConfig.showTrn = legacy.showTaxId;
  if (legacy.showRegistration !== undefined)
    base.brandConfig.showCrn = legacy.showRegistration;

  // 2. Row blocks customizations
  for (const row of base.rows) {
    for (const col of row.columns) {
      const block = col.block;

      // Document Title
      if (block.type === "document_title" && legacy.documentTitle) {
        (block as DocumentTitleBlock).title = legacy.documentTitle;
      }

      // Dynamic Table
      if (block.type === "dynamic_table") {
        const table = block as DynamicTableBlock;
        if (legacy.tableDensity) table.density = legacy.tableDensity;
        if (legacy.tableGridStyle) table.gridStyle = legacy.tableGridStyle;
        if (legacy.tableHeaderStyle) table.headerStyle = legacy.tableHeaderStyle;
        if (legacy.showSubtotal !== undefined)
          table.showSubtotal = legacy.showSubtotal;
      }

      // Waterfall Totals
      if (block.type === "waterfall_totals") {
        const totals = block as WaterfallTotalsBlock;
        if (legacy.showRetention !== undefined) {
          const retItem = totals.items.find((i: WaterfallItem) => i.kind === "retention");
          if (retItem) retItem.visible = legacy.showRetention;
        }
        if (legacy.showTaxBreakdown !== undefined) {
          const vatItem = totals.items.find((i: WaterfallItem) => i.kind === "vat");
          if (vatItem) vatItem.visible = legacy.showTaxBreakdown;
        }
      }

      // Signatures
      if (block.type === "signature_matrix") {
        const sig = block as SignatureMatrixBlock;
        if (legacy.signatoryName || legacy.signatoryTitle || legacy.showStampBox !== undefined) {
          const mainCol = sig.columns[sig.columns.length - 1];
          if (mainCol) {
            if (legacy.signatoryName) mainCol.name = legacy.signatoryName;
            if (legacy.signatoryTitle) mainCol.designation = legacy.signatoryTitle;
            if (legacy.showStampBox !== undefined) mainCol.stamp = legacy.showStampBox;
          }
        }
      }

      // Notes & Terms
      if (block.type === "rich_text_section") {
        const rich = block as RichTextSectionBlock;
        if (rich.id === "rich_text_terms" && legacy.termsTitle) {
          rich.title = legacy.termsTitle;
        }
        if (rich.id === "rich_text_notes" && legacy.notesTitle) {
          rich.title = legacy.notesTitle;
        }
      }
    }
  }

  // 3. Hidden blocks visibility
  if (legacy.hiddenBlocks && legacy.hiddenBlocks.length > 0) {
    const hidden = new Set(legacy.hiddenBlocks);
    for (const row of base.rows) {
      for (const col of row.columns) {
        if (
          (col.block.type === "signature_matrix" && hidden.has("signatures")) ||
          (col.block.type === "rich_text_section" &&
            (hidden.has("terms") || hidden.has("notes"))) ||
          (col.block.type === "dynamic_table" && hidden.has("items")) ||
          (col.block.type === "waterfall_totals" && hidden.has("totals"))
        ) {
          row.visible = false;
        }
      }
    }
  }

  return base;
}

/* --------------------------------------------------- UAE Subcontractor Presets */

export const UAE_STARTER_PRESETS_V2: Record<string, StarterPresetV2> = {
  subcontractor_boq_quote: {
    id: "subcontractor_boq_quote",
    name: "UAE Subcontractor BOQ Quote",
    description: "Detailed Bill of Quantities with 10% retention, dual TRN, and bilingual header.",
    icon: "Building2",
    kind: "quote",
    schema: createDefaultTemplateSchema("quote"),
  },
  subcontractor_ipc: {
    id: "subcontractor_ipc",
    name: "10-Column Interim Payment Application (IPC)",
    description: "Subcontractor valuation tracking Contract Qty, Previous Qty, Current Qty, Cumulative Qty, Work %, and Advance/Retention recovery.",
    icon: "FileSpreadsheet",
    kind: "ipc_payment_app",
    schema: createDefaultTemplateSchema("ipc_payment_app"),
  },
  uae_tax_invoice: {
    id: "uae_tax_invoice",
    name: "Official UAE Tax Invoice",
    description: "FTA-compliant Tax Invoice with 15-digit TRN for Buyer and Seller, 5% VAT, and IBAN wire instructions.",
    icon: "Receipt",
    kind: "tax_invoice",
    schema: createDefaultTemplateSchema("tax_invoice"),
  },
  commercial_tax_invoice: {
    id: "commercial_tax_invoice",
    name: "Standard Commercial Tax Invoice",
    description: "Standard itemized invoice with Discount, 5% VAT, Shipping, Retention release date, and Balance Due Now.",
    icon: "Receipt",
    kind: "tax_invoice",
    schema: createCommercialTaxInvoiceSchema(),
  },
  formal_offer_letter: {
    id: "formal_offer_letter",
    name: "Formal Employment / Subcontract Offer Letter",
    description: "Table-free correspondence layout with letterhead branding, dynamic merge chips, and dual signatory matrix.",
    icon: "FileText",
    kind: "offer_letter",
    schema: createDefaultTemplateSchema("offer_letter"),
  },
  subcontract_agreement: {
    id: "subcontract_agreement",
    name: "Standard Subcontract Agreement",
    description: "Subcontract Agreement with milestone scope, payment schedule, retention terms, and dual signatory matrix.",
    icon: "FileCheck",
    kind: "subcontract_agreement",
    schema: createDefaultTemplateSchema("subcontract_agreement"),
  },
  completion_certificate: {
    id: "completion_certificate",
    name: "Handover & Job Completion Certificate",
    description: "Official Handover & Job Completion Certificate with punch-list sign-off and 3-party verification matrix.",
    icon: "Award",
    kind: "completion_certificate",
    schema: createDefaultTemplateSchema("completion_certificate"),
  },
  clean_service_quote: {
    id: "clean_service_quote",
    name: "Clean Consulting Proposal",
    description: "Minimal modern consulting layout with slate accents, milestone scope, and net-30 terms.",
    icon: "Briefcase",
    kind: "quote",
    schema: {
      ...createDefaultTemplateSchema("quote"),
      brandConfig: {
        accentColor: "#0284C7", // Sky blue
        secondaryTintColor: "#F0F9FF",
        headerLayout: "split_2col",
        showLogo: true,
        showArabicName: false,
        showTagline: true,
        showContactDetails: true,
        showTrn: true,
        trnLabel: "TRN:",
        showCrn: true,
        crnLabel: "CRN:",
      },
    },
  },
};

export function getPresetSchemaV2(presetId: string): TemplateLayoutSchema {
  const preset = UAE_STARTER_PRESETS_V2[presetId];
  return preset ? structuredClone(preset.schema) : createDefaultTemplateSchema("quote");
}
