import { documentPageMargins } from "../../document-engine/table-layout";
import type { DocumentDraft } from "../../domain/document";
import { documentBreakdown } from "../../domain/document";
import { customTable } from "../../domain/custom-table";
import { isRatesOnly, ratesOnlyTable } from "../../domain/quote-pricing";
import {
  decimalMoney,
  lineTotalMinor,
  exponentForCurrency,
} from "../../domain/money";
import type { PdfDocumentSpec, PdfBlock } from "../../document-engine/types";
import { extraFields, savedMinor, type DocumentRow } from "./model";
import { getColumnWidth } from "./table-editor";
import {
  getTemplateConfig,
  type TemplateBlockId,
} from "./template-customization";
import { pdfImageBytes } from "../../api/pdf-image";
import type { Organization } from "../../api/contracts";
import type { RequestContext } from "../../api/client";
import { readBrandingAsset } from "../../api/branding-assets";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { orgBrandHex } from "../../api/org-pdf-branding";
export function documentPdfSpec(
  org: { id: number; name: string; [key: string]: unknown },
  d: DocumentDraft,
  saved?: Partial<DocumentRow>,
): PdfDocumentSpec {
  const ratesOnly = isRatesOnly(d.kind, d.metaJson);
  const b = documentBreakdown(d),
    currency = d.currencyCode;
  if (saved) {
    for (const [key, minor, major] of [
      ["subtotal", "subtotal_minor", null],
      ["discount", "discount_amount_minor", null],
      ["tax", "tax_amount_minor", null],
      ["total", "total_minor", "total"],
      ["retention", "retention_amount_minor", "retention_amount"],
      ["balance", "balance_due_minor", "balance_due"],
    ] as const) {
      if (saved[minor] != null) b[key] = saved[minor]!;
      else if (major && saved[major] != null)
        b[key] = savedMinor(null, saved[major]!, currency);
    }
  }
  const tmpl = getTemplateConfig(
    d.metaJson,
    org as unknown as Organization,
    d.kind,
  );
  // The document's own flag is the authoritative copy of the template's setting (the studio and every preset write
  // both), so un-ticking "Hide table headers" on the document is not overridden by a stale template value.
  const docHideHeaders = Boolean(
    d.hideTableHeaders || d.metaJson.hide_table_headers,
  );
  const resolveCustomTable = (
    t: import("../../domain/custom-table").CustomTable,
  ) => ({
    ...t,
    columnWidths:
      t.columnWidths?.length === t.headers.length &&
      t.columnWidths.every((w) => Number.isFinite(w) && w > 0)
        ? t.columnWidths
        : t.headers.map((_, i) => getColumnWidth(t, i)),
    hideHeaders: Boolean(t.hideHeaders || docHideHeaders),
  });
  const sourceTables =
    d.isCustomTable && d.customTable
      ? [d.customTable, ...(d.additionalTables ?? [])].map(resolveCustomTable)
      : [
          customTable({
            label:
              typeof d.metaJson.table_label === "string"
                ? d.metaJson.table_label
                : null,
            headers: ["#", "Description", "Quantity", "Rate", "Amount"],
            amountColumnIndex: ratesOnly ? 4 : null,
            rows: d.items
              .filter((i) => i.description.trim() || i.unitPrice > 0)
              .map((i, n) => [
                String(n + 1),
                i.description,
                i.type === "descriptionOnly"
                  ? ""
                  : i.type === "flatFee"
                    ? "—"
                    : String(i.quantity),
                i.type === "descriptionOnly"
                  ? ""
                  : decimalMoney(
                      lineTotalMinor(
                        "flatFee",
                        1,
                        i.unitPrice,
                        exponentForCurrency(currency),
                      ),
                      exponentForCurrency(currency),
                    ),
                i.type === "descriptionOnly"
                  ? ""
                  : decimalMoney(
                      lineTotalMinor(
                        i.type,
                        i.quantity,
                        i.unitPrice,
                        exponentForCurrency(currency),
                      ),
                      exponentForCurrency(currency),
                    ),
              ]),
            showSubtotal: false,
            showTotal: false,
            hideHeaders: docHideHeaders,
          }),
        ];
  const tables = ratesOnly
    ? sourceTables
        .map(ratesOnlyTable)
        .filter((table) => table.headers.length > 0)
    : sourceTables;
  const layout = d.pdfLayout || "letterhead";
  const isCorporate = layout === "classic_corporate";
  const isSubcontractor = layout === "construction_subcontractor";

  const showTotal =
    !ratesOnly && (!d.isCustomTable || tables.at(-1)?.showTotal);
  const boxTotal =
    tmpl.totalsStyle === "boxed" ||
    isCorporate ||
    isSubcontractor ||
    !!tables.at(-1)?.boxedTotal;

  const totalsBlocks: PdfBlock[] = [];
  const money = (label: string, minor: number, boxed = false) =>
    totalsBlocks.push({ type: "money", label, minor, currency, boxed });

  if (
    !ratesOnly &&
    d.showSubtotal &&
    (!d.isCustomTable || (tables.at(-1)?.showSubtotal && showTotal))
  )
    money("Subtotal", b.subtotal, isCorporate || boxTotal);
  if (showTotal) {
    if (b.discount) money("Discount", -b.discount);
    if (tmpl.showTaxBreakdown && d.taxPercent)
      money(`Tax (${d.taxPercent}%)`, b.tax);
    if (b.shipping) money("Shipping charges", b.shipping);
    if (b.adjustment) money("Adjustment", b.adjustment);
    if (b.roundOff) money("Round off", b.roundOff);
    if (showTotal) money("Total", b.total, boxTotal);
    if (tmpl.showRetention && d.retentionPercent) {
      money(
        `Retention (${d.retentionPercent}%)`,
        b.retention,
        isSubcontractor || boxTotal,
      );
      if (d.retentionReleaseDate)
        totalsBlocks.push({
          type: "text",
          text: `Retention release: ${d.retentionReleaseDate}`,
        });
    }
    if (d.kind === "invoice" && showTotal)
      money(
        "Balance due",
        b.balance,
        isCorporate || isSubcontractor || boxTotal,
      );
  }

  const signatureBlocks: PdfBlock[] = [];
  if (tmpl.showSignatoryBlock) {
    signatureBlocks.push(
      { type: "text", text: "\n\n" },
      {
        type: "text",
        text: "____________________________________",
        bold: true,
      },
      {
        type: "text",
        text: tmpl.signatoryName,
        bold: true,
      },
      { type: "text", text: tmpl.signatoryTitle },
    );
  }
  if (tmpl.showStampBox) {
    signatureBlocks.push({
      type: "text",
      text: `\n[ ${tmpl.stampBoxLabel} ]`,
      align: "right",
    });
  }

  const hidden = new Set(tmpl.hiddenBlocks ?? []);
  const blockMap: Record<TemplateBlockId, PdfBlock[]> = {
    header: [], // header drawn via spec.branding
    meta: [
      { type: "text", text: `Date: ${d.issueDate}` },
      {
        type: "text",
        text: `${d.kind === "quote" ? "Valid until" : "Due date"}: ${d.dueDate ?? "—"}`,
      },
    ],
    recipient: [
      {
        type: "text",
        // Same line as the studio preview ("To, Client").
        text: `${tmpl.recipientPrefix} ${d.clientName}`,
        bold: true,
      },
      ...[
        tmpl.showClientAddress && d.clientAddress,
        tmpl.showClientEmail && d.clientEmail,
        d.salutation,
      ]
        .filter((v): v is string => typeof v === "string" && Boolean(v))
        .map((text) => ({ type: "text" as const, text })),
    ],
    scope: [
      ...[
        tmpl.showProject && d.project && `Project: ${d.project}`,
        tmpl.showSubject && d.subject && `Subject: ${d.subject}`,
      ]
        .filter((v): v is string => typeof v === "string" && Boolean(v))
        .map((text) => ({ type: "text" as const, text })),
      ...extraFields(d.metaJson).map((v) => ({
        type: "text" as const,
        text: `${v.label}: ${v.value}`,
      })),
    ],
    items: tables.map((t, i) => ({
      type: "table" as const,
      currency,
      table: {
        ...t,
        showTotal: false,
        showSubtotal:
          d.showSubtotal &&
          t.showSubtotal &&
          !(i === tables.length - 1 && t.showTotal),
      },
    })),
    totals: totalsBlocks,
    notes: d.notes
      ? [
          {
            type: "text" as const,
            text: tmpl.notesTitle,
            bold: true,
          },
          { type: "text" as const, text: d.notes },
        ]
      : [],
    terms: [
      ...(d.paymentTerms
        ? [
            {
              type: "text" as const,
              text: tmpl.termsTitle,
              bold: true,
            },
            { type: "text" as const, text: d.paymentTerms },
          ]
        : []),
      ...(d.kind === "invoice" && tmpl.showBankDetails && d.bankDetails
        ? [
            { type: "text" as const, text: "Bank Details", bold: true },
            { type: "text" as const, text: d.bankDetails },
          ]
        : []),
    ],
    signatures: signatureBlocks,
  };

  const order =
    tmpl.blockOrder && tmpl.blockOrder.length > 0
      ? tmpl.blockOrder
      : ([
          "header",
          "meta",
          "recipient",
          "scope",
          "items",
          "totals",
          "notes",
          "terms",
          "signatures",
        ] as TemplateBlockId[]);

  const blocks: PdfBlock[] = ratesOnly
    ? [
        { type: "text", text: "Rates only", bold: true },
        { type: "text", text: "Final value depends on measured quantities." },
        {
          type: "text",
          text: `Unit rates in ${currency}. ${d.taxPercent ? `Rates exclude tax (${d.taxPercent}%).` : "No tax applied to rates."}`,
        },
      ]
    : [];
  for (const bId of order) {
    if (!hidden.has(bId) && blockMap[bId]) {
      blocks.push(...blockMap[bId]);
    }
  }

  const pageMargins = documentPageMargins(layout);

  // Blank titles and prefixes already fell back to the defaults in getTemplateConfig, as the preview does.
  const title = tmpl.documentTitle.trim();
  const reference = `${tmpl.referencePrefix.trim()} ${d.reference}`;
  const brandColor = orgBrandHex({ brand_color: tmpl.accentColor });
  const brandDetails = [
    tmpl.showArabicName ? org.name_arabic : null,
    tmpl.showContactInfo ? org.address : null,
    tmpl.showContactInfo ? org.email : null,
    tmpl.showContactInfo ? org.phone : null,
    tmpl.showTagline ? org.tagline : null,
    tmpl.showTaxId && typeof org.tax_id === "string" && org.tax_id.trim()
      ? `TRN: ${org.tax_id.trim()}`
      : null,
    tmpl.showRegistration &&
    typeof org.registration_number === "string" &&
    org.registration_number.trim()
      ? `CR: ${org.registration_number.trim()}`
      : null,
  ].filter((v): v is string => typeof v === "string" && !!v);

  return {
    orgId: org.id,
    title,
    reference,
    branding: {
      orgId: org.id,
      name: org.name,
      color: brandColor,
      details: brandDetails,
    },
    blocks,
    tableStyle: {
      header: tmpl.tableHeaderStyle,
      grid: tmpl.tableGridStyle,
      density: tmpl.tableDensity,
    },
    page: {
      ...pageMargins,
      orientation: d.customTable?.orientation ?? "portrait",
    },
  };
}
/** Captures the organization capability and immutable request identity; engine gets bytes only. */
export async function createDocumentPdf(
  org: Organization,
  draft: DocumentDraft,
  context: RequestContext,
  current: (c: RequestContext) => boolean,
  signal?: AbortSignal,
  saved?: DocumentRow,
) {
  const orgSnapshot = structuredClone(org),
    d = structuredClone(draft);
  if (
    d.orgId !== orgSnapshot.id ||
    context.orgId !== d.orgId ||
    !current(context)
  )
    throw Error("Document workspace changed.");
  const spec = documentPdfSpec(orgSnapshot, d, saved);
  const asset = async (url: unknown) => {
    if (typeof url !== "string" || !url) return null;
    try {
      return await readBrandingAsset({ url, context, current, signal });
    } catch {
      return null;
    }
  };
  const letterhead =
    d.pdfLayout === "letterhead"
      ? await asset(orgSnapshot.letterhead_url)
      : null;
  // The template's "Show Company Logo" switch applies to the logo only; a letterhead replaces the whole header.
  const showLogo = getTemplateConfig(d.metaJson, orgSnapshot, d.kind).showLogo;
  const logo =
    letterhead || !showLogo ? null : await asset(orgSnapshot.logo_url);

  if (letterhead) {
    spec.branding.letterhead =
      letterhead.type === "application/pdf"
        ? {
            format: "pdf",
            bytes: new Uint8Array(await letterhead.arrayBuffer()),
            pageIndex: 0,
          }
        : await pdfImageBytes(letterhead);
    spec.page = { ...spec.page, top: 105, bottom: 60, margin: 30 };
  } else if (logo) spec.branding.logo = await pdfImageBytes(logo);
  if (!current(context) || signal?.aborted)
    throw Error("Document workspace changed.");
  return renderDocumentPdf(spec, () => current(context), signal);
}
