import type { AccountEntry } from "../../api/accounts";
import type {
  PdfBlock,
  PdfCellBlock,
  PdfDocumentSpec,
} from "../../document-engine/types";
import type { TemplateLayoutSchema } from "../documents/public";
import { renderSaleReceiptFromTemplate } from "./receipt-template";
import { customTable } from "../../domain/custom-table";
import { calculateLineDiscount, isInterstateGst, splitGstTax } from "../../domain/discount-math";
import { formatTaxRate } from "../../domain/sales-tax";
import { gstUqcForUnit } from "../../domain/units";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import {
  entryTaxView,
  methodLabel,
  quantityLabel,
} from "./model";
import {
  amountToIndianWords,
  buildA4A5PartyMetaColumns,
  buildBankAndUpiFooterBlocks,
  buildOrgBranding,
  effectivePdfTax,
  extractNoteTag,
  formatGstState,
  groupGstBreakdown,
  isIndianCurrency,
  pdfAmount,
  receiptPages,
  resolveSaleDocumentTitle,
  taxRegistrationLine,
  type PdfCustomer,
  type PdfOrg,
  type ReceiptSize,
} from "./pdf-common";

export { receiptPages, type ReceiptSize } from "./pdf-common";
export { paymentReceiptPdfSpec, requiresRevenueStamp } from "./payment-receipt-pdf";

function legacyHeader(
  org: PdfOrg,
  title: string,
  entry: AccountEntry,
  customer: PdfCustomer,
  partyLabel: string,
): { spec: Omit<PdfDocumentSpec, "blocks" | "page">; blocks: PdfBlock[] } {
  const isUae = orgTaxJurisdiction(org) === "uae";
  const registration = entryTaxView(entry)
    ? taxRegistrationLine(effectivePdfTax(org))
    : null;
  const buyerGstin = customer.gstin || customer.tax_id;
  const buyerTaxLabel = isUae ? "Buyer TRN" : "Buyer GSTIN";
  const outlet = entry.outlet?.trim() || extractNoteTag(entry.note, "Outlet");
  const salesperson =
    entry.salesperson?.trim() || extractNoteTag(entry.note, "Salesperson");
  const paymentRef =
    entry.payment_reference?.trim() || extractNoteTag(entry.note, "Ref");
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
      ...(salesperson
        ? [{ type: "text" as const, text: `Served by: ${salesperson}`, size: 9 }]
        : []),
      ...(paymentRef
        ? [{ type: "text" as const, text: `Payment ref: ${paymentRef}`, size: 9 }]
        : []),
      { type: "text", text: partyLabel, bold: true },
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

function legacyCashSaleReceiptPdfSpec(
  org: PdfOrg,
  customer: PdfCustomer,
  sale: AccountEntry,
  payment: AccountEntry | null | undefined,
  currency: string,
  size: ReceiptSize,
): PdfDocumentSpec {
  const taxView = entryTaxView(sale);
  const isPaid = Boolean(payment && payment.amount_minor > 0);
  const isUae = orgTaxJurisdiction(org) === "uae";
  const docTitle = isUae
    ? resolveSaleDocumentTitle({
        hasGstin: Boolean(org.tax?.registrationNumber?.trim()) || Boolean(taxView),
        totalTaxMinor: taxView?.taxMinor ?? 0,
        isPaid,
        isUae: true,
        isSimplified:
          (size === "thermal_80mm" || size === "thermal_58mm") &&
          !(customer.tax_id || customer.gstin),
      })
    : taxView
      ? taxView.taxMinor > 0
        ? "TAX INVOICE"
        : "BILL OF SUPPLY"
      : isPaid
        ? "CASH SALE RECEIPT"
        : "SALE INVOICE";
  const { spec, blocks } = legacyHeader(
    org,
    docTitle,
    sale,
    customer,
    "SOLD TO:",
  );
  const rawTaxName = org.tax?.label || (isUae ? "VAT" : "Tax");
  const taxName = isUae && rawTaxName.trim().toUpperCase() === "GST" ? "VAT" : rawTaxName;
  const isGst =
    !isUae &&
    (org.tax?.label?.trim().toUpperCase() === "GST" ||
      taxName.trim().toUpperCase() === "GST");
  const buyerGstin = customer.gstin || customer.tax_id;
  const isInterstate = isGst
    ? typeof sale.is_interstate === "boolean"
      ? sale.is_interstate
      : isInterstateGst(org.tax?.registrationNumber, buyerGstin)
    : false;
  const isIndianGst =
    isGst &&
    (isIndianCurrency(currency) ||
      isInterstate ||
      Boolean(buyerGstin && buyerGstin.trim()));

  if (sale.lines.length > 0)
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers:
          size === "thermal_80mm" || size === "thermal_58mm" || !taxView
            ? ["ITEM", "QTY", "RATE", "AMOUNT"]
            : [
                "ITEM",
                "QTY",
                taxView.inclusive ? "RATE (INCL. TAX)" : "RATE",
                "TAX %",
                "AMOUNT",
              ],
        columnWidths:
          size === "thermal_80mm"
            ? [85, 25, 45, 47]
            : size === "thermal_58mm"
              ? [60, 20, 32, 36]
              : undefined,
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
          return taxView && size !== "thermal_80mm" && size !== "thermal_58mm"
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
        fontSize: size === "thermal_80mm" || size === "thermal_58mm" ? 6.5 : 8,
        cellPadding:
          size === "thermal_80mm" || size === "thermal_58mm" ? 1.5 : 4,
      }),
    });
  else if (sale.note) blocks.push({ type: "text", text: sale.note, size: 9 });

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

function lineFields(line: AccountEntry["lines"][number], inclusive: boolean) {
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
  const taxRate = typeof line.tax_rate === "number" ? line.tax_rate : null;
  const taxMinor = line.tax_minor ?? 0;
  const gross = Math.round(line.quantity * line.unit_price_minor);
  const discMinor = line.discount_value
    ? calculateLineDiscount(
        gross,
        line.discount_value,
        line.discount_is_percent ?? true,
      )
    : 0;
  const taxableMinor = inclusive
    ? Math.max(0, line.amount_minor - taxMinor)
    : line.amount_minor;
  const lineTotalMinor =
    line.total_minor ??
    (inclusive ? line.amount_minor : line.amount_minor + taxMinor);
  return {
    hsn,
    sku,
    unit,
    taxRate,
    taxMinor,
    discMinor,
    taxableMinor,
    lineTotalMinor,
  };
}

/**
 * Indian GST Retail Sale Receipt / Tax Invoice / Bill of Supply / Cash Memo:
 * - Thermal (80mm default counter & 58mm option): crisp 2-line item layout, GST breakdown, Round Off, Paid + UTR, UPI QR.
 * - A5 & A4: CGST Rule 46 layout (`Original for Recipient`, 2-col Customer/Bill-Meta, 9-col table with HSN & UQC,
 *   rate-wise GST breakup, Indian words, Bank + UPI QR footer).
 */
export function cashSaleReceiptPdfSpec(
  org: PdfOrg,
  customer: PdfCustomer,
  sale: AccountEntry,
  payment: AccountEntry | null | undefined,
  currency: string,
  size: ReceiptSize = "a4",
  options?: { templateSchema?: TemplateLayoutSchema | null },
): PdfDocumentSpec {
  if (options?.templateSchema) {
    return renderSaleReceiptFromTemplate({
      schema: options.templateSchema,
      org,
      customer,
      sale,
      payment,
      currency,
    });
  }
  const isUae = orgTaxJurisdiction(org) === "uae";
  if (isUae || !isIndianCurrency(currency)) {
    return legacyCashSaleReceiptPdfSpec(
      org,
      customer,
      sale,
      payment,
      currency,
      size,
    );
  }

  const taxView = entryTaxView(sale);
  const isPaid = Boolean(payment && payment.amount_minor > 0);
  const paidMinor = isPaid && payment ? payment.amount_minor : 0;
  const balanceDueMinor = Math.max(0, sale.amount_minor - paidMinor);
  const hasGstin = Boolean(org.tax?.registrationNumber?.trim());
  const isComposition = Boolean(org.isComposition);
  const docTitle = resolveSaleDocumentTitle({
    hasGstin,
    isComposition,
    totalTaxMinor: taxView?.taxMinor ?? 0,
    isPaid,
  });

  const buyerGstin = customer.gstin || customer.tax_id;
  const isInterstate =
    typeof sale.is_interstate === "boolean"
      ? sale.is_interstate
      : isInterstateGst(org.tax?.registrationNumber, buyerGstin);
  const sellerState = formatGstState(
    org.stateCode || org.tax?.registrationNumber,
  );
  const buyerState = formatGstState(customer.stateCode || buyerGstin);
  const placeOfSupply =
    buyerState || sellerState || (isInterstate ? "Inter-State" : "Local");

  const outlet = sale.outlet?.trim() || extractNoteTag(sale.note, "Outlet");
  const salesperson =
    sale.salesperson?.trim() || extractNoteTag(sale.note, "Salesperson");
  const vehicle = sale.vehicle?.trim() || extractNoteTag(sale.note, "Vehicle");
  const paymentRef =
    payment?.payment_reference?.trim() ||
    sale.payment_reference?.trim() ||
    extractNoteTag(sale.note, "Ref");
  const billNo = sale.reference_no || `#${sale.id}`;
  const isThermal = size === "thermal_80mm" || size === "thermal_58mm";
  const gstRates = taxView
    ? groupGstBreakdown(
        taxView.breakdown,
        sale.lines,
        isInterstate,
        taxView.inclusive,
      )
    : [];
  const roundOffMinor = taxView
    ? sale.amount_minor - (taxView.subtotalMinor + taxView.taxMinor)
    : 0;
  const inclusive = taxView?.inclusive ?? false;

  const blocks: PdfBlock[] = [];

  if (isComposition) {
    blocks.push({
      type: "text",
      text: "Composition taxable person, not eligible to collect tax on supplies.",
      size: isThermal ? 7 : 8,
      align: isThermal ? "center" : "left",
      color: "muted",
    });
  }

  if (isThermal) {
    blocks.push(
      { type: "text", text: `Bill #: ${billNo}`, bold: true, size: 8.5 },
      { type: "text", text: `Date: ${sale.entry_date}`, size: 8 },
      ...(outlet ? [{ type: "text" as const, text: `Counter: ${outlet}`, size: 7.5 }] : []),
      ...(salesperson
        ? [{ type: "text" as const, text: `Cashier: ${salesperson}`, size: 7.5 }]
        : []),
      { type: "text", text: `Customer: ${customer.name}`, bold: true, size: 8 },
      ...(customer.phone
        ? [{ type: "text" as const, text: `Phone: ${customer.phone}`, size: 7.5 }]
        : []),
      ...(buyerGstin
        ? [
            {
              type: "text" as const,
              text: `${isUae ? "Buyer TRN" : "Buyer GSTIN"}: ${buyerGstin}`,
              size: 7.5,
            },
          ]
        : []),
      ...(taxView
        ? [
            {
              type: "text" as const,
              text: `Place of Supply: ${placeOfSupply}`,
              size: 7.5,
            },
          ]
        : []),
      { type: "rule", spacing: 3 },
    );

    if (sale.lines.length > 0) {
      blocks.push({
        type: "table",
        currency,
        columnAlign: ["left", "right"],
        table: customTable({
          headers: ["ITEM", "AMOUNT"],
          columnWidths: size === "thermal_58mm" ? [98, 50] : [142, 60],
          rows: sale.lines.map((line) => {
            const info = lineFields(line, inclusive);
            let line1 = line.description;
            if (info.sku && !line1.includes(info.sku)) {
              line1 = `${line1} (${info.sku})`;
            }
            if (info.hsn && !line1.includes(`[HSN ${info.hsn}]`)) {
              line1 = `${line1} [HSN ${info.hsn}]`;
            }
            const qtyUnit = info.unit
              ? `${quantityLabel(line.quantity)} ${info.unit}`
              : quantityLabel(line.quantity);
            const rateTxt = pdfAmount(line.unit_price_minor, currency);
            const notes: string[] = [];
            if (info.discMinor > 0) {
              notes.push(`Disc -${pdfAmount(info.discMinor, currency)}`);
            }
            if (info.taxRate !== null) {
              notes.push(`${isUae ? "VAT" : "GST"} ${formatTaxRate(info.taxRate)}`);
            }
            const line2 = `${qtyUnit} x ${rateTxt}${notes.length > 0 ? ` (${notes.join(" · ")})` : ""}`;
            return [
              `${line1}\\n${line2}`,
              pdfAmount(info.lineTotalMinor, currency),
            ];
          }),
          showSubtotal: false,
          showTotal: false,
          fontSize: 6.5,
          cellPadding: 1.5,
        }),
      });
    } else if (sale.note) {
      blocks.push({ type: "text", text: sale.note, size: 8 });
    }
  } else {
    blocks.push({
      type: "text",
      text: "Original for Recipient",
      size: 8,
      bold: true,
      align: "right",
      color: "muted",
    });

    const left: PdfCellBlock[] = [
      { type: "text", text: "SOLD TO / BILL TO", bold: true, size: 8, color: "muted" },
      { type: "text", text: customer.name, bold: true, size: 11 },
      ...(customer.phone
        ? [{ type: "text" as const, text: `Phone: ${customer.phone}`, size: 8.5 }]
        : []),
      ...(buyerGstin
        ? [
            {
              type: "text" as const,
              text: `${isUae ? "Buyer TRN" : "Buyer GSTIN"}: ${buyerGstin}${buyerState && !isUae ? ` (${buyerState})` : ""}`,
              size: 8.5,
            },
          ]
        : []),
    ];
    const right: PdfCellBlock[] = [
      { type: "text", text: `Invoice #: ${billNo}`, bold: true, size: 9, align: "right" },
      { type: "text", text: `Date: ${sale.entry_date}`, size: 8.5, align: "right" },
      { type: "text", text: `Place of Supply: ${placeOfSupply}`, size: 8.5, align: "right" },
      { type: "text", text: "Reverse Charge: No", size: 8.5, align: "right" },
      ...(sale.due_date && balanceDueMinor > 0
        ? [{ type: "text" as const, text: `Due Date: ${sale.due_date}`, size: 8.5, align: "right" as const }]
        : []),
      ...(outlet
        ? [{ type: "text" as const, text: `Outlet: ${outlet}`, size: 8.5, align: "right" as const }]
        : []),
      ...(salesperson
        ? [{ type: "text" as const, text: `Salesperson: ${salesperson}`, size: 8.5, align: "right" as const }]
        : []),
      ...(vehicle
        ? [{ type: "text" as const, text: `Vehicle: ${vehicle}`, size: 8.5, align: "right" as const }]
        : []),
    ];
    blocks.push(
      buildA4A5PartyMetaColumns(left, right),
      { type: "rule", spacing: 4 },
    );

    if (sale.lines.length > 0) {
      blocks.push({
        type: "table",
        currency,
        columnAlign: [
          "center",
          "left",
          "center",
          "right",
          "right",
          "right",
          "right",
          "center",
          "right",
        ],
        table: customTable({
          headers: [
            "#",
            "Item & SKU",
            "HSN",
            "Qty + UQC",
            "Rate",
            "Disc",
            "Taxable",
            isUae ? "VAT %" : "GST %",
            "Amount",
          ],
          columnWidths:
            size === "a5"
              ? [18, 86, 36, 42, 38, 28, 42, 30, 43]
              : [22, 133, 48, 56, 54, 42, 60, 44, 64],
          rows: sale.lines.map((line, idx) => {
            const info = lineFields(line, inclusive);
            const itemName =
              info.sku && !line.description.includes(info.sku)
                ? `${line.description} (${info.sku})`
                : line.description;
            const uqc = info.unit ? gstUqcForUnit(info.unit) || info.unit : "NOS";
            const qtyUqc = `${quantityLabel(line.quantity)} ${uqc}`;
            const discStr = line.discount_value
              ? line.discount_is_percent === false
                ? pdfAmount(info.discMinor, currency)
                : `${line.discount_value}%`
              : "—";
            return [
              String(idx + 1),
              itemName,
              info.hsn || "—",
              qtyUqc,
              pdfAmount(line.unit_price_minor, currency),
              discStr,
              pdfAmount(info.taxableMinor, currency),
              info.taxRate !== null ? formatTaxRate(info.taxRate) : "—",
              pdfAmount(info.lineTotalMinor, currency),
            ];
          }),
          showSubtotal: false,
          showTotal: false,
          fontSize: size === "a5" ? 6.5 : 7.5,
          cellPadding: size === "a5" ? 2 : 3,
        }),
      });
    } else if (sale.note) {
      blocks.push({ type: "text", text: sale.note, size: 9 });
    }
  }

  // Totals & GST split
  if (taxView) {
    blocks.push({
      type: "money",
      label: "SUBTOTAL",
      minor: taxView.subtotalMinor,
      currency,
    });
    if (gstRates.length > 0) {
      for (const row of gstRates) {
        if (isInterstate) {
          blocks.push({
            type: "money",
            label: `IGST ${formatTaxRate(row.rate)}${inclusive ? " (INCL.)" : ""}`,
            minor: row.igstMinor,
            currency,
          });
        } else {
          const half = row.rate / 2;
          blocks.push(
            {
              type: "money",
              label: `CGST ${formatTaxRate(half)}${inclusive ? " (INCL.)" : ""}`,
              minor: row.cgstMinor,
              currency,
            },
            {
              type: "money",
              label: `SGST ${formatTaxRate(half)}${inclusive ? " (INCL.)" : ""}`,
              minor: row.sgstMinor,
              currency,
            },
          );
        }
      }
    } else if (taxView.taxMinor > 0) {
      blocks.push({
        type: "money",
        label: "GST",
        minor: taxView.taxMinor,
        currency,
      });
    }
  }

  if (roundOffMinor !== 0) {
    blocks.push({
      type: "money",
      label: "ROUND OFF",
      minor: roundOffMinor,
      currency,
    });
  }

  blocks.push({
    type: "money",
    label: "GRAND TOTAL",
    minor: sale.amount_minor,
    currency,
  });

  if (isPaid && payment) {
    const modeName = payment.method ? methodLabel(payment.method).toUpperCase() : "";
    blocks.push({
      type: "money",
      label: modeName ? `PAID (${modeName})` : "PAID",
      minor: paidMinor,
      currency,
      boxed: !isThermal,
    });
    if (paymentRef) {
      blocks.push({
        type: "text",
        text: `Payment Ref / UTR: ${paymentRef}`,
        size: isThermal ? 7.5 : 8.5,
      });
    }
  }

  if (balanceDueMinor > 0) {
    blocks.push({
      type: "money",
      label: "BALANCE DUE",
      minor: balanceDueMinor,
      currency,
      boxed: true,
    });
  }

  if (!isThermal) {
    blocks.push({
      type: "text",
      text: `Amount in words: ${amountToIndianWords(sale.amount_minor, currency)}`,
      size: 8.5,
      bold: true,
    });
  }

  // Rate-wise GST summary table
  if (gstRates.length > 0 && !isComposition) {
    if (isThermal) {
      blocks.push({
        type: "table",
        currency,
        columnAlign: ["center", "right", "right"],
        table: customTable({
          label: "GST SUMMARY",
          headers: ["RATE", "TAXABLE", isInterstate ? "IGST" : "CGST+SGST"],
          columnWidths: size === "thermal_58mm" ? [38, 55, 55] : [48, 76, 78],
          rows: gstRates.map((row) => [
            formatTaxRate(row.rate),
            pdfAmount(row.taxableMinor, currency),
            isInterstate
              ? pdfAmount(row.igstMinor, currency)
              : `${pdfAmount(row.cgstMinor, currency)}+${pdfAmount(row.sgstMinor, currency)}`,
          ]),
          showSubtotal: false,
          showTotal: false,
          fontSize: 6.5,
          cellPadding: 1.5,
        }),
      });
    } else {
      blocks.push({
        type: "table",
        currency,
        columnAlign: isInterstate
          ? ["center", "right", "right", "right"]
          : ["center", "right", "right", "right", "right"],
        table: customTable({
          label: "GST BREAKUP",
          headers: isInterstate
            ? ["GST %", "TAXABLE VALUE", "IGST", "TOTAL TAX"]
            : ["GST %", "TAXABLE VALUE", "CGST", "SGST", "TOTAL TAX"],
          rows: gstRates.map((row) =>
            isInterstate
              ? [
                  formatTaxRate(row.rate),
                  pdfAmount(row.taxableMinor, currency),
                  pdfAmount(row.igstMinor, currency),
                  pdfAmount(row.totalTaxMinor, currency),
                ]
              : [
                  formatTaxRate(row.rate),
                  pdfAmount(row.taxableMinor, currency),
                  pdfAmount(row.cgstMinor, currency),
                  pdfAmount(row.sgstMinor, currency),
                  pdfAmount(row.totalTaxMinor, currency),
                ],
          ),
          showSubtotal: false,
          showTotal: false,
          fontSize: size === "a5" ? 7 : 8,
          cellPadding: size === "a5" ? 2.5 : 3.5,
        }),
      });
    }
  }

  const showUpiQr =
    Boolean(org.upiVpa) &&
    (balanceDueMinor > 0 || (isPaid && payment?.method === "upi"));
  const qrAmount = balanceDueMinor > 0 ? balanceDueMinor : sale.amount_minor;
  const footer = buildBankAndUpiFooterBlocks(org, {
    qrAmountMinor: qrAmount,
    currency,
    referenceNo: billNo,
    showUpiQr,
    compact: isThermal,
  });
  blocks.push(...footer.blocks);

  if (isThermal) {
    blocks.push({
      type: "text",
      text: "Thank you for your business!",
      size: 7.5,
      align: "center",
      color: "muted",
    });
  }

  return {
    orgId: org.id,
    title: docTitle,
    reference: billNo,
    branding: buildOrgBranding(org, "RECEIPT", hasGstin, footer.qrImage),
    blocks,
    page: receiptPages[size],
    ...(isThermal ? { baseFontSize: 9 as const } : {}),
  };
}

export type DeliveryChallanOptions = {
  vehicle?: string;
  dispatchNote?: string;
  transportMode?: string;
};

/**
 * Delivery Challan & Packing Slip PDF spec under Rule 55 of the CGST Rules, 2017.
 */
export function deliveryChallanPdfSpec(
  org: PdfOrg,
  customer: PdfCustomer,
  sale: AccountEntry,
  currency: string,
  options?: DeliveryChallanOptions,
  size: ReceiptSize = "a4",
): PdfDocumentSpec {
  const buyerGstin = customer.gstin || customer.tax_id;
  const outlet = sale.outlet?.trim() || extractNoteTag(sale.note, "Outlet");
  const salesperson =
    sale.salesperson?.trim() || extractNoteTag(sale.note, "Salesperson");
  const vehicle =
    options?.vehicle?.trim() ||
    sale.vehicle?.trim() ||
    extractNoteTag(sale.note, "Vehicle") ||
    "Customer Transport / Local Delivery";
  const isUae = orgTaxJurisdiction(org) === "uae";
  const challanNo = sale.reference_no
    ? `DC-${sale.reference_no}`
    : `DC-${sale.id}`;

  const registration = taxRegistrationLine(effectivePdfTax(org));
  const spec: Omit<PdfDocumentSpec, "blocks" | "page"> = {
    orgId: org.id,
    title: isUae ? "DELIVERY NOTE / PACKING SLIP" : "DELIVERY CHALLAN / PACKING SLIP",
    reference: challanNo,
    branding: {
      orgId: org.id,
      name:
        org.name.toUpperCase() ||
        (isUae ? "DELIVERY NOTE" : "DELIVERY CHALLAN"),
      details: [
        ...[org.email, org.phone].filter(
          (v): v is string => typeof v === "string" && !!v,
        ),
        ...(registration ? [registration] : []),
      ],
    },
  };

  const blocks: PdfBlock[] = [
    ...(!isUae
      ? [
          {
            type: "text" as const,
            text: "Issued under Rule 55 of CGST Rules, 2017 (Delivery Challan for transportation of goods without invoice)",
            size: 8,
          },
        ]
      : []),
    {
      type: "text",
      text: `${isUae ? "Delivery Note" : "Challan"} No: ${challanNo}  -  Date: ${sale.entry_date}`,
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
      ? [
          {
            type: "text" as const,
            text: `${isUae ? "Buyer TRN" : "Buyer GSTIN"}: ${buyerGstin}`,
            size: 9,
          },
        ]
      : []),
  ];

  if (sale.lines.length > 0) {
    const isThermal = size === "thermal_80mm" || size === "thermal_58mm";
    blocks.push({
      type: "table",
      currency,
      table: customTable({
        headers: isUae
          ? isThermal
            ? ["#", "ITEM", "QTY"]
            : ["#", "ITEM / DESCRIPTION", "QUANTITY", "UNIT PRICE", "TOTAL AMOUNT"]
          : isThermal
            ? ["#", "ITEM", "HSN", "QTY"]
            : [
                "#",
                "ITEM / DESCRIPTION",
                "HSN",
                "QUANTITY",
                "UNIT PRICE",
                "TOTAL AMOUNT",
              ],
        columnWidths: isUae
          ? size === "thermal_80mm"
            ? [20, 130, 55]
            : size === "thermal_58mm"
              ? [16, 90, 42]
              : undefined
          : size === "thermal_80mm"
            ? [20, 100, 45, 40]
            : size === "thermal_58mm"
              ? [16, 68, 32, 32]
              : undefined,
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
          if (isUae) {
            return isThermal
              ? [String(idx + 1), line.description, qtyText]
              : [
                  String(idx + 1),
                  line.description,
                  qtyText,
                  pdfAmount(line.unit_price_minor, currency),
                  pdfAmount(line.amount_minor, currency),
                ];
          }
          return isThermal
            ? [String(idx + 1), line.description, hsn, qtyText]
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
        fontSize: size === "thermal_80mm" || size === "thermal_58mm" ? 6.5 : 8,
        cellPadding:
          size === "thermal_80mm" || size === "thermal_58mm" ? 1.5 : 4,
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
    (sale.note ? extractNoteTag(sale.note, "Note") || sale.note : "");
  if (dispatchNote) {
    blocks.push({
      type: "text",
      text: `Dispatch Notes: ${dispatchNote}`,
      size: 8,
    });
  }

  blocks.push({
    type: "text",
    text: isUae
      ? "Declaration: Certified that the particulars given above are true and correct and the goods dispatched are as per specifications."
      : "Declaration: Certified that the particulars given above are true and correct and the goods dispatched are as per specifications. This challan is valid for transit of goods without tax invoice as per GST rules.",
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
