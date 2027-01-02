import { z } from "zod";
import { dateOnlySchema } from "./dates";
import { customTableSchema, subtotalMinor } from "./custom-table";
import {
  computeBreakdown,
  exponentForCurrency,
  lineTotalMinor,
  percentOf,
  safeMinor,
  sumMinor,
  toMinor,
  type MoneyBreakdown,
} from "./money";
export type { MoneyBreakdown };
export { dateOnly } from "./dates";
const id = z.number().int().positive().safe().nullable().default(null);
const text = z.string().default(""),
  number = z.number().finite().default(0);
export const TAX_CATEGORIES = [
  "standard",
  "zero_rated",
  "exempt",
  "reverse_charge",
] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

export const lineItemSchema = z.object({
  description: text,
  quantity: z.number().finite().default(1),
  unitPrice: number,
  type: z.enum(["standard", "flatFee", "descriptionOnly"]).catch("standard"),
  /** Price-book item this line was picked from; absent for free-text lines so stored `items_json` stays unchanged. */
  itemId: z.number().int().positive().safe().optional(),
  taxCategory: z.enum(TAX_CATEGORIES).optional(),
  taxRate: z.number().finite().min(0).max(100).optional(),
  discountPercent: z.number().finite().min(0).max(100).refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-7).optional(),
});
export type LineItem = z.infer<typeof lineItemSchema>;
/** Short explanations for line prices, shared by document output and customer views. */
export function linePricingNotes(item: { type?: string; taxCategory?: string; taxRate?: number; discountPercent?: number }): string[] {
  if (item.type === "descriptionOnly") return [];
  const notes: string[] = [];
  if (item.discountPercent && Number.isFinite(item.discountPercent) && item.discountPercent > 0 && item.discountPercent <= 100)
    notes.push(`Discount: ${item.discountPercent}%`);
  const labels: Record<string, string> = { zero_rated: "Zero-rated", exempt: "Exempt", reverse_charge: "Reverse charge" };
  if (item.taxCategory && labels[item.taxCategory]) notes.push(`Tax: ${labels[item.taxCategory]}`);
  else if ((!item.taxCategory || item.taxCategory === "standard") && item.taxRate !== undefined && Number.isFinite(item.taxRate) && item.taxRate >= 0 && item.taxRate <= 100)
    notes.push(`Tax: ${item.taxRate}%`);
  return notes;
}

/** The item discount is applied to the rounded line amount before document-wide discounts and tax. */
export function discountedLineMinor(item: Pick<LineItem, "type" | "quantity" | "unitPrice" | "discountPercent">, exponent: number): number {
  const gross = lineTotalMinor(item.type, item.quantity, item.unitPrice, exponent);
  return safeMinor(gross - percentOf(gross, item.discountPercent ?? 0));
}
export function hasDocumentLineTaxOverrides(
  document: {
    items: ReadonlyArray<{
      taxCategory?: TaxCategory;
      taxRate?: number | string;
    }>;
    isCustomTable?: boolean;
  },
): boolean {
  return !document.isCustomTable && document.items.some(
    (item) =>
      (item.taxCategory !== undefined && item.taxCategory !== "standard") ||
      (item.taxRate !== undefined && String(item.taxRate).trim() !== ""),
  );
}
export const documentDraftSchema = z
  .object({
    id,
    orgId: z.number().int().positive().safe(),
    clientId: id,
    projectId: id,
    contractId: id.optional().default(null),
    kind: z.enum(["invoice", "quote"]),
    creditedDocumentId: id.optional(),
    pricesIncludeTax: z.boolean().default(false),
    reference: text,
    clientName: text,
    clientEmail: text,
    clientAddress: text,
    /** The client's tax number as it stood when the document was written; kept in `metaJson.client_tax_id`. */
    clientTaxId: text,
    status: z
      .enum([
        "draft",
        "open",
        "pending_approval",
        "overdue",
        "partially_paid",
        "approved",
        "paid",
        "paid_retention",
        "void",
        "rejected",
      ])
      .catch("draft"),
    issueDate: dateOnlySchema,
    dueDate: dateOnlySchema.nullable().default(null),
    notes: text,
    taxPercent: number,
    items: z.array(lineItemSchema).default([]),
    project: text,
    paymentTerms: text,
    bankDetails: text,
    pdfLayout: z.string().default("letterhead"),
    subject: text,
    salutation: text,
    metaJson: z.record(z.string(), z.unknown()).default({}),
    isCustomTable: z.boolean().default(false),
    customTable: customTableSchema.nullable().default(null),
    additionalTables: z.array(customTableSchema).nullable().default(null),
    retentionPercent: number,
    retentionAmount: number,
    retentionReleaseDate: dateOnlySchema.nullable().default(null),
    retentionStatus: z.string().default("held"),
    discountValue: number,
    discountIsPercent: z.boolean().default(true),
    shippingCharges: number,
    adjustment: number,
    roundOff: number,
    showSubtotal: z.boolean().optional(),
    hideTableHeaders: z.boolean().optional(),
    currencyCode: text,
    storageKey: z.string().nullable().default(null),
  })
  .transform((d) => ({
    ...d,
    showSubtotal: d.showSubtotal ?? d.kind !== "quote",
    clientTaxId:
      d.clientTaxId ||
      (typeof d.metaJson?.client_tax_id === "string"
        ? d.metaJson.client_tax_id
        : ""),
    hideTableHeaders:
      d.hideTableHeaders ?? Boolean(d.metaJson?.hide_table_headers),
  }));
export type DocumentDraft = z.infer<typeof documentDraftSchema>;
/** Saved server money remains authoritative; previews never replace these fields. */
export type SavedDocumentMoney = Readonly<{
  currencyCode: string;
  totalMinor: number;
  balanceDueMinor: number;
}>;
export function documentDraft(value: unknown): DocumentDraft {
  return documentDraftSchema.parse(value);
}
export function documentCurrency(d: DocumentDraft): string {
  return (
    d.currencyCode ||
    (typeof d.metaJson.currency === "string" ? d.metaJson.currency : "")
  );
}
export function documentBreakdown(d: DocumentDraft): MoneyBreakdown {
  const exponent = exponentForCurrency(documentCurrency(d));
  const lines =
    d.isCustomTable && d.customTable
      ? [
          {
            amount: sumMinor(
              [d.customTable, ...(d.additionalTables ?? [])].map((t) =>
                subtotalMinor(t, exponent),
              ),
            ),
            category: "standard" as const,
            rate: undefined,
          },
        ]
      : d.items.map((item) => ({
          amount: discountedLineMinor(item, exponent),
          category: item.taxCategory ?? "standard",
          rate: item.taxRate,
        }));
  const subtotal = sumMinor(lines.map((line) => line.amount));
  if (subtotal === 0 && !d.discountIsPercent && toMinor(d.discountValue, exponent) !== 0) {
    throw new RangeError("A fixed discount requires a nonzero document subtotal. Use an adjustment if needed.");
  }
  const hasLineOverrides = hasDocumentLineTaxOverrides(d);
  const preVatRetention = d.kind === "invoice" && Boolean(d.contractId);
  if (!d.pricesIncludeTax && !hasLineOverrides)
    return applyPostTaxAdjustments(computeBreakdown(subtotal, exponent, { ...d, preVatRetention }), d, exponent, preVatRetention);

  const discount = d.discountIsPercent
    ? percentOf(subtotal, d.discountValue)
    : toMinor(d.discountValue, exponent);
  const sourceLines =
    lines.length > 0
      ? lines
      : [{ amount: subtotal, category: "standard" as const, rate: undefined }];
  const rawTotal = sumMinor(sourceLines.map((line) => line.amount));
  if (rawTotal === 0 && discount !== 0) {
    throw new RangeError("A fixed discount requires a nonzero document subtotal. Use an adjustment if needed.");
  }
  const allocatedDiscounts = sourceLines.map(() => 0);
  if (discount !== 0 && rawTotal !== 0) {
    let allocated = 0;
    let largestLine = 0;
    sourceLines.forEach((line, index) => {
      const amount = BigInt(line.amount);
      const share = safeMinor(
        Number((amount * BigInt(discount)) / BigInt(rawTotal)),
      );
      allocatedDiscounts[index] = share;
      allocated = safeMinor(allocated + share);
      if (absBigInt(amount) > absBigInt(BigInt(sourceLines[largestLine]!.amount)))
        largestLine = index;
    });
    allocatedDiscounts[largestLine] = safeMinor(
      allocatedDiscounts[largestLine]! + discount - allocated,
    );
  }

  const exTaxAmounts: number[] = [];
  const taxableAmounts: number[] = [];
  const taxAmounts: number[] = [];
  sourceLines.forEach((line, index) => {
    const discounted = safeMinor(line.amount - allocatedDiscounts[index]!);
    const category = line.category;
    const rate =
      category === "zero_rated" || category === "exempt" || category === "reverse_charge"
        ? 0
        : Math.max(0, line.rate ?? d.taxPercent);
    if (d.pricesIncludeTax && rate > 0) {
      const divisor = 100 + rate;
      const taxable = roundHalfAway(discounted * 100 / divisor);
      exTaxAmounts.push(roundHalfAway(line.amount * 100 / divisor));
      taxableAmounts.push(taxable);
      taxAmounts.push(safeMinor(discounted - taxable));
    } else {
      exTaxAmounts.push(line.amount);
      taxableAmounts.push(discounted);
      taxAmounts.push(percentOf(discounted, rate));
    }
  });

  const exTaxSubtotal = sumMinor(exTaxAmounts);
  const net = sumMinor(taxableAmounts);
  const tax = sumMinor(taxAmounts);
  const actualDiscount = d.pricesIncludeTax
    ? safeMinor(exTaxSubtotal - net)
    : discount;
  const shipping = toMinor(d.shippingCharges, exponent);
  const adjustment = toMinor(d.adjustment, exponent);
  const roundOff = toMinor(d.roundOff, exponent);
  const total = sumMinor([net, tax, shipping, adjustment, roundOff]);
  const retention = percentOf(
    preVatRetention ? net : total,
    d.retentionPercent,
  );
  return applyPostTaxAdjustments({
    subtotal: exTaxSubtotal,
    discount: actualDiscount,
    net,
    tax,
    shipping,
    adjustment,
    roundOff,
    total,
    retention,
    balance: sumMinor([total, -retention]),
  }, d, exponent, preVatRetention);
}

/** Independently calculated signed additions/deductions after tax, before retention. */
function applyPostTaxAdjustments(
  breakdown: MoneyBreakdown,
  draft: DocumentDraft,
  exponent: number,
  preVatRetention: boolean,
): MoneyBreakdown {
  const source = draft.metaJson.post_tax_adjustments;
  if (source == null) return breakdown;
  if (!Array.isArray(source) || source.length > 20) throw new RangeError("Review post-tax adjustments");
  const base = sumMinor([breakdown.net, breakdown.tax]);
  const limit = 10_000_000_000_000;
  if ([breakdown.subtotal, breakdown.discount, breakdown.net, breakdown.tax, breakdown.shipping, breakdown.adjustment, breakdown.roundOff, breakdown.total, breakdown.retention, breakdown.balance].some((value) => Math.abs(value) > limit))
    throw new RangeError("Document amounts exceed the supported limit");
  if (Math.abs(base) > limit) throw new RangeError("Post-tax base exceeds the supported limit");
  let adjustmentTotal = 0;
  const rows = source.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new RangeError("Review post-tax adjustments");
    const item = entry as Record<string, unknown>;
    if (typeof item.label !== "string" || !item.label.trim() || Array.from(item.label.trim()).length > 100 ||
      (item.type !== "fixed" && item.type !== "percent") || typeof item.value !== "number" || !Number.isFinite(item.value))
      throw new RangeError("Review post-tax adjustments");
    if (item.type === "percent" && (Math.abs(item.value) > 100 || Math.abs(item.value * 1000 - Math.round(item.value * 1000)) >= 1e-7))
      throw new RangeError("Review post-tax adjustment percentage");
    const scale = 10 ** exponent;
    if (item.type === "fixed" && Math.abs(item.value * scale - Math.round(item.value * scale)) >= 1e-7)
      throw new RangeError("Review post-tax adjustment precision");
    const amountMinor = item.type === "percent" ? percentOf(base, item.value) : toMinor(item.value, exponent);
    adjustmentTotal = sumMinor([adjustmentTotal, amountMinor]);
    if (Math.abs(amountMinor) > limit || Math.abs(adjustmentTotal) > limit)
      throw new RangeError("Post-tax adjustments exceed the supported limit");
    return { label: item.label.trim(), amountMinor };
  });
  const total = sumMinor([breakdown.total, adjustmentTotal]);
  if (Math.abs(total) > limit) throw new RangeError("Document total exceeds the supported limit");
  const retention = preVatRetention ? breakdown.retention : percentOf(total, draft.retentionPercent);
  const balance = sumMinor([total, -retention]);
  if (Math.abs(retention) > limit || Math.abs(balance) > limit) throw new RangeError("Document balance exceeds the supported limit");
  return { ...breakdown, total, retention, balance, postTaxAdjustments: rows };
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function roundHalfAway(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError("Money input must be finite");
  return safeMinor((value < 0 ? -1 : 1) * Math.floor(Math.abs(value) + 0.5));
}
export function itemsJson(d: DocumentDraft): string {
  if (d.isCustomTable && d.customTable)
    return JSON.stringify({
      isCustomTable: true,
      ...d.customTable,
      additionalTables: d.additionalTables,
    });
  return JSON.stringify(d.items);
}
/** This versioned React draft boundary uses date-only values, never implicitly reads Flutter draft keys. */
const fields = {
  id: "id",
  orgId: "org_id",
  clientId: "client_id",
  projectId: "project_id",
  contractId: "contract_id",
  kind: "kind",
  reference: "reference",
  clientName: "client_name",
  clientEmail: "client_email",
  clientAddress: "client_address",
  status: "status",
  issueDate: "issue_date",
  dueDate: "due_date",
  notes: "notes",
  taxPercent: "tax_percent",
  project: "project",
  paymentTerms: "payment_terms",
  bankDetails: "bank_details",
  pdfLayout: "pdf_layout",
  subject: "subject",
  salutation: "salutation",
  metaJson: "meta_json",
  isCustomTable: "is_custom_table",
  customTable: "custom_table",
  additionalTables: "additional_tables",
  retentionPercent: "retention_percent",
  retentionAmount: "retention_amount",
  retentionReleaseDate: "retention_release_date",
  retentionStatus: "retention_status",
  discountValue: "discount_value",
  discountIsPercent: "discount_is_percent",
  shippingCharges: "shipping_charges",
  adjustment: "adjustment",
  roundOff: "round_off",
  showSubtotal: "show_subtotal",
  currencyCode: "currency_code",
  storageKey: "storage_key",
} as const;
export function draftToJson(d: DocumentDraft): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      Object.entries(fields).map(([key, wire]) => [
        wire,
        d[key as keyof typeof fields],
      ]),
    ),
    items: d.items.map((i) => ({
      description: i.description,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      type: i.type,
      ...(i.itemId ? { item_id: i.itemId } : {}),
    })),
  };
}
export function draftFromJson(value: unknown): DocumentDraft {
  const raw = z.record(z.string(), z.unknown()).parse(value);
  const items = z
    .array(z.record(z.string(), z.unknown()))
    .parse(raw.items ?? [])
    .map((i) => ({
      description: i.description,
      quantity: i.quantity,
      unitPrice: i.unit_price,
      type: i.type,
      ...(i.item_id ? { itemId: i.item_id } : {}),
    }));
  return documentDraft({
    ...Object.fromEntries(
      Object.entries(fields).map(([key, wire]) => [key, raw[wire]]),
    ),
    items,
  });
}
