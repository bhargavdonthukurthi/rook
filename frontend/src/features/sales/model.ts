import type { SortingState } from "@tanstack/react-table";
import type { AccountEntry, AccountLine } from "../../api/accounts";
import type {
  SaleDetail,
  SaleRow,
  SaleSort,
  SalesListParams,
  SalesRange,
  SalesSummary,
} from "../../api/sales";
import { dateOnly } from "../../domain/dates";
import { addDays } from "../customer-accounts/public";

/** Pure logic of the Sales screens: date ranges, filters, sort mapping and small view helpers. No React, no I/O. */

/* ---- Date range of the KPIs and insights (URL: ?range=today|7d|month|last_month|custom&from=&to=) ---- */
export const RANGE_PARAM = "range";
export const FROM_PARAM = "from";
export const TO_PARAM = "to";
export const rangeKeys = ["today", "7d", "month", "last_month", "custom"] as const;
export type RangeKey = (typeof rangeKeys)[number];
export const DEFAULT_RANGE: RangeKey = "month";
/** The four presets shown as buttons; "custom" is the From / To fields. */
export const presetRanges = ["today", "7d", "month", "last_month"] as const;
export const rangeLabels: Record<RangeKey, string> = {
  today: "Today",
  "7d": "7 days",
  month: "This month",
  last_month: "Last month",
  custom: "Custom",
};
/** What the range is called in a tile title: "Sales this month". */
const rangePhrase: Record<RangeKey, string> = {
  today: "today",
  "7d": "in the last 7 days",
  month: "this month",
  last_month: "last month",
  custom: "in this range",
};

export type RangeSelection = { key: RangeKey; from: string; to: string };

/** The range the URL asks for. Unknown values fall back to this month; a custom range keeps whatever dates are valid. */
export function readRange(params: URLSearchParams): RangeSelection {
  const raw = params.get(RANGE_PARAM);
  const key = rangeKeys.find((candidate) => candidate === raw) ?? DEFAULT_RANGE;
  const valid = (name: string) => {
    const value = params.get(name) ?? "";
    try {
      return dateOnly(value);
    } catch {
      return "";
    }
  };
  return key === "custom"
    ? { key, from: valid(FROM_PARAM), to: valid(TO_PARAM) }
    : { key, from: "", to: "" };
}

/** `YYYY-MM-DD` of the first day of the month that contains `day`. */
const monthStart = (day: string) => `${day.slice(0, 8)}01`;

/**
 * The inclusive date range for the server. `today` is the caller's local calendar date. A custom range sends only
 * the dates that were entered (the server fills in the rest: this month up to the end date).
 */
export function rangeParams(
  selection: RangeSelection,
  today: string,
): SalesRange {
  switch (selection.key) {
    case "today":
      return { date_from: today, date_to: today };
    case "7d":
      return { date_from: addDays(today, -6), date_to: today };
    case "month":
      return { date_from: monthStart(today), date_to: today };
    case "last_month": {
      const lastDay = addDays(monthStart(today), -1);
      return { date_from: monthStart(lastDay), date_to: lastDay };
    }
    case "custom":
      return {
        date_from: selection.from || undefined,
        date_to: selection.to || undefined,
      };
  }
}

/** A custom range whose end is before its start: the server answers 422, so it is not sent at all. */
export function rangeIsReversed(selection: RangeSelection): boolean {
  return (
    selection.key === "custom" &&
    selection.from !== "" &&
    selection.to !== "" &&
    selection.from > selection.to
  );
}

export function rangeNoun(key: RangeKey): string {
  return rangePhrase[key];
}

/* ---- Register filters (URL: ?status=&client=&date_from=&date_to=&method=) ---- */
export const STATUS_PARAM = "status";
export const CLIENT_PARAM = "client";
export const SALE_DATE_FROM_PARAM = "date_from";
export const SALE_DATE_TO_PARAM = "date_to";
export const PAYMENT_METHOD_PARAM = "method";
/** All payment methods the backend `ALLOWED_SALE_METHODS` accepts for sale filtering, including historical cheque/other. */
export const salePaymentMethods = [
  "cash",
  "upi",
  "card",
  "bank",
  "cheque",
  "other",
] as const;
export type SalePaymentMethod = (typeof salePaymentMethods)[number];
export const salePaymentMethodLabels: Record<SalePaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank: "Bank transfer",
  cheque: "Cheque",
  other: "Other",
};
export function salePaymentMethodLabel(method: SalePaymentMethod): string {
  return salePaymentMethodLabels[method];
}
export const statusFilters = [
  "all",
  "paid",
  "partly_paid",
  "unpaid",
  "overdue",
  "void",
] as const;
export type StatusFilter = (typeof statusFilters)[number];
export const statusFilterLabels: Record<StatusFilter, string> = {
  all: "All",
  paid: "Paid",
  partly_paid: "Partly paid",
  unpaid: "On credit",
  overdue: "Overdue",
  void: "Void",
};

export function readStatusFilter(params: URLSearchParams): StatusFilter {
  const raw = params.get(STATUS_PARAM);
  return statusFilters.find((candidate) => candidate === raw) ?? "all";
}
/** A positive whole customer id from the URL, or null. */
export function readClientId(params: URLSearchParams): number | null {
  const raw = params.get(CLIENT_PARAM);
  const id = raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
/** Parsed URL filter value that keeps invalid raw bookmark input visible instead of silently discarding it. */
export type ParsedFilterParam<T> = {
  raw: string;
  value: T;
  invalid: boolean;
};

/** A valid `YYYY-MM-DD` register date filter from the URL, flagging malformed raw values. */
export function readSaleDateParam(
  params: URLSearchParams,
  name: string,
): ParsedFilterParam<string> {
  const raw = (params.get(name) ?? "").trim();
  if (!raw) return { raw: "", value: "", invalid: false };
  try {
    return { raw, value: dateOnly(raw), invalid: false };
  } catch {
    return { raw, value: "", invalid: true };
  }
}
/** A valid `YYYY-MM-DD` register date filter from the URL, or empty string. */
export function readSaleDate(params: URLSearchParams, name: string): string {
  return readSaleDateParam(params, name).value;
}
/** A valid backend-supported sale payment method from the URL, flagging unknown raw values. */
export function readPaymentMethodParam(
  params: URLSearchParams,
): ParsedFilterParam<SalePaymentMethod | null> {
  const raw = (params.get(PAYMENT_METHOD_PARAM) ?? "").trim();
  if (!raw) return { raw: "", value: null, invalid: false };
  const match =
    salePaymentMethods.find((candidate) => candidate === raw.toLowerCase()) ??
    null;
  return match
    ? { raw, value: match, invalid: false }
    : { raw, value: null, invalid: true };
}
/** A valid backend-supported sale payment method from the URL, or null. */
export function readPaymentMethod(
  params: URLSearchParams,
): SalePaymentMethod | null {
  return readPaymentMethodParam(params).value;
}
/** True when both register dates are set and the end date precedes the start date. */
export function saleDateRangeIsReversed(
  dateFrom: string,
  dateTo: string,
): boolean {
  return dateFrom !== "" && dateTo !== "" && dateFrom > dateTo;
}

/**
 * Query for one register page. "All" also lists voided sales (struck through, badge "Void") so the register is complete;
 * Paid, Partly paid, On credit and Overdue never return them and Void lists only them.
 */
export function listParams(input: {
  status: StatusFilter;
  clientId: number | null;
  dateFrom?: string;
  dateTo?: string;
  paymentMethod?: SalePaymentMethod | null;
  q: string;
  sorting: SortingState;
  limit: number;
  offset: number;
}): SalesListParams {
  const params: SalesListParams = {
    sort: sortParam(input.sorting),
    limit: input.limit,
    offset: input.offset,
  };
  if (input.status === "all") params.include_void = true;
  else if (input.status === "overdue") params.overdue = true;
  else params.status = input.status;
  if (input.clientId !== null) params.client_id = input.clientId;
  const from = input.dateFrom ?? "";
  const to = input.dateTo ?? "";
  if (!saleDateRangeIsReversed(from, to)) {
    if (from) params.date_from = from;
    if (to) params.date_to = to;
  }
  if (input.paymentMethod) params.payment_method = input.paymentMethod;
  const q = input.q.trim();
  if (q) params.q = q;
  return params;
}

/** The table sorts by date or amount only; no sorting means newest first. */
export function sortParam(sorting: SortingState): SaleSort {
  const first = sorting[0];
  if (first?.id === "amount")
    return first.desc ? "amount_desc" : "amount_asc";
  if (first?.id === "date") return first.desc ? "date_desc" : "date_asc";
  return "date_desc";
}

/* ---- View helpers ---- */
/** The overdue badge only applies to a sale that still has something open. */
export const isOverdue = (sale: Pick<SaleRow, "overdue" | "status">) =>
  sale.overdue && sale.status !== "void" && sale.status !== "paid";

export const isVoidSale = (sale: Pick<SaleRow, "status">) =>
  sale.status === "void";

/** Every non-void sale (cash, partial, or credit) has an A4 printable sales receipt / tax invoice. */
export const hasReceipt = (sale: Pick<SaleRow, "status">) =>
  sale.status !== "void";

/** Whole percent of `part` in `whole`, clamped to 0 to 100 (the paid / on-credit share bar). */
export function sharePercent(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.min(100, Math.round((part / whole) * 100));
}

/** The margin tile needs a margin from the server and at least one line with a known cost; otherwise it is hidden rather than shown as zero. */
export function hasMargin(summary: Pick<SalesSummary, "margin">): boolean {
  // Null for a cashier or viewer: cost is hidden from them, so there is no margin to show (not even zero).
  return (
    summary.margin !== null &&
    summary.margin.coverage_percent > 0 &&
    summary.margin.known_cost_revenue_minor > 0
  );
}

/** A sale line's payment state in plain words. */
export function lineCoverageLabel(line: Pick<AccountLine, "coverage">): string {
  if (line.coverage === "covered") return "Paid";
  if (line.coverage === "partial") return "Part paid";
  return "Not paid";
}

/** Extract metadata tags formatted as `Key: Value` separated by `·` inside notes (e.g. Outlet or Salesperson). */
export function extractNoteTag(
  note: string | null | undefined,
  tag: string,
): string | null {
  if (!note) return null;
  const match = note.match(new RegExp(`${tag}:\\s*([^·\\n]+)`));
  return match?.[1]?.trim() ?? null;
}

/** One bar of the sales-by-day chart in a `width` x `height` viewBox; a zero day keeps a 0-height bar. */
export type Bar = { x: number; width: number; y: number; height: number };
export function barRects(
  days: readonly { total_minor: number }[],
  width: number,
  height: number,
): Bar[] {
  const peak = Math.max(0, ...days.map((day) => day.total_minor));
  const slot = days.length > 0 ? width / days.length : width;
  // A thin gap between bars once there is room for it.
  const gap = slot > 6 ? Math.min(4, slot * 0.2) : 0;
  return days.map((day, index) => {
    const barHeight =
      peak > 0 ? Math.max(day.total_minor > 0 ? 2 : 0, (day.total_minor / peak) * height) : 0;
    return {
      x: index * slot + gap / 2,
      width: Math.max(1, slot - gap),
      y: height - barHeight,
      height: barHeight,
    };
  });
}

/* ---- Receipt adapters: the existing receipt builders take account entries, the register has sales ---- */
const entryBase = {
  currency: "",
  due_date: null,
  method: null,
  note: "",
  lines: [] as AccountLine[],
  related_entry_id: null,
  status: "active",
  void_reason: "",
  voided_at: null,
  created_at: null,
  created_by_user_id: null,
  running_balance_minor: null,
  settled_minor: 0,
  remaining_minor: 0,
  settlement: null,
  overdue: false,
  settles: [],
} satisfies Partial<AccountEntry>;

/** A sale (list row or detail) as the SALE account entry the receipt and void dialogs expect. */
export function saleEntry(sale: SaleRow | SaleDetail): AccountEntry {
  return {
    ...entryBase,
    id: sale.id,
    client_id: sale.client_id,
    entry_type: "SALE",
    direction: "DEBIT",
    amount_minor: sale.amount_minor,
    currency: sale.currency,
    entry_date: sale.entry_date,
    due_date: sale.due_date,
    reference_no: sale.reference_no,
    note: sale.note,
    lines: "lines" in sale ? sale.lines : [],
    // Only a sale recorded with tax carries these; the receipt shows its tax from them.
    tax_minor: sale.tax_minor,
    subtotal_minor: sale.subtotal_minor,
    ...("tax_breakdown" in sale
      ? {
          tax_rate: sale.tax_rate,
          prices_include_tax: sale.prices_include_tax,
          tax_breakdown: sale.tax_breakdown,
        }
      : {}),
    // A cash sale carries its payment: the void dialog words its warning from this link ("and the payment linked to it").
    related_entry_id:
      "linked_payment" in sale && sale.linked_payment
        ? sale.linked_payment.id
        : sale.is_cash_sale
          ? sale.id
          : null,
    status: sale.status === "void" ? "void" : "active",
    settled_minor: sale.settled_minor,
    remaining_minor: sale.remaining_minor,
    overdue: sale.overdue,
    ...("outlet" in sale && sale.outlet !== undefined ? { outlet: sale.outlet } : {}),
    ...("salesperson" in sale && sale.salesperson !== undefined
      ? { salesperson: sale.salesperson }
      : {}),
    ...("vehicle" in sale && sale.vehicle !== undefined ? { vehicle: sale.vehicle } : {}),
    ...("payment_reference" in sale && sale.payment_reference !== undefined
      ? { payment_reference: sale.payment_reference }
      : {}),
    ...("is_interstate" in sale && sale.is_interstate !== undefined
      ? { is_interstate: sale.is_interstate }
      : {}),
    ...("bill_discount_value" in sale && sale.bill_discount_value !== undefined
      ? { bill_discount_value: sale.bill_discount_value }
      : {}),
    ...("bill_discount_is_percent" in sale &&
    sale.bill_discount_is_percent !== undefined
      ? { bill_discount_is_percent: sale.bill_discount_is_percent }
      : {}),
  };
}

/** The cash sale's own payment as the PAYMENT account entry the receipt builder expects. */
export function paymentEntry(sale: SaleDetail): AccountEntry | null {
  const payment = sale.linked_payment;
  if (!payment) return null;
  return {
    ...entryBase,
    id: payment.id,
    client_id: sale.client_id,
    entry_type: "PAYMENT",
    direction: "CREDIT",
    amount_minor: payment.amount_minor,
    currency: sale.currency,
    entry_date: payment.entry_date,
    reference_no: payment.reference_no,
    method: payment.method,
    related_entry_id: sale.id,
    status: payment.status,
  };
}
