import type { AccountEntry } from "../../api/accounts";
import type { PdfBlock, PdfDocumentSpec } from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import { isInterstateGst, splitGstTax } from "../../domain/discount-math";
import { formatTaxRate } from "../../domain/sales-tax";
import {
  entryTaxView,
  methodLabel,
  quantityLabel,
  settlesText,
} from "./model";
import { pdfAmount, taxRegistrationLine, type PdfOrg } from "./statement-pdf";

/**
 * Receipt page sizes in PDF points. Thermal 80mm roll width is 226.77 pt (80mm).
 */
export const receiptPages = {
  thermal_80mm: { width: 226.77, height: 600, margin: 12 },
  a5: { width: 419.53, height: 595.28, margin: 30 },
  a4: { width: 595.28, height: 841.89, margin: 40 },
} as const;
export type ReceiptSize = keyof typeof receiptPages;

type Customer = {
  name: string;
  phone?: string;
  tax_id?: string;
  gstin?: string;
};

function extractTag(note: string | null | undefined, tag: string): string | null {
  if (!note) return null;
  const match = note.match(new RegExp(`${tag}:\\s*([^·\\n]+)`));
  return match?.[1]?.trim() ?? null;
}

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
  const buyerGstin = customer.gstin || customer.tax_id;
  const outlet = entry.outlet?.trim() || extractTag(entry.note, "Outlet");
  const salesperson =
    entry.salesperson?.trim() || extractTag(entry.note, "Salesperson");
  const paymentRef =
    entry.payment_reference?.trim() || extractTag(entry.note, "Ref");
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
      ...(outlet ? [{ type: "text" as const, text: `Outlet: ${outlet}`, size: 9 }] : []),
      ...(salesperson ? [{ type: "text" as const, text: `Served by: ${salesperson}`, size: 9 }] : []),
      ...(paymentRef ? [{ type: "text" as const, text: `Payment ref: ${paymentRef}`, size: 9 }] : []),
      { type: "text", text: partyLabel, bold: true },
      { type: "text", text: customer.name, bold: true, size: 13 },
      ...(customer.phone
        ? [{ type: "text" as const, text: customer.phone, size: 9 }]
        : []),
      ...(buyerGstin
        ? [{ type: "text" as const, text: `Buyer GSTIN: ${buyerGstin}`, size: 9 }]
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

/** Receipt for a cash or credit sale: what was sold, the tax, the total and what was paid (or left on account). */
export function cashSaleReceiptPdfSpec(
  org: PdfOrg,
  customer: Customer,
  sale: AccountEntry,
  payment: AccountEntry | null | undefined,
  currency: string,
  size: ReceiptSize = "a5",
): PdfDocumentSpec {
  const taxView = entryTaxView(sale);
  const isPaid = Boolean(payment && payment.amount_minor > 0);
  const docTitle = taxView
    ? taxView.taxMinor > 0
      ? "TAX INVOICE"
      : "BILL OF SUPPLY"
    : isPaid
      ? "CASH SALE RECEIPT"
      : "SALE INVOICE";
  const { spec, blocks } = header(
    org,
    docTitle,
    sale,
    customer,
    "SOLD TO:",
  );
  const taxName = org.tax?.label || "Tax";
  const isGst =
    org.tax?.label?.trim().toUpperCase() === "GST" ||
    taxName.trim().toUpperCase() === "GST";
  const buyerGstin = customer.gstin || customer.tax_id;
  // Respect an explicit false from structured sale data; infer from GSTIN prefixes only when absent/null.
  const isInterstate = isGst
    ? typeof sale.is_interstate === "boolean"
      ? sale.is_interstate
      : isInterstateGst(org.tax?.registrationNumber, buyerGstin)
    : false;
  const isIndianGst =
    isGst &&
    (currency === "INR" ||
      isInterstate ||
      Boolean(buyerGstin && buyerGstin.trim()));

  if (sale.lines.length > 0)
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers:
          size === "thermal_80mm" || !taxView
            ? ["ITEM", "QTY", "RATE", "AMOUNT"]
            : [
                "ITEM",
                "QTY",
                taxView.inclusive ? "RATE (INCL. TAX)" : "RATE",
                "TAX %",
                "AMOUNT",
              ],
        columnWidths: size === "thermal_80mm" ? [85, 25, 45, 47] : undefined,
        rows: sale.lines.map((line) => {
          const metaRecord =
            line.meta_json && typeof line.meta_json === "object"
              ? line.meta_json
              : null;
          const hsn =
            line.hsn_code?.trim() ||
            (typeof metaRecord?.hsn_code === "string"
              ? metaRecord.hsn_code.trim()
              : "");
          const sku =
            line.sku?.trim() ||
            (typeof metaRecord?.sku === "string" ? metaRecord.sku.trim() : "");
          const unit =
            line.unit?.trim() ||
            (typeof metaRecord?.unit === "string" ? metaRecord.unit.trim() : "");
          let desc = line.description;
          if (sku && !desc.includes(sku)) {
            desc = `${desc} (${sku})`;
          }
          if (hsn && !desc.includes(`[HSN ${hsn}]`)) {
            desc = `${desc} [HSN ${hsn}]`;
          }
          const qtyText = unit
            ? `${quantityLabel(line.quantity)} ${unit}`
            : quantityLabel(line.quantity);
          return taxView && size !== "thermal_80mm"
            ? [
                desc,
                qtyText,
                pdfAmount(line.unit_price_minor, currency),
                typeof line.tax_rate === "number"
                  ? formatTaxRate(line.tax_rate)
                  : "",
                pdfAmount(line.amount_minor, currency),
              ]
            : [
                desc,
                qtyText,
                pdfAmount(line.unit_price_minor, currency),
                pdfAmount(line.amount_minor, currency),
              ];
        }),
        showSubtotal: false,
        showTotal: false,
        fontSize: size === "thermal_80mm" ? 6.5 : 8,
        cellPadding: size === "thermal_80mm" ? 1.5 : 4,
      }),
    });
  else if (sale.note) blocks.push({ type: "text", text: sale.note, size: 9 });
  // With tax: Subtotal, the tax of each rate, then the total (which is what was owed, tax included).
  if (taxView) {
    blocks.push({
      type: "money",
      label: "SUBTOTAL",
      minor: taxView.subtotalMinor,
      currency,
    });

    if (isIndianGst && taxView.breakdown.length > 0) {
      for (const row of taxView.breakdown) {
        const split = splitGstTax(row.tax_minor, isInterstate);
        if (isInterstate) {
          blocks.push({
            type: "money",
            label: `IGST ${formatTaxRate(row.rate)}${taxView.inclusive ? " (INCLUDED)" : ""}`,
            minor: split.igstMinor,
            currency,
          });
        } else {
          const halfRate = row.rate / 2;
          blocks.push(
            {
              type: "money",
              label: `CGST ${formatTaxRate(halfRate)}${taxView.inclusive ? " (INCLUDED)" : ""}`,
              minor: split.cgstMinor,
              currency,
            },
            {
              type: "money",
              label: `SGST ${formatTaxRate(halfRate)}${taxView.inclusive ? " (INCLUDED)" : ""}`,
              minor: split.sgstMinor,
              currency,
            },
          );
        }
      }
    } else if (taxView.breakdown.length > 0) {
      for (const row of taxView.breakdown) {
        blocks.push({
          type: "money",
          label: `${taxName.toUpperCase()} ${formatTaxRate(row.rate)}${taxView.inclusive ? " (INCLUDED)" : ""}`,
          minor: row.tax_minor,
          currency,
        });
      }
    } else {
      blocks.push({
        type: "money",
        label: taxName.toUpperCase(),
        minor: taxView.taxMinor,
        currency,
      });
    }
  }
  blocks.push({
    type: "money",
    label: "SALE TOTAL",
    minor: sale.amount_minor,
    currency,
  });

  if (isPaid && payment) {
    blocks.push({
      type: "money",
      label: `PAID${payment.method ? ` (${methodLabel(payment.method).toUpperCase()})` : ""}`,
      minor: payment.amount_minor,
      currency,
      boxed: true,
    });
    if (payment.amount_minor < sale.amount_minor)
      blocks.push({
        type: "text",
        text: `Left on account for this sale: ${pdfAmount(sale.amount_minor - payment.amount_minor, currency)}`,
        size: 9,
      });
    blocks.push(...balanceLine(payment, currency));
  } else {
    blocks.push({
      type: "money",
      label: "BALANCE DUE / ON ACCOUNT",
      minor: sale.amount_minor,
      currency,
      boxed: true,
    });
    blocks.push(...balanceLine(sale, currency));
  }
  return { ...spec, blocks, page: receiptPages[size] };
}

export type DeliveryChallanOptions = {
  vehicle?: string;
  dispatchNote?: string;
  transportMode?: string;
};

/**
 * Delivery Challan & Packing Slip PDF spec under Rule 55 of the CGST Rules, 2017.
 * Dispatches goods via vehicle/transport with HSN codes, exact quantities, consignor/consignee GSTINs,
 * statutory transport declaration, and dual signature acknowledgement blocks (Receiver & Authorized Signatory).
 */
export function deliveryChallanPdfSpec(
  org: PdfOrg,
  customer: Customer,
  sale: AccountEntry,
  currency: string,
  options?: DeliveryChallanOptions,
  size: ReceiptSize = "a4",
): PdfDocumentSpec {
  const buyerGstin = customer.gstin || customer.tax_id;
  const outlet = sale.outlet?.trim() || extractTag(sale.note, "Outlet");
  const salesperson =
    sale.salesperson?.trim() || extractTag(sale.note, "Salesperson");
  const vehicle =
    options?.vehicle?.trim() ||
    sale.vehicle?.trim() ||
    extractTag(sale.note, "Vehicle") ||
    "Customer Transport / Local Delivery";
  const challanNo = sale.reference_no
    ? `DC-${sale.reference_no}`
    : `DC-${sale.id}`;

  const registration = taxRegistrationLine(org.tax);
  const spec: Omit<PdfDocumentSpec, "blocks" | "page"> = {
    orgId: org.id,
    title: "DELIVERY CHALLAN / PACKING SLIP",
    reference: challanNo,
    branding: {
      orgId: org.id,
      name: org.name.toUpperCase() || "DELIVERY CHALLAN",
      details: [
        ...[org.email, org.phone].filter(
          (v): v is string => typeof v === "string" && !!v,
        ),
        ...(registration ? [registration] : []),
      ],
    },
  };

  const blocks: PdfBlock[] = [
    {
      type: "text",
      text: "Issued under Rule 55 of CGST Rules, 2017 (Delivery Challan for transportation of goods without invoice)",
      size: 8,
    },
    {
      type: "text",
      text: `Challan No: ${challanNo}  -  Date: ${sale.entry_date}`,
      bold: true,
    },
    ...(sale.reference_no && sale.reference_no !== challanNo
      ? [
          {
            type: "text" as const,
            text: `Original Invoice / Order Ref: ${sale.reference_no}`,
            size: 9,
          },
        ]
      : []),
    {
      type: "text",
      text: `Transport / Vehicle No: ${vehicle}`,
      bold: true,
      size: 9,
    },
    ...(outlet
      ? [{ type: "text" as const, text: `Dispatch Outlet: ${outlet}`, size: 9 }]
      : []),
    ...(salesperson
      ? [
          {
            type: "text" as const,
            text: `Dispatched by: ${salesperson}`,
            size: 9,
          },
        ]
      : []),
    { type: "text", text: "CONSIGNEE / DELIVER TO:", bold: true },
    { type: "text", text: customer.name, bold: true, size: 12 },
    ...(customer.phone
      ? [{ type: "text" as const, text: `Phone: ${customer.phone}`, size: 9 }]
      : []),
    ...(buyerGstin
      ? [{ type: "text" as const, text: `Buyer GSTIN: ${buyerGstin}`, size: 9 }]
      : []),
  ];

  if (sale.lines.length > 0) {
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers:
          size === "thermal_80mm"
            ? ["#", "ITEM", "HSN", "QTY"]
            : [
                "#",
                "ITEM / DESCRIPTION",
                "HSN",
                "QUANTITY",
                "UNIT PRICE",
                "TOTAL AMOUNT",
              ],
        columnWidths: size === "thermal_80mm" ? [20, 100, 45, 40] : undefined,
        rows: sale.lines.map((line, idx) => {
          const metaRecord =
            line.meta_json && typeof line.meta_json === "object"
              ? line.meta_json
              : null;
          const hsn =
            line.hsn_code?.trim() ||
            (typeof metaRecord?.hsn_code === "string"
              ? metaRecord.hsn_code.trim()
              : "") ||
            "-";
          const unit =
            line.unit?.trim() ||
            (typeof metaRecord?.unit === "string" ? metaRecord.unit.trim() : "");
          const qtyText = unit
            ? `${quantityLabel(line.quantity)} ${unit}`
            : quantityLabel(line.quantity);
          return size === "thermal_80mm"
            ? [
                String(idx + 1),
                line.description,
                hsn,
                qtyText,
              ]
            : [
                String(idx + 1),
                line.description,
                hsn,
                qtyText,
                pdfAmount(line.unit_price_minor, currency),
                pdfAmount(line.amount_minor, currency),
              ];
        }),
        showSubtotal: false,
        showTotal: false,
        fontSize: size === "thermal_80mm" ? 6.5 : 8,
        cellPadding: size === "thermal_80mm" ? 1.5 : 4,
      }),
    });
  } else if (sale.note) {
    blocks.push({ type: "text", text: sale.note, size: 9 });
  }

  blocks.push({
    type: "money",
    label: "TOTAL GOODS VALUE",
    minor: sale.amount_minor,
    currency,
  });

  const dispatchNote =
    options?.dispatchNote ||
    (sale.note ? extractTag(sale.note, "Note") || sale.note : "");
  if (dispatchNote) {
    blocks.push({
      type: "text",
      text: `Dispatch Notes: ${dispatchNote}`,
      size: 8,
    });
  }

  blocks.push({
    type: "text",
    text: "Declaration: Certified that the particulars given above are true and correct and the goods dispatched are as per specifications. This challan is valid for transit of goods without tax invoice as per GST rules.",
    size: 7.5,
  });

  blocks.push(
    {
      type: "text",
      text: "----------------------------------------------------------------------------------------------------",
      size: 8,
    },
    {
      type: "text",
      text: `Receiver Signature: ___________________________          For ${org.name.toUpperCase()}`,
      bold: true,
      size: 9,
    },
    {
      type: "text",
      text: "Received goods in good order and condition.                Authorized Signatory",
      size: 8,
    },
    {
      type: "text",
      text: `Date: ________________________                             Date: ${sale.entry_date}`,
      size: 8,
    },
  );

  return { ...spec, blocks, page: receiptPages[size] };
}
