/* eslint-disable local/feature-policy -- document design colours are user-facing brand data, not application theme colours (design-standard §7) */
import type {
  BankDetailsBlock,
  BrandConfig,
  DocumentKind,
  DocumentTitleBlock,
  GridColumn,
  KeyValuePair,
  ListStyle,
  LayoutGridRow,
  PageConfig,
  PartyCardBlock,
  RichTextSectionBlock,
  SignatureColumn,
  TableColumnDef,
  TemplateBlock,
  TemplateLayoutSchema,
  WaterfallItem,
  WaterfallItemKind,
} from "./types/template-schema";
import { LETTER_STARTERS } from "./letter-starters";

/**
 * The built-in designs. Each one is a complete canvas (`TemplateLayoutSchema`) made only of merge variables from
 * `variables.ts` and neutral wording: nothing here names a company, a bank or a country, tax lines take the document's
 * own percentage and money takes the document's own currency. Every design must stay under the document snapshot cap
 * (`LAYOUT_SNAPSHOT_MAX_BYTES`), which a test asserts.
 *
 * This file holds data only and imports types only, so `types/template-schema.ts` can build its default schemas from it.
 */

export type DesignKind = "quote" | "invoice" | "letter";

export interface DesignDef {
  id: string;
  name: string;
  description: string;
  icon: string;
  kind: DesignKind;
  /** The canvas kind the schema carries. */
  schemaKind: DocumentKind;
  /** A blank starting point rather than a purpose-built design. */
  blank?: boolean;
  build: () => TemplateLayoutSchema;
}

/* ------------------------------------------------------------------ helpers */

const col = (id: string, widthPct: number, block: TemplateBlock): GridColumn => ({
  id,
  widthPct,
  block,
});
const row = (id: string, ...columns: GridColumn[]): LayoutGridRow => ({
  id,
  visible: true,
  columns,
});
const full = (id: string, block: TemplateBlock): LayoutGridRow =>
  row(`row_${id}`, col(`col_${id}`, 100, block));

function page(over: Partial<PageConfig> = {}): PageConfig {
  return {
    size: "A4",
    orientation: "portrait",
    isPreprintedLetterhead: false,
    marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
    fontFamilyEn: "Inter",
    fontFamilyAr: "Cairo",
    baseFontSizePt: 10,
    ...over,
  };
}

function brand(
  accentColor: string,
  secondaryTintColor: string,
  headerLayout: BrandConfig["headerLayout"],
  over: Partial<BrandConfig> = {},
): BrandConfig {
  return {
    accentColor,
    secondaryTintColor,
    headerLayout,
    showLogo: true,
    showArabicName: true,
    showTagline: true,
    showContactDetails: true,
    showTrn: true,
    trnLabel: "Tax no.:",
    showCrn: true,
    crnLabel: "Reg. no.:",
    ...over,
  };
}

const header = (): LayoutGridRow =>
  full("header", { type: "company_header", id: "company_header_1" });

const title = (
  text: string,
  over: Partial<DocumentTitleBlock> = {},
): LayoutGridRow =>
  full("title", { type: "document_title", id: "doc_title_1", title: text, ...over });

const client = (
  label: string,
  over: Partial<PartyCardBlock> = {},
): TemplateBlock => ({
  type: "party_card",
  id: "party_client",
  title: label,
  partyType: "client",
  showAddress: true,
  showEmail: true,
  ...over,
});

const company = (label: string, over: Partial<PartyCardBlock> = {}): TemplateBlock => ({
  type: "party_card",
  id: "party_company",
  title: label,
  partyType: "contractor",
  showAddress: true,
  showEmail: true,
  showPhone: true,
  showTrn: true,
  ...over,
});

const facts = (id: string, ...pairs: [string, string][]): TemplateBlock => ({
  type: "key_value_grid",
  id,
  pairs: pairs.map(([label, value]): KeyValuePair => ({ label, value })),
});

const richNotes = (heading = "Notes", listStyle?: ListStyle): LayoutGridRow =>
  full("notes", {
    type: "rich_text_section",
    id: "rich_text_notes",
    title: heading,
    contentHtml: "",
    ...(listStyle ? { listStyle } : {}),
  });

const text = (id: string, html: string, heading?: string): TemplateBlock => {
  const block: RichTextSectionBlock = {
    type: "rich_text_section",
    id,
    contentHtml: html,
  };
  if (heading) block.title = heading;
  return block;
};

const terms = (heading = "Payment terms", listStyle?: ListStyle): TemplateBlock => ({
  type: "payment_terms",
  id: "payment_terms_1",
  title: heading,
  terms: ["{{doc.payment_terms}}"],
  ...(listStyle ? { listStyle } : {}),
});

const bank = (heading = "Bank details"): BankDetailsBlock => {
  const block: BankDetailsBlock = {
    type: "bank_details",
    id: "bank_details_1",
    title: heading,
    accountName: "",
    accountNumber: "",
    iban: "",
    bankName: "",
  };
  return block;
};

const column = (
  id: string,
  label: string,
  key: string,
  widthPct: number,
  align: TableColumnDef["align"] = "left",
  formula?: string,
): TableColumnDef => ({
  id,
  label,
  key,
  widthPct,
  align,
  visible: true,
  ...(formula ? { formula } : {}),
});

const standardColumns = (labels: {
  description?: string;
  rate?: string;
  amount?: string;
} = {}): TableColumnDef[] => [
  column("c_sn", "#", "sn", 6, "center"),
  column("c_desc", labels.description ?? "Description", "description", 46),
  column("c_qty", "Qty", "quantity", 12, "right"),
  column("c_rate", labels.rate ?? "Unit price", "rate", 18, "right"),
  column("c_amt", labels.amount ?? "Amount", "amount", 18, "right", "quantity * rate"),
];

type TableLook = Pick<
  Extract<TemplateBlock, { type: "dynamic_table" }>,
  "density" | "gridStyle" | "headerStyle"
>;

const table = (
  columns: TableColumnDef[],
  look: TableLook,
  over: { showSubtotal?: boolean; hasSectionHeaders?: boolean; isProgressValuation?: boolean } = {},
): TemplateBlock => ({
  type: "dynamic_table",
  id: "items_table_1",
  columns,
  ...look,
  showSubtotal: over.showSubtotal ?? true,
  ...(over.hasSectionHeaders ? { hasSectionHeaders: true } : {}),
  ...(over.isProgressValuation ? { isProgressValuation: true } : {}),
});

const line = (
  id: string,
  label: string,
  kind: WaterfallItemKind,
): WaterfallItem => ({ id, label, kind, visible: true });

const totals = (
  layoutStyle: "boxed" | "clean_ruled",
  ...items: WaterfallItem[]
): TemplateBlock => ({
  type: "waterfall_totals",
  id: "waterfall_totals_1",
  layoutStyle,
  items,
});

const signatures = (...columns: SignatureColumn[]): LayoutGridRow =>
  full("signatures", { type: "signature_matrix", id: "signature_matrix_1", columns });

const signer = (label: string, stamp = false): SignatureColumn => ({
  label,
  date: true,
  stamp,
});

const rule = (id = "divider_1"): LayoutGridRow =>
  full(id, { type: "divider", id, thickness: 1, spacingMm: 3, color: "accent" });

function schema(
  kind: DocumentKind,
  pageConfig: PageConfig,
  brandConfig: BrandConfig,
  rows: LayoutGridRow[],
): TemplateLayoutSchema {
  return { version: 2, kind, pageConfig, brandConfig, rows };
}

/** A free line of text (a `text` block), one row; `{{variables}}` fill in when the document prints. */
const textRow = (id: string, value: string, bold = false): LayoutGridRow =>
  full(id, { type: "text", id: `text_${id}`, text: value, ...(bold ? { bold: true } : {}) });

/**
 * The classic (Flutter) look shared by the two classic designs: the classic page chrome, a logo-and-name header with a
 * rule, the centred title strip with a long date, no extra company details in the header (they print in the foot).
 */
const classicBrand = (): BrandConfig =>
  brand("#0F3284", "#F8FAFC", "minimal_left", {
    showTagline: false,
    showTrn: false,
    showCrn: false,
  });
const classicHeader = (): LayoutGridRow =>
  full("header", {
    type: "company_header",
    id: "company_header_1",
    settings: { headerStyle: "classic" },
  });
const classicTitle = (heading: string): LayoutGridRow =>
  title(heading, {
    layoutStyle: "center_title_ref_left_date_right",
    underline: true,
    referenceLabel: "Ref:",
    showDate: true,
    dateLabel: "Date:",
    dateFormat: "long",
  });
/** The classic recipient: a plain, boxless card with the name and address (no e-mail, as the Flutter documents print). */
const classicRecipient = (heading?: string): LayoutGridRow =>
  full("recipient", client(heading ?? "", { showEmail: false, title: heading }));
const classicTable = (
  columns: TableColumnDef[],
  headerStyle: "black" | "plain",
  bannerFill: "grey100" | "grey200",
  gridColor?: string,
): TemplateBlock => ({
  type: "dynamic_table",
  id: "items_table_1",
  columns,
  density: "standard",
  gridStyle: "classic",
  ...(gridColor ? { gridColor } : {}),
  headerStyle,
  showSubtotal: true,
  bannerRows: true,
  bannerFill,
  showSubtotals: true,
});
/** The Flutter bank box: a framed intro sentence and label : value rows, with no heading of its own. */
const classicBank = (): LayoutGridRow =>
  full("bank", {
    ...bank(""),
    style: "box",
    intro: "Direct Transfer of funds can also be made to our account which is furnished below.",
  });
const classicTotals = (...items: WaterfallItem[]): LayoutGridRow =>
  full("totals", {
    type: "waterfall_totals",
    id: "waterfall_totals_1",
    layoutStyle: "clean_ruled",
    totalsStyle: "ruled",
    items,
  });

const ISSUE = "{{doc.issue_date}}";
const DUE = "{{doc.due_date}}";
const PROJECT = "{{project.name}}";

/* ------------------------------------------------------------------- quotes */

function blankQuote(): TemplateLayoutSchema {
  return schema("quote", page(), brand("#334155", "#F8FAFC", "minimal_left"), [
    header(),
    richNotes(),
  ]);
}

function quotation(): TemplateLayoutSchema {
  return schema("quote", page(), brand("#1E3A8A", "#EFF6FF", "split_2col"), [
    header(),
    title("QUOTATION", {
      layoutStyle: "left_title_badge_right",
      referenceLabel: "Quote no.:",
      showReferenceBadge: true,
    }),
    row(
      "row_parties",
      col("col_party", 55, client("Prepared for")),
      col(
        "col_facts",
        45,
        facts(
          "facts_1",
          ["Date", ISSUE],
          ["Valid until", DUE],
          ["Project", PROJECT],
          ["Subject", "{{project.subject}}"],
        ),
      ),
    ),
    full(
      "items",
      table(standardColumns(), {
        density: "standard",
        gridStyle: "horizontal",
        headerStyle: "solid",
      }),
    ),
    row(
      "row_totals",
      col("col_terms", 55, terms()),
      col(
        "col_totals",
        45,
        totals(
          "boxed",
          line("subtotal", "Subtotal", "subtotal"),
          line("discount", "Discount", "discount"),
          line("tax", "Tax", "tax"),
          line("shipping", "Shipping", "shipping"),
          line("total", "Total", "grand_total"),
        ),
      ),
    ),
    richNotes(),
    signatures(signer("Prepared by"), signer("Customer acceptance")),
  ]);
}

/** The Flutter quotation: black table heading, ruled totals, terms before notes, no signatures. */
function classicQuote(): TemplateLayoutSchema {
  return schema("quote", page({ chrome: "classic" }), classicBrand(), [
    classicHeader(),
    classicTitle("QUOTATION"),
    textRow("to", "To,"),
    textRow("salutation", "{{doc.salutation}}", true),
    classicRecipient(),
    textRow("project", "Project: {{project.name}}", true),
    textRow("subject", "Subject: {{project.subject}}", true),
    full(
      "items",
      classicTable(
        [
          column("c_sn", "#", "sn", 7, "center"),
          column("c_desc", "Description", "description", 52),
          column("c_qty", "Qty", "quantity", 11, "center"),
          column("c_rate", "Rate", "rate", 14, "right"),
          column("c_amt", "Amount", "amount", 16, "right", "quantity * rate"),
        ],
        "black",
        "grey200",
        // The Flutter quote grid is grey 9E9E9E (the invoice's is black).
        "#9E9E9E",
      ),
    ),
    classicTotals(
      line("subtotal", "Subtotal", "subtotal"),
      line("discount", "Discount", "discount"),
      line("tax", "Tax", "tax"),
      line("shipping", "Shipping Charges", "shipping"),
      line("adjustment", "Adjustment", "adjustment"),
      line("round_off", "Round Off", "round_off"),
      line("retention", "Retention", "retention"),
      line("total", "Total", "grand_total"),
    ),
    full("terms", terms("Payment Terms:", "bullets")),
    richNotes("Notes:", "bullets"),
  ]);
}

function proposal(): TemplateLayoutSchema {
  return schema("quote", page(), brand("#0F766E", "#F0FDFA", "minimal_left", { showTagline: false }), [
    header(),
    title("PROPOSAL", {
      layoutStyle: "left_title_only",
      subtitle: "Prepared for {{client.name}}",
      referenceLabel: "Proposal no.:",
      showReferenceBadge: true,
      showDate: true,
      dateLabel: "Date:",
    }),
    rule(),
    full("overview", text("rich_text_overview", "<p>{{project.subject}}</p>", "Overview")),
    row(
      "row_parties",
      col("col_party", 50, client("Client")),
      col(
        "col_facts",
        50,
        facts("facts_1", ["Project", PROJECT], ["Valid until", DUE], ["Contact", "{{client.email}}"]),
      ),
    ),
    full(
      "items",
      table(
        standardColumns({ description: "Scope of work", amount: "Investment" }),
        { density: "relaxed", gridStyle: "minimal", headerStyle: "subtle" },
        { showSubtotal: false },
      ),
    ),
    row(
      "row_totals",
      col("col_terms", 55, terms("Terms")),
      col(
        "col_totals",
        45,
        totals(
          "clean_ruled",
          line("subtotal", "Subtotal", "subtotal"),
          line("tax", "Tax", "tax"),
          line("total", "Total investment", "grand_total"),
        ),
      ),
    ),
    richNotes("Next steps"),
    signatures(signer("Accepted for the client"), signer("Issued by")),
  ]);
}

function boqQuote(): TemplateLayoutSchema {
  return schema("quote", page({ marginsMm: { top: 12, right: 12, bottom: 12, left: 12 } }), brand("#B45309", "#FFFBEB", "bilingual_3col"), [
    header(),
    title("BILL OF QUANTITIES", {
      layoutStyle: "center_title_ref_left_date_right",
      underline: true,
      referenceLabel: "Ref:",
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_party", 50, client("Client")),
      col(
        "col_facts",
        50,
        facts("facts_1", ["Project", PROJECT], ["Valid until", DUE], ["Subject", "{{project.subject}}"]),
      ),
    ),
    full(
      "items",
      table(
        [
          column("c_sn", "S.No", "sn", 8, "center"),
          column("c_desc", "Scope of work", "description", 46),
          column("c_qty", "Qty", "quantity", 12, "right"),
          column("c_rate", "Rate", "rate", 17, "right"),
          column("c_amt", "Amount", "amount", 17, "right", "quantity * rate"),
        ],
        { density: "compact", gridStyle: "bordered", headerStyle: "charcoal" },
        { hasSectionHeaders: true },
      ),
    ),
    row(
      "row_totals",
      col("col_terms", 55, terms("Commercial terms")),
      col(
        "col_totals",
        45,
        totals(
          "boxed",
          line("subtotal", "Subtotal", "subtotal"),
          line("discount", "Discount", "discount"),
          line("tax", "Tax", "tax"),
          line("retention", "Retention", "retention"),
          line("total", "Total", "grand_total"),
        ),
      ),
    ),
    richNotes("Notes and exclusions"),
    signatures(signer("Prepared by"), signer("Authorised signatory", true)),
  ]);
}

function purchaseOrder(): TemplateLayoutSchema {
  return schema("purchase_order", page(), brand("#334155", "#F1F5F9", "split_2col"), [
    header(),
    title("PURCHASE ORDER", {
      layoutStyle: "left_title_badge_right",
      referenceLabel: "PO no.:",
      showReferenceBadge: true,
    }),
    row(
      "row_parties",
      col("col_vendor", 34, client("Vendor")),
      col("col_buyer", 33, company("Issued by")),
      col(
        "col_facts",
        33,
        facts("facts_1", ["Order date", ISSUE], ["Required by", DUE], ["Project", PROJECT]),
      ),
    ),
    full(
      "items",
      table(standardColumns({ rate: "Unit cost" }), {
        density: "standard",
        gridStyle: "bordered",
        headerStyle: "charcoal",
      }),
    ),
    row(
      "row_totals",
      col("col_terms", 55, terms("Payment and delivery terms")),
      col(
        "col_totals",
        45,
        totals(
          "boxed",
          line("subtotal", "Subtotal", "subtotal"),
          line("discount", "Discount", "discount"),
          line("tax", "Tax", "tax"),
          line("shipping", "Shipping", "shipping"),
          line("total", "Order total", "grand_total"),
        ),
      ),
    ),
    richNotes("Delivery instructions"),
    signatures(signer("Issued by"), signer("Approved by", true)),
  ]);
}

/* ----------------------------------------------------------------- invoices */

function blankInvoice(): TemplateLayoutSchema {
  return schema("tax_invoice", page(), brand("#334155", "#F8FAFC", "minimal_left"), [
    header(),
    richNotes(),
  ]);
}

function taxInvoice(): TemplateLayoutSchema {
  return schema(
    "tax_invoice",
    page(),
    brand("#0F172A", "#F8FAFC", "bilingual_3col", {
      trnLabel: "Tax registration no.:",
      showTagline: false,
    }),
    [
      header(),
      title("TAX INVOICE", {
        layoutStyle: "left_title_badge_right",
        referenceLabel: "Invoice no.:",
        showReferenceBadge: true,
      }),
      row(
        "row_parties",
        col("col_supplier", 50, company("Supplier")),
        col("col_client", 50, client("Recipient", { showPhone: true, showTrn: true })),
      ),
      full(
        "facts",
        facts(
          "facts_1",
          ["Issue date", ISSUE],
          ["Due date", DUE],
          ["Project", PROJECT],
          ["Contract reference", "{{doc.contract_ref}}"],
        ),
      ),
      full(
        "items",
        table(standardColumns(), {
          density: "standard",
          gridStyle: "bordered",
          headerStyle: "solid",
        }),
      ),
      row(
        "row_totals",
        col("col_terms", 50, terms("Payment terms")),
        col(
          "col_totals",
          50,
          totals(
            "boxed",
            line("subtotal", "Subtotal", "subtotal"),
            line("discount", "Discount", "discount"),
            line("tax", "Tax amount", "tax"),
            line("shipping", "Shipping", "shipping"),
            line("round_off", "Round off", "round_off"),
            line("total", "Total payable", "grand_total"),
            line("balance", "Balance due", "balance_due"),
          ),
        ),
      ),
      full("bank", bank()),
      richNotes(),
      signatures(signer("Authorised signatory")),
    ],
  );
}

/** The Flutter invoice: plain table heading, ruled totals, notes then terms then a boxed bank block, no signatures. */
function classicInvoice(): TemplateLayoutSchema {
  return schema("tax_invoice", page({ chrome: "classic" }), classicBrand(), [
    classicHeader(),
    classicTitle("INVOICE"),
    classicRecipient("To:"),
    textRow("project", "Project: {{project.name}}", true),
    textRow("subject", "Subject: {{project.subject}}", true),
    full(
      "items",
      classicTable(
        [
          column("c_sn", "S.No", "sn", 8, "center"),
          column("c_desc", "Scope of Job", "description", 50),
          column("c_qty", "Quantity", "quantity", 12, "center"),
          column("c_rate", "Rate per unit price", "rate", 15, "right"),
          column("c_amt", "Total", "amount", 15, "right", "quantity * rate"),
        ],
        "plain",
        "grey100",
      ),
    ),
    classicTotals(
      line("subtotal", "Subtotal", "subtotal"),
      line("discount", "Discount", "discount"),
      line("tax", "Tax", "tax"),
      line("shipping", "Shipping Charges", "shipping"),
      line("adjustment", "Adjustment", "adjustment"),
      line("round_off", "Round Off", "round_off"),
      line("retention", "Retention", "retention"),
      line("balance", "Balance Due", "balance_due"),
    ),
    richNotes("Notes:", "bullets"),
    full("terms", terms("Payment Terms:", "bullets")),
    classicBank(),
  ]);
}

function commercialInvoice(): TemplateLayoutSchema {
  return schema("tax_invoice", page(), brand("#1D4ED8", "#EFF6FF", "split_2col"), [
    header(),
    title("INVOICE", {
      layoutStyle: "center_title_ref_left_date_right",
      underline: true,
      referenceLabel: "Invoice no.:",
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_party", 50, client("Invoiced to")),
      col(
        "col_facts",
        50,
        facts(
          "facts_1",
          ["Issue date", ISSUE],
          ["Due date", DUE],
          ["Project", PROJECT],
          ["Contract reference", "{{doc.contract_ref}}"],
        ),
      ),
    ),
    full(
      "items",
      table(standardColumns({ description: "Item" }), {
        density: "relaxed",
        gridStyle: "horizontal",
        headerStyle: "subtle",
      }),
    ),
    row(
      "row_totals",
      col("col_terms", 50, terms()),
      col(
        "col_totals",
        50,
        totals(
          "clean_ruled",
          line("subtotal", "Subtotal", "subtotal"),
          line("discount", "Discount", "discount"),
          line("tax", "Tax", "tax"),
          line("shipping", "Shipping", "shipping"),
          line("adjustment", "Adjustment", "adjustment"),
          line("round_off", "Round off", "round_off"),
          line("gross", "Gross total", "gross_total"),
          line("retention", "Retention", "retention"),
          line("balance", "Balance due now", "balance_due"),
        ),
      ),
    ),
    full("bank", bank()),
    richNotes(),
  ]);
}

function ipcPaymentApplication(): TemplateLayoutSchema {
  return schema(
    "ipc_payment_app",
    page({ orientation: "landscape", marginsMm: { top: 12, right: 12, bottom: 12, left: 12 } }),
    brand("#9A3412", "#FFF7ED", "banner_full"),
    [
      header(),
      title("INTERIM PAYMENT APPLICATION", {
        layoutStyle: "left_title_badge_right",
        subtitle: "Valuation period: {{doc.valuation_period}}",
        referenceLabel: "IPC no.:",
        showReferenceBadge: true,
      }),
      row(
        "row_parties",
        col("col_party", 40, client("Main contractor")),
        col(
          "col_facts",
          60,
          facts(
            "facts_1",
            ["Date", ISSUE],
            ["Project", PROJECT],
            ["Contract reference", "{{doc.contract_ref}}"],
            ["Location", "{{project.plot_number}}"],
            ["Consultant", "{{project.consultant}}"],
          ),
        ),
      ),
      full(
        "items",
        table(
          [
            column("c_num", "#", "sn", 4, "center"),
            column("c_desc", "Description of work", "description", 24),
            column("c_uom", "Unit", "uom", 6, "center"),
            column("c_cqty", "Contract qty", "contract_qty", 8, "right"),
            column("c_rate", "Rate", "rate", 8, "right"),
            column("c_camt", "Contract amount", "contract_amount", 11, "right", "contract_qty * rate"),
            column("c_pqty", "Previous qty", "previous_qty", 8, "right"),
            column("c_iqty", "Current qty", "current_qty", 8, "right"),
            column("c_tqty", "Cumulative qty", "cumulative_qty", 8, "right", "previous_qty + current_qty"),
            column("c_pct", "Work %", "work_done_pct", 6, "right", "(cumulative_qty / contract_qty) * 100"),
            column("c_amt", "Total done", "amount", 9, "right", "cumulative_qty * rate"),
          ],
          { density: "compact", gridStyle: "bordered", headerStyle: "charcoal" },
          { hasSectionHeaders: true, isProgressValuation: true },
        ),
      ),
      // No payment terms block: a payment application never prints the organization's payment terms.
      full(
        "totals",
        totals(
          "boxed",
          line("subtotal", "Gross valuation", "subtotal"),
          line("retention", "Less: retention", "retention"),
          line("tax", "Tax", "tax"),
          line("total", "Net certified for payment", "grand_total"),
          line("balance", "Balance due", "balance_due"),
        ),
      ),
      signatures(
        signer("Prepared by (subcontractor)", true),
        signer("Verified by (main contractor)", true),
        signer("Approved by (consultant)", true),
      ),
    ],
  );
}

function deliveryNote(): TemplateLayoutSchema {
  return schema("delivery_note", page(), brand("#475569", "#F8FAFC", "split_2col"), [
    header(),
    title("DELIVERY NOTE", {
      layoutStyle: "left_title_badge_right",
      referenceLabel: "Delivery no.:",
      showReferenceBadge: true,
    }),
    row(
      "row_parties",
      col("col_party", 50, client("Deliver to")),
      col(
        "col_facts",
        50,
        facts(
          "facts_1",
          ["Delivery date", ISSUE],
          ["Project", PROJECT],
          ["Order reference", "{{doc.contract_ref}}"],
        ),
      ),
    ),
    full(
      "items",
      table(
        [
          column("c_sn", "#", "sn", 8, "center"),
          column("c_desc", "Description", "description", 72),
          column("c_qty", "Qty delivered", "quantity", 20, "right"),
        ],
        { density: "standard", gridStyle: "horizontal", headerStyle: "subtle" },
        { showSubtotal: false },
      ),
    ),
    richNotes("Delivery notes"),
    signatures(signer("Delivered by"), signer("Received by", true)),
  ]);
}

/* ------------------------------------------------------------------ letters */

function blankLetter(): TemplateLayoutSchema {
  return schema("noc_letter", page(), brand("#334155", "#F8FAFC", "minimal_left"), [
    header(),
    richNotes(""),
  ]);
}

function subcontractAgreement(): TemplateLayoutSchema {
  return schema("subcontract_agreement", page(), brand("#111827", "#F3F4F6", "bilingual_3col"), [
    header(),
    title("SUBCONTRACT AGREEMENT", {
      layoutStyle: "center_title_ref_left_date_right",
      underline: true,
      referenceLabel: "Agreement no.:",
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_first", 34, client("First party")),
      col("col_second", 33, company("Second party", { showPhone: false, showTrn: false })),
      col(
        "col_facts",
        33,
        facts(
          "facts_1",
          ["Agreement date", ISSUE],
          ["Contract reference", "{{doc.contract_ref}}"],
          ["Project", PROJECT],
          ["Location", "{{project.plot_number}}"],
        ),
      ),
    ),
    full(
      "scope",
      text(
        "rich_text_scope",
        "<p>This agreement is made on {{doc.issue_date}} between the parties named above for the works at {{project.name}} under contract reference {{doc.contract_ref}}.</p>",
        "Scope of works",
      ),
    ),
    richNotes("Articles of agreement"),
    full(
      "items",
      table(
        [
          column("c_sn", "#", "sn", 8, "center"),
          column("c_desc", "Milestone or deliverable", "description", 60),
          column("c_amt", "Value", "amount", 32, "right"),
        ],
        { density: "standard", gridStyle: "bordered", headerStyle: "solid" },
      ),
    ),
    row(
      "row_totals",
      col("col_terms", 55, terms("Payment schedule")),
      col(
        "col_totals",
        45,
        totals(
          "clean_ruled",
          line("subtotal", "Subtotal", "subtotal"),
          line("tax", "Tax", "tax"),
          line("retention", "Retention", "retention"),
          line("total", "Contract value", "grand_total"),
        ),
      ),
    ),
    signatures(signer("First party", true), signer("Second party", true)),
  ]);
}

function completionCertificate(): TemplateLayoutSchema {
  return schema("completion_certificate", page(), brand("#166534", "#F0FDF4", "bilingual_3col"), [
    header(),
    title("COMPLETION CERTIFICATE", {
      layoutStyle: "center_title_ref_left_date_right",
      subtitle: "{{project.name}}",
      underline: true,
      referenceLabel: "Certificate no.:",
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_party", 50, client("Issued to")),
      col(
        "col_facts",
        50,
        facts(
          "facts_1",
          ["Handover date", ISSUE],
          ["Contract reference", "{{doc.contract_ref}}"],
          ["Consultant", "{{project.consultant}}"],
        ),
      ),
    ),
    full(
      "statement",
      text(
        "rich_text_statement",
        "<p>This is to certify that the works under contract reference {{doc.contract_ref}} at {{project.name}} have been inspected and completed, and are handed over to {{client.name}}.</p>",
        "Statement of completion",
      ),
    ),
    full(
      "items",
      table(
        [
          column("c_sn", "#", "sn", 8, "center"),
          column("c_desc", "Scope or system handed over", "description", 72),
          column("c_qty", "Qty", "quantity", 20, "right"),
        ],
        { density: "standard", gridStyle: "bordered", headerStyle: "solid" },
        { showSubtotal: false },
      ),
    ),
    richNotes("Remarks"),
    signatures(
      signer("Executed by", true),
      signer("Certified by (consultant)", true),
      signer("Accepted by", true),
    ),
  ]);
}

function offerLetter(): TemplateLayoutSchema {
  return schema("offer_letter", page(), brand("#4338CA", "#EEF2FF", "banner_full", { showTagline: false }), [
    header(),
    title("OFFER LETTER", {
      layoutStyle: "left_title_only",
      referenceLabel: "Ref:",
      showReferenceBadge: true,
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_party", 55, client("To")),
      col("col_facts", 45, facts("facts_1", ["Subject", "{{project.subject}}"])),
    ),
    full("salutation", text("rich_text_salutation", "<p>{{doc.salutation}}</p>")),
    richNotes(""),
    full("terms", text("rich_text_terms", "", "Terms of the offer")),
    signatures(signer("Issued by", true), signer("Accepted by")),
  ]);
}

function nocLetter(): TemplateLayoutSchema {
  return schema("noc_letter", page(), brand("#374151", "#F9FAFB", "minimal_left", { showTagline: false }), [
    header(),
    title("NO OBJECTION CERTIFICATE", {
      layoutStyle: "center_title_ref_left_date_right",
      underline: true,
      referenceLabel: "Ref:",
      showDate: true,
      dateLabel: "Date:",
    }),
    row(
      "row_parties",
      col("col_party", 55, client("To whom it may concern")),
      col("col_facts", 45, facts("facts_1", ["Project", PROJECT], ["Subject", "{{project.subject}}"])),
    ),
    full("salutation", text("rich_text_salutation", "<p>{{doc.salutation}}</p>")),
    richNotes(""),
    signatures(signer("Authorised signatory", true)),
  ]);
}

/* ----------------------------------------------------------------- registry */

export const DESIGN_DEFS: readonly DesignDef[] = [
  {
    id: "blank_quote",
    name: "Blank",
    description: "Only your company header and an empty page to build on.",
    icon: "File",
    kind: "quote",
    schemaKind: "quote",
    blank: true,
    build: blankQuote,
  },
  {
    id: "quotation",
    name: "Quotation",
    description: "Standard price quotation with terms, a totals summary and customer acceptance.",
    icon: "FileText",
    kind: "quote",
    schemaKind: "quote",
    build: quotation,
  },
  {
    id: "classic_quote",
    name: "Classic quotation",
    description:
      "Classic quotation: black table header, ruled totals, header and footer on every page.",
    icon: "FileText",
    kind: "quote",
    schemaKind: "quote",
    build: classicQuote,
  },
  {
    id: "proposal",
    name: "Proposal",
    description: "Airy proposal with an overview, scope and investment, and next steps.",
    icon: "Presentation",
    kind: "quote",
    schemaKind: "quote",
    build: proposal,
  },
  {
    id: "boq_quote",
    name: "Bill of quantities",
    description: "Dense priced schedule with section headers, retention and a stamp.",
    icon: "HardHat",
    kind: "quote",
    schemaKind: "quote",
    build: boqQuote,
  },
  {
    id: "purchase_order",
    name: "Purchase order",
    description: "Order to a vendor with delivery instructions and approval.",
    icon: "ShoppingCart",
    kind: "quote",
    schemaKind: "purchase_order",
    build: purchaseOrder,
  },
  {
    id: "blank_invoice",
    name: "Blank",
    description: "Only your company header and an empty page to build on.",
    icon: "File",
    kind: "invoice",
    schemaKind: "tax_invoice",
    blank: true,
    build: blankInvoice,
  },
  {
    id: "tax_invoice",
    name: "Tax invoice",
    description:
      "Supplier and recipient details, dates, line items, tax and total payable, payment terms and bank details.",
    icon: "Receipt",
    kind: "invoice",
    schemaKind: "tax_invoice",
    build: taxInvoice,
  },
  {
    id: "classic_invoice",
    name: "Classic invoice",
    description:
      "Classic invoice: plain table header, ruled totals, notes, payment terms and a bank box, header and footer on every page.",
    icon: "Receipt",
    kind: "invoice",
    schemaKind: "tax_invoice",
    build: classicInvoice,
  },
  {
    id: "commercial_invoice",
    name: "Commercial invoice",
    description: "Itemised invoice with discount, shipping, retention and balance due now.",
    icon: "FileSpreadsheet",
    kind: "invoice",
    schemaKind: "tax_invoice",
    build: commercialInvoice,
  },
  {
    id: "ipc_payment_application",
    name: "Interim payment application",
    description: "Landscape valuation with previous, current and cumulative work and three sign-offs.",
    icon: "ClipboardList",
    kind: "invoice",
    schemaKind: "ipc_payment_app",
    build: ipcPaymentApplication,
  },
  {
    id: "delivery_note",
    name: "Delivery note",
    description: "Goods delivered with quantities only, signed by the receiver.",
    icon: "Truck",
    kind: "invoice",
    schemaKind: "delivery_note",
    build: deliveryNote,
  },
  {
    id: "blank_letter",
    name: "Blank",
    description: "Only your company header and an empty page to build on.",
    icon: "File",
    kind: "letter",
    schemaKind: "noc_letter",
    blank: true,
    build: blankLetter,
  },
  {
    id: "subcontract_agreement",
    name: "Subcontract agreement",
    description: "Parties, scope, articles, milestone values and two signatories.",
    icon: "FileCheck",
    kind: "letter",
    schemaKind: "subcontract_agreement",
    build: subcontractAgreement,
  },
  {
    id: "completion_certificate",
    name: "Completion certificate",
    description: "Statement of completion, handed-over items and three sign-offs.",
    icon: "Award",
    kind: "letter",
    schemaKind: "completion_certificate",
    build: completionCertificate,
  },
  {
    id: "offer_letter",
    name: "Offer letter",
    description: "Letter to a candidate or contractor with terms and acceptance.",
    icon: "Mail",
    kind: "letter",
    schemaKind: "offer_letter",
    build: offerLetter,
  },
  {
    id: "noc_letter",
    name: "No objection letter",
    description: "Short certificate letter with a single authorised signatory.",
    icon: "FileBadge",
    kind: "letter",
    schemaKind: "noc_letter",
    build: nocLetter,
  },
];

/**
 * The letter starters (`letter-starters.ts`) as designs, so a starter id resolves everywhere a design id does (the template
 * view, thumbnails, "Use this starter"). They are not part of `DESIGN_DEFS`: the document design picker and the "New
 * template" list keep offering only the canvas designs above.
 */
export const LETTER_STARTER_DEFS: readonly DesignDef[] = LETTER_STARTERS.map((starter) => ({
  id: starter.id,
  name: starter.name,
  description: starter.description,
  icon: starter.icon,
  kind: "letter" as const,
  schemaKind: starter.schemaKind,
  build: starter.build,
}));

export function designDefById(id: string): DesignDef | undefined {
  return (
    DESIGN_DEFS.find((d) => d.id === id) ??
    LETTER_STARTER_DEFS.find((d) => d.id === id)
  );
}

/** The design a canvas kind starts from when nothing else is chosen (`createDefaultTemplateSchema`). */
const DEFAULT_FOR_SCHEMA_KIND: Record<DocumentKind, string> = {
  quote: "quotation",
  tax_invoice: "tax_invoice",
  ipc_payment_app: "ipc_payment_application",
  purchase_order: "purchase_order",
  delivery_note: "delivery_note",
  subcontract_agreement: "subcontract_agreement",
  completion_certificate: "completion_certificate",
  offer_letter: "offer_letter",
  noc_letter: "noc_letter",
};

export function buildDesignForSchemaKind(kind: DocumentKind): TemplateLayoutSchema {
  return designDefById(DEFAULT_FOR_SCHEMA_KIND[kind])!.build();
}

/** The design a new document of a template kind starts from. */
export const DEFAULT_DESIGN_FOR_KIND: Record<DesignKind, string> = {
  quote: "quotation",
  invoice: "tax_invoice",
  letter: "noc_letter",
};

export function blankDesignIdForKind(kind: DesignKind): string {
  return `blank_${kind}`;
}
