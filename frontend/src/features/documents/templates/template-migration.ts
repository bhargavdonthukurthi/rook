/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
import {
  DEFAULT_BLOCK_ORDER,
  DEFAULT_TEMPLATE_CONFIG,
  type DocumentTemplateConfig,
  type TemplateBlockId,
} from "../template-customization";
import type {
  DocumentKind,
  GridColumn,
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
  WaterfallItem,
} from "./types/template-schema";

/**
 * Reads a template stored before canvas designs (a flat `DocumentTemplateConfig`: a starter plus overrides) as a canvas
 * design. The result prints the way the flat design did: the same sections in the same order, hidden sections kept as
 * hidden rows (so they can be switched back on), the same table look, totals lines, headings and signatory.
 * Pure; used when a stored template has no canvas yet.
 */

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

const HEX = /^#?[0-9a-fA-F]{6}$/;

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const one = (id: string, block: TemplateBlock): GridColumn => ({
  id: `col_${id}`,
  widthPct: 100,
  block,
});

function schemaKindOf(
  kind: DocumentKind | "invoice" | "receipt" | "letter",
): DocumentKind {
  if (kind === "invoice") return "tax_invoice";
  if (kind === "receipt") return "sales_receipt";
  if (kind === "letter") return "noc_letter";
  return kind;
}

const isInvoiceKind = (kind: DocumentKind) =>
  kind === "tax_invoice" ||
  kind === "sales_receipt" ||
  kind === "ipc_payment_app" ||
  kind === "delivery_note";

/** Migrates a flat template design to a canvas design. */
export function migrateLegacyTemplateToV2(
  legacy?: Partial<DocumentTemplateConfig>,
  kind: DocumentKind | "invoice" | "receipt" | "letter" = "quote",
): TemplateLayoutSchema {
  const defined = Object.fromEntries(
    Object.entries(legacy ?? {}).filter(([, v]) => v !== undefined && v !== null),
  ) as Partial<DocumentTemplateConfig>;
  const c: DocumentTemplateConfig = { ...DEFAULT_TEMPLATE_CONFIG, ...defined };
  const schemaKind = schemaKindOf(kind);
  const invoice = isInvoiceKind(schemaKind);
  const letterhead = c.headerLayout === "letterhead";

  const listed: TemplateBlockId[] =
    c.blockOrder && c.blockOrder.length > 0
      ? [...c.blockOrder]
      : [...DEFAULT_BLOCK_ORDER];
  const order = [...new Set(listed)];
  // A section the stored order does not list printed nothing: keep it as a hidden row so it can be switched on.
  for (const id of DEFAULT_BLOCK_ORDER) if (!order.includes(id)) order.push(id);
  const hidden = new Set<TemplateBlockId>(c.hiddenBlocks ?? []);
  for (const id of DEFAULT_BLOCK_ORDER) if (!listed.includes(id)) hidden.add(id);

  const totalsItems: WaterfallItem[] = [
    { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: c.showSubtotal },
    { id: "discount", label: "Discount", kind: "discount", visible: true },
    { id: "tax", label: "Tax", kind: "tax", visible: c.showTaxBreakdown },
    { id: "shipping", label: "Shipping charges", kind: "shipping", visible: true },
    { id: "adjustment", label: "Adjustment", kind: "adjustment", visible: true },
    { id: "round_off", label: "Round off", kind: "round_off", visible: true },
    { id: "total", label: "Total", kind: "grand_total", visible: true },
    { id: "retention", label: "Retention", kind: "retention", visible: c.showRetention },
    ...(invoice
      ? [{ id: "balance", label: "Balance due", kind: "balance_due" as const, visible: true }]
      : []),
  ];

  const sectionRows = (id: TemplateBlockId): LayoutGridRow[] => {
    switch (id) {
      case "header":
        return [];
      case "meta":
        return [
          {
            id: "row_meta",
            visible: true,
            columns: [
              one("meta", {
                type: "key_value_grid",
                id: "key_value_grid_1",
                pairs: [
                  { label: "Date", value: "{{doc.issue_date}}" },
                  {
                    label: invoice ? "Due date" : "Valid until",
                    value: "{{doc.due_date}}",
                  },
                ],
              }),
            ],
          },
        ];
      case "recipient":
        return [
          {
            id: "row_parties",
            visible: true,
            columns: [
              one("party", {
                type: "party_card",
                id: "party_card_1",
                title: c.recipientPrefix,
                partyType: "client",
                showAddress: c.showClientAddress,
                showEmail: c.showClientEmail,
              }),
            ],
          },
        ];
      case "scope": {
        const pairs = [
          ...(c.showProject ? [{ label: "Project", value: "{{project.name}}" }] : []),
          ...(c.showSubject ? [{ label: "Subject", value: "{{project.subject}}" }] : []),
        ];
        if (pairs.length === 0) return [];
        return [
          {
            id: "row_scope",
            visible: true,
            columns: [one("scope", { type: "key_value_grid", id: "key_value_grid_scope", pairs })],
          },
        ];
      }
      case "items":
        return [
          {
            id: "row_items_table",
            visible: true,
            columns: [
              one("items_table", {
                type: "dynamic_table",
                id: "items_table_1",
                density: c.tableDensity,
                gridStyle: c.tableGridStyle,
                headerStyle: c.tableHeaderStyle,
                showSubtotal: c.showSubtotal,
                columns: [
                  { id: "c_sn", label: "#", key: "sn", widthPct: 6, align: "center", visible: true },
                  { id: "c_desc", label: "Description", key: "description", widthPct: 46, align: "left", visible: true },
                  { id: "c_qty", label: "Qty", key: "quantity", widthPct: 12, align: "right", visible: true },
                  { id: "c_rate", label: "Rate", key: "rate", widthPct: 18, align: "right", visible: true },
                  { id: "c_amt", label: "Amount", key: "amount", widthPct: 18, align: "right", visible: true, formula: "quantity * rate" },
                ],
              }),
            ],
          },
        ];
      case "totals":
        return [
          {
            id: "row_totals",
            visible: true,
            columns: [
              one("totals", {
                type: "waterfall_totals",
                id: "waterfall_totals_1",
                layoutStyle: c.totalsStyle === "boxed" ? "boxed" : "clean_ruled",
                items: totalsItems,
              }),
            ],
          },
        ];
      case "notes":
        return [
          {
            id: "row_notes",
            visible: true,
            columns: [
              one("notes", {
                type: "rich_text_section",
                id: "rich_text_notes",
                title: c.notesTitle,
                contentHtml: "",
              }),
            ],
          },
        ];
      case "terms": {
        const termsBlock: TemplateBlock = {
          type: "payment_terms",
          id: "payment_terms_1",
          title: c.termsTitle,
          terms: ["{{doc.payment_terms}}"],
        };
        const withBank = invoice && c.showBankDetails;
        return [
          {
            id: "row_terms",
            visible: true,
            columns: withBank
              ? [
                  { id: "col_terms", widthPct: 55, block: termsBlock },
                  {
                    id: "col_bank",
                    widthPct: 45,
                    block: {
                      type: "bank_details",
                      id: "bank_details_1",
                      accountName: "",
                      accountNumber: "",
                      iban: "",
                      bankName: "",
                    },
                  },
                ]
              : [one("terms", termsBlock)],
          },
        ];
      }
      case "signatures": {
        const column = c.showSignatoryBlock
          ? {
              label: "",
              name: c.signatoryName,
              designation: c.signatoryTitle,
              stamp: c.showStampBox,
            }
          : { label: "", stamp: c.showStampBox };
        return [
          {
            id: "row_signatures",
            visible: true,
            columns: [
              one("signatures", {
                type: "signature_matrix",
                id: "signature_matrix_1",
                columns: [column],
              }),
            ],
          },
        ];
      }
    }
  };

  const rows: LayoutGridRow[] = [
    {
      id: "row_header",
      visible: true,
      columns: [
        one("header", {
          type: "company_header",
          id: "company_header_1",
          settings: {
            showLogo: c.showLogo,
            showArabicName: c.showArabicName,
            showTagline: c.showTagline,
            showContactDetails: c.showContactInfo,
            showTrn: c.showTaxId,
            showCrn: c.showRegistration,
          },
        }),
      ],
    },
    {
      id: "row_title",
      visible: true,
      columns: [
        one("title", {
          type: "document_title",
          id: "doc_title_1",
          title: c.documentTitle,
          referenceLabel: c.referencePrefix,
          showReferenceBadge: true,
          layoutStyle: "left_title_badge_right",
        }),
      ],
    },
  ];
  for (const id of order) {
    for (const row of sectionRows(id)) {
      const off =
        hidden.has(id) ||
        (id === "signatures" && !c.showSignatoryBlock && !c.showStampBox);
      rows.push(off ? { ...row, visible: false } : row);
    }
  }
  if (c.footerNote.trim())
    // The canvas has no footer text of its own; the note becomes the last paragraph of the page.
    rows.push({
      id: "row_footer_note",
      visible: true,
      columns: [
        one("footer_note", {
          type: "rich_text_section",
          id: "rich_text_footer",
          contentHtml: `<p>${escapeHtml(c.footerNote.trim())}</p>`,
        }),
      ],
    });

  const accent = HEX.test(c.accentColor) ? c.accentColor : DEFAULT_TEMPLATE_CONFIG.accentColor;
  return {
    version: 2,
    kind: schemaKind,
    pageConfig: {
      size: "A4",
      orientation: c.pageOrientation ?? "portrait",
      isPreprintedLetterhead: letterhead,
      marginsMm: c.pageMarginsMm
        ? { ...c.pageMarginsMm }
        : { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 10,
      ...(c.watermarkText?.trim()
        ? {
            watermark: {
              enabled: true,
              text: c.watermarkText.trim(),
              opacityPct: 6,
            },
          }
        : {}),
    },
    brandConfig: {
      accentColor: accent.startsWith("#") ? accent : `#${accent}`,
      secondaryTintColor: "#F8FAFC",
      headerLayout: mapHeaderLayout(c.headerLayout),
      showLogo: c.showLogo,
      showArabicName: c.showArabicName,
      showTagline: c.showTagline,
      showContactDetails: c.showContactInfo,
      showTrn: c.showTaxId,
      // The labels the flat design printed.
      trnLabel: "TRN:",
      showCrn: c.showRegistration,
      crnLabel: "CR:",
    },
    rows,
  };
}
