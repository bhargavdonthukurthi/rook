import type { PdfBlock, PdfDocumentSpec } from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import type { CreatePaymentApplicationPayload } from "../../api/payment-applications";

export type PaymentApplicationOrg = {
  id: number;
  name: string;
  brand_color?: string;
  name_arabic?: string;
  tagline?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  currency?: string;
};

export type PaymentApplicationSpecData =
  | PaymentApplicationRecord
  | (CreatePaymentApplicationPayload & {
      id?: number;
      contract_total_minor?: number;
      previous_work_minor?: number;
      current_work_minor?: number;
      cumulative_work_minor?: number;
      retention_amount_minor?: number;
      overall_current_minor?: number;
      tax_amount_minor?: number;
      total_amount_minor?: number;
    });

function formatNum(minor: number, currency: string): string {
  const exp = exponentForCurrency(currency);
  const major = fromMinor(minor, exp);
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(major);
}

function formatDate(dateStr: string): string {
  if (dateStr.includes("-")) {
    const parts = dateStr.split("-");
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
  }
  return dateStr;
}

export function paymentApplicationSpec(
  org: PaymentApplicationOrg,
  app: PaymentApplicationSpecData,
): PdfDocumentSpec {
  const currency = app.currency || org.currency || "AED";
  const formattedDate = formatDate(app.issue_date);
  const appNumStr = String(app.application_number).padStart(2, "0");
  const title = `PAYMENT APPLICATION#${appNumStr}`;

  // Calculate or extract summary figures
  const contractTotalMinor =
    app.contract_total_minor ??
    app.lines.reduce((acc, l) => acc + (l.total_amount_minor || 0), 0);
  const previousWorkMinor =
    app.previous_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.previous_amount_minor || 0), 0);
  const currentWorkMinor =
    app.current_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.current_amount_minor || 0), 0);
  const cumulativeWorkMinor =
    app.cumulative_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.cumulative_amount_minor || 0), 0);

  const retentionMinor =
    app.retention_amount_minor ??
    Math.round(currentWorkMinor * (app.retention_percent / 100));
  const overallCurrentMinor =
    app.overall_current_minor ?? currentWorkMinor - retentionMinor;
  const taxMinor =
    app.tax_amount_minor ??
    Math.round(overallCurrentMinor * (app.tax_percent / 100));
  const totalClaimMinor =
    app.total_amount_minor ?? overallCurrentMinor + taxMinor;

  const headers = [
    "SN",
    "DESCRIPTION",
    "QTY",
    "UNIT PRICE",
    `TOTAL AMOUNT ${currency}`,
    "PREVIOUS WORK DONE",
    "CURRENT WORK DONE",
    "OVERALL WORK DONE",
    "PREVIOUS",
    "CURRENT",
    "CUMMULATIVE",
  ];

  const rows: string[][] = [];

  // Line items
  app.lines.forEach((line, index) => {
    const sn = line.item_number || String(index + 1);
    const qty =
      line.quantity !== undefined && line.quantity !== null
        ? String(line.quantity)
        : "";
    const unitPrice = formatNum(line.unit_price_minor, currency);
    const totalAmount = formatNum(line.total_amount_minor, currency);
    const prevPct = `${line.previous_progress_percent}%`;
    const currPct = `${line.current_progress_percent}%`;
    const ovrPct = `${line.overall_progress_percent}%`;
    const prevAmt = formatNum(line.previous_amount_minor, currency);
    const currAmt = formatNum(line.current_amount_minor, currency);
    const cummAmt = formatNum(line.cumulative_amount_minor, currency);

    rows.push([
      sn,
      line.description,
      qty,
      unitPrice,
      totalAmount,
      prevPct,
      currPct,
      ovrPct,
      prevAmt,
      currAmt,
      cummAmt,
    ]);
  });

  // Total line row: "TOTAL AMOUNT", "<<", "<<", "<<", contractTotal, "<<", "<<", "<<", prevTotal, currTotal, cummTotal
  rows.push([
    "TOTAL AMOUNT",
    "<<",
    "<<",
    "<<",
    formatNum(contractTotalMinor, currency),
    "<<",
    "<<",
    "<<",
    formatNum(previousWorkMinor, currency),
    formatNum(currentWorkMinor, currency),
    formatNum(cumulativeWorkMinor, currency),
  ]);

  // Summary rows matching user's NNT sample structure:
  // Row A: "A", "PREVIOUS WORK DONE AMOUNT", "<<", "<<", "<<", "<<", "<<", "<<", "<<", "<<", prevAmt
  rows.push([
    "A",
    "PREVIOUS WORK DONE AMOUNT",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(previousWorkMinor, currency),
  ]);

  // Row B: "B", "CURRENT WORK DONE AMOUNT", "<<", "<<", "<<", "<<", "<<", "<<", "<<", "<<", currAmt
  rows.push([
    "B",
    "CURRENT WORK DONE AMOUNT",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(currentWorkMinor, currency),
  ]);

  // Row C: "C", "CUMMULATIVE WORK DONE AMOUNT", "<<", "<<", "<<", "<<", "<<", "<<", "<<", "<<", cummAmt
  rows.push([
    "C",
    "CUMMULATIVE WORK DONE AMOUNT",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(cumulativeWorkMinor, currency),
  ]);

  // SUB TOTAL OF CURRENT MONTH
  rows.push([
    "SUB TOTAL OF CURRENT MONTH",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(currentWorkMinor, currency),
  ]);

  // RETENTION 10%
  rows.push([
    `RETENTION ${app.retention_percent}%`,
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(retentionMinor, currency),
  ]);

  // OVERALL AMOUNT OF CURRENT MONTH
  rows.push([
    "OVERALL AMOUNT OF CURRENT MONTH",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(overallCurrentMinor, currency),
  ]);

  // VAT 5%
  rows.push([
    `VAT ${app.tax_percent}%`,
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(taxMinor, currency),
  ]);

  // TOTAL
  rows.push([
    "TOTAL",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    "<<",
    formatNum(totalClaimMinor, currency),
  ]);

  const defaultTerms =
    app.payment_terms ||
    `• 90% Payment is due within 30 days from payment Application.\n• 10% Retention upon final inspection & handover.`;

  const defaultBank =
    app.bank_details ||
    `Direct Transfer of funds can also be made to our account which is furnished below:\nAccount Name: ${org.name}\nAccount No: 14462214520001\nIBAN: AE62 0030 0144 6221 4920 001\nBank: Commercial Bank of Dubai (CBD)`;

  const blocks: PdfBlock[] = [
    {
      type: "text",
      text: `${app.reference}                                   ${title}                                   DATE ${formattedDate}`,
      bold: true,
      size: 9,
    },
    { type: "text", text: "TO,", bold: true, size: 9 },
    ...(app.attention
      ? [{ type: "text" as const, text: app.attention.toUpperCase(), bold: true, size: 9 }]
      : []),
    { type: "text", text: app.client_name, bold: true, size: 9 },
    ...(app.client_address
      ? app.client_address.split("\n").map((line) => ({
          type: "text" as const,
          text: line,
          size: 8,
        }))
      : []),
    {
      type: "text",
      text: `PROJECT: ${app.project_name.toUpperCase()}`,
      bold: true,
      size: 9,
    },
    {
      type: "text",
      text: `SUBJECT: ${app.subject.toUpperCase()}`,
      bold: true,
      size: 9,
    },
    {
      type: "table",
      currency,
      table: customTable({
        headers,
        rows,
        columnWidths: [22, 120, 28, 42, 55, 38, 38, 38, 48, 50, 50],
        fontSize: 7,
        cellPadding: 2.5,
        showSubtotal: false,
        showTotal: false,
      }),
    },
    { type: "text", text: "Payment Terms:", bold: true, size: 8 },
    ...defaultTerms.split("\n").map((t) => ({
      type: "text" as const,
      text: t,
      size: 7.5,
    })),
    ...defaultBank.split("\n").map((b, i) => ({
      type: "text" as const,
      text: b,
      bold: i === 0,
      size: 7.5,
    })),
  ];

  return {
    orgId: org.id,
    title,
    reference: app.reference,
    branding: {
      orgId: org.id,
      name: org.name,
      color:
        typeof org.brand_color === "string"
          ? `#${org.brand_color.replace(/^#/, "")}`
          : undefined,
      details: [
        org.name_arabic,
        org.tagline,
        org.address,
        org.phone,
        org.email,
        org.website,
      ].filter((s): s is string => typeof s === "string" && !!s),
    },
    page: { margin: 25, top: 90, bottom: 35 },
    blocks,
  };
}
