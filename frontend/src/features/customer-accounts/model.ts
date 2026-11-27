import type {
  AccountEntry,
  AccountLine,
  LinePayload,
  PaymentMethod,
} from "../../api/accounts";
import {
  allocateBillDiscount,
  calculateLineDiscount,
} from "../../domain/discount-math";
import { formatQuantity, fromMilli, toMilli } from "../../domain/quantity";
import {
  effectiveRateMilli,
  previewTax,
  rateOfMilli,
  type TaxBreakdownRow,
} from "../../domain/sales-tax";

/** Pure account logic shared by the screens, dialogs and PDF builders. No React, no I/O. */

export const methodLabels: Readonly<Record<PaymentMethod, string>> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank: "Bank transfer",
};
export const methodOptions = (
  Object.entries(methodLabels) as [PaymentMethod, string][]
).map(([value, label]) => ({ value, label }));
export function methodLabel(method: string | null): string {
  if (!method) return "";
  return Object.hasOwn(methodLabels, method)
    ? methodLabels[method as PaymentMethod]
    : method;
}

/** `YYYY-MM-DD` plus whole days, in UTC so a calendar date never shifts. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Customer credit days (the `clients.credit_days` column, else the legacy `clients.meta_json.credit_days`), else the organization default. */
export function creditDaysFor(
  clientMeta: Record<string, unknown> | undefined,
  orgDefault: unknown,
  stored?: number | null,
): number {
  for (const value of [stored, clientMeta?.credit_days, orgDefault]) {
    const days = typeof value === "string" ? Number(value) : value;
    if (
      typeof days === "number" &&
      Number.isInteger(days) &&
      days >= 0 &&
      days <= 3650
    )
      return days;
  }
  return 0;
}

export function isWalkIn(meta: Record<string, unknown> | undefined): boolean {
  return meta?.walk_in === true;
}

/** A blank quantity means one: the counter flow types an item and a price and moves on. */
export const DEFAULT_QUANTITY_MILLI = 1000;

/**
 * A sale line amount from a quantity in thousandths and a unit price in minor units, rounded half up. A blank quantity
 * is 1 and a blank price is 0. `null` when the amount is not a safe integer (a typo such as 9e13 x 1000): the caller
 * says "Check the amounts" instead of the render throwing.
 */
export function lineAmountMinor(
  quantityMilli: number | null,
  unitPriceMinor: number | null,
): number | null {
  if (unitPriceMinor === null) return 0;
  const quantity = quantityMilli ?? DEFAULT_QUANTITY_MILLI;
  if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(unitPriceMinor))
    return null;
  const product = BigInt(quantity) * BigInt(unitPriceMinor);
  const negative = product < 0n;
  const absolute = negative ? -product : product;
  const rounded = (absolute + 500n) / 1000n;
  const amount = negative ? -rounded : rounded;
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) &&
    amount >= -BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(amount)
    : null;
}

export type DraftLine = {
  description: string;
  quantity_milli: number | null;
  unit_price_minor: number | null;
  item_id: number | null;
  /** Name last filled by the item picker; the item link is dropped when the description is edited away from it. */
  picked_name: string;
  /** SKU or barcode shown in the POS Code cell and sent as structured `sku`. */
  sku?: string;
  /** Unit of the picked item ("kg", "pcs") or ad-hoc unit; shown next to the quantity and sent as structured `unit`. */
  unit?: string;
  /** Stock on hand of the picked item when it is tracked and inventory is on. Not sent to the server. */
  on_hand_milli?: number | null;
  /** Tax rate typed on the line, in thousandths of a percent (0 is zero-rated); null or absent = the default below. */
  tax_rate_milli?: number | null;
  /** The picked item's own tax rate in thousandths of a percent: the line's rate while the field is blank. Not sent. */
  item_tax_rate_milli?: number | null;
  /** Line-level discount (% or flat minor). */
  discount_value?: number | null;
  discount_is_percent?: boolean;
  hsn_code?: string;
};
export const emptyLine = (): DraftLine => ({
  description: "",
  quantity_milli: null,
  unit_price_minor: null,
  item_id: null,
  picked_name: "",
  sku: "",
  unit: "",
  discount_value: null,
  discount_is_percent: true,
  hsn_code: "",
});
/** A line with something typed in it: the counter flow adds the next row only after a complete one. */
export function lineIsComplete(line: DraftLine): boolean {
  return line.description.trim() !== "" && line.unit_price_minor !== null;
}
/** The sum of the line amounts, or `null` when a line or the sum is too large to be a safe integer. */
export function linesTotal(lines: readonly DraftLine[]): number | null {
  let total = 0n;
  for (const line of lines) {
    const amount = lineAmountMinor(line.quantity_milli, line.unit_price_minor);
    if (amount === null) return null;
    total += BigInt(amount);
  }
  return total <= BigInt(Number.MAX_SAFE_INTEGER) &&
    total >= -BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(total)
    : null;
}
/**
 * Capability gate for structured monetary discount fields (`discount_value`, `discount_is_percent`,
 * `bill_discount_value`, `bill_discount_is_percent`). Keep `false` until the Rust API accepts, computes,
 * stores, and returns them; while `false`, monetary discount fields are omitted and effective discounted
 * unit prices / totals are sent instead to prevent future double-discounting.
 */
export const BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS = false;

/**
 * Pure line-payload serializer parameterized by `supportsStructuredDiscounts`.
 * `tax`: the organization charges sales tax, so each line carries the rate it was previewed at (typed, else the item's,
 * else the organization default), and what the person saw is what is charged. Without it no rate is sent.
 */
export function serializeLinePayloads(
  lines: readonly DraftLine[],
  tax: TaxContext | null = null,
  billDiscountMinor = 0,
  supportsStructuredDiscounts = BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS,
): LinePayload[] {
  const grossList = lines.map(
    (l) => lineAmountMinor(l.quantity_milli, l.unit_price_minor) ?? 0,
  );
  const lineDiscs = lines.map((l, i) =>
    l.discount_value
      ? calculateLineDiscount(
          grossList[i]!,
          l.discount_value,
          l.discount_is_percent ?? true,
        )
      : 0,
  );
  const nets = grossList.map((g, i) => Math.max(0, g - lineDiscs[i]!));
  const allocatedBill = allocateBillDiscount(nets, billDiscountMinor);

  return lines.map((line, index) => {
    const qty = fromMilli(line.quantity_milli ?? DEFAULT_QUANTITY_MILLI);
    const gross = grossList[index]!;
    const netAfterAllDiscounts = Math.max(
      0,
      nets[index]! - (allocatedBill[index] ?? 0),
    );
    const rawUnitPrice = line.unit_price_minor ?? 0;
    const effectiveUnitPrice =
      gross > 0 && netAfterAllDiscounts < gross && qty > 0
        ? Math.round(netAfterAllDiscounts / qty)
        : rawUnitPrice;

    const hsn = line.hsn_code?.trim() ?? "";
    const sku = line.sku?.trim() ?? "";
    const unit = line.unit?.trim() ?? "";

    let description = line.description.trim();
    if (hsn && !description.includes(`[HSN ${hsn}]`)) {
      description = `${description} [HSN ${hsn}]`;
    }

    const payload: LinePayload = {
      description,
      quantity: qty,
      unit_price_minor: supportsStructuredDiscounts
        ? rawUnitPrice
        : effectiveUnitPrice,
    };
    if (line.item_id !== null) payload.item_id = line.item_id;
    if (sku) payload.sku = sku;
    if (unit) payload.unit = unit;
    if (hsn) payload.hsn_code = hsn;
    if (tax) payload.tax_rate = rateOfMilli(lineRateMilli(line, tax));
    if (
      supportsStructuredDiscounts &&
      line.discount_value !== null &&
      line.discount_value !== undefined &&
      line.discount_value > 0
    ) {
      payload.discount_value = line.discount_value;
      payload.discount_is_percent = line.discount_is_percent ?? true;
    }
    return payload;
  });
}

export function linePayloads(
  lines: readonly DraftLine[],
  tax: TaxContext | null = null,
  billDiscountMinor = 0,
): LinePayload[] {
  return serializeLinePayloads(
    lines,
    tax,
    billDiscountMinor,
    BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS,
  );
}

/**
 * Sales tax as a dialog sees it while the organization charges it (null when it does not: nothing here changes then).
 * `defaultRateMilli` is the organization's default rate in thousandths of a percent, null when it has none.
 */
export type TaxContext = {
  label: string;
  /** Entered prices already contain the tax. */
  inclusive: boolean;
  defaultRateMilli: number | null;
};

/** What an entry (or a sale row) says about the tax it carries; absent for an entry recorded while tax was off. */
export type EntryTaxView = {
  taxMinor: number;
  subtotalMinor: number;
  /** The mode the entry was recorded in. */
  inclusive: boolean;
  breakdown: readonly TaxBreakdownRow[];
};

type TaxFields = Pick<
  AccountEntry,
  | "amount_minor"
  | "tax_minor"
  | "subtotal_minor"
  | "prices_include_tax"
  | "tax_breakdown"
>;

/** `null` unless the entry was recorded with tax (it has a breakdown, or tax in it). */
export function entryTaxView(entry: TaxFields): EntryTaxView | null {
  const breakdown = entry.tax_breakdown ?? [];
  const taxMinor = entry.tax_minor ?? 0;
  if (breakdown.length === 0 && taxMinor <= 0) return null;
  return {
    taxMinor,
    subtotalMinor: entry.subtotal_minor ?? entry.amount_minor - taxMinor,
    inclusive: entry.prices_include_tax === true,
    breakdown,
  };
}

/** What an entry comes to as the server will see it. Without tax `subtotal_minor` and `total_minor` are the plain sum. */
export type EntryTotals = {
  gross_minor: number;
  discount_minor: number;
  bill_discount_minor?: number;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  breakdown: TaxBreakdownRow[];
  /** The rate of each line, in order (lines only; a plain total has the one entry). */
  rates_milli: number[];
};

/** The rate a line is taxed at: its own, else its item's, else the organization default, else none. */
export function lineRateMilli(line: DraftLine, tax: TaxContext): number {
  return effectiveRateMilli(
    line.tax_rate_milli,
    line.item_tax_rate_milli,
    tax.defaultRateMilli,
  );
}

/**
 * Subtotal, tax and total of a sale or return form, with the server's rules (docs/retail-api-contract.md, "Sales tax").
 * `null` when an amount is too large to add up. Without `tax` this is the plain sum, as before.
 */
export function entryTotals(
  value: {
    mode: "lines" | "total";
    lines: readonly DraftLine[];
    amount_minor: number | null;
    tax_rate_milli?: number | null;
    bill_discount_value?: number | null;
    bill_discount_is_percent?: boolean;
  },
  tax?: TaxContext | null,
): EntryTotals | null {
  const grossAmounts: number[] = [];
  const lineDiscounts: number[] = [];
  if (value.mode === "lines") {
    for (const line of value.lines) {
      const amount = lineAmountMinor(
        line.quantity_milli,
        line.unit_price_minor,
      );
      if (amount === null) return null;
      grossAmounts.push(amount);
      const disc = line.discount_value
        ? calculateLineDiscount(
            amount,
            line.discount_value,
            line.discount_is_percent ?? true,
          )
        : 0;
      lineDiscounts.push(disc);
    }
  } else {
    const amount = value.amount_minor ?? 0;
    grossAmounts.push(amount);
    lineDiscounts.push(0);
  }

  const nets = grossAmounts.map(
    (g, i) => Math.max(0, g - (lineDiscounts[i] ?? 0)),
  );
  const totalNet = nets.reduce((sum, n) => sum + n, 0);
  const billDisc = value.bill_discount_value
    ? calculateLineDiscount(
        totalNet,
        value.bill_discount_value,
        value.bill_discount_is_percent ?? true,
      )
    : 0;
  const allocatedBillDiscounts = allocateBillDiscount(nets, billDisc);
  const taxableAmounts = nets.map(
    (net, i) => Math.max(0, net - (allocatedBillDiscounts[i] ?? 0)),
  );
  const totalDiscount = lineDiscounts.reduce((a, b) => a + b, 0) + billDisc;
  const totalGross = grossAmounts.reduce((a, b) => a + b, 0);

  const rates = tax
    ? value.mode === "lines"
      ? value.lines.map((line) => lineRateMilli(line, tax))
      : [
          effectiveRateMilli(
            value.tax_rate_milli,
            null,
            tax.defaultRateMilli,
          ),
        ]
    : taxableAmounts.map(() => 0);

  try {
    const preview = previewTax(
      taxableAmounts.map((amount_minor, index) => ({
        amount_minor,
        rate_milli: rates[index] ?? 0,
      })),
      tax?.inclusive ?? false,
    );
    return {
      gross_minor: totalGross,
      discount_minor: totalDiscount,
      bill_discount_minor: billDisc,
      subtotal_minor: preview.subtotal_minor,
      tax_minor: preview.tax_minor,
      total_minor: preview.total_minor,
      breakdown: tax ? preview.breakdown : [],
      rates_milli: rates,
    };
  } catch {
    return null;
  }
}

export const isVoid = (entry: AccountEntry) => entry.status === "void";
export const isDebit = (entry: AccountEntry) => entry.direction === "DEBIT";
/** Sales and opening balances are the entries that get settled. */
export const isSettleable = (entry: AccountEntry) =>
  entry.entry_type === "SALE" || entry.entry_type === "OPENING";

/** Status registry key (domain `account_entry`) for the entry's type. */
export function entryTypeKey(entry: AccountEntry): string {
  return entry.entry_type.toLowerCase();
}
export const settlementKey = (entry: AccountEntry) => entry.settlement;

export function entryTitle(entry: AccountEntry): string {
  const base = entry.reference_no || "";
  switch (entry.entry_type) {
    case "SALE":
      return base ? `Sale ${base}` : "Sale";
    case "PAYMENT":
      return base ? `Payment ${base}` : "Payment";
    default:
      return base;
  }
}

/**
 * What a payment or return cleared, from the server's `settles` list: "Paid S-000012 and S-000013, part of S-000014".
 * A debit counts as partly paid by this entry when the amount it took is below the debit's full amount (the debit is
 * looked up in the loaded entries; one outside the loaded range counts as fully paid).
 */
export function settlesText(
  entry: AccountEntry,
  all: readonly AccountEntry[],
): string {
  if (entry.settles.length === 0) return "";
  const byId = new Map(all.map((e) => [e.id, e]));
  const whole: string[] = [];
  const part: string[] = [];
  for (const settle of entry.settles) {
    const ref = settle.reference_no || `#${settle.entry_id}`;
    const target = byId.get(settle.entry_id);
    if (target && settle.amount_minor < target.amount_minor) part.push(ref);
    else whole.push(ref);
  }
  const join = (refs: string[]) =>
    refs.length <= 1
      ? (refs[0] ?? "")
      : `${refs.slice(0, -1).join(", ")} and ${refs[refs.length - 1]}`;
  const pieces: string[] = [];
  if (whole.length) pieces.push(`Paid ${join(whole)}`);
  if (part.length)
    pieces.push(
      whole.length ? `part of ${join(part)}` : `Partly paid ${join(part)}`,
    );
  return pieces.join(", ");
}

/** The coverage of a sale line in words (also used by the PDF). */
export function coverageText(line: AccountLine): string {
  if (line.coverage === "covered") return "Paid";
  if (line.coverage === "partial") return "Partly paid";
  return "";
}

/** Plain-language settlement for a sale or opening balance. */
export function settlementWord(entry: AccountEntry): string {
  if (entry.settlement === "settled") return "Paid";
  if (entry.settlement === "partly_settled") return "Partly paid";
  if (entry.settlement === "open") return "Open";
  return "";
}

/** Digits for a wa.me link when the stored phone carries an international prefix ("+965 ..."); otherwise none. */
export function whatsappDigits(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed.startsWith("+")) return "";
  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : "";
}
export function whatsappLink(phone: string, message: string): string {
  const digits = whatsappDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Customer name for lists and headings: the display name when one is set, else the legal name. */
export function customerName(client: {
  name: string;
  meta_json: Record<string, unknown>;
}): string {
  const display = client.meta_json.display_name;
  return typeof display === "string" && display.trim()
    ? display.trim()
    : client.name;
}

/** A line quantity as shown on screens and PDFs: "2", "1.5", "0.25". */
export function quantityLabel(quantity: number): string {
  const milli = toMilli(quantity);
  return milli === null ? String(quantity) : formatQuantity(milli);
}

export type RangePreset =
  "this_month" | "last_month" | "last_90_days" | "all_time";
export const rangePresets: readonly { id: RangePreset; label: string }[] = [
  { id: "this_month", label: "This month" },
  { id: "last_month", label: "Last month" },
  { id: "last_90_days", label: "Last 90 days" },
  { id: "all_time", label: "All time" },
];
/**
 * The statement's From and To for a preset, as `YYYY-MM-DD` ("" is open). Only a past month is closed at its end: a range
 * that runs to today or later is left open on the right, so the statement's totals stay the customer's current balance.
 */
export function rangeForPreset(
  preset: RangePreset,
  todayDate: string,
): { from: string; to: string } {
  const monthStart = `${todayDate.slice(0, 7)}-01`;
  switch (preset) {
    case "this_month":
      return { from: monthStart, to: "" };
    case "last_month": {
      const lastDay = addDays(monthStart, -1);
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
    case "last_90_days":
      return { from: addDays(todayDate, -90), to: "" };
    default:
      return { from: "", to: "" };
  }
}

/** The customer list's sortable columns, by column id. */
export const accountSortIds = [
  "name",
  "balance",
  "overdue",
  "last_payment",
] as const;
export type AccountSortId = (typeof accountSortIds)[number];

/**
 * Sorts customer rows for the list. The server orders by balance only, so a sort by another column (or ascending) is done
 * here, on the rows that were loaded. Ties fall back to the name, then the id, so the order is stable; a customer with no
 * payment yet sorts last whichever way the dates are ordered.
 */
export function sortAccounts<
  T extends {
    client_id: number;
    name: string;
    balance_minor: number;
    overdue_minor: number;
    last_payment_date: string | null;
  },
>(rows: readonly T[], sort: { id: string; desc: boolean }): T[] {
  const direction = sort.desc ? -1 : 1;
  const byName = (a: T, b: T) =>
    a.name.localeCompare(b.name) || a.client_id - b.client_id;
  const compare = (a: T, b: T): number => {
    switch (sort.id) {
      case "name":
        return direction * a.name.localeCompare(b.name);
      case "balance":
        return direction * (a.balance_minor - b.balance_minor);
      case "overdue":
        return direction * (a.overdue_minor - b.overdue_minor);
      case "last_payment": {
        if (a.last_payment_date === b.last_payment_date) return 0;
        if (a.last_payment_date === null) return 1;
        if (b.last_payment_date === null) return -1;
        return (
          direction * a.last_payment_date.localeCompare(b.last_payment_date)
        );
      }
      default:
        return 0;
    }
  };
  return [...rows].sort((a, b) => compare(a, b) || byName(a, b));
}
