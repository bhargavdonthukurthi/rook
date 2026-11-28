import type { Organization } from "../../api/contracts";

export type HeaderLayout = "standard" | "modern" | "letterhead" | "minimal";
export type TableHeaderStyle = "solid" | "charcoal" | "subtle" | "clean";
export type TableGridStyle = "bordered" | "horizontal" | "minimal";
export type TableDensity = "compact" | "standard" | "relaxed";
export type TotalsStyle = "boxed" | "inline";

export type TemplateBlockId =
  | "header"
  | "meta"
  | "recipient"
  | "scope"
  | "items"
  | "notes"
  | "terms"
  | "totals"
  | "signatures";

export interface TemplateBlockInfo {
  id: TemplateBlockId;
  label: string;
  description: string;
  icon: string;
  canHide: boolean;
}

export const TEMPLATE_BLOCKS: TemplateBlockInfo[] = [
  {
    id: "header",
    label: "Company Branding & From",
    description: "Organization logo, legal name, tagline, and TRN badge",
    icon: "Building2",
    canHide: false,
  },
  {
    id: "meta",
    label: "Document Details & Dates",
    description: "Reference #, issue date, due date, and currency",
    icon: "Calendar",
    canHide: false,
  },
  {
    id: "recipient",
    label: "Billed To / Customer",
    description: "Recipient name, billing address, contact email, and salutation",
    icon: "User",
    canHide: false,
  },
  {
    id: "scope",
    label: "Project & Scope Reference",
    description: "Subject / work description, project tag, and PO / tender #",
    icon: "Briefcase",
    canHide: true,
  },
  {
    id: "items",
    label: "Line Items & BOQ Schedule",
    description: "Itemized services table or multi-column bill of quantities",
    icon: "Table",
    canHide: false,
  },
  {
    id: "notes",
    label: "Customer Notes & Remarks",
    description: "Customer instructions, special remarks, and comments",
    icon: "FileText",
    canHide: true,
  },
  {
    id: "terms",
    label: "Payment Terms & Bank Details",
    description: "Commercial payment terms, wire transfer instructions",
    icon: "CreditCard",
    canHide: true,
  },
  {
    id: "totals",
    label: "Financial Summary & Retention",
    description: "Subtotal, tax breakdown, retention withheld, and balance",
    icon: "Calculator",
    canHide: false,
  },
  {
    id: "signatures",
    label: "Signatory & Official Seal",
    description: "Authorized signatory line and contractor seal/stamp box",
    icon: "PenTool",
    canHide: true,
  },
];

export const DEFAULT_BLOCK_ORDER: TemplateBlockId[] = [
  "header",
  "meta",
  "recipient",
  "scope",
  "items",
  "notes",
  "terms",
  "totals",
  "signatures",
];

export interface DocumentTemplateConfig {
  /** The preset this design started from (`TEMPLATE_PRESETS` id), so the editor can show the template that was chosen. */
  presetId?: string;
  accentColor: string;
  headerLayout: HeaderLayout;
  documentTitle: string;
  referencePrefix: string;
  recipientPrefix: string;

  // Header & Branding Toggles
  showLogo: boolean;
  showArabicName: boolean;
  showTaxId: boolean;
  showRegistration: boolean;
  showContactInfo: boolean;
  showTagline: boolean;

  // Recipient / Client Block Toggles
  showClientAddress: boolean;
  showClientEmail: boolean;
  showProject: boolean;
  showSubject: boolean;

  // Table Styling
  tableHeaderStyle: TableHeaderStyle;
  tableGridStyle: TableGridStyle;
  tableDensity: TableDensity;
  hideTableHeaders: boolean;

  // Financial Totals
  totalsStyle: TotalsStyle;
  showSubtotal: boolean;
  showTaxBreakdown: boolean;
  showRetention: boolean;

  // Footer & Signatures
  notesTitle: string;
  termsTitle: string;
  showBankDetails: boolean;
  showSignatoryBlock: boolean;
  signatoryName: string;
  signatoryTitle: string;
  showStampBox: boolean;
  stampBoxLabel: string;
  footerNote: string;

  // Drag and Drop Block Structure
  blockOrder?: TemplateBlockId[];
  hiddenBlocks?: TemplateBlockId[];

  // Page controls the PDF honours. Absent means the page layout's own margins, portrait and no watermark.
  pageMarginsMm?: { top: number; right: number; bottom: number; left: number };
  pageOrientation?: "portrait" | "landscape";
  watermarkText?: string;
}

/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
export const DEFAULT_TEMPLATE_CONFIG: DocumentTemplateConfig = {
  accentColor: "#0f766e", // Teal
  headerLayout: "standard",
  documentTitle: "",
  referencePrefix: "Ref:",
  recipientPrefix: "To,",

  showLogo: true,
  showArabicName: true,
  showTaxId: true,
  showRegistration: true,
  showContactInfo: true,
  showTagline: true,

  showClientAddress: true,
  showClientEmail: true,
  showProject: true,
  showSubject: true,

  tableHeaderStyle: "charcoal",
  tableGridStyle: "bordered",
  tableDensity: "standard",
  hideTableHeaders: false,

  totalsStyle: "boxed",
  showSubtotal: true,
  showTaxBreakdown: true,
  showRetention: true,

  notesTitle: "Notes & Remarks",
  termsTitle: "Commercial & Payment Terms",
  showBankDetails: true,
  showSignatoryBlock: false,
  signatoryName: "Authorized Signatory",
  signatoryTitle: "Managing Director",
  showStampBox: false,
  stampBoxLabel: "Official Company Stamp",
  footerNote: "",

  blockOrder: DEFAULT_BLOCK_ORDER,
  hiddenBlocks: [],
};

export const TEMPLATE_PRESETS: {
  id: string;
  name: string;
  icon: string;
  description: string;
  config: Partial<DocumentTemplateConfig>;
}[] = [
  {
    id: "classic_corporate",
    name: "Classic Corporate",
    icon: "Building2",
    description: "Formal structure, navy accents, boxed totals, and authorized signatory line.",
    config: {
      accentColor: "#1e3a8a",
      headerLayout: "standard",
      tableHeaderStyle: "solid",
      tableGridStyle: "bordered",
      tableDensity: "standard",
      totalsStyle: "boxed",
      showSignatoryBlock: true,
      blockOrder: [
        "header",
        "meta",
        "recipient",
        "scope",
        "items",
        "totals",
        "terms",
        "notes",
        "signatures",
      ],
    },
  },
  {
    id: "construction_subcontractor",
    name: "Subcontracting & BOQ",
    icon: "HardHat",
    description: "Tailored for construction, milestone billing, retention withholding, and stamp seal.",
    config: {
      accentColor: "#b45309",
      headerLayout: "standard",
      documentTitle: "QUOTATION / BOQ",
      tableHeaderStyle: "charcoal",
      tableGridStyle: "bordered",
      tableDensity: "compact",
      totalsStyle: "boxed",
      showRetention: true,
      showSignatoryBlock: true,
      signatoryName: "Project Director",
      signatoryTitle: "Contracts & Commercial Department",
      showStampBox: true,
      stampBoxLabel: "Contractor Seal & Stamp",
      blockOrder: [
        "header",
        "meta",
        "scope",
        "recipient",
        "items",
        "totals",
        "terms",
        "notes",
        "signatures",
      ],
    },
  },
  {
    id: "modern_agency",
    name: "Modern Digital Agency",
    icon: "Palette",
    description: "High-density clean typography, teal brand accents, and streamlined horizontal table.",
    config: {
      accentColor: "#0f766e",
      headerLayout: "modern",
      tableHeaderStyle: "subtle",
      tableGridStyle: "horizontal",
      tableDensity: "relaxed",
      totalsStyle: "inline",
      showSignatoryBlock: false,
      blockOrder: [
        "header",
        "meta",
        "recipient",
        "scope",
        "items",
        "totals",
        "terms",
        "notes",
      ],
    },
  },
  {
    id: "clean_minimal",
    name: "Clean Minimalist",
    icon: "FileCheck",
    description: "Distraction-free black & white typography with borderless itemized list.",
    config: {
      accentColor: "#374151",
      headerLayout: "minimal",
      tableHeaderStyle: "clean",
      tableGridStyle: "minimal",
      tableDensity: "compact",
      totalsStyle: "inline",
      showSignatoryBlock: false,
      blockOrder: [
        "header",
        "meta",
        "recipient",
        "scope",
        "items",
        "totals",
        "terms",
        "notes",
      ],
    },
  },
  {
    id: "letterhead",
    name: "Official Letterhead",
    icon: "FileText",
    description: "Reserved margins designed specifically for pre-printed or digital letterhead PDF/images.",
    config: {
      accentColor: "#000000",
      headerLayout: "letterhead",
      tableHeaderStyle: "charcoal",
      tableGridStyle: "bordered",
      totalsStyle: "boxed",
      showLogo: false,
      showContactInfo: false,
      blockOrder: [
        "header",
        "meta",
        "recipient",
        "scope",
        "items",
        "totals",
        "terms",
        "notes",
        "signatures",
      ],
    },
  },
];
/* eslint-enable local/feature-policy */

/** Text fields that fall back to the default wording when left blank, as the PDF prints them. */
const TEXT_FALLBACK_KEYS = [
  "referencePrefix",
  "recipientPrefix",
  "notesTitle",
  "termsTitle",
  "signatoryName",
  "signatoryTitle",
  "stampBoxLabel",
] as const;

/** Default heading of a document kind: the PDF title and the preview title when none is typed. */
export function defaultDocumentTitle(
  kind: "quote" | "invoice" | "receipt" | "letter",
): string {
  if (kind === "invoice") return "TAX INVOICE";
  if (kind === "receipt") return "SALES RECEIPT";
  if (kind === "letter") return "OFFICIAL LETTER";
  return "QUOTATION";
}

/**
 * Complete design for a preset. Every field starts from the defaults, so nothing of the previously applied design
 * (logo off, stamp label, signatory, density ...) leaks into the chosen one. A preset's own `documentTitle` is its
 * quote heading ("QUOTATION / BOQ"); an invoice keeps the invoice heading.
 */
export function presetConfig(
  presetId: string,
  kind: "quote" | "invoice" | "receipt" | "letter" = "quote",
): DocumentTemplateConfig | null {
  const preset = TEMPLATE_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  return {
    ...DEFAULT_TEMPLATE_CONFIG,
    ...preset.config,
    presetId: preset.id,
    documentTitle:
      kind === "quote" && preset.config.documentTitle
        ? preset.config.documentTitle
        : defaultDocumentTitle(kind),
    blockOrder: [...(preset.config.blockOrder ?? DEFAULT_BLOCK_ORDER)],
    hiddenBlocks: [...(preset.config.hiddenBlocks ?? [])],
  };
}

/** Preset ids that are also `pdf_layout` values: choosing such a template selects its own page layout. */
const PRESET_PDF_LAYOUTS: readonly string[] = [
  "classic_corporate",
  "construction_subcontractor",
  "letterhead",
];
export function presetPdfLayout(presetId: string): string | undefined {
  return PRESET_PDF_LAYOUTS.includes(presetId) ? presetId : undefined;
}

/** Read template config from document metaJson, falling back to organization or defaults. */
export function getTemplateConfig(
  metaJson?: Record<string, unknown> | null,
  org?: Organization | null,
  kind: "quote" | "invoice" | "receipt" | "letter" = "quote",
): DocumentTemplateConfig {
  const raw = metaJson?.template_customization;
  const saved: Partial<DocumentTemplateConfig> =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Partial<DocumentTemplateConfig>)
      : {};
  // A missing or null saved value never overwrites a default.
  const present = Object.fromEntries(
    Object.entries(saved).filter(([, value]) => value != null),
  ) as Partial<DocumentTemplateConfig>;
  const rawColor =
    saved.accentColor ||
    (typeof org?.brand_color === "string" ? org.brand_color : null) ||
    DEFAULT_TEMPLATE_CONFIG.accentColor;
  const accentColor =
    typeof rawColor === "string" && rawColor.trim()
      ? `#${rawColor.trim().replace(/^#/, "")}`
      : DEFAULT_TEMPLATE_CONFIG.accentColor;

  const blockOrder =
    Array.isArray(saved.blockOrder) && saved.blockOrder.length > 0
      ? saved.blockOrder
      : DEFAULT_BLOCK_ORDER;

  const hiddenBlocks = Array.isArray(saved.hiddenBlocks)
    ? saved.hiddenBlocks
    : [];

  const config: DocumentTemplateConfig = {
    ...DEFAULT_TEMPLATE_CONFIG,
    ...present,
    documentTitle:
      (typeof saved.documentTitle === "string" && saved.documentTitle.trim()) ||
      defaultDocumentTitle(kind),
    accentColor,
    blockOrder,
    hiddenBlocks,
  };
  for (const key of TEXT_FALLBACK_KEYS) {
    const value = present[key];
    if (typeof value !== "string" || !value.trim())
      config[key] = DEFAULT_TEMPLATE_CONFIG[key];
  }
  return config;
}
