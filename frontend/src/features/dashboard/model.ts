import { savedMinor, type DocumentRow } from "../documents/public";
import { normalizeCurrency, sumMinor } from "../../domain/money";

export type DashboardInvoiceInput = {
  kind?: "quote" | "invoice";
  status: string;
  issue_date: string;
  created_at?: string;
  total_minor?: number | null;
  total?: number;
  retention_status: string;
  retention_amount_minor?: number | null;
  retention_amount?: number;
  currency: string;
  currency_code?: string;
};

function summaryCurrency(row: DashboardInvoiceInput, fallback: string): string {
  return (
    normalizeCurrency(row.currency_code) ??
    normalizeCurrency(row.currency) ??
    fallback
  );
}

export function groupedInvoiceMetrics(
  rows: readonly DashboardInvoiceInput[],
  fallback: string,
  now: Date,
) {
  const groups = new Map<
    string,
    { currency: string; month: number[]; held: number[] }
  >();
  const month = now.toISOString().slice(0, 7); // SQLite strftime('now') is UTC.
  for (const row of rows) {
    if ((row.kind ?? "invoice") !== "invoice") continue;
    const currency = summaryCurrency(row, fallback);
    const group = groups.get(currency) ?? { currency, month: [], held: [] };
    // Exclude draft, open, pending_approval and void invoices from monthly billing.
    const rawDate = row.created_at || row.issue_date;
    const created = rawDate
      ? new Date(
          rawDate.endsWith("Z") || /[+-]\d\d:\d\d$/.test(rawDate)
            ? rawDate
            : `${rawDate.replace(" ", "T")}Z`,
        )
      : null;
    if (
      !["draft", "open", "pending_approval", "void"].includes(row.status) &&
      created &&
      Number.isFinite(created.getTime()) &&
      created.toISOString().slice(0, 7) === month
    )
      group.month.push(
        savedMinor(row.total_minor, row.total ?? Number.NaN, currency),
      );
    if (row.status === "paid_retention" && row.retention_status === "held")
      group.held.push(
        savedMinor(
          row.retention_amount_minor,
          row.retention_amount ?? Number.NaN,
          currency,
        ),
      );
    groups.set(currency, group);
  }
  if (!groups.has(fallback))
    groups.set(fallback, { currency: fallback, month: [], held: [] });
  return [...groups.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((g) => ({
      currency: g.currency,
      month: sumMinor(g.month),
      held: sumMinor(g.held),
    }));
}
export function maturedRetentions(rows: readonly DocumentRow[], now: Date) {
  return rows.filter(
    (row) =>
      row.kind === "invoice" &&
      row.status !== "void" &&
      row.retention_percent > 0 &&
      row.retention_status === "held" &&
      row.retention_release_date &&
      new Date(row.retention_release_date).getTime() < now.getTime(),
  );
}

/*
 * Dashboard period filter. Dates are document issue dates (calendar days, no time zone), compared as
 * YYYY-MM-DD strings against the caller's local calendar day, so no instant is ever converted.
 */
export const PERIODS = ["month", "quarter", "year", "all"] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = "month";
export const PERIOD_LABELS: Readonly<Record<Period, string>> = {
  month: "This month",
  quarter: "This quarter",
  year: "This year",
  all: "All time",
};
const monthStart = (key: number) =>
  `${String(Math.floor(key / 12)).padStart(4, "0")}-${String((key % 12) + 1).padStart(2, "0")}-01`;
const monthKey = (day: string) =>
  Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** Half-open [start, end) calendar range containing `today`; null for all time. */
export function periodRange(period: Period, today: string) {
  if (period === "all") return null;
  const key = monthKey(today);
  const month = key % 12;
  const first =
    period === "month"
      ? key
      : period === "quarter"
        ? key - (month % 3)
        : key - month;
  const span = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  return { start: monthStart(first), end: monthStart(first + span) };
}
export function inPeriod(
  date: string | null | undefined,
  period: Period,
  today: string,
) {
  const range = periodRange(period, today);
  if (!range) return true;
  if (!date || !DAY.test(date)) return false;
  const day = date.slice(0, 10);
  return day >= range.start && day < range.end;
}

export type PeriodTotals = {
  currency: string;
  /** Issued invoices: everything except drafts and voids (matches the server's all-time total). */
  invoiced: number;
  count: number;
  /** Draft invoices, shown separately and never added to `invoiced`. */
  draft: number;
  draftCount: number;
};
/** Per-currency invoiced totals for invoices issued in the period. Currencies are never combined. */
export function periodInvoiced(
  rows: readonly DashboardInvoiceInput[],
  fallback: string,
  period: Period,
  today: string,
): PeriodTotals[] {
  const groups = new Map<string, { invoiced: number[]; draft: number[] }>();
  const group = (currency: string) => {
    const found = groups.get(currency) ?? { invoiced: [], draft: [] };
    groups.set(currency, found);
    return found;
  };
  for (const row of rows) {
    if ((row.kind ?? "invoice") !== "invoice" || row.status === "void")
      continue;
    if (!inPeriod(row.issue_date, period, today)) continue;
    const currency = summaryCurrency(row, fallback);
    const minor = savedMinor(row.total_minor, row.total ?? Number.NaN, currency);
    group(currency)[row.status === "draft" ? "draft" : "invoiced"].push(minor);
  }
  group(fallback);
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, g]) => ({
      currency,
      invoiced: sumMinor(g.invoiced),
      count: g.invoiced.length,
      draft: sumMinor(g.draft),
      draftCount: g.draft.length,
    }));
}

export type MonthlyPoint = { month: string; minor: number };
export type MonthlySeries = { currency: string; points: MonthlyPoint[] };
/** Issued invoices per calendar month for the last `count` months, one series per currency that has any. */
export function monthlyInvoiced(
  rows: readonly DashboardInvoiceInput[],
  fallback: string,
  today: string,
  count = 6,
): MonthlySeries[] {
  const last = monthKey(today);
  const keys = Array.from({ length: count }, (_, i) => last - count + 1 + i);
  const months = keys.map((key) => monthStart(key).slice(0, 7));
  const buckets = new Map<string, Map<string, number[]>>();
  for (const row of rows) {
    if (
      (row.kind ?? "invoice") !== "invoice" ||
      row.status === "void" ||
      row.status === "draft" ||
      !DAY.test(row.issue_date)
    )
      continue;
    const month = row.issue_date.slice(0, 7);
    if (!months.includes(month)) continue;
    const currency = summaryCurrency(row, fallback);
    const byMonth = buckets.get(currency) ?? new Map<string, number[]>();
    const list = byMonth.get(month) ?? [];
    list.push(savedMinor(row.total_minor, row.total ?? Number.NaN, currency));
    byMonth.set(month, list);
    buckets.set(currency, byMonth);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, byMonth]) => ({
      currency,
      points: months.map((month) => ({
        month,
        minor: sumMinor(byMonth.get(month) ?? []),
      })),
    }));
}
