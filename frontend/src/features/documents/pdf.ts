import type { DocumentDraft } from "../../domain/document";
import { documentBreakdown } from "../../domain/document";
import { customTable } from "../../domain/custom-table";
import {
  decimalMoney,
  lineTotalMinor,
  exponentForCurrency,
} from "../../domain/money";
import type { PdfDocumentSpec, PdfBlock } from "../../document-engine/types";
import { extraFields, savedMinor, type DocumentRow } from "./model";
import { pdfImageBytes } from "../../api/pdf-image";
import type { Organization } from "../../api/contracts";
import type { RequestContext } from "../../api/client";
import { readBrandingAsset } from "../../api/branding-assets";
import { loadDocumentFonts } from "../../api/document-fonts";
import { requiresShaping } from "../../document-engine/text-shaping";
export function documentPdfSpec(
  org: { id: number; name: string; [key: string]: unknown },
  d: DocumentDraft,
  saved?: Partial<DocumentRow>,
): PdfDocumentSpec {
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
  const tables =
    d.isCustomTable && d.customTable
      ? [d.customTable, ...(d.additionalTables ?? [])]
      : [
          customTable({
            label:
              typeof d.metaJson.table_label === "string"
                ? d.metaJson.table_label
                : null,
            headers: ["#", "Description", "Quantity", "Rate", "Amount"],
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
          }),
        ];
  const blocks: PdfBlock[] = [
    { type: "text", text: `Date: ${d.issueDate}` },
    {
      type: "text",
      text: `${d.kind === "quote" ? "Valid until" : "Due date"}: ${d.dueDate ?? "—"}`,
    },
    { type: "text", text: d.clientName, bold: true },
    ...[
      d.clientAddress,
      d.clientEmail,
      d.project && `Project: ${d.project}`,
      d.subject && `Subject: ${d.subject}`,
      d.salutation,
    ]
      .filter(Boolean)
      .map((text) => ({ type: "text" as const, text })),
    ...extraFields(d.metaJson).map((v) => ({
      type: "text" as const,
      text: `${v.label}: ${v.value}`,
    })),
    ...tables.map((t, i) => ({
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
  ];
  const showTotal = !d.isCustomTable || tables.at(-1)?.showTotal;
  const money = (label: string, minor: number, boxed = false) =>
    blocks.push({ type: "money", label, minor, currency, boxed });
  if (
    d.showSubtotal &&
    (!d.isCustomTable || (tables.at(-1)?.showSubtotal && showTotal))
  )
    money("Subtotal", b.subtotal);
  if (showTotal) {
    if (b.discount) money("Discount", -b.discount);
    if (d.taxPercent) money(`Tax (${d.taxPercent}%)`, b.tax);
    if (b.shipping) money("Shipping charges", b.shipping);
    if (b.adjustment) money("Adjustment", b.adjustment);
    if (b.roundOff) money("Round off", b.roundOff);
    if (showTotal) money("Total", b.total, !!tables.at(-1)?.boxedTotal);
    if (d.retentionPercent) {
      money(`Retention (${d.retentionPercent}%)`, b.retention);
      if (d.retentionReleaseDate)
        blocks.push({
          type: "text",
          text: `Retention release: ${d.retentionReleaseDate}`,
        });
    }
    if (d.kind === "invoice" && showTotal) money("Balance due", b.balance);
  }
  for (const [label, text] of [
    ["Notes", d.notes],
    ["Payment Terms", d.paymentTerms],
    ...(d.kind === "invoice" ? [["Bank Details", d.bankDetails]] : []),
  ])
    if (text)
      blocks.push(
        { type: "text", text: label!, bold: true },
        { type: "text", text: text! },
      );
  return {
    orgId: org.id,
    title: d.kind === "invoice" ? "INVOICE" : "QUOTATION",
    reference: d.reference,
    branding: {
      orgId: org.id,
      name: org.name,
      color:
        typeof org.brand_color === "string"
          ? `#${org.brand_color.trim().replace(/^#/, "")}`
          : undefined,
      details: [
        org.name_arabic,
        org.address,
        org.email,
        org.phone,
        org.tagline,
      ].filter((v): v is string => typeof v === "string" && !!v),
    },
    blocks,
    page: { orientation: d.customTable?.orientation ?? "portrait" },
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
  spec.fonts = await loadDocumentFonts(signal);
  const asset = async (url: unknown) =>
    typeof url === "string" && url
      ? readBrandingAsset({ url, context, current, signal })
      : null;
  const letterhead =
    d.pdfLayout === "letterhead"
      ? await asset(orgSnapshot.letterhead_url)
      : null;
  const logo = letterhead ? null : await asset(orgSnapshot.logo_url);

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
  const { renderPdf } = await import("../../document-engine");
  let shaper:
    | Awaited<
        ReturnType<
          typeof import("../../document-engine/browser-text-shaper").createBrowserTextShaper
        >
      >
    | undefined;
  try {
    const text = JSON.stringify([
      spec.title,
      spec.reference,
      spec.branding.name,
      spec.branding.details,
      spec.blocks,
    ]);
    if (requiresShaping(text)) {
      const { loadArabicDocumentFont } =
        await import("../../api/document-fonts");
      const { createBrowserTextShaper } =
        await import("../../document-engine/browser-text-shaper");
      shaper = await createBrowserTextShaper(
        await loadArabicDocumentFont(signal),
      );
      spec.shaper = shaper;
    }
    const pdf = await renderPdf(spec);
    if (!current(context) || signal?.aborted)
      throw Error("Document workspace changed.");
    return pdf;
  } finally {
    shaper?.dispose();
  }
}
