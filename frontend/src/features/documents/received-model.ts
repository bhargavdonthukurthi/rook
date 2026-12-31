import type { AccountPayment } from "../../api/account-payments";
import type { CreditCashEntry } from "../../api/customer-credits";
import { normalizeCurrency, sumMinor } from "../../domain/money";
import { paymentMethods, savedMinor, type PaymentRow } from "./model";

/**
 * Money received from both sources (invoice payments and Customer accounts payments) as one list.
 * Pure functions only: the screen supplies the rows, this module orders, labels and totals them.
 */
export type ReceivedSource = "all" | "invoices" | "accounts";
export const SOURCE_PARAM = "source";
export const receivedSources: readonly ReceivedSource[] = ["all", "invoices", "accounts"];
export const sourceLabels: Record<ReceivedSource, string> = {
  all: "All",
  invoices: "Invoices",
  accounts: "Customer accounts",
};

/** Method labels the filter offers when both sources are shown: the invoice labels plus the account-only UPI. */
export const receivedMethods = [...paymentMethods, "Stripe Card", "UPI"];

/** Account entries store a lowercase code; the screen shows (and filters by) the same labels as invoice payments. */
const accountLabels: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank: "Bank Transfer",
};
export function accountMethodLabel(code: string): string {
  const key = code.trim().toLowerCase();
  return accountLabels[key] ?? (code.trim() || "Other");
}
/** The code the server filters by for a method label, or null when no account payment can have that method. */
export function accountMethodCode(label: string): string | null {
  const found = Object.entries(accountLabels).find(([, text]) => text === label);
  return found ? found[0] : null;
}

type Common = {
  /** Stable row id: unique across both sources. */
  key: string;
  /** Calendar day, YYYY-MM-DD. */
  date: string;
  customer: string;
  method: string;
  /** Normalized currency, or null when it cannot be recognized (the row is shown with "Review currency" and never totalled). */
  currency: string | null;
  amountMinor: number;
  note: string;
};
export type ReceivedRow =
  | (Common & { source: "invoice"; id: number; invoiceId: number; invoiceRef: string })
  | (Common & { source: "credit"; id: number; clientId: number; entryType: "receipt" | "refund" })
  | (Common & {
      source: "account";
      id: number;
      clientId: number;
      reference: string;
      /** Reference numbers of the sales this payment settled. */
      settledRefs: string[];
    });

const day = (value: string) => value.slice(0, 10);

export function creditReceivedRow(row: CreditCashEntry): ReceivedRow {
  return { source: "credit", key: `credit-${row.entry_type}-${row.id}`, id: row.id, clientId: row.client_id, entryType: row.entry_type, date: day(row.entry_date), customer: row.client_name || "Unknown customer", method: row.method, currency: normalizeCurrency(row.currency), amountMinor: row.amount_minor, note: row.notes };
}

export function invoiceReceivedRow(row: PaymentRow, fallbackCurrency: string): ReceivedRow {
  const currency = normalizeCurrency(row.currency || fallbackCurrency);
  return {
    source: "invoice",
    key: `invoice-${row.id}`,
    id: row.id,
    invoiceId: row.invoice_id,
    invoiceRef: row.invoice_ref || `Invoice ${row.invoice_id}`,
    date: day(row.payment_date),
    customer: row.client_name || "Unknown Client",
    method: row.method,
    currency,
    amountMinor: currency ? savedMinor(row.amount_minor, row.amount, currency) : 0,
    note: row.notes,
  };
}

export function accountReceivedRow(row: AccountPayment, fallbackCurrency: string): ReceivedRow {
  const currency = normalizeCurrency(row.currency || fallbackCurrency);
  return {
    source: "account",
    key: `account-${row.id}`,
    id: row.id,
    clientId: row.client_id,
    reference: row.reference_no,
    date: day(row.entry_date),
    customer: row.client_name || "Unknown customer",
    method: accountMethodLabel(row.method),
    currency,
    amountMinor: row.amount_minor,
    note: row.note,
    settledRefs: [...new Set(row.settles.map((s) => s.reference_no).filter(Boolean))],
  };
}

/** Newest first; on the same day customer-account payments come first (the server's own order inside each source is kept by id). */
export function compareReceived(a: ReceivedRow, b: ReceivedRow): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.source !== b.source) return (a.source === "account" ? 0 : a.source === "invoice" ? 1 : 2) - (b.source === "account" ? 0 : b.source === "invoice" ? 1 : 2);
  if (a.source === "credit" && b.source === "credit" && a.entryType !== b.entryType) return a.entryType.localeCompare(b.entryType);
  return b.id - a.id;
}

/**
 * Merge the two sources into one newest-first list that is always correct for what it shows.
 *
 * Invoice payments arrive complete (the invoice endpoint is not paged). Customer-account payments arrive newest first in pages.
 * When more account pages exist, the account rows not loaded yet are all dated on or before the oldest loaded one, so an invoice
 * row dated on or before that day could still belong ABOVE some of them. Those invoice rows are held back until the next page
 * loads (or the account list is complete); everything newer is final. Each "Load more" therefore only ever appends older rows.
 */
export function mergeReceived(
  invoices: readonly ReceivedRow[],
  accountRows: readonly ReceivedRow[],
  accountHasMore: boolean,
): ReceivedRow[] {
  const loadedThrough = accountRows.reduce<string | null>(
    (oldest, row) => (oldest === null || row.date < oldest ? row.date : oldest),
    null,
  );
  const settled =
    accountHasMore && loadedThrough !== null
      ? invoices.filter((row) => row.date > loadedThrough)
      : invoices;
  return [...accountRows, ...settled].sort(compareReceived);
}

export type ReceivedTotals = {
  groups: { currency: string; total: number; count: number }[];
  /** Rows whose currency could not be recognized; they are not in any total. */
  unrecognised: number;
};

/** Sums per currency; different currencies are never added together. */
export function receivedTotals(rows: readonly ReceivedRow[]): ReceivedTotals {
  const byCurrency = new Map<string, number[]>();
  let unrecognised = 0;
  for (const row of rows) {
    if (!row.currency) {
      unrecognised++;
      continue;
    }
    const list = byCurrency.get(row.currency) ?? [];
    list.push(row.amountMinor);
    byCurrency.set(row.currency, list);
  }
  return {
    groups: [...byCurrency.entries()].map(([currency, amounts]) => ({
      currency,
      total: sumMinor(amounts),
      count: amounts.length,
    })),
    unrecognised,
  };
}
