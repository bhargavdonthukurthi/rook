/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
import { z } from "zod";
import { LABEL_LANGUAGES, type LabelLanguage } from "../label-dictionary";
import { buildDesignForSchemaKind, designDefById } from "../template-designs";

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
  /**
   * Whether the company header (logo, name, details) prints on top of a letterhead or pre-printed page. Absent keeps
   * the original behaviour: the header is left out whenever a letterhead page is in effect.
   */
  headerOnLetterhead?: HeaderOnLetterhead;
  /**
   * Whether the document's own additional details (custom fields) print. Absent prints them when the document has any.
   */
  printCustomFields?: boolean;
  /** A line printed at the foot of every page, next to "Page X of Y"; `{{variables}}` allowed. Absent prints none. */
  footerText?: string;
  /** The language of the fixed labels ("Date:", "Account name", ...). Absent is English. */
  labelLanguage?: LabelLanguage;
  /**
   * The page chrome. `standard` (absent) is the original page: company header on the first page, "Page X of Y" at the
   * left foot. `classic` is the Flutter look: the header and a brand rule on every page, a brand rule and one centred
   * contact line at the foot with "Page X of Y" at the right, and the title strip (see `DocumentTitleBlock`).
   */
  chrome?: PageChrome;
}

/** The page chromes a design may choose (`pageConfig.chrome`). */
export const PAGE_CHROMES = ["standard", "classic"] as const;
export type PageChrome = (typeof PAGE_CHROMES)[number];

/** Longest footer text a design may carry (characters). */
export const FOOTER_TEXT_LIMIT = 200;

export const HEADER_ON_LETTERHEAD = ["hide", "print"] as const;
export type HeaderOnLetterhead = (typeof HEADER_ON_LETTERHEAD)[number];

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
  headerOnLetterhead: z.enum(HEADER_ON_LETTERHEAD).optional(),
  printCustomFields: z.boolean().optional(),
  footerText: z.string().max(FOOTER_TEXT_LIMIT).optional(),
  labelLanguage: z.enum(LABEL_LANGUAGES).optional(),
  chrome: z.enum(PAGE_CHROMES).optional(),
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
export const HEADER_ALIGNS = ["left", "center", "right"] as const;
export type HeaderAlign = (typeof HEADER_ALIGNS)[number];
export const HEADER_SIZE_NAMES = ["small", "medium", "large"] as const;
export type HeaderSize = (typeof HEADER_SIZE_NAMES)[number];
export const HEADER_COLORS = ["accent", "dark", "muted"] as const;
export type HeaderColor = (typeof HEADER_COLORS)[number];
export const HEADER_LOGO_POSITIONS = ["above", "left", "right"] as const;
export type HeaderLogoPosition = (typeof HEADER_LOGO_POSITIONS)[number];
/** The header can move down by up to this many millimetres. */
export const HEADER_OFFSET_MAX_MM = 60;
/**
 * The look of the company header under `pageConfig.chrome: "classic"`: `classic` (the default there) is the logo on the
 * left, the Arabic and English names beside it and a brand rule below; `standard` keeps the usual stacked header.
 */
export const HEADER_STYLES = ["standard", "classic"] as const;
export type HeaderStyleLook = (typeof HEADER_STYLES)[number];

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
    /** Look of the header. Every field is optional: absent means the original look (see `header-model.ts`). */
    align?: HeaderAlign;
    nameSize?: HeaderSize;
    detailSize?: HeaderSize;
    color?: HeaderColor;
    logoPosition?: HeaderLogoPosition;
    logoSize?: HeaderSize;
    offsetTopMm?: number;
    /** `classic` or `standard`; only read under `pageConfig.chrome: "classic"` (absent means classic there). */
    headerStyle?: HeaderStyleLook;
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
      align: z.enum(HEADER_ALIGNS).optional(),
      nameSize: z.enum(HEADER_SIZE_NAMES).optional(),
      detailSize: z.enum(HEADER_SIZE_NAMES).optional(),
      color: z.enum(HEADER_COLORS).optional(),
      logoPosition: z.enum(HEADER_LOGO_POSITIONS).optional(),
      logoSize: z.enum(HEADER_SIZE_NAMES).optional(),
      offsetTopMm: z.number().min(0).max(HEADER_OFFSET_MAX_MM).optional(),
      headerStyle: z.enum(HEADER_STYLES).optional(),
    })
    .optional(),
});

// 2. DocumentTitleBlock
export type TitleLayoutStyle =
  | "left_title_badge_right"
  | "center_title_ref_left_date_right"
  | "center_title_only"
  | "left_title_only";

/** How the document date prints: `iso` (2026-11-24, as the document holds it) or `long` (November 24, 2026). */
export const TITLE_DATE_FORMATS = ["iso", "long"] as const;
export type TitleDateFormat = (typeof TITLE_DATE_FORMATS)[number];

export interface DocumentTitleBlock {
  type: "document_title";
  id: string;
  title: string;
  subtitle?: string;
  showReferenceBadge?: boolean;
  referenceLabel?: string;
  /** Printed as a title strip under `pageConfig.chrome: "classic"`; the standard page prints one title line. */
  layoutStyle?: TitleLayoutStyle;
  /** A 60 pt, 1 pt rule under the title (classic title strip; absent underlines the three-part layout only). */
  underline?: boolean;
  showDate?: boolean;
  dateLabel?: string;
  /** Absent is `iso`. */
  dateFormat?: TitleDateFormat;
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
  dateFormat: z.enum(TITLE_DATE_FORMATS).optional(),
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
  /** Prints the client's tax number ("<tax label>: <number>") when the document holds one; default on, client cards only. */
  showTaxId?: boolean;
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
  showTaxId: z.boolean().optional(),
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

/** How the lines of a notes / terms text print: as plain lines (default) or one bullet per line. */
export const LIST_STYLES = ["plain", "bullets"] as const;
export type ListStyle = (typeof LIST_STYLES)[number];
const listStyleSchema = z.enum(LIST_STYLES);

// 5. RichTextSectionBlock
export interface RichTextSectionBlock {
  type: "rich_text_section";
  id: string;
  title?: string;
  contentHtml: string;
  /**
   * `bullets` prints every line of the document's own notes / terms text as a bullet (the Flutter look). Only the own-text
   * fallback of an EMPTY body in a notes / terms section is affected; written content prints as the editor shows it. Absent
   * is `plain`.
   */
  listStyle?: ListStyle;
}

const richTextSectionBlockSchema = z.object({
  type: z.literal("rich_text_section"),
  id: z.string(),
  title: z.string().optional(),
  contentHtml: z.string(),
  listStyle: listStyleSchema.optional(),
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
  /** `classic` frames every cell with a 0.8 pt black line (the Flutter look); `bordered` is 0.5 pt grey. */
  gridStyle: "bordered" | "horizontal" | "minimal" | "classic";
  /** Line colour (`#RRGGBB`) of the `classic` grid; absent is black. Flutter's quote grid is grey `#9E9E9E`. */
  gridColor?: string;
  /** `black`: black fill, white bold heading. `plain`: no fill, black bold heading (both the Flutter look). */
  headerStyle: "solid" | "charcoal" | "subtle" | "clean" | "black" | "plain";
  showSubtotal?: boolean;
  hasSectionHeaders?: boolean;
  isProgressValuation?: boolean;
  /** Prints a row whose first cell spans the table (a section banner) bold on a grey fill. Off by default. */
  bannerRows?: boolean;
  /** Fill of those banner rows: `grey100` (F5F5F5, the default) or `grey200` (EEEEEE). */
  bannerFill?: "grey100" | "grey200";
  /**
   * With several tables, every table but the last ends with an in-grid Subtotal row; a single table gets none. Off by
   * default. (Not `showSubtotal`, which is the legacy "document prints a Subtotal line" flag.)
   */
  showSubtotals?: boolean;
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
  gridStyle: z
    .enum(["bordered", "horizontal", "minimal", "classic"])
    .default("bordered"),
  gridColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  headerStyle: z
    .enum(["solid", "charcoal", "subtle", "clean", "black", "plain"])
    .default("solid"),
  showSubtotal: z.boolean().optional(),
  hasSectionHeaders: z.boolean().optional(),
  isProgressValuation: z.boolean().optional(),
  bannerRows: z.boolean().optional(),
  bannerFill: z.enum(["grey100", "grey200"]).optional(),
  showSubtotals: z.boolean().optional(),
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

export type TaxDisplay = "single" | "cgst_sgst";

export interface WaterfallTotalsBlock {
  type: "waterfall_totals";
  id: string;
  items: WaterfallItem[];
  showAmountInWords?: boolean;
  /** How the tax line prints: `single` (default) one line with the document's rate, `cgst_sgst` two lines at half the rate each. */
  taxDisplay?: TaxDisplay;
  currency?: string;
  layoutStyle?: "boxed" | "clean_ruled";
  /**
   * `ruled` (the Flutter look) prints a 240 pt box at the right edge: plain grey lines, the final line bold between two
   * 1 pt black rules, no brand colour. Absent prints as `layoutStyle` says.
   */
  totalsStyle?: "ruled";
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
  taxDisplay: z.enum(["single", "cgst_sgst"]).optional(),
  currency: z.string().optional(),
  layoutStyle: z.enum(["boxed", "clean_ruled"]).optional(),
  totalsStyle: z.enum(["ruled"]).optional(),
});

// 8. SignatureMatrixBlock
export const TEMPLATE_FIELD_TYPES = [
  "signature",
  "initials",
  "date_signed",
  "full_name",
  "email_address",
  "title",
  "company",
  "textbox",
  "checkbox",
] as const;
export type TemplateFieldType = (typeof TEMPLATE_FIELD_TYPES)[number];

export interface SignatureColumn {
  label: string;
  name?: string;
  designation?: string;
  date?: boolean;
  stamp?: boolean;
  /** Set on columns made from a typed field (the Signers and fields drawer): which field, signer and kind it is. */
  fieldId?: string;
  signerId?: string;
  fieldType?: TemplateFieldType;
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
      fieldId: z.string().optional(),
      signerId: z.string().optional(),
      fieldType: z.enum(TEMPLATE_FIELD_TYPES).optional(),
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
  /** `box` prints the Flutter bank box (1 pt frame, intro sentence, label : value columns). Absent is `plain`. */
  style?: BankDetailsStyle;
  /** Box style only: the sentence above the rows. Absent prints the default; an empty string prints none. */
  intro?: string;
}
export const BANK_DETAILS_STYLES = ["plain", "box"] as const;
export type BankDetailsStyle = (typeof BANK_DETAILS_STYLES)[number];
/** The intro sentence a box-style bank block prints when its `intro` is absent. */
export const DEFAULT_BANK_INTRO =
  "Kindly transfer the payment to the following bank account:";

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
  style: z.enum(BANK_DETAILS_STYLES).optional(),
  intro: z.string().optional(),
});

// 10. PaymentTermsBlock
export interface PaymentTermsBlock {
  type: "payment_terms";
  id: string;
  title?: string;
  terms: string[];
  /** `bullets` prints one bullet per line (the Flutter look). Absent is `plain`. */
  listStyle?: ListStyle;
}

export const paymentTermsBlockSchema = z.object({
  type: z.literal("payment_terms"),
  id: z.string(),
  title: z.string().optional(),
  terms: z.array(z.string()),
  listStyle: listStyleSchema.optional(),
});

/* ------------------------------------------------------- Free-form blocks */

/** Named text/rule colours. A palette, not raw hex, so a design never carries an arbitrary colour. */
export const BLOCK_COLORS = [
  "default",
  "muted",
  "accent",
  "success",
  "warning",
  "danger",
] as const;
export type BlockColor = (typeof BLOCK_COLORS)[number];
const blockColorSchema = z.enum(BLOCK_COLORS);

export const TEXT_BLOCK_LEVELS = ["h1", "h2", "h3", "paragraph"] as const;
export type TextBlockLevel = (typeof TEXT_BLOCK_LEVELS)[number];

// 11. TextBlock: a free heading or paragraph; `{{variables}}` are filled when the document prints.
export interface TextBlock {
  type: "text";
  id: string;
  text: string;
  level?: TextBlockLevel;
  align?: "left" | "center" | "right";
  bold?: boolean;
  italic?: boolean;
  color?: BlockColor;
}

const textBlockSchema = z.object({
  type: z.literal("text"),
  id: z.string(),
  text: z.string(),
  level: z.enum(TEXT_BLOCK_LEVELS).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  color: blockColorSchema.optional(),
});

// 12. ImageBlock: only pictures the organization already has (no uploads: a design snapshot is size-capped).
export const IMAGE_BLOCK_SOURCES = [
  "logo",
  "letterhead",
  "stamp",
  "signature",
] as const;
export type ImageBlockSource = (typeof IMAGE_BLOCK_SOURCES)[number];
export type ImageBlockSize = "small" | "medium" | "large";

export interface ImageBlock {
  type: "image";
  id: string;
  source: ImageBlockSource;
  size?: ImageBlockSize;
  align?: "left" | "center" | "right";
  alt?: string;
}

const imageBlockSchema = z.object({
  type: z.literal("image"),
  id: z.string(),
  source: z.enum(IMAGE_BLOCK_SOURCES).default("logo"),
  size: z.enum(["small", "medium", "large"]).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  alt: z.string().optional(),
});

// 13. DividerBlock: a horizontal rule with space around it.
export interface DividerBlock {
  type: "divider";
  id: string;
  thickness?: number; // points
  spacingMm?: number; // space above and below
  color?: BlockColor;
}

const dividerBlockSchema = z.object({
  type: z.literal("divider"),
  id: z.string(),
  thickness: z.number().min(0.25).max(6).optional(),
  spacingMm: z.number().min(0).max(30).optional(),
  color: blockColorSchema.optional(),
});

// 14. SpacerBlock: blank vertical space.
export interface SpacerBlock {
  type: "spacer";
  id: string;
  heightMm: number;
}

const spacerBlockSchema = z.object({
  type: z.literal("spacer"),
  id: z.string(),
  heightMm: z.number().min(1).max(100),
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
  | PaymentTermsBlock
  | TextBlock
  | ImageBlock
  | DividerBlock
  | SpacerBlock;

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
  textBlockSchema,
  imageBlockSchema,
  dividerBlockSchema,
  spacerBlockSchema,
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

/** A person who signs the document. Absent `signers` on a template means the editor's generic defaults. */
export interface TemplateSigner {
  id: string;
  name: string;
  role: string;
  email?: string;
}

/** A typed field placed for one signer; the signature block prints it. */
export interface TemplateField {
  id: string;
  type: TemplateFieldType;
  signerId: string;
  label: string;
  required: boolean;
}

export interface TemplateLayoutSchema {
  version: 2;
  kind: DocumentKind;
  pageConfig: PageConfig;
  brandConfig: BrandConfig;
  rows: LayoutGridRow[];
  signers?: TemplateSigner[];
  fields?: TemplateField[];
}

export const templateLayoutSchemaValidator = z.object({
  version: z.literal(2),
  kind: z.enum(DOCUMENT_KINDS),
  pageConfig: pageConfigSchema,
  brandConfig: brandConfigSchema,
  rows: z.array(layoutGridRowSchema),
  signers: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        role: z.string(),
        email: z.string().optional(),
      }),
    )
    .optional(),
  fields: z
    .array(
      z.object({
        id: z.string(),
        type: z.enum(TEMPLATE_FIELD_TYPES),
        signerId: z.string(),
        label: z.string(),
        required: z.boolean().default(true),
      }),
    )
    .optional(),
});

/* ---------------------------------------------------- Default Factory Helper */

/**
 * The default canvas of a document kind. The designs themselves live in `../template-designs` (data only, no company,
 * bank or country content); these two factories stay as the stable entry points.
 */
export function createDefaultTemplateSchema(
  kind: DocumentKind = "quote",
): TemplateLayoutSchema {
  return buildDesignForSchemaKind(kind);
}

/** The "Commercial invoice" design: itemised invoice with discount, shipping, retention and balance due now. */
export function createCommercialTaxInvoiceSchema(): TemplateLayoutSchema {
  return designDefById("commercial_invoice")!.build();
}
