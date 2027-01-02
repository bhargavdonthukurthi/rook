import { loadDocumentFonts } from "../../api/document-fonts";
import { saveBlob } from "../../api/exports";
import { renderPdf, type PdfBlock, type PdfDocumentSpec } from "../../document-engine";
import { customTable } from "../../domain/custom-table";
import { linePricingNotes } from "../../domain/document";
import { isRatesOnly } from "../../domain/quote-pricing";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  extractDocumentMetadata,
  portalPostTaxAdjustments,
  numVal,
  parsePortalLineTables,
  parseJsonRecord,
  strVal,
} from "./portal-helpers";

function safeFilePart(value: string, fallback: string): string {
  const clean = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || fallback;
}

export async function downloadPortalDocumentPdf({
  doc,
  organization,
  clientTaxId,
  paidMinor,
}: {
  doc: Record<string, unknown>;
  organization: Record<string, unknown>;
  clientTaxId?: string;
  paidMinor?: number;
}): Promise<void> {
  const fonts = await loadDocumentFonts();
  const orgName = strVal(organization, "name", "Organization");
  const orgAddress = strVal(organization, "address");
  const orgTaxId = strVal(organization, "tax_id");
  const orgBank = strVal(doc, "bank_details");
  const defaultCurrency = strVal(organization, "currency", "AED");

  const docKind = strVal(doc, "kind", "invoice");
  const titleLabel =
    numVal(doc, "is_debit_note") === 1
      ? "DEBIT NOTE"
      : docKind === "quote"
      ? "QUOTATION"
      : docKind === "credit_note"
        ? "CREDIT NOTE"
        : "TAX INVOICE";
  const reference = strVal(doc, "reference", "Document");
  const currency = strVal(doc, "currency", defaultCurrency) || defaultCurrency;
  const issueDate = strVal(doc, "issue_date");
  const dueDate = strVal(doc, "due_date");

  const subtotalMinor = numVal(doc, "subtotal_minor");
  const discountMinor = numVal(doc, "discount_amount_minor");
  const taxMinor = numVal(doc, "tax_amount_minor");
  const shippingMinor = numVal(doc, "shipping_charges_minor");
  const adjustmentMinor = numVal(doc, "adjustment_minor");
  const roundOffMinor = numVal(doc, "round_off_minor");
  const retentionMinor = numVal(doc, "retention_amount_minor");
  const totalMinor = numVal(doc, "total_minor");
  const balanceMinor = numVal(doc, "balance_due_minor");

  const postTaxAdjustments = portalPostTaxAdjustments(doc);
  const meta = extractDocumentMetadata(doc);
  const parsed = parsePortalLineTables(doc, currency);
  const ratesOnly = isRatesOnly(docKind, parseJsonRecord(doc.meta_json));

  const blocks: PdfBlock[] = [];
  blocks.push({
    type: "box",
    intro: `${titleLabel} · ${reference}`,
    rows: [
      { label: "Bill To", value: strVal(doc, "recipient", "Client") },
      ...(clientTaxId ? [{ label: "Client Tax ID", value: clientTaxId }] : []),
      ...(issueDate ? [{ label: "Issue Date", value: issueDate }] : []),
      ...(dueDate
        ? [{ label: docKind === "quote" ? "Valid Until" : "Due Date", value: dueDate }]
        : []),
      ...(meta.project ? [{ label: "Project", value: meta.project }] : []),
      ...(meta.poNumber ? [{ label: "PO #", value: meta.poNumber }] : []),
    ],
  });

  if (parsed.isCustomTable) {
    for (const tbl of parsed.customTables) {
      if (tbl.rows.length === 0) continue;
      blocks.push({
        type: "table",
        currency,
        table: customTable({
          headers:
            tbl.headers.length > 0
              ? tbl.headers
              : tbl.rows[0]!.cells.map((_, i) => `Column ${i + 1}`),
          rows: tbl.rows.map((r) => r.cells),
          label: tbl.label || null,
          hideHeaders: tbl.hideHeaders,
        }),
      });
    }
  } else if (parsed.standardLines.length > 0) {
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers: ratesOnly ? ["#", "Description", "Qty", "Unit Price"] : ["#", "Description", "Qty", "Unit Price", "Amount"],
        rows: parsed.standardLines.map((line, i) => [
          String(i + 1),
          [line.description, ...linePricingNotes(line)].join("\n"),
          formatNumber(line.quantity, { maximumFractionDigits: 3 }),
          formatMoney(line.unitPriceMinor, currency),
          ...(ratesOnly ? [] : [formatMoney(line.amountMinor, currency)]),
        ]),
        amountColumnIndex: ratesOnly ? null : 4,
        quantityColumnIndex: null,
        rateColumnIndex: null,
      }),
    });
  }

  blocks.push({ type: "spacer", height: 12 });
  if (ratesOnly) {
    blocks.push({ type: "text", text: "Rates only. Quantities are for reference and do not represent a fixed quotation total.", size: 9, color: "muted" });
  } else {
  if (subtotalMinor !== 0) {
    blocks.push({
      type: "money",
      label: "Subtotal",
      minor: subtotalMinor,
      currency,
      ruled: "row",
    });
  }
  if (discountMinor !== 0) {
    blocks.push({
      type: "money",
      label: "Discount",
      minor: -discountMinor,
      currency,
      ruled: "row",
    });
  }
  if (taxMinor !== 0) {
    blocks.push({
      type: "money",
      label: "Tax",
      minor: taxMinor,
      currency,
      ruled: "row",
    });
  }
  if (postTaxAdjustments.invalid) throw new Error("Adjustment details are unavailable. Contact the sender for a copy of the document.");
  for (const entry of postTaxAdjustments.rows) {
    blocks.push({ type: "money", label: entry.label, minor: entry.amountMinor, currency, ruled: "row" });
  }
  for (const [label, minor] of [["Shipping", shippingMinor], ["Adjustment", adjustmentMinor], ["Round off", roundOffMinor]] as const) {
    if (minor !== 0) blocks.push({ type: "money", label, minor, currency, ruled: "row" });
  }
  blocks.push({
    type: "money",
    label: "Total",
    minor: totalMinor,
    currency,
    ruled: "final",
  });
  if (retentionMinor !== 0) blocks.push({ type: "money", label: "Retention withheld", minor: -retentionMinor, currency, ruled: "row" });
  if (docKind === "invoice") {
    if (paidMinor !== undefined && paidMinor !== 0) blocks.push({ type: "money", label: "Payments and customer credits applied", minor: -paidMinor, currency, ruled: "row" });
    blocks.push({ type: "money", label: "Balance Due", minor: balanceMinor, currency, ruled: "final" });
  } else if (docKind === "quote" && retentionMinor !== 0) {
    blocks.push({ type: "money", label: "Total after retention", minor: totalMinor - retentionMinor, currency, ruled: "final" });
  }

  }

  const notes = strVal(doc, "notes");
  if (notes) {
    blocks.push({ type: "spacer", height: 10 });
    blocks.push({ type: "text", text: `Notes: ${notes}`, size: 9, color: "muted" });
  }
  if (orgBank) {
    blocks.push({ type: "spacer", height: 10 });
    blocks.push({
      type: "box",
      intro: "Bank Settlement Details",
      rows: orgBank
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({ value: line })),
    });
  }

  const details = [
    ...(orgAddress ? orgAddress.split(/\r?\n/).filter(Boolean) : []),
    ...(orgTaxId ? [`Tax ID / TRN: ${orgTaxId}`] : []),
  ];
  const spec: PdfDocumentSpec = {
    orgId: numVal(organization, "id") || 0,
    title: `${titleLabel} ${reference}`,
    reference,
    branding: {
      orgId: numVal(organization, "id") || 0,
      name: orgName,
      details,
    },
    blocks,
    fonts,
  };
  const blob = await renderPdf(spec);
  saveBlob(blob, `${safeFilePart(reference, docKind)}.pdf`);
}

export async function downloadPortalStatementPdf({
  client,
  organization,
  rows,
  advanceTotals,
}: {
  client: Record<string, unknown>;
  organization: Record<string, unknown>;
  rows: {
    reference: string;
    kind: string;
    issue_date: string;
    due_date: string;
    status: string;
    currency: string;
    total_minor: number;
    paid_minor: number;
    balance_due_minor: number;
  }[];
  advanceTotals?: { currency: string; available_minor: number }[];
}): Promise<void> {
  const fonts = await loadDocumentFonts();
  const orgName = strVal(organization, "name", "Organization");
  const orgAddress = strVal(organization, "address");
  const orgTaxId = strVal(organization, "tax_id");
  const clientName = strVal(client, "name", "Client");
  const currency = strVal(organization, "currency", "AED") || "AED";

  const blocks: PdfBlock[] = [
    {
      type: "box",
      intro: `Account Statement · ${clientName}`,
      rows: [
        { label: "Client", value: clientName },
        ...(strVal(client, "tax_id")
          ? [{ label: "Tax ID / TRN", value: strVal(client, "tax_id") }]
          : []),
        ...(strVal(client, "email")
          ? [{ label: "Email", value: strVal(client, "email") }]
          : []),
      ],
    },
    {
      type: "table",
      currency,
      table: customTable({
        headers: ["Reference", "Date", "Due", "Status", "Total", "Paid / credit applied", "Balance"],
        rows: rows.map((r) => [
          r.reference,
          r.issue_date || "—",
          r.due_date || "—",
          r.status,
          formatMoney(r.total_minor, r.currency || currency),
          formatMoney(r.paid_minor, r.currency || currency),
          formatMoney(r.balance_due_minor, r.currency || currency),
        ]),
        amountColumnIndex: 6,
      }),
    },
  ];
  if (advanceTotals?.length) {
    blocks.push({ type: "text", text: "Available customer credit (not yet applied):", bold: true });
    for (const entry of advanceTotals) blocks.push({ type: "text", text: formatMoney(entry.available_minor, entry.currency) });
  }

  const spec: PdfDocumentSpec = {
    orgId: numVal(organization, "id") || 0,
    title: `Statement of Account — ${clientName}`,
    reference: clientName,
    branding: {
      orgId: numVal(organization, "id") || 0,
      name: orgName,
      details: [
        ...(orgAddress ? orgAddress.split(/\r?\n/).filter(Boolean) : []),
        ...(orgTaxId ? [`Tax ID / TRN: ${orgTaxId}`] : []),
      ],
    },
    blocks,
    fonts,
  };
  const blob = await renderPdf(spec);
  saveBlob(blob, `${safeFilePart(clientName, "statement")}-statement.pdf`);
}
