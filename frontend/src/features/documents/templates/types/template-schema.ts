/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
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
  text?: string;
  opacityPct: number;
}

export const watermarkConfigSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().optional(),
  text: z.string().optional(),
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
  header?: string;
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
  sampleRows?: Record<string, unknown>[];
}

const dynamicTableBlockSchema = z.object({
  type: z.literal("dynamic_table"),
  id: z.string(),
  columns: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      header: z.string().optional(),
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
  sampleRows: z.array(z.record(z.string(), z.any())).optional(),
});

// 7. WaterfallTotalsBlock
export type WaterfallItemKind =
  | "subtotal"
  | "discount"
  | "tax"
  | "vat"
  | "shipping"
  | "adjustment"
  | "round_off"
  | "gross_total"
  | "advance_recovery"
  | "retention"
  | "previously_certified"
  | "balance_due"
  | "grand_total"
  | "custom";

export interface WaterfallItem {
  id: string;
  label: string;
  kind: WaterfallItemKind;
  visible: boolean;
  percent?: number;
  customValue?: number;
  releaseDate?: string;
}

export interface WaterfallTotalsBlock {
  type: "waterfall_totals";
  id: string;
  items: WaterfallItem[];
  showAmountInWords?: boolean;
  currency?: string;
  layoutStyle?: "boxed" | "clean_ruled";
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
        "discount",
        "tax",
        "vat",
        "shipping",
        "adjustment",
        "round_off",
        "gross_total",
        "advance_recovery",
        "retention",
        "previously_certified",
        "balance_due",
        "grand_total",
        "custom",
      ]),
      visible: z.boolean(),
      percent: z.number().optional(),
      customValue: z.number().optional(),
      releaseDate: z.string().optional(),
    }),
  ),
  showAmountInWords: z.boolean().optional(),
  currency: z.string().optional(),
  layoutStyle: z.enum(["boxed", "clean_ruled"]).optional(),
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
  const isTaxInvoice = kind === "tax_invoice";
  const isAgreement = kind === "subcontract_agreement";
  const isCompletion = kind === "completion_certificate";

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
              : isTaxInvoice
                ? "TAX INVOICE"
                : isAgreement
                  ? "SUBCONTRACT AGREEMENT"
                  : isCompletion
                    ? "HANDOVER & JOB COMPLETION CERTIFICATE"
                    : kind === "offer_letter"
                      ? "FORMAL JOB OFFER LETTER"
                      : kind === "noc_letter"
                        ? "NO OBJECTION CERTIFICATE"
                        : "QUOTATION / BILL OF QUANTITIES",
            subtitle: isIpc
              ? "Subcontractor Valuation & Progress Claim"
              : isAgreement
                ? "Standard Subcontract Terms & Scope of Work"
                : isCompletion
                  ? "Final Inspection, Handover & Acceptance"
                  : undefined,
            layoutStyle:
              isTaxInvoice || isAgreement || isCompletion
                ? "center_title_ref_left_date_right"
                : "left_title_badge_right",
            underline: isTaxInvoice || isAgreement || isCompletion,
            referenceLabel: "Ref:",
            dateLabel: "Date:",
            showReferenceBadge: !isTaxInvoice && !isAgreement && !isCompletion,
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
            title:
              isIpc || isTaxInvoice
                ? "Main Contractor / Client Details"
                : isAgreement
                  ? "Subcontractor / First Party Details"
                  : isCompletion
                    ? "Client / Main Contractor Details"
                    : "Billed To / Recipient",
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
              : isTaxInvoice
                ? [
                    { label: "Date", value: "{{doc.issue_date}}" },
                    { label: "Valid Until", value: "{{doc.due_date}}" },
                    { label: "Project", value: "{{project.name}}" },
                    { label: "Reference", value: "{{doc.reference}}" },
                    { label: "Subcontract Ref", value: "{{doc.contract_ref}}" },
                  ]
                : isAgreement
                  ? [
                      { label: "Agreement Date", value: "{{doc.issue_date}}" },
                      { label: "Contract Ref", value: "{{doc.contract_ref}}" },
                      { label: "Project", value: "{{project.name}}" },
                      { label: "Plot / Location", value: "{{project.plot_number}}" },
                    ]
                  : isCompletion
                    ? [
                        { label: "Handover Date", value: "{{doc.issue_date}}" },
                        { label: "Certificate No", value: "{{doc.reference}}" },
                        { label: "Project", value: "{{project.name}}" },
                        { label: "Subcontract Ref", value: "{{doc.contract_ref}}" },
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
  } else if (isTaxInvoice) {
    // 6-column Subcontract Progress Table matching INV-2026-0006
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
            showSubtotal: false,
            hasSectionHeaders: false,
            isProgressValuation: true,
            columns: [
              { id: "c_sn", label: "S.N", header: "S.N", key: "sn", widthPct: 8, align: "center", visible: true },
              { id: "c_desc", label: "DESCRIPTION", header: "DESCRIPTION", key: "description", widthPct: 40, align: "left", visible: true },
              { id: "c_cval", label: "CONTRACT VALUE", header: "CONTRACT VALUE", key: "contract_value", widthPct: 13, align: "right", visible: true },
              { id: "c_camt", label: "CERTIFIED AMOUNT", header: "CERTIFIED AMOUNT", key: "certified_amount", widthPct: 13, align: "right", visible: true },
              { id: "c_prev", label: "PREVIOUS", header: "PREVIOUS", key: "previous", widthPct: 11, align: "right", visible: true },
              { id: "c_curramt", label: "CERTIFIED CURRENT AMOUNT", header: "CERTIFIED CURRENT AMOUNT", key: "certified_current_amount", widthPct: 15, align: "right", visible: true },
            ],
            sampleRows: [
              {
                sn: "1",
                description: "MEASURED WORK AT SITE",
                contract_value: 103932,
                contractValue: 103932,
                certified_amount: 52246,
                certifiedAmount: 52246,
                previous: 0,
                certified_current_amount: 52246,
                certifiedCurrentAmount: 52246,
              },
              {
                sn: "2",
                description: "NET CERTIFIED VALUE",
                contract_value: 0,
                contractValue: 0,
                certified_amount: 52246,
                certifiedAmount: 52246,
                previous: 0,
                certified_current_amount: 52246,
                certifiedCurrentAmount: 52246,
              },
              {
                sn: "3",
                description: "RETENTION LESS 10%",
                contract_value: 0,
                contractValue: 0,
                certified_amount: 5224.6,
                certifiedAmount: 5224.6,
                previous: 0,
                certified_current_amount: 5224.6,
                certifiedCurrentAmount: 5224.6,
              },
              {
                sn: "4",
                description: "NET CERTIFIED VALUE AFTER RETENTION",
                contract_value: 0,
                contractValue: 0,
                certified_amount: 47021.4,
                certifiedAmount: 47021.4,
                previous: 0,
                certified_current_amount: 47021.4,
                certifiedCurrentAmount: 47021.4,
              },
              {
                sn: "5",
                description: "VALUE ADDED TAX (VAT) 5%",
                contract_value: 0,
                contractValue: 0,
                certified_amount: 2351.07,
                certifiedAmount: 2351.07,
                previous: 0,
                certified_current_amount: 2351.07,
                certifiedCurrentAmount: 2351.07,
              },
              {
                sn: "6",
                description: "TOTAL AMOUNT CURRENT CERTIFICATE",
                contract_value: 103932,
                contractValue: 103932,
                certified_amount: 49372.47,
                certifiedAmount: 49372.47,
                previous: 0,
                certified_current_amount: 49372.47,
                certifiedCurrentAmount: 49372.47,
              },
            ],
          },
        },
      ],
    });

    // Row: Payment Terms
    rows.push({
      id: "row_payment_terms",
      visible: true,
      columns: [
        {
          id: "col_payment_terms",
          widthPct: 100,
          block: {
            type: "payment_terms",
            id: "payment_terms_1",
            title: "Payment Terms:",
            terms: [
              "90% Progress payment due within 30 days.",
              "10% Retention upon final inspection & handover.",
            ],
          },
        },
      ],
    });

    // Row: Bank Details
    rows.push({
      id: "row_bank_details",
      visible: true,
      columns: [
        {
          id: "col_bank_details",
          widthPct: 100,
          block: {
            type: "bank_details",
            id: "bank_details_1",
            title: "Direct Transfer of funds can also be made to our account which is furnished below.",
            accountName: "NIKITH NOVA TECHNICAL SERVICES LLC",
            accountNumber: "144622145200011",
            iban: "AE62 0030 0144 6221 4920 001",
            bankName: "Abu Dhabi Commercial Bank (ADCB)",
            branch: "Al Jurf Branch, Ajman - UAE",
            swiftCode: "ADCBAEAA",
          },
        },
      ],
    });
  } else if (isAgreement) {
    // Subcontract Agreement: Legal Scope & Milestone Payment Schedule
    rows.push({
      id: "row_agreement_scope",
      visible: true,
      columns: [
        {
          id: "col_agreement_scope",
          widthPct: 100,
          block: {
            type: "rich_text_section",
            id: "rich_text_agreement_scope",
            title: "Articles of Agreement & General Scope",
            contentHtml:
              "<p>This Subcontract Agreement is entered into by and between the Main Contractor and Subcontractor for the execution of works described herein. The Subcontractor agrees to perform and complete the works in accordance with the project specifications, drawings, bill of quantities, and schedule of milestones outlined below.</p>",
          },
        },
      ],
    });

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
            hasSectionHeaders: false,
            columns: [
              { id: "c_sn", label: "Milestone", header: "Milestone", key: "item_number", widthPct: 15, align: "center", visible: true },
              { id: "c_desc", label: "Deliverable / Scope Description", header: "Deliverable / Scope Description", key: "description", widthPct: 45, align: "left", visible: true },
              { id: "c_due", label: "Target Completion", header: "Target Completion", key: "due_date", widthPct: 20, align: "center", visible: true },
              { id: "c_val", label: "Milestone Value (AED)", header: "Milestone Value (AED)", key: "amount", widthPct: 20, align: "right", visible: true },
            ],
          },
        },
      ],
    });

    rows.push({
      id: "row_agreement_terms",
      visible: true,
      columns: [
        {
          id: "col_agreement_terms",
          widthPct: 100,
          block: {
            type: "payment_terms",
            id: "payment_terms_agreement",
            title: "Subcontract Special Conditions & Retention:",
            terms: [
              "10% Retention withheld from each progress payment until final defects liability period.",
              "Defects Liability Period: 365 calendar days from issuance of Completion Certificate.",
              "Liquidated damages for delayed milestones: AED 1,500 per calendar day.",
            ],
          },
        },
      ],
    });
  } else if (isCompletion) {
    // Handover & Job Completion Certificate
    rows.push({
      id: "row_completion_statement",
      visible: true,
      columns: [
        {
          id: "col_completion_statement",
          widthPct: 100,
          block: {
            type: "rich_text_section",
            id: "rich_text_completion",
            title: "Handover & Completion Statement",
            contentHtml:
              "<p>This is to certify that all works specified under the Subcontract Agreement have been fully inspected, tested, and commissioned to the satisfaction of the Supervising Consultant and Main Contractor. All snag/punch-list items have been completed satisfactorily, and the facility is formally handed over.</p>",
          },
        },
      ],
    });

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
            showSubtotal: false,
            hasSectionHeaders: false,
            columns: [
              { id: "c_sn", label: "Item #", header: "Item #", key: "item_number", widthPct: 10, align: "center", visible: true },
              { id: "c_scope", label: "Scope / System Handover", header: "Scope / System Handover", key: "description", widthPct: 45, align: "left", visible: true },
              { id: "c_status", label: "Inspection Status", header: "Inspection Status", key: "status", widthPct: 20, align: "center", visible: true },
              { id: "c_remarks", label: "Consultant Clearance", header: "Consultant Clearance", key: "remarks", widthPct: 25, align: "left", visible: true },
            ],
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
                  { id: "c_num", label: "#", header: "#", key: "item_number", widthPct: 4, align: "center", visible: true },
                  { id: "c_desc", label: "Description of Work", header: "Description of Work", key: "description", widthPct: 22, align: "left", visible: true },
                  { id: "c_uom", label: "UOM", header: "UOM", key: "uom", widthPct: 6, align: "center", visible: true },
                  { id: "c_cqty", label: "Contract Qty", header: "Contract Qty", key: "contract_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_rate", label: "Rate (AED)", header: "Rate (AED)", key: "rate", widthPct: 9, align: "right", visible: true },
                  { id: "c_camt", label: "Contract Amt", header: "Contract Amt", key: "contract_amount", widthPct: 11, align: "right", visible: true, formula: "contract_qty * rate" },
                  { id: "c_pqty", label: "Prev Qty", header: "Prev Qty", key: "previous_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_iqty", label: "Curr Qty", header: "Curr Qty", key: "current_qty", widthPct: 8, align: "right", visible: true },
                  { id: "c_totqty", label: "Cum Qty", header: "Cum Qty", key: "cumulative_qty", widthPct: 8, align: "right", visible: true, formula: "previous_qty + current_qty" },
                  { id: "c_pct", label: "Work %", header: "Work %", key: "work_done_pct", widthPct: 6, align: "right", visible: true, formula: "(cumulative_qty / contract_qty) * 100" },
                  { id: "c_amt", label: "Total Done (AED)", header: "Total Done (AED)", key: "amount", widthPct: 10, align: "right", visible: true, formula: "cumulative_qty * rate" },
                ]
              : [
                  { id: "c_num", label: "S.No", header: "S.No", key: "sn", widthPct: 8, align: "center", visible: true },
                  { id: "c_desc", label: "Scope of Job", header: "Scope of Job", key: "description", widthPct: 46, align: "left", visible: true },
                  { id: "c_qty", label: "Quantity", header: "Quantity", key: "quantity", widthPct: 12, align: "right", visible: true },
                  { id: "c_rate", label: "Rate per unit price", header: "Rate per unit price", key: "rate", widthPct: 17, align: "right", visible: true },
                  { id: "c_amt", label: "Total", header: "Total", key: "amount", widthPct: 17, align: "right", visible: true, formula: "quantity * rate" },
                ],
            sampleRows: isIpc
              ? undefined
              : undefined,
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
            showAmountInWords: isIpc,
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
          columns: isIpc || isCompletion
            ? [
                { label: isCompletion ? "Executed By (Subcontractor)" : "Prepared By (Subcontractor)", name: "QS / Site Engineer", designation: "Commercial Dept", date: true, stamp: true },
                { label: isCompletion ? "Certified By (Consultant)" : "Verified By (Main Contractor)", name: "Project Manager", designation: "Main Contractor PM", date: true, stamp: true },
                { label: isCompletion ? "Accepted By (Main Contractor)" : "Approved By (Consultant)", name: "Resident Engineer", designation: "Supervising Consultant", date: true, stamp: true },
              ]
            : isAgreement
              ? [
                  { label: "First Party (Main Contractor)", name: "Managing Director", designation: "Main Contractor Representative", date: true, stamp: true },
                  { label: "Second Party (Subcontractor)", name: "Authorized Signatory", designation: "Subcontractor Executive", date: true, stamp: true },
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
      watermark: kind === "tax_invoice" ? { enabled: true, text: "NNT", opacityPct: 6 } : undefined,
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

/**
 * Standard Commercial Breakdown Tax Invoice Preset (matching SoloHQ INV-0009).
 * Features itemized Scope of Job table, Payment Terms, and right-aligned clean-ruled Waterfall Totals
 * with Discount, Tax, Shipping Charges, Adjustment, Round Off, Gross Total, Retention, and Balance Due Now.
 */
export function createCommercialTaxInvoiceSchema(): TemplateLayoutSchema {
  return {
    version: 2,
    kind: "tax_invoice",
    pageConfig: {
      size: "A4",
      orientation: "portrait",
      isPreprintedLetterhead: false,
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 10,
      watermark: {
        enabled: true,
        text: "NNT",
        opacityPct: 6,
      },
    },
    brandConfig: {
      accentColor: "#0F172A",
      secondaryTintColor: "#F8FAFC",
      headerLayout: "bilingual_3col",
      showLogo: true,
      showArabicName: true,
      showTagline: false,
      showContactDetails: true,
      showTrn: true,
      trnLabel: "TRN:",
      showCrn: true,
      crnLabel: "CRN:",
    },
    rows: [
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
                showContactDetails: true,
                showTrn: true,
                showCrn: true,
              },
            },
          },
        ],
      },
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
              title: "TAX INVOICE",
              layoutStyle: "left_title_badge_right",
              referenceLabel: "Ref:",
              showReferenceBadge: true,
            },
          },
        ],
      },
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
              title: "Billed To / Recipient",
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
              pairs: [
                { label: "Date", value: "04 Nov 2026" },
                { label: "Valid Until", value: "19 Nov 2026" },
                { label: "Project", value: "Skyline Tower Hotel & Residences" },
                { label: "Reference", value: "INV-0009" },
              ],
            },
          },
        ],
      },
      {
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
              showSubtotal: false,
              hasSectionHeaders: false,
              columns: [
                { id: "c_num", label: "S.No", header: "S.No", key: "sn", widthPct: 8, align: "center", visible: true },
                { id: "c_desc", label: "Scope of Job", header: "Scope of Job", key: "description", widthPct: 46, align: "left", visible: true },
                { id: "c_qty", label: "Quantity", header: "Quantity", key: "quantity", widthPct: 12, align: "right", visible: true },
                { id: "c_rate", label: "Rate per unit price", header: "Rate per unit price", key: "rate", widthPct: 17, align: "right", visible: true },
                { id: "c_amt", label: "Total", header: "Total", key: "amount", widthPct: 17, align: "right", visible: true, formula: "quantity * rate" },
              ],
              sampleRows: [
                { sn: "1", description: "Test1", quantity: 1, rate: 23.0, total: 23.0, amount: 23.0 },
                { sn: "2", description: "Test", quantity: 1, rate: 690.0, total: 690.0, amount: 690.0 },
              ],
            },
          },
        ],
      },
      {
        id: "row_totals",
        visible: true,
        columns: [
          {
            id: "col_terms",
            widthPct: 55,
            block: {
              type: "payment_terms",
              id: "payment_terms_1",
              title: "Payment Terms:",
              terms: [
                "95% Progress payment due within 15 days.",
                "5% Retention upon final inspection & handover.",
              ],
            },
          },
          {
            id: "col_waterfall",
            widthPct: 45,
            block: {
              type: "waterfall_totals",
              id: "waterfall_totals_1",
              showAmountInWords: false,
              currency: "AED",
              layoutStyle: "clean_ruled",
              items: [
                { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true, customValue: 713.0 },
                { id: "discount", label: "Discount (5%)", kind: "discount", percent: 5, visible: true, customValue: 35.65 },
                { id: "tax", label: "Tax (5%)", kind: "tax", percent: 5, visible: true, customValue: 33.87 },
                { id: "shipping", label: "Shipping Charges", kind: "shipping", visible: true, customValue: 78.0 },
                { id: "adjustment", label: "Adjustment", kind: "adjustment", visible: true, customValue: 78.0 },
                { id: "round_off", label: "Round Off", kind: "round_off", visible: true, customValue: 78.0 },
                { id: "gross_total", label: "Gross Total", kind: "gross_total", visible: true, customValue: 945.22 },
                { id: "retention", label: "Retention (5%) (Release: Nov 4, 2027)", kind: "retention", percent: 5, releaseDate: "Nov 4, 2027", visible: true, customValue: 47.26 },
                { id: "balance_due", label: "Balance Due Now", kind: "balance_due", visible: true, customValue: 897.96 },
              ],
            },
          },
        ],
      },
      {
        id: "row_signatures",
        visible: true,
        columns: [
          {
            id: "col_signatures",
            widthPct: 100,
            block: {
              type: "signature_matrix",
              id: "signature_matrix_1",
              columns: [
                { label: "Prepared By", name: "Operations / Sales", designation: "Commercial Dept", date: true, stamp: false },
                { label: "Authorized Signatory", name: "General Manager", designation: "Executive Director", date: true, stamp: true },
              ],
            },
          },
        ],
      },
    ],
  };
}
