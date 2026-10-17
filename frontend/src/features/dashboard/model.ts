import type { DocumentRow } from "../documents/model";
import { effectiveCurrency, savedMinor } from "../documents/model";
import { sumMinor } from "../../domain/money";
export function groupedInvoiceMetrics(
  rows: readonly DocumentRow[],
  fallback: string,
  now: Date,
) {
  const groups = new Map<
    string,
    { currency: string; month: number[]; held: number[] }
  >();
  const month = now.toISOString().slice(0, 7); // SQLite strftime('now') is UTC.
  for (const row of rows) {
    if (row.kind !== "invoice") continue;
    const currency = effectiveCurrency(row, fallback);
    const group = groups.get(currency) ?? { currency, month: [], held: [] };
    // Match domain.dashboard, including pre-issue invoices in monthly billing.
    const created = row.created_at
      ? new Date(
          row.created_at.endsWith("Z") || /[+-]\d\d:\d\d$/.test(row.created_at)
            ? row.created_at
            : `${row.created_at.replace(" ", "T")}Z`,
        )
      : null;
    if (
      row.status !== "void" &&
      created &&
      Number.isFinite(created.getTime()) &&
      created.toISOString().slice(0, 7) === month
    )
      group.month.push(savedMinor(row.total_minor, row.total, currency));
    if (row.status === "paid_retention" && row.retention_status === "held")
      group.held.push(
        savedMinor(row.retention_amount_minor, row.retention_amount, currency),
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
