import type { AccountEntry, AccountLine } from "../../api/accounts";
import type { Organization } from "../../api/contracts";
import type {
  PdfBlock,
  PdfDocumentSpec,
  PdfTableStyle,
} from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import {
  calculateLineDiscount,
  isInterstateGst,
} from "../../domain/discount-math";
import { documentDraft, type DocumentDraft } from "../../domain/document";
import { formatTaxRate, orgTaxJurisdiction } from "../../domain/sales-tax";
import { gstUqcForUnit } from "../../domain/units";
import { getTemplateConfig } from "../documents/template-customization";
import { schemaToPdfBlocks } from "../documents/templates/schema-to-pdf";
import {
  defaultIdFor,
  designSchema,
  type TemplateLibrary,
} from "../documents/templates/template-model";
import type {
  DynamicTableBlock,
  TemplateLayoutSchema,
} from "../documents/templates/types/template-schema";
import { buildVariableContext } from "../documents/templates/variables";
import { entryTaxView, methodLabel, quantityLabel, settlesText } from "./model";
import {
  amountToIndianWords,
  buildBankAndUpiFooterBlocks,
  buildOrgBranding,
  effectivePdfTax,
  extractNoteTag,
  formatGstState,
  groupGstBreakdown,
  isChequePayment,
  isIndianCurrency,
  pdfAmount,
  receiptPages,
  resolveSaleDocumentTitle,
  taxRegistrationLine,
  type PdfCustomer,
  type PdfOrg,
} from "./pdf-common";

const REVENUE_STAMP_CASH_THRESHOLD_MINOR = 500_000;

/**
 * Resolves the organization's active default `"receipt"` A4 template schema, falling back to the built-in
 * `standard_sales_receipt` (for sales) or `payment_receipt_a4` (for payment settlements).
 */
export function activeReceiptTemplateSchema(
  library: Pick<TemplateLibrary, "defaultByKind" | "items"> | undefined,
  fallbackKind: "sale" | "payment",
): TemplateLayoutSchema {
  if (library) {
    const defaultId = defaultIdFor(library, "receipt");
    if (defaultId) {
      const found = library.items.find(
        (item) => item.id === defaultId && item.kind === "receipt",
      );
      if (found) return found.layoutSchemaV2;
    }
  }
  return designSchema(
    fallbackKind === "payment" ? "payment_receipt_a4" : "standard_sales_receipt",
  );
}

/** Strips internal metadata tags (`Outlet: ...`, `Salesperson: ...`, etc.) when placing customer notes in A4 templates. */
function cleanCustomerNotes(rawNote: string | null | undefined): string {
  if (!rawNote) return "";
  return rawNote
    .split("·")
    .map((part) => part.trim())
    .filter(
      (part) =>
        part !== "" &&
        !/^(Outlet|Salesperson|Vehicle|Ref|Discount|Bill Disc|\[HSN )/i.test(part),
    )
    .join(" · ");
}

function resolveTableStyle(schema: TemplateLayoutSchema): PdfTableStyle {
  for (const row of schema.rows) {
    for (const col of row.columns) {
      if (col.block.type === "dynamic_table") {
        return {
          header: col.block.headerStyle,
          grid: col.block.gridStyle,
          density: col.block.density,
        };
      }
    }
  }
  return { header: "solid", grid: "horizontal", density: "standard" };
}

function schemaHasBankBlock(schema: TemplateLayoutSchema): boolean {
  return schema.rows.some(
    (r) => r.visible !== false && r.columns.some((c) => c.block.type === "bank_details"),
  );
}

function schemaShowsAmountInWords(schema: TemplateLayoutSchema): boolean {
  return schema.rows.some(
    (r) =>
      r.visible !== false &&
      r.columns.some(
        (c) => c.block.type === "waterfall_totals" && c.block.showAmountInWords === true,
      ),
  );
}

function computeLineFields(line: AccountLine, inclusive: boolean) {
  const raw = Math.round(line.quantity * line.unit_price_minor);
  const disc = line.discount_value
    ? calculateLineDiscount(
        raw,
        line.discount_value,
        line.discount_is_percent ?? true,
      )
    : 0;
  const lineAmount = line.amount_minor ?? Math.max(0, raw - disc);
  const taxRate = typeof line.tax_rate === "number" ? line.tax_rate : null;
  const taxMinor = typeof line.tax_minor === "number" ? line.tax_minor : 0;
  const taxableMinor =
    inclusive && taxMinor > 0 ? Math.max(0, lineAmount - taxMinor) : lineAmount;
  const lineTotalMinor = line.total_minor ?? (inclusive ? lineAmount : lineAmount + taxMinor);
  return {
    sku: line.sku?.trim() || "",
    hsn: line.hsn_code?.trim() || "",
    unit: line.unit?.trim() || "",
    taxRate,
    taxMinor,
    discMinor: disc,
    taxableMinor,
    lineTotalMinor,
  };
}

const DEFAULT_GENERIC_SALE_TITLES = new Set(["SALES RECEIPT", "TAX RECEIPT", "RECEIPT"]);

/**
 * Renders an A4 Sales Receipt / Tax Invoice using the organization's active `"receipt"` `TemplateLayoutSchema`
 * (header, brand color, party blocks, metadata grid, notes, bank details, signatures, footer, letterhead) combined
 * with exact retail line/GST calculations and optional UPI QR.
 */
export function renderSaleReceiptFromTemplate(input: {
  schema: TemplateLayoutSchema;
  org: PdfOrg;
  customer: PdfCustomer;
  sale: AccountEntry;
  payment?: AccountEntry | null;
  currency: string;
}): PdfDocumentSpec {
  const { schema, org, customer, sale, payment, currency } = input;
  const isUae = orgTaxJurisdiction(org) === "uae";
  const taxView = entryTaxView(sale);
  const effectivePayment =
    payment && payment.status !== "void" && payment.amount_minor > 0 ? payment : null;
  const paidMinor = effectivePayment
    ? effectivePayment.amount_minor
    : (sale.settled_minor ?? 0);
  const balanceDueMinor = Math.max(0, sale.amount_minor - paidMinor);
  const isPaid = paidMinor > 0;

  const hasGstin = Boolean(org.tax?.registrationNumber?.trim());
  const isComposition = Boolean(org.isComposition);
  const rawTaxName = org.tax?.label || (isUae ? "VAT" : "Tax");
  const isGst = !isUae && rawTaxName.trim().toUpperCase() === "GST";
  const buyerGstin = customer.gstin || customer.tax_id || "";
  const isInterstate = isGst
    ? typeof sale.is_interstate === "boolean"
      ? sale.is_interstate
      : isInterstateGst(org.tax?.registrationNumber, buyerGstin)
    : false;
  const isIndian = isIndianCurrency(currency);
  const isIndianGst = isGst && (isIndian || isInterstate || Boolean(buyerGstin));
  const inclusive = taxView?.inclusive ?? false;

  const gstRates = taxView
    ? groupGstBreakdown(taxView.breakdown, sale.lines, isInterstate, inclusive)
    : [];
  const roundOffMinor = taxView
    ? sale.amount_minor - (taxView.subtotalMinor + taxView.taxMinor)
    : 0;

  const outlet = sale.outlet?.trim() || extractNoteTag(sale.note, "Outlet") || "";
  const salesperson =
    sale.salesperson?.trim() || extractNoteTag(sale.note, "Salesperson") || "";
  const vehicle = sale.vehicle?.trim() || extractNoteTag(sale.note, "Vehicle") || "";
  const paymentRef =
    effectivePayment?.payment_reference?.trim() ||
    sale.payment_reference?.trim() ||
    extractNoteTag(sale.note, "Ref") ||
    "";
  const paymentModeText = effectivePayment?.method
    ? methodLabel(effectivePayment.method)
    : sale.method
      ? methodLabel(sale.method)
      : balanceDueMinor === 0 && paidMinor > 0
        ? ""
        : "On credit";
  const settlementStatus =
    balanceDueMinor === 0 ? "Paid in full" : paidMinor > 0 ? "Partly paid" : "On credit";
  const billNo = sale.reference_no || `#${sale.id}`;
  const sellerState = formatGstState(org.stateCode || org.tax?.registrationNumber);
  const buyerState = formatGstState(customer.stateCode || buyerGstin);
  const placeOfSupply =
    buyerState || sellerState || (isInterstate ? "Inter-State" : "Local");

  const resolvedOrg = {
    ...org,
    id: org.id,
    name: org.name,
    currency,
    tax_id: org.tax?.registrationNumber ?? "",
    meta_json: org.meta_json ?? {},
  } as unknown as Organization;

  const draft: DocumentDraft = documentDraft({
    orgId: org.id,
    kind: "invoice",
    reference: billNo,
    issueDate: sale.entry_date,
    dueDate: sale.due_date || undefined,
    status: balanceDueMinor === 0 ? "paid" : "issued",
    clientName: customer.name,
    clientAddress: customer.address || (customer.phone ? `Phone: ${customer.phone}` : ""),
    clientEmail: customer.email || "",
    clientTaxId: buyerGstin,
    currencyCode: currency,
    notes: cleanCustomerNotes(sale.note),
    bankDetails: org.bankDetails || "",
    items: sale.lines.map((l) => ({
      description: l.sku && !l.description.includes(l.sku) ? `${l.description} (${l.sku})` : l.description,
      quantity: l.quantity,
      unitPrice: l.unit_price_minor / (currency === "KWD" || currency === "BHD" || currency === "OMR" ? 1000 : currency === "JPY" ? 1 : 100),
      type: "standard",
    })),
    metaJson: {
      payment_method: paymentModeText,
      payment_ref: paymentRef,
      outlet,
      salesperson,
      vehicle,
      settlement_status: settlementStatus,
      paid_minor: paidMinor,
    },
  });

  // Render template structure with sample/real header, title, party cards, facts grid, rich text, bank & signatures,
  // excluding dynamic_table / waterfall_totals (which we replace with exact authoritative retail calculations).
  const strippedSchema: TemplateLayoutSchema = {
    ...schema,
    pageConfig: { ...schema.pageConfig, size: "A4", orientation: "portrait" },
    rows: schema.rows.map((r) => ({
      ...r,
      columns: r.columns.filter(
        (c) => c.block.type !== "dynamic_table" && c.block.type !== "waterfall_totals",
      ),
    })).filter((r) => r.columns.length > 0),
  };

  const tmplConfig = getTemplateConfig({}, resolvedOrg, "invoice");
  const ctx = buildVariableContext(resolvedOrg, draft, {
    subtotal_minor: taxView ? taxView.subtotalMinor : sale.amount_minor,
    tax_amount_minor: taxView ? taxView.taxMinor : 0,
    total_minor: sale.amount_minor,
    balance_due_minor: balanceDueMinor,
  });

  const printed = schemaToPdfBlocks({
    schema: strippedSchema,
    draft,
    org: resolvedOrg,
    tmpl: tmplConfig,
    ctx,
  });

  // Determine where items table & totals sit in the template's reading order.
  const blocks: PdfBlock[] = [];
  if (isComposition) {
    blocks.push({
      type: "text",
      text: "Composition taxable person, not eligible to collect tax on supplies.",
      size: 8,
      color: "muted",
    });
  }

  // Extract pre-item rows and post-item rows by locating dynamic_table / waterfall_totals indices in schema.
  const firstTableRowIdx = schema.rows.findIndex(
    (r) => r.visible !== false && r.columns.some((c) => c.block.type === "dynamic_table"),
  );
  const firstTotalsRowIdx = schema.rows.findIndex(
    (r) => r.visible !== false && r.columns.some((c) => c.block.type === "waterfall_totals"),
  );

  // Use a cleaner block injection pass: walk original visible rows with schemaToPdfBlocks per section!
  const beforeRows: TemplateLayoutSchema["rows"] = [];
  const middleRows: TemplateLayoutSchema["rows"] = [];
  const afterRows: TemplateLayoutSchema["rows"] = [];
  let tableSeen = false;
  let totalsSeen = false;
  for (const r of schema.rows) {
    if (r.visible === false) continue;
    const hasTable = r.columns.some((c) => c.block.type === "dynamic_table");
    const hasTotals = r.columns.some((c) => c.block.type === "waterfall_totals");
    const cleanedCols = r.columns.filter(
      (c) => c.block.type !== "dynamic_table" && c.block.type !== "waterfall_totals",
    );
    if (hasTable) tableSeen = true;
    if (hasTotals) totalsSeen = true;
    if (cleanedCols.length === 0) continue;
    const nextRow = { ...r, columns: cleanedCols };
    if (!tableSeen && firstTableRowIdx >= 0) beforeRows.push(nextRow);
    else if (!totalsSeen && firstTotalsRowIdx >= 0) middleRows.push(nextRow);
    else afterRows.push(nextRow);
  }

  const renderSlice = (rows: TemplateLayoutSchema["rows"]) =>
    rows.length === 0
      ? []
      : schemaToPdfBlocks({
          schema: {
            ...strippedSchema,
            rows: [
              // Keep company_header + document_title present in a leading invisible-safe way only via `printed`
              ...rows.filter((r) =>
                !r.columns.some(
                  (c) => c.block.type === "company_header" || c.block.type === "document_title",
                ),
              ),
            ],
          },
          draft,
          org: resolvedOrg,
          tmpl: tmplConfig,
          ctx,
        }).blocks;

  blocks.push(...renderSlice(beforeRows));
  if (isIndianGst && taxView) {
    blocks.push({
      type: "text",
      text: `Place of Supply: ${placeOfSupply} · Reverse Charge: No`,
      size: 8.5,
      color: "muted",
    });
  }

  // Authoritative Retail Line Items Table
  const tableLook = resolveTableStyle(schema);
  const tableBlockCfg = schema.rows
    .flatMap((r) => r.columns)
    .find((c) => c.block.type === "dynamic_table")?.block as DynamicTableBlock | undefined;

  const hasLineDetails = sale.lines.some(
    (l) => Boolean(l.hsn_code?.trim()) || Boolean(l.discount_value),
  );
  if (sale.lines.length > 0) {
    if (taxView || hasLineDetails) {
      blocks.push({
        type: "table",
        currency,
        columnAlign: ["center", "left", "center", "right", "right", "right", "right", "center", "right"],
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
          columnWidths: [22, 133, 48, 56, 54, 42, 60, 44, 64],
          rows: sale.lines.map((line, idx) => {
            const info = computeLineFields(line, inclusive);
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
          fontSize: 7.5,
          cellPadding: 3,
        }),
      });
    } else {
      blocks.push({
        type: "table",
        currency,
        columnAlign: ["center", "left", "right", "right", "right"],
        table: customTable({
          headers: ["#", "Item & Description", "Qty", "Rate", "Amount"],
          columnWidths: [24, 240, 70, 90, 99],
          rows: sale.lines.map((line, idx) => {
            const info = computeLineFields(line, inclusive);
            const itemName =
              info.sku && !line.description.includes(info.sku)
                ? `${line.description} (${info.sku})`
                : line.description;
            const qtyText = info.unit
              ? `${quantityLabel(line.quantity)} ${info.unit}`
              : quantityLabel(line.quantity);
            return [
              String(idx + 1),
              itemName,
              qtyText,
              pdfAmount(line.unit_price_minor, currency),
              pdfAmount(info.lineTotalMinor, currency),
            ];
          }),
          showSubtotal: tableBlockCfg?.showSubtotal ?? false,
          showTotal: false,
          fontSize: 8.5,
          cellPadding: 3.5,
        }),
      });
    }
  } else if (draft.notes) {
    blocks.push({ type: "text", text: draft.notes, size: 9 });
  }

  blocks.push(...renderSlice(middleRows));

  // Authoritative Retail Totals
  if (taxView) {
    blocks.push({
      type: "money",
      label: "SUBTOTAL",
      minor: taxView.subtotalMinor,
      currency,
    });
    if (isIndianGst && gstRates.length > 0) {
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
    } else if (taxView.breakdown.length > 0) {
      for (const b of taxView.breakdown) {
        blocks.push({
          type: "money",
          label: `${rawTaxName.toUpperCase()} ${formatTaxRate(b.rate)}${taxView.inclusive ? " (INCL.)" : ""}`,
          minor: b.tax_minor,
          currency,
        });
      }
    } else if (taxView.taxMinor > 0) {
      blocks.push({
        type: "money",
        label: rawTaxName.toUpperCase(),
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
    label: "SALE TOTAL",
    minor: sale.amount_minor,
    currency,
    boxed: balanceDueMinor === 0 && paidMinor === 0,
  });

  if (isPaid) {
    const modeLabel = effectivePayment?.method
      ? methodLabel(effectivePayment.method).toUpperCase()
      : sale.method
        ? methodLabel(sale.method).toUpperCase()
        : "";
    blocks.push({
      type: "money",
      label: modeLabel ? `PAID (${modeLabel})` : "PAID",
      minor: paidMinor,
      currency,
      boxed: balanceDueMinor === 0,
    });
    if (paymentRef) {
      blocks.push({
        type: "text",
        text: `Payment Ref / UTR: ${paymentRef}`,
        size: 8.5,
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

  if (isIndian || schemaShowsAmountInWords(schema)) {
    blocks.push({
      type: "text",
      text: `Amount in words: ${amountToIndianWords(sale.amount_minor, currency)}`,
      size: 8.5,
      bold: true,
    });
  }

  if (isIndianGst && gstRates.length > 0 && !isComposition) {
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
        fontSize: 8,
        cellPadding: 3.5,
      }),
    });
  }

  blocks.push(...renderSlice(afterRows));

  const showUpiQr =
    Boolean(org.upiVpa) &&
    (balanceDueMinor > 0 || (isPaid && effectivePayment?.method === "upi"));
  const qrAmount = balanceDueMinor > 0 ? balanceDueMinor : sale.amount_minor;
  const footer = buildBankAndUpiFooterBlocks(org, {
    qrAmountMinor: qrAmount,
    currency,
    referenceNo: billNo,
    showUpiQr,
    compact: false,
  });
  if (schemaHasBankBlock(schema)) {
    // Bank details already printed by template's bank_details block; only add UPI QR block if present.
    if (showUpiQr) {
      blocks.push(...footer.blocks.filter((b) => b.type !== "text" || !b.text.includes("Bank:")));
    }
  } else {
    blocks.push(...footer.blocks);
  }

  const rawTemplateTitle = printed.title.trim();
  const useAdaptiveTitle =
    !rawTemplateTitle || DEFAULT_GENERIC_SALE_TITLES.has(rawTemplateTitle.toUpperCase());
  const adaptiveTitle = isIndian
    ? resolveSaleDocumentTitle({
        hasGstin,
        isComposition,
        totalTaxMinor: taxView?.taxMinor ?? 0,
        isPaid: isPaid && balanceDueMinor === 0,
      })
    : taxView
      ? taxView.taxMinor > 0
        ? "TAX RECEIPT"
        : "SALES RECEIPT"
      : isPaid && balanceDueMinor === 0
        ? "SALES RECEIPT"
        : "SALE INVOICE";

  const templateBranding = buildOrgBranding(org, "RECEIPT", hasGstin, footer.qrImage);
  if (printed.brandColor) templateBranding.color = printed.brandColor;
  if (printed.headerStyle) templateBranding.header = printed.headerStyle;
  if (printed.brandDetails.length > 0) {
    const regDigits = org.tax?.registrationNumber?.trim();
    const regLine = regDigits
      ? `${(org.tax?.label || "Tax").trim()} No.: ${regDigits}`
      : "";
    const details = printed.brandDetails.filter(
      (line) => !regDigits || !line.includes(regDigits),
    );
    if (regLine) details.push(regLine);
    templateBranding.details = details;
  }

  return {
    orgId: org.id,
    title: useAdaptiveTitle ? adaptiveTitle : rawTemplateTitle,
    reference: billNo,
    branding: templateBranding,
    blocks,
    tableStyle: tableLook,
    baseFontSize: printed.baseFontSize,
    ...(printed.footerText ? { footerNote: printed.footerText } : {}),
    page: {
      ...receiptPages.a4,
      ...(printed.watermark ? { watermark: printed.watermark } : {}),
      ...(printed.preprinted ? { preprinted: true } : {}),
      ...(printed.headerOverBackground ? { headerOverBackground: true } : {}),
    },
  };
}

/**
 * Renders an A4 Payment Receipt using the organization's active `"receipt"` template for branding, header, party
 * card, notes, signatures, and footer while always keeping the settled-bills `TOWARDS` allocation table,
 * `PREVIOUS | PAID | CLOSING` balance snapshot, `PAYMENT RECEIPT` title, cheque disclaimer, and ₹1 revenue stamp.
 */
export function renderPaymentReceiptFromTemplate(input: {
  schema: TemplateLayoutSchema;
  org: PdfOrg;
  customer: PdfCustomer;
  payment: AccountEntry;
  entries: readonly AccountEntry[];
  currency: string;
}): PdfDocumentSpec {
  const { schema, org, customer, payment, entries, currency } = input;
  const receiptNo = payment.reference_no || `#${payment.id}`;
  const modeText = payment.method ? methodLabel(payment.method) : "Cash";
  const paymentRef =
    payment.payment_reference?.trim() || extractNoteTag(payment.note, "Ref") || "";
  const outlet = payment.outlet?.trim() || extractNoteTag(payment.note, "Outlet") || "";
  const salesperson =
    payment.salesperson?.trim() || extractNoteTag(payment.note, "Salesperson") || "";
  const buyerGstin = customer.gstin || customer.tax_id || "";
  const isCheque = isChequePayment(payment);
  const stampNeeded =
    payment.method?.trim().toLowerCase() === "cash" &&
    payment.amount_minor > REVENUE_STAMP_CASH_THRESHOLD_MINOR;

  const resolvedOrg = {
    ...org,
    id: org.id,
    name: org.name,
    currency,
    tax_id: org.tax?.registrationNumber ?? "",
    meta_json: org.meta_json ?? {},
  } as unknown as Organization;

  const draft: DocumentDraft = documentDraft({
    orgId: org.id,
    kind: "invoice",
    reference: receiptNo,
    issueDate: payment.entry_date,
    status: "paid",
    clientName: customer.name,
    clientAddress: customer.address || (customer.phone ? `Phone: ${customer.phone}` : ""),
    clientEmail: customer.email || "",
    clientTaxId: buyerGstin,
    currencyCode: currency,
    notes: cleanCustomerNotes(payment.note),
    bankDetails: org.bankDetails || "",
    items: [],
    metaJson: {
      payment_method: modeText,
      payment_ref: paymentRef,
      outlet,
      salesperson,
      settlement_status: "Payment received",
      paid_minor: payment.amount_minor,
    },
  });

  const strippedRows = schema.rows
    .filter((r) => r.visible !== false)
    .map((r) => ({
      ...r,
      columns: r.columns.filter(
        (c) =>
          c.block.type !== "dynamic_table" &&
          c.block.type !== "waterfall_totals" &&
          c.block.type !== "company_header" &&
          c.block.type !== "document_title",
      ),
    }))
    .filter((r) => r.columns.length > 0);

  const tmplConfig = getTemplateConfig({}, resolvedOrg, "invoice");
  const closing = payment.running_balance_minor;
  const ctx = buildVariableContext(resolvedOrg, draft, {
    subtotal_minor: payment.amount_minor,
    tax_amount_minor: 0,
    total_minor: payment.amount_minor,
    balance_due_minor: Math.max(0, closing ?? 0),
  });

  const headerPrinted = schemaToPdfBlocks({
    schema: {
      ...schema,
      pageConfig: { ...schema.pageConfig, size: "A4", orientation: "portrait" },
      rows: schema.rows.filter(
        (r) =>
          r.visible !== false &&
          r.columns.some(
            (c) => c.block.type === "company_header" || c.block.type === "document_title",
          ),
      ),
    },
    draft,
    org: resolvedOrg,
    tmpl: tmplConfig,
    ctx,
  });

  const firstTableIdx = schema.rows.findIndex(
    (r) => r.visible !== false && r.columns.some((c) => c.block.type === "dynamic_table"),
  );
  const preRows: TemplateLayoutSchema["rows"] = [];
  const postRows: TemplateLayoutSchema["rows"] = [];
  let passedTable = false;
  for (const r of schema.rows) {
    if (r.visible === false) continue;
    if (r.columns.some((c) => c.block.type === "dynamic_table")) passedTable = true;
    const cleanedCols = r.columns.filter(
      (c) =>
        c.block.type !== "dynamic_table" &&
        c.block.type !== "waterfall_totals" &&
        c.block.type !== "company_header" &&
        c.block.type !== "document_title",
    );
    if (cleanedCols.length === 0) continue;
    const nextRow = { ...r, columns: cleanedCols };
    if (!passedTable && firstTableIdx >= 0) preRows.push(nextRow);
    else postRows.push(nextRow);
  }

  const renderRows = (rows: TemplateLayoutSchema["rows"]) =>
    rows.length === 0
      ? []
      : schemaToPdfBlocks({
          schema: {
            ...schema,
            pageConfig: { ...schema.pageConfig, size: "A4", orientation: "portrait" },
            rows,
          },
          draft,
          org: resolvedOrg,
          tmpl: tmplConfig,
          ctx,
        }).blocks;

  const blocks: PdfBlock[] = [...renderRows(preRows)];

  blocks.push(
    {
      type: "money",
      label: "AMOUNT RECEIVED",
      minor: payment.amount_minor,
      currency,
      boxed: true,
    },
    ...(isIndianCurrency(currency) || schemaShowsAmountInWords(schema)
      ? [
          {
            type: "text" as const,
            text: `Amount in words: ${amountToIndianWords(payment.amount_minor, currency)}`,
            size: 8.5,
            bold: true,
          },
        ]
      : []),
  );

  // Payment Receipt settled bills ("Towards") allocation table
  if (payment.settles.length > 0) {
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["left", "center", "right"],
      table: customTable({
        label: "TOWARDS",
        headers: ["BILL", "DATE", "AMOUNT"],
        rows: payment.settles.map((s) => [
          s.reference_no || `#${s.entry_id}`,
          s.entry_date,
          pdfAmount(s.amount_minor, currency),
        ]),
        showSubtotal: false,
        showTotal: false,
        fontSize: 8,
        cellPadding: 3.5,
      }),
    });
    const text = settlesText(payment, entries);
    if (text) blocks.push({ type: "text", text, size: 8.5 });
  } else {
    blocks.push({
      type: "text",
      text: "Towards: On account / advance for future bills.",
      size: 8.5,
    });
  }

  if (closing !== null) {
    const previous = closing + payment.amount_minor;
    const formatBal = (minor: number) =>
      minor < 0 ? `${pdfAmount(-minor, currency)} Cr` : pdfAmount(minor, currency);
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["right", "right", "right"],
      table: customTable({
        label: "ACCOUNT BALANCE SUMMARY",
        headers: ["PREVIOUS", "PAID", "CLOSING"],
        rows: [[formatBal(previous), pdfAmount(payment.amount_minor, currency), formatBal(closing)]],
        showSubtotal: false,
        showTotal: false,
        fontSize: 8,
        cellPadding: 3.5,
      }),
    });
  }

  if (isCheque) {
    blocks.push({
      type: "text",
      text: "Disclaimer: Subject to realisation of cheque.",
      size: 8.5,
      bold: true,
    });
  }

  if (stampNeeded) {
    blocks.push({
      type: "table",
      currency,
      columnAlign: ["center"],
      table: customTable({
        headers: ["REVENUE STAMP"],
        columnWidths: [180],
        rows: [["[ Affix ₹1 Revenue Stamp ]"]],
        showSubtotal: false,
        showTotal: false,
        fontSize: 8,
        cellPadding: 8,
      }),
    });
  }

  if (postRows.length > 0) {
    blocks.push(...renderRows(postRows));
  } else if (strippedRows.length === 0 && payment.note) {
    blocks.push({ type: "text", text: payment.note, size: 8.5 });
  }

  const footer = buildBankAndUpiFooterBlocks(org, {
    qrAmountMinor: Math.max(0, closing ?? 0),
    currency,
    referenceNo: receiptNo,
    showUpiQr: Boolean(closing && closing > 0),
    compact: false,
  });
  if (schemaHasBankBlock(schema)) {
    if (closing && closing > 0) {
      blocks.push(...footer.blocks.filter((b) => b.type !== "text" || !b.text.includes("Bank:")));
    }
  } else {
    blocks.push(...footer.blocks);
  }

  const hasTaxReg = Boolean(taxRegistrationLine(effectivePdfTax(org)));
  const templateBranding = buildOrgBranding(org, "RECEIPT", hasTaxReg, footer.qrImage);
  if (headerPrinted.brandColor) templateBranding.color = headerPrinted.brandColor;
  if (headerPrinted.headerStyle) templateBranding.header = headerPrinted.headerStyle;
  if (headerPrinted.brandDetails.length > 0) {
    const regDigits = org.tax?.registrationNumber?.trim();
    const regLine = regDigits
      ? `${(org.tax?.label || "Tax").trim()} No.: ${regDigits}`
      : "";
    const details = headerPrinted.brandDetails.filter(
      (line) => !regDigits || !line.includes(regDigits),
    );
    if (regLine) details.push(regLine);
    templateBranding.details = details;
  }

  return {
    orgId: org.id,
    title: "PAYMENT RECEIPT",
    reference: receiptNo,
    branding: templateBranding,
    blocks,
    tableStyle: resolveTableStyle(schema),
    baseFontSize: headerPrinted.baseFontSize,
    ...(headerPrinted.footerText ? { footerNote: headerPrinted.footerText } : {}),
    page: {
      ...receiptPages.a4,
      ...(headerPrinted.watermark ? { watermark: headerPrinted.watermark } : {}),
      ...(headerPrinted.preprinted ? { preprinted: true } : {}),
      ...(headerPrinted.headerOverBackground ? { headerOverBackground: true } : {}),
    },
  };
}
