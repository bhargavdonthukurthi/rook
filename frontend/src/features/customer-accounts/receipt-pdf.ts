import type { AccountEntry } from "../../api/accounts";
import type { PdfBlock, PdfDocumentSpec } from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import { formatTaxRate } from "../../domain/sales-tax";
import {
  entryTaxView,
  methodLabel,
  quantityLabel,
  settlesText,
} from "./model";
import { pdfAmount, taxRegistrationLine, type PdfOrg } from "./statement-pdf";

/**
 * Receipt page sizes in PDF points. The document engine does take a custom `page.width`/`page.height`, so a thermal
 * roll width is possible, but a roll has no fixed height and the engine paginates against one, so receipts are A5 (the
 * default) or A4 for now. A thermal layout needs the content height measured first; that is a follow-up.
 */
export const receiptPages = {
  a5: { width: 419.53, height: 595.28, margin: 30 },
  a4: { width: 595.28, height: 841.89, margin: 40 },
} as const;
export type ReceiptSize = keyof typeof receiptPages;

type Customer = { name: string; phone?: string };

function header(
  org: PdfOrg,
  title: string,
  entry: AccountEntry,
  customer: Customer,
  partyLabel: string,
): { spec: Omit<PdfDocumentSpec, "blocks" | "page">; blocks: PdfBlock[] } {
  // The shop's tax registration number heads a receipt for an entry recorded with tax, and no other.
  const registration = entryTaxView(entry)
    ? taxRegistrationLine(org.tax)
    : null;
  return {
    spec: {
      orgId: org.id,
      title,
      reference: entry.reference_no,
      branding: {
        orgId: org.id,
        name: org.name.toUpperCase() || "RECEIPT",
        details: [
          ...[org.email, org.phone].filter(
            (v): v is string => typeof v === "string" && !!v,
          ),
          ...(registration ? [registration] : []),
        ],
      },
    },
    blocks: [
      { type: "text", text: `Date: ${entry.entry_date}` },
      { type: "text", text: partyLabel, bold: true },
      { type: "text", text: customer.name, bold: true, size: 13 },
      ...(customer.phone
        ? [{ type: "text" as const, text: customer.phone, size: 9 }]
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

/**
 * Receipt for one payment: amount, method, and which bills it settled (from the server's `settles`). `entries` are the
 * statement entries, used only to say "part of" for a bill this payment did not clear alone.
 */
export function paymentReceiptPdfSpec(
  org: PdfOrg,
  customer: Customer,
  payment: AccountEntry,
  entries: readonly AccountEntry[],
  currency: string,
  size: ReceiptSize = "a5",
): PdfDocumentSpec {
  const { spec, blocks } = header(
    org,
    "PAYMENT RECEIPT",
    payment,
    customer,
    "RECEIVED FROM:",
  );
  blocks.push({
    type: "money",
    label: "AMOUNT RECEIVED",
    minor: payment.amount_minor,
    currency,
    boxed: true,
  });
  if (payment.method)
    blocks.push({
      type: "text",
      text: `Paid by: ${methodLabel(payment.method)}`,
      size: 9,
    });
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

/** Receipt for a cash sale: what was sold, the total and what was paid on the spot. */
export function cashSaleReceiptPdfSpec(
  org: PdfOrg,
  customer: Customer,
  sale: AccountEntry,
  payment: AccountEntry,
  currency: string,
  size: ReceiptSize = "a5",
): PdfDocumentSpec {
  const { spec, blocks } = header(
    org,
    "CASH SALE RECEIPT",
    sale,
    customer,
    "SOLD TO:",
  );
  const taxView = entryTaxView(sale);
  const taxName = org.tax?.label || "Tax";
  if (sale.lines.length > 0)
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers: taxView
          ? [
              "ITEM",
              "QTY",
              taxView.inclusive ? "RATE (INCL. TAX)" : "RATE",
              "TAX %",
              "AMOUNT",
            ]
          : ["ITEM", "QTY", "RATE", "AMOUNT"],
        rows: sale.lines.map((line) =>
          taxView
            ? [
                line.description,
                quantityLabel(line.quantity),
                pdfAmount(line.unit_price_minor, currency),
                typeof line.tax_rate === "number"
                  ? formatTaxRate(line.tax_rate)
                  : "",
                pdfAmount(line.amount_minor, currency),
              ]
            : [
                line.description,
                quantityLabel(line.quantity),
                pdfAmount(line.unit_price_minor, currency),
                pdfAmount(line.amount_minor, currency),
              ],
        ),
        showSubtotal: false,
        showTotal: false,
        fontSize: 8,
        cellPadding: 4,
      }),
    });
  else if (sale.note) blocks.push({ type: "text", text: sale.note, size: 9 });
  // With tax: Subtotal, the tax of each rate, then the total (which is what was owed, tax included).
  if (taxView)
    blocks.push(
      {
        type: "money",
        label: "SUBTOTAL",
        minor: taxView.subtotalMinor,
        currency,
      },
      ...(taxView.breakdown.length > 0
        ? taxView.breakdown.map((row) => ({
            type: "money" as const,
            label: `${taxName.toUpperCase()} ${formatTaxRate(row.rate)}${taxView.inclusive ? " (INCLUDED)" : ""}`,
            minor: row.tax_minor,
            currency,
          }))
        : [
            {
              type: "money" as const,
              label: taxName.toUpperCase(),
              minor: taxView.taxMinor,
              currency,
            },
          ]),
    );
  blocks.push(
    {
      type: "money",
      label: "SALE TOTAL",
      minor: sale.amount_minor,
      currency,
    },
    {
      type: "money",
      label: `PAID${payment.method ? ` (${methodLabel(payment.method).toUpperCase()})` : ""}`,
      minor: payment.amount_minor,
      currency,
      boxed: true,
    },
  );
  if (payment.amount_minor < sale.amount_minor)
    blocks.push({
      type: "text",
      text: `Left on account for this sale: ${pdfAmount(sale.amount_minor - payment.amount_minor, currency)}`,
      size: 9,
    });
  blocks.push(...balanceLine(payment, currency));
  return { ...spec, blocks, page: receiptPages[size] };
}
