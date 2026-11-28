import type { AccountEntry } from "../../api/accounts";
import type {
  PdfBlock,
  PdfCellBlock,
  PdfDocumentSpec,
} from "../../document-engine/types";
import type { TemplateLayoutSchema } from "../documents/templates/types/template-schema";
import { renderPaymentReceiptFromTemplate } from "./receipt-template";
import { customTable } from "../../domain/custom-table";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import { methodLabel, settlesText } from "./model";
import {
  amountToIndianWords,
  buildA4A5PartyMetaColumns,
  buildBankAndUpiFooterBlocks,
  buildOrgBranding,
  extractNoteTag,
  formatGstState,
  isChequePayment,
  isIndianCurrency,
  pdfAmount,
  receiptPages,
  taxRegistrationLine,
  type PdfCustomer,
  type PdfOrg,
  type ReceiptSize,
} from "./pdf-common";

/** Threshold in minor units (500,000 paise = Rs. 5,000) above which Indian cash receipts require a Rs. 1 revenue stamp. */
export const REVENUE_STAMP_CASH_THRESHOLD_MINOR = 500_000;

export function requiresRevenueStamp(
  payment: Pick<AccountEntry, "method" | "amount_minor">,
): boolean {
  return (
    payment.method?.trim().toLowerCase() === "cash" &&
    payment.amount_minor > REVENUE_STAMP_CASH_THRESHOLD_MINOR
  );
}

function legacyHeader(
  org: PdfOrg,
  payment: AccountEntry,
  customer: PdfCustomer,
): { spec: Omit<PdfDocumentSpec, "blocks" | "page">; blocks: PdfBlock[] } {
  const isUae = orgTaxJurisdiction(org) === "uae";
  const buyerGstin = customer.gstin || customer.tax_id;
  const buyerTaxLabel = isUae ? "Buyer TRN" : "Buyer GSTIN";
  const outlet = payment.outlet?.trim() || extractNoteTag(payment.note, "Outlet");
  const salesperson =
    payment.salesperson?.trim() || extractNoteTag(payment.note, "Salesperson");
  const paymentRef =
    payment.payment_reference?.trim() || extractNoteTag(payment.note, "Ref");
  return {
    spec: {
      orgId: org.id,
      title: "PAYMENT RECEIPT",
      reference: payment.reference_no,
      branding: {
        orgId: org.id,
        name: org.name.toUpperCase() || "RECEIPT",
        details: [org.email, org.phone].filter(
          (v): v is string => typeof v === "string" && !!v,
        ),
      },
    },
    blocks: [
      { type: "text", text: `Date: ${payment.entry_date}` },
      ...(outlet ? [{ type: "text" as const, text: `Outlet: ${outlet}`, size: 9 }] : []),
      ...(salesperson
        ? [{ type: "text" as const, text: `Served by: ${salesperson}`, size: 9 }]
        : []),
      ...(paymentRef
        ? [{ type: "text" as const, text: `Payment ref: ${paymentRef}`, size: 9 }]
        : []),
      { type: "text", text: "RECEIVED FROM:", bold: true },
      { type: "text", text: customer.name, bold: true, size: 13 },
      ...(customer.phone
        ? [{ type: "text" as const, text: customer.phone, size: 9 }]
        : []),
      ...(buyerGstin
        ? [{ type: "text" as const, text: `${buyerTaxLabel}: ${buyerGstin}`, size: 9 }]
        : []),
    ],
  };
}

function balanceLine(entry: AccountEntry, currency: string): PdfBlock[] {
  const balance = entry.running_balance_minor;
  if (balance === null) return [];
  return [
    {
      type: "text",
      text:
        balance < 0
          ? `Credit on account after this entry: ${pdfAmount(-balance, currency)}`
          : `Balance due on account after this entry: ${pdfAmount(balance, currency)}`,
      size: 9,
    },
  ];
}

function legacyPaymentReceiptPdfSpec(
  org: PdfOrg,
  customer: PdfCustomer,
  payment: AccountEntry,
  entries: readonly AccountEntry[],
  currency: string,
  size: ReceiptSize,
): PdfDocumentSpec {
  const { spec, blocks } = legacyHeader(org, payment, customer);
  blocks.push({
    type: "money",
    label: "AMOUNT RECEIVED",
    minor: payment.amount_minor,
    currency,
    boxed: true,
  });
  if (payment.method) {
    blocks.push({
      type: "text",
      text: `Paid by: ${methodLabel(payment.method)}`,
      size: 9,
    });
  }
  if (payment.settles.length > 0) {
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        label: "APPLIED TO",
        headers: ["BILL", "DATE", "AMOUNT"],
        rows: payment.settles.map((s) => [
          s.reference_no || `#${s.entry_id}`,
          s.entry_date,
          pdfAmount(s.amount_minor, currency),
        ]),
        showSubtotal: false,
        showTotal: false,
        fontSize: 8,
        cellPadding: 4,
      }),
    });
    const text = settlesText(payment, entries);
    if (text) blocks.push({ type: "text", text, size: 9 });
  } else {
    blocks.push({
      type: "text",
      text: "Kept as credit on the account for later bills.",
      size: 9,
    });
  }
  blocks.push(...balanceLine(payment, currency));
  if (payment.note) blocks.push({ type: "text", text: payment.note, size: 9 });
  return { ...spec, blocks, page: receiptPages[size] };
}

/**
 * Indian Retail Payment Receipt (A5, A4, 80mm Thermal, 58mm Thermal):
 * Receipt #, Payment Date, Customer info, Amount Received (numeric + Indian words),
 * Mode + Ref/UTR, settled bills table (`Towards`), Previous/Paid/Closing balance summary,
 * cheque realisation disclaimer, and `[ Affix ₹1 Revenue Stamp ]` box when `method === "cash"` and `amount > 500000` paise.
 */
export function paymentReceiptPdfSpec(
  org: PdfOrg,
  customer: PdfCustomer,
  payment: AccountEntry,
  entries: readonly AccountEntry[],
  currency: string,
  size: ReceiptSize = "a4",
  options?: { templateSchema?: TemplateLayoutSchema | null },
): PdfDocumentSpec {
  if (options?.templateSchema) {
    return renderPaymentReceiptFromTemplate({
      schema: options.templateSchema,
      org,
      customer,
      payment,
      entries,
      currency,
    });
  }
  if (orgTaxJurisdiction(org) === "uae" || !isIndianCurrency(currency)) {
    return legacyPaymentReceiptPdfSpec(
      org,
      customer,
      payment,
      entries,
      currency,
      size,
    );
  }

  const isUae = orgTaxJurisdiction(org) === "uae";
  const isThermal = size === "thermal_80mm" || size === "thermal_58mm";
  const receiptNo = payment.reference_no || `#${payment.id}`;
  const buyerGstin = customer.gstin || customer.tax_id;
  const buyerState = isUae ? "" : formatGstState(customer.stateCode || buyerGstin);
  const buyerTaxLabel = isUae ? "Buyer TRN" : "Buyer GSTIN";
  const buyerTaxPrefix = isUae ? "TRN" : "GSTIN";
  const outlet = payment.outlet?.trim() || extractNoteTag(payment.note, "Outlet");
  const salesperson =
    payment.salesperson?.trim() || extractNoteTag(payment.note, "Salesperson");
  const paymentRef =
    payment.payment_reference?.trim() || extractNoteTag(payment.note, "Ref");
  const modeText = payment.method ? methodLabel(payment.method) : "Cash";
  const isCheque = isChequePayment(payment);
  const stampNeeded = requiresRevenueStamp(payment);

  const blocks: PdfBlock[] = [];

  if (isThermal) {
    blocks.push(
      { type: "text", text: `Receipt #: ${receiptNo}`, bold: true, size: 8.5 },
      { type: "text", text: `Payment Date: ${payment.entry_date}`, size: 8 },
      { type: "text", text: `Customer: ${customer.name}`, bold: true, size: 8.5 },
      ...(customer.phone
        ? [{ type: "text" as const, text: `Phone: ${customer.phone}`, size: 7.5 }]
        : []),
      ...(buyerGstin
        ? [{ type: "text" as const, text: `${buyerTaxLabel}: ${buyerGstin}`, size: 7.5 }]
        : []),
      {
        type: "text",
        text: `Mode: ${modeText}${paymentRef ? ` · Ref: ${paymentRef}` : ""}`,
        size: 8,
      },
      ...(outlet ? [{ type: "text" as const, text: `Outlet: ${outlet}`, size: 7.5 }] : []),
      ...(salesperson
        ? [{ type: "text" as const, text: `Received by: ${salesperson}`, size: 7.5 }]
        : []),
      { type: "rule", spacing: 3 },
    );
  } else {
    const left: PdfCellBlock[] = [
      { type: "text", text: "RECEIVED FROM", bold: true, size: 8, color: "muted" },
      { type: "text", text: customer.name, bold: true, size: 11 },
      ...(customer.phone
        ? [{ type: "text" as const, text: `Phone: ${customer.phone}`, size: 8.5 }]
        : []),
      ...(buyerGstin
        ? [
            {
              type: "text" as const,
              text: `${buyerTaxPrefix}: ${buyerGstin}${buyerState ? ` (${buyerState})` : ""}`,
              size: 8.5,
            },
          ]
        : []),
    ];
    const right: PdfCellBlock[] = [
      { type: "text", text: `Receipt #: ${receiptNo}`, bold: true, size: 9, align: "right" },
      { type: "text", text: `Payment Date: ${payment.entry_date}`, size: 8.5, align: "right" },
      { type: "text", text: `Mode: ${modeText}`, size: 8.5, align: "right" },
      ...(paymentRef
        ? [{ type: "text" as const, text: `Ref / UTR: ${paymentRef}`, size: 8.5, align: "right" as const }]
        : []),
      ...(outlet
        ? [{ type: "text" as const, text: `Outlet: ${outlet}`, size: 8.5, align: "right" as const }]
        : []),
      ...(salesperson
        ? [{ type: "text" as const, text: `Served by: ${salesperson}`, size: 8.5, align: "right" as const }]
        : []),
    ];
    blocks.push(
      buildA4A5PartyMetaColumns(left, right),
      { type: "rule", spacing: 5 },
    );
  }

  blocks.push(
    {
      type: "money",
      label: isThermal ? "RECEIVED" : "AMOUNT RECEIVED",
      minor: payment.amount_minor,
      currency,
      boxed: true,
    },
    {
      type: "text",
      text: `Amount in words: ${amountToIndianWords(payment.amount_minor, currency)}`,
      size: isThermal ? 7.5 : 8.5,
      bold: true,
    },
  );

  if (payment.settles.length > 0) {
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["left", "center", "right"],
      table: customTable({
        label: "TOWARDS",
        headers: ["BILL", "DATE", "AMOUNT"],
        columnWidths:
          size === "thermal_58mm"
            ? [54, 44, 50]
            : size === "thermal_80mm"
              ? [76, 60, 66]
              : undefined,
        rows: payment.settles.map((s) => [
          s.reference_no || `#${s.entry_id}`,
          s.entry_date,
          pdfAmount(s.amount_minor, currency),
        ]),
        showSubtotal: false,
        showTotal: false,
        fontSize: isThermal ? 6.5 : 8,
        cellPadding: isThermal ? 1.5 : 3.5,
      }),
    });
    const text = settlesText(payment, entries);
    if (text) blocks.push({ type: "text", text, size: isThermal ? 7.5 : 8.5 });
  } else {
    blocks.push({
      type: "text",
      text: "Towards: On account / advance for future bills.",
      size: isThermal ? 7.5 : 8.5,
    });
  }

  // Previous / Paid / Closing balance summary
  const closing = payment.running_balance_minor;
  if (closing !== null) {
    const previous = closing + payment.amount_minor;
    const formatBal = (minor: number) =>
      minor < 0
        ? `${pdfAmount(-minor, currency)} Cr`
        : pdfAmount(minor, currency);
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["right", "right", "right"],
      table: customTable({
        label: "ACCOUNT BALANCE SUMMARY",
        headers: ["PREVIOUS", "PAID", "CLOSING"],
        columnWidths:
          size === "thermal_58mm"
            ? [49, 49, 50]
            : size === "thermal_80mm"
              ? [67, 67, 68]
              : undefined,
        rows: [[formatBal(previous), pdfAmount(payment.amount_minor, currency), formatBal(closing)]],
        showSubtotal: false,
        showTotal: false,
        fontSize: isThermal ? 6.5 : 8,
        cellPadding: isThermal ? 1.5 : 3.5,
      }),
    });
  }

  if (isCheque) {
    blocks.push({
      type: "text",
      text: "Disclaimer: Subject to realisation of cheque.",
      size: isThermal ? 7.5 : 8.5,
      bold: true,
    });
  }

  if (payment.note) {
    blocks.push({
      type: "text",
      text: `Note: ${payment.note}`,
      size: isThermal ? 7.5 : 8.5,
      color: "muted",
    });
  }

  if (stampNeeded) {
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["center"],
      table: customTable({
        headers: ["REVENUE STAMP"],
        columnWidths:
          size === "thermal_58mm"
            ? [148]
            : size === "thermal_80mm"
              ? [202]
              : [180],
        rows: [["[ Affix ₹1 Revenue Stamp ]"]],
        showSubtotal: false,
        showTotal: false,
        fontSize: isThermal ? 7 : 8,
        cellPadding: isThermal ? 4 : 8,
      }),
    });
  }

  const footer = !isThermal
    ? buildBankAndUpiFooterBlocks(org, {
        qrAmountMinor: Math.max(0, closing ?? 0),
        currency,
        referenceNo: receiptNo,
        showUpiQr: Boolean(closing && closing > 0),
        compact: false,
      })
    : { blocks: [], qrImage: undefined };

  blocks.push(...footer.blocks);

  const hasTaxReg = Boolean(taxRegistrationLine(org.tax));
  return {
    orgId: org.id,
    title: "PAYMENT RECEIPT",
    reference: receiptNo,
    branding: buildOrgBranding(org, "RECEIPT", hasTaxReg, footer.qrImage),
    blocks,
    page: receiptPages[size],
    ...(isThermal ? { baseFontSize: 9 as const } : {}),
  };
}
