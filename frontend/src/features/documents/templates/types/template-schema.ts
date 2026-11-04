import { z } from "zod";

export const DOCUMENT_KINDS = [
  "quote",
  "tax_invoice",
  "ipc_payment_app",
  "purchase_order",
  "delivery_note",
  "subcontract_agreement",
  "completion_certificate",
  "offer_letter",
  "noc_letter",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/* ------------------------------------------------------------- Page Config */

export interface WatermarkConfig {
  enabled: boolean;
  url?: string;
  opacityPct: number;
}

export const watermarkConfigSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().optional(),
  opacityPct: z.number().min(0).max(100).default(6),
});

export interface PageConfig {
  size: "A4" | "LETTER";
  orientation: "portrait" | "landscape";
  isPreprintedLetterhead: boolean;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  backgroundStationeryUrl?: string;
  backgroundWatermarkUrl?: string;
  watermark?: WatermarkConfig;
  fontFamilyEn: "Inter" | "Plus Jakarta Sans" | "Roboto" | "Times New Roman";
  fontFamilyAr: "Cairo" | "Tajawal" | "Noto Naskh Arabic";
  baseFontSizePt: 9 | 10 | 11;
}

export const pageConfigSchema = z.object({
  size: z.enum(["A4", "LETTER"]).default("A4"),
  orientation: z.enum(["portrait", "landscape"]).default("portrait"),
  isPreprintedLetterhead: z.boolean().default(false),
  marginsMm: z.object({
    top: z.number().min(0).max(50).default(15),
    right: z.number().min(0).max(50).default(15),
    bottom: z.number().min(0).max(50).default(15),
    left: z.number().min(0).max(50).default(15),
  }),
  backgroundStationeryUrl: z.string().optional(),
  backgroundWatermarkUrl: z.string().optional(),
  watermark: watermarkConfigSchema.optional(),
  fontFamilyEn: z
    .enum(["Inter", "Plus Jakarta Sans", "Roboto", "Times New Roman"])
    .default("Inter"),
  fontFamilyAr: z
    .enum(["Cairo", "Tajawal", "Noto Naskh Arabic"])
    .default("Cairo"),
  baseFontSizePt: z.union([z.literal(9), z.literal(10), z.literal(11)]).default(10),
});

/* ------------------------------------------------------------ Brand Config */

export interface BrandConfig {
  accentColor: string; // e.g. "#0F172A"
  secondaryTintColor: string; // e.g. "#F8FAFC"
  headerLayout: "bilingual_3col" | "split_2col" | "banner_full" | "minimal_left";
  showLogo: boolean;
  showArabicName: boolean;
  showTagline: boolean;
  showContactDetails: boolean;
  showTrn: boolean;
  trnLabel: string; // Default: "TRN:"
  showCrn: boolean;
  crnLabel: string; // Default: "License / CRN:"
}

export const brandConfigSchema = z.object({
  accentColor: z.string().regex(/^#?[0-9a-fA-F]{6}$/).default("#0F172A"),
  secondaryTintColor: z.string().regex(/^#?[0-9a-fA-F]{6}$/).default("#F8FAFC"),
  headerLayout: z
    .enum(["bilingual_3col", "split_2col", "banner_full", "minimal_left"])
    .default("bilingual_3col"),
  showLogo: z.boolean().default(true),
  showArabicName: z.boolean().default(true),
  showTagline: z.boolean().default(true),
  showContactDetails: z.boolean().default(true),
  showTrn: z.boolean().default(true),
  trnLabel: z.string().default("TRN:"),
  showCrn: z.boolean().default(true),
  crnLabel: z.string().default("License / CRN:"),
});

/* --------------------------------------------------- 8 Universal Atomic Blocks */

// 1. CompanyHeaderBlock
export interface CompanyHeaderBlock {
  type: "company_header";
  id: string;
  settings?: {
    showLogo?: boolean;
    showArabicName?: boolean;
    showTagline?: boolean;
    showContactDetails?: boolean;
    showTrn?: boolean;
    showCrn?: boolean;
  };
}

const companyHeaderBlockSchema = z.object({
  type: z.literal("company_header"),
  id: z.string(),
  settings: z
    .object({
      showLogo: z.boolean().optional(),
      showArabicName: z.boolean().optional(),
      showTagline: z.boolean().optional(),
      showContactDetails: z.boolean().optional(),
      showTrn: z.boolean().optional(),
      showCrn: z.boolean().optional(),
    })
    .optional(),
});

// 2. DocumentTitleBlock
export type TitleLayoutStyle =
  | "left_title_badge_right"
  | "center_title_ref_left_date_right"
  | "center_title_only"
  | "left_title_only";

export interface DocumentTitleBlock {
  type: "document_title";
  id: string;
  title: string;
  subtitle?: string;
  showReferenceBadge?: boolean;
  referenceLabel?: string;
  layoutStyle?: TitleLayoutStyle;
  underline?: boolean;
  showDate?: boolean;
  dateLabel?: string;
}

const documentTitleBlockSchema = z.object({
  type: z.literal("document_title"),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  showReferenceBadge: z.boolean().optional(),
  referenceLabel: z.string().optional(),
  layoutStyle: z
    .enum([
      "left_title_badge_right",
      "center_title_ref_left_date_right",
      "center_title_only",
      "left_title_only",
    ])
    .optional(),
  underline: z.boolean().optional(),
  showDate: z.boolean().optional(),
  dateLabel: z.string().optional(),
});

// 3. PartyCardBlock
export interface PartyCardBlock {
  type: "party_card";
  id: string;
  title?: string;
  partyType: "client" | "contractor" | "vendor" | "custom";
  showAddress?: boolean;
  showEmail?: boolean;
  showPhone?: boolean;
  showTrn?: boolean;
  customPartyName?: string;
}

const partyCardBlockSchema = z.object({
  type: z.literal("party_card"),
  id: z.string(),
  title: z.string().optional(),
  partyType: z.enum(["client", "contractor", "vendor", "custom"]).default("client"),
  showAddress: z.boolean().optional(),
  showEmail: z.boolean().optional(),
  showPhone: z.boolean().optional(),
  showTrn: z.boolean().optional(),
  customPartyName: z.string().optional(),
});

// 4. KeyValueGridBlock
export interface KeyValuePair {
  label: string;
  value: string;
}

export interface KeyValueGridBlock {
  type: "key_value_grid";
  id: string;
  pairs: KeyValuePair[];
}

const keyValueGridBlockSchema = z.object({
  type: z.literal("key_value_grid"),
  id: z.string(),
  pairs: z.array(
    z.object({
      label: z.string(),
      value: z.string(),
    }),
  ),
});

// 5. RichTextSectionBlock
export interface RichTextSectionBlock {
  type: "rich_text_section";
  id: string;
  title?: string;
  contentHtml: string;
}

const richTextSectionBlockSchema = z.object({
  type: z.literal("rich_text_section"),
  id: z.string(),
  title: z.string().optional(),
  contentHtml: z.string(),
});

// 6. DynamicTableBlock
export interface TableColumnDef {
  id: string;
  label: string;
  key: string;
  widthPct: number;
  align: "left" | "center" | "right";
  visible: boolean;
  formula?: string; // e.g. "quantity * rate" or "prev_qty + curr_qty"
}

export interface DynamicTableBlock {
  type: "dynamic_table";
  id: string;
  columns: TableColumnDef[];
  density: "compact" | "standard" | "relaxed";
  gridStyle: "bordered" | "horizontal" | "minimal";
  headerStyle: "solid" | "charcoal" | "subtle" | "clean";
  showSubtotal?: boolean;
  hasSectionHeaders?: boolean;
  isProgressValuation?: boolean;
}

const dynamicTableBlockSchema = z.object({
  type: z.literal("dynamic_table"),
  id: z.string(),
  columns: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      key: z.string(),
      widthPct: z.number(),
      align: z.enum(["left", "center", "right"]),
      visible: z.boolean(),
      formula: z.string().optional(),
    }),
  ),
  density: z.enum(["compact", "standard", "relaxed"]).default("standard"),
  gridStyle: z.enum(["bordered", "horizontal", "minimal"]).default("bordered"),
  headerStyle: z.enum(["solid", "charcoal", "subtle", "clean"]).default("solid"),
  showSubtotal: z.boolean().optional(),
  hasSectionHeaders: z.boolean().optional(),
  isProgressValuation: z.boolean().optional(),
});

// 7. WaterfallTotalsBlock
export type WaterfallItemKind =
  | "subtotal"
  | "advance_recovery"
  | "retention"
  | "previously_certified"
  | "vat"
  | "grand_total"
  | "custom";

export interface WaterfallItem {
  id: string;
  label: string;
  kind: WaterfallItemKind;
  visible: boolean;
  percent?: number;
  customValue?: number;
}

export interface WaterfallTotalsBlock {
  type: "waterfall_totals";
  id: string;
  items: WaterfallItem[];
  showAmountInWords?: boolean;
  currency?: string;
}

const waterfallTotalsBlockSchema = z.object({
  type: z.literal("waterfall_totals"),
  id: z.string(),
  items: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      kind: z.enum([
        "subtotal",
        "advance_recovery",
        "retention",
        "previously_certified",
        "vat",
        "grand_total",
        "custom",
      ]),
      visible: z.boolean(),
      percent: z.number().optional(),
      customValue: z.number().optional(),
    }),
  ),
  showAmountInWords: z.boolean().optional(),
  currency: z.string().optional(),
});

// 8. SignatureMatrixBlock
export interface SignatureColumn {
  label: string;
  name?: string;
  designation?: string;
  date?: boolean;
  stamp?: boolean;
}

export interface SignatureMatrixBlock {
  type: "signature_matrix";
  id: string;
  columns: SignatureColumn[];
}

const signatureMatrixBlockSchema = z.object({
  type: z.literal("signature_matrix"),
  id: z.string(),
  columns: z.array(
    z.object({
      label: z.string(),
      name: z.string().optional(),
      designation: z.string().optional(),
      date: z.boolean().optional(),
      stamp: z.boolean().optional(),
    }),
  ),
});

// 9. BankDetailsBlock
export interface BankDetailsBlock {
  type: "bank_details";
  id: string;
  title?: string;
  accountName: string;
  accountNumber: string;
  iban: string;
  bankName: string;
  branch?: string;
  swiftCode?: string;
}

export const bankDetailsBlockSchema = z.object({
  type: z.literal("bank_details"),
  id: z.string(),
  title: z.string().optional(),
  accountName: z.string(),
  accountNumber: z.string(),
  iban: z.string(),
  bankName: z.string(),
  branch: z.string().optional(),
  swiftCode: z.string().optional(),
});

// 10. PaymentTermsBlock
export interface PaymentTermsBlock {
  type: "payment_terms";
  id: string;
  title?: string;
  terms: string[];
}

export const paymentTermsBlockSchema = z.object({
  type: z.literal("payment_terms"),
  id: z.string(),
  title: z.string().optional(),
  terms: z.array(z.string()),
});

/* ------------------------------------------------------------- TemplateBlock */

export type TemplateBlock =
  | CompanyHeaderBlock
  | DocumentTitleBlock
  | PartyCardBlock
  | KeyValueGridBlock
  | RichTextSectionBlock
  | DynamicTableBlock
  | WaterfallTotalsBlock
  | SignatureMatrixBlock
  | BankDetailsBlock
  | PaymentTermsBlock;

export const templateBlockSchema = z.discriminatedUnion("type", [
  companyHeaderBlockSchema,
  documentTitleBlockSchema,
  partyCardBlockSchema,
  keyValueGridBlockSchema,
  richTextSectionBlockSchema,
  dynamicTableBlockSchema,
  waterfallTotalsBlockSchema,
  signatureMatrixBlockSchema,
  bankDetailsBlockSchema,
  paymentTermsBlockSchema,
]);

/* ------------------------------------------------------------- 2D Grid Row */

export interface GridColumn {
  id: string;
  widthPct: number; // e.g. 100 or [55, 45]
  block: TemplateBlock;
}

export interface LayoutGridRow {
  id: string;
  visible: boolean;
  pageBreakBefore?: boolean;
  columns: GridColumn[];
}

export const gridColumnSchema = z.object({
  id: z.string(),
  widthPct: z.number().min(5).max(100),
  block: templateBlockSchema,
});

export const layoutGridRowSchema = z.object({
  id: z.string(),
  visible: z.boolean().default(true),
  pageBreakBefore: z.boolean().optional(),
  columns: z.array(gridColumnSchema).min(1),
});

/* --------------------------------------------------- Root TemplateLayoutSchema */

export interface TemplateLayoutSchema {
  version: 2;
  kind: DocumentKind;
  pageConfig: PageConfig;
  brandConfig: BrandConfig;
  rows: LayoutGridRow[];
}

export const templateLayoutSchemaValidator = z.object({
  version: z.literal(2),
  kind: z.enum(DOCUMENT_KINDS),
  pageConfig: pageConfigSchema,
  brandConfig: brandConfigSchema,
  rows: z.array(layoutGridRowSchema),
});

/* ---------------------------------------------------- Default Factory Helper */

export function createDefaultTemplateSchema(
  kind: DocumentKind = "quote",
): TemplateLayoutSchema {
  const isIpc = kind === "ipc_payment_app";
  const isLetter = kind === "offer_letter" || kind === "noc_letter";

  const rows: LayoutGridRow[] = [
    // Row 1: Bilingual Header
    {
      id: "row_header",
      visible: true,
      columns: [
        {
          id: "col_header",
          widthPct: 100,
          block: {
            type: "company_header",
            id: "company_header_1",
            settings: {
              showLogo: true,
              showArabicName: true,
              showTagline: true,
              showContactDetails: true,
              showTrn: true,
              showCrn: true,
            },
          },
        },
      ],
    },
    // Row 2: Document Title & Badge
    {
      id: "row_title",
      visible: true,
      columns: [
        {
          id: "col_title",
          widthPct: 100,
          block: {
            type: "document_title",
            id: "doc_title_1",
            title: isIpc
              ? "INTERIM PAYMENT APPLICATION (IPC)"
              : kind === "tax_invoice"
                ? "TAX INVOICE"
                : kind === "offer_letter"
                  ? "FORMAL JOB OFFER LETTER"
                  : kind === "noc_letter"
                    ? "NO OBJECTION CERTIFICATE"
                    : "QUOTATION / BILL OF QUANTITIES",
            subtitle: isIpc ? "Subcontractor Valuation & Progress Claim" : undefined,
            layoutStyle:
              kind === "tax_invoice"
                ? "center_title_ref_left_date_right"
                : "left_title_badge_right",
            underline: kind === "tax_invoice",
            referenceLabel: "Ref:",
            dateLabel: "Date:",
            showReferenceBadge: kind !== "tax_invoice",
          },
        },
      ],
    },
    // Row 3: 2-Column Split: Client / Main Contractor Card (55%) + Project Metadata (45%)
    {
      id: "row_parties",
      visible: true,
      columns: [
        {
          id: "col_party",
          widthPct: 55,
          block: {
            type: "party_card",
            id: "party_card_1",
            title: isIpc ? "Main Contractor / Client Details" : "Billed To / Recipient",
            partyType: "client",
            showAddress: true,
            showEmail: true,
            showPhone: true,
            showTrn: true,
          },
        },
        {
          id: "col_meta",
          widthPct: 45,
          block: {
            type: "key_value_grid",
            id: "key_value_grid_1",
            pairs: isIpc
              ? [
                  { label: "Date", value: "{{doc.issue_date}}" },
                  { label: "Valuation Period", value: "{{doc.valuation_period}}" },
                  { label: "Project", value: "{{project.name}}" },
                  { label: "Plot / Location", value: "{{project.plot_number}}" },
                  { label: "Subcontract Ref", value: "{{doc.contract_ref}}" },
                  { label: "Consultant", value: "{{project.consultant}}" },
                ]
              : [
                  { label: "Date", value: "{{doc.issue_date}}" },
                  { label: "Valid Until", value: "{{doc.due_date}}" },
                  { label: "Project", value: "{{project.name}}" },
                  { label: "Reference", value: "{{doc.reference}}" },
                ],
          },
        },
      ],
    },
  ];

  if (isLetter) {
    // Offer letters / NOC letters have RichText body without tables
    rows.push({
      id: "row_letter_body",
      visible: true,
      columns: [
        {
          id: "col_letter_body",
          widthPct: 100,
          block: {
            type: "rich_text_section",
            id: "rich_text_body",
            title: "Offer Terms & Job Scope",
            contentHtml:
              "<p>Dear <strong>{{client.name}}</strong>,</p><p>We are pleased to offer you the position at our company. Please review the terms outlined below...</p>",
          },
        },
      ],
    });
  } else {
    // BOQ or IPC dynamic table
    rows.push({
      id: "row_items_table",
      visible: true,
      columns: [
        {
          id: "col_items_table",
          widthPct: 100,
          block: {
            type: "dynamic_table",
            id: "items_table_1",
            density: "standard",
            gridStyle: "bordered",
            headerStyle: "solid",
            showSubtotal: true,
            hasSectionHeaders: true,
            isProgressValuation: isIpc,
            columns: isIpc
              ? [
                  { id: "c_num", label: "#", key: "item_number", widthPct: 4, align: "center", visible: true },
                  { id: "c_desc", label: "Description of Work", key: "description", widthPct: 22, align: "left", visible: true },
                  { id: "c_uom", label: "UOM", key: "uom", widthPct: 6, align: "center", visible: true },
                  { id: "c_cqty", label: "Contract Qty", key: "contract_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_rate", label: "Rate (AED)", key: "rate", widthPct: 9, align: "right", visible: true },
                  { id: "c_camt", label: "Contract Amt", key: "contract_amount", widthPct: 11, align: "right", visible: true, formula: "contract_qty * rate" },
                  { id: "c_pqty", label: "Prev Qty", key: "previous_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_iqty", label: "Curr Qty", key: "current_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_totqty", label: "Cum Qty", key: "cumulative_qty", widthPct: 8, align: "right", visible: true, formula: "previous_qty + current_qty" },
                  { id: "c_pct", label: "Work %", key: "work_done_pct", widthPct: 6, align: "right", visible: true, formula: "(cumulative_qty / contract_qty) * 100" },
                  { id: "c_amt", label: "Total Done (AED)", key: "amount", widthPct: 10, align: "right", visible: true, formula: "cumulative_qty * rate" },
                ]
              : [
                  { id: "c_num", label: "#", key: "item_number", widthPct: 5, align: "center", visible: true },
                  { id: "c_desc", label: "Description", key: "description", widthPct: 45, align: "left", visible: true },
                  { id: "c_uom", label: "UOM", key: "uom", widthPct: 10, align: "center", visible: true },
                  { id: "c_qty", label: "Qty", key: "quantity", widthPct: 10, align: "right", visible: true },
                  { id: "c_rate", label: "Rate (AED)", key: "rate", widthPct: 15, align: "right", visible: true },
                  { id: "c_amt", label: "Amount (AED)", key: "amount", widthPct: 15, align: "right", visible: true, formula: "quantity * rate" },
                ],
          },
        },
      ],
    });

    // Row: Terms & Totals Waterfall Split
    rows.push({
      id: "row_totals",
      visible: true,
      columns: [
        {
          id: "col_terms",
          widthPct: 55,
          block: {
            type: "rich_text_section",
            id: "rich_text_terms",
            title: "Commercial Terms & Bank Details",
            contentHtml:
              "<p><strong>Payment Terms:</strong> 30 Days from submission.</p><p><strong>Bank:</strong> Emirates NBD | <strong>IBAN:</strong> AE123456789012345678901</p>",
          },
        },
        {
          id: "col_waterfall",
          widthPct: 45,
          block: {
            type: "waterfall_totals",
            id: "waterfall_totals_1",
            showAmountInWords: true,
            currency: "AED",
            items: isIpc
              ? [
                  { id: "cum_work", label: "Total Cumulative Work Done", kind: "subtotal", visible: true },
                  { id: "less_prev", label: "Less: Previously Certified", kind: "previously_certified", visible: true },
                  { id: "curr_claim", label: "Current Progress Claim", kind: "subtotal", visible: true },
                  { id: "adv_recovery", label: "Less: Advance Recovery (10%)", kind: "advance_recovery", visible: true, percent: 10 },
                  { id: "retention", label: "Less: Retention Withheld (10%)", kind: "retention", visible: true, percent: 10 },
                  { id: "net_pre_vat", label: "Net Current Payable (Pre-VAT)", kind: "subtotal", visible: true },
                  { id: "vat", label: "Add: 5% UAE VAT", kind: "vat", visible: true, percent: 5 },
                  { id: "grand_total", label: "Total Certified for Payment", kind: "grand_total", visible: true },
                ]
              : [
                  { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
                  { id: "vat", label: "5% UAE VAT", kind: "vat", visible: true, percent: 5 },
                  { id: "grand_total", label: "Total Amount (AED)", kind: "grand_total", visible: true },
                ],
          },
        },
      ],
    });
  }

  // Row: Signature Matrix
  rows.push({
    id: "row_signatures",
    visible: true,
    columns: [
      {
        id: "col_signatures",
        widthPct: 100,
        block: {
          type: "signature_matrix",
          id: "signature_matrix_1",
          columns: isIpc
            ? [
                { label: "Prepared By (Subcontractor)", name: "QS / Site Engineer", designation: "Commercial Dept", date: true, stamp: true },
                { label: "Verified By (Main Contractor)", name: "Project Manager", designation: "Main Contractor PM", date: true, stamp: true },
                { label: "Approved By (Consultant)", name: "Resident Engineer", designation: "Supervising Consultant", date: true, stamp: true },
              ]
            : [
                { label: "Prepared By", name: "Sales / Project Engineer", designation: "Operations", date: true, stamp: false },
                { label: "Authorized Signatory", name: "General Manager", designation: "Executive Director", date: true, stamp: true },
              ],
        },
      },
    ],
  });

  return {
    version: 2,
    kind,
    pageConfig: {
      size: "A4",
      orientation: "portrait",
      isPreprintedLetterhead: false,
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 10,
    },
    brandConfig: {
      accentColor: "#0F172A",
      secondaryTintColor: "#F8FAFC",
      headerLayout: "bilingual_3col",
      showLogo: true,
      showArabicName: true,
      showTagline: true,
      showContactDetails: true,
      showTrn: true,
      trnLabel: "TRN:",
      showCrn: true,
      crnLabel: "License / CRN:",
    },
    rows,
  };
}
