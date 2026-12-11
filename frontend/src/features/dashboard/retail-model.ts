import { sumMinor } from "../../domain/money";
import type { AccountsOverview } from "../../api/accounts";
import { isWalkIn } from "../customer-accounts/public";

/*
 * Pure logic for the retail dashboard: no React, no I/O. Money stays in integer minor units; nothing here formats it
 * (the screens use MoneyText / formatMoney).
 */

/** Trend windows the chart offers. The server accepts any whole number of days from 7 to 90. */
export const TREND_WINDOWS = ["7", "30", "90"] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];
export const DEFAULT_TREND_WINDOW: TrendWindow = "30";
export const TREND_LABELS: Readonly<Record<TrendWindow, string>> = {
  "7": "7 days",
  "30": "30 days",
  "90": "90 days",
};
export const trendDays = (window: TrendWindow): number => Number(window);

export const plural = (count: number, one: string, other: string): string =>
  count === 1 ? one : other;

/** "1 day overdue" / "40 days overdue". */
export const overdueLabel = (days: number): string =>
  `${days} ${plural(days, "day", "days")} overdue`;

/**
 * Retail layout shows the whole retail dashboard; any other business type that has customer accounts on gets the same
 * sections above its own.
 */
export function dashboardMode(
  businessType: string,
  modules: readonly string[],
): "retail" | "mixed" | "standard" {
  if (businessType === "retail") return "retail";
  return modules.includes("customer_accounts") ? "mixed" : "standard";
}

export type Trend = AccountsOverview["trend"];

export function trendTotals(trend: Trend): {
  sales: number;
  received: number;
} {
  return {
    sales: sumMinor(trend.map((day) => day.sales_minor)),
    received: sumMinor(trend.map((day) => day.received_minor)),
  };
}

/** The day with the most sales; null when there was no sale at all. */
export function peakSalesDay(trend: Trend): Trend[number] | null {
  let best: Trend[number] | null = null;
  for (const day of trend)
    if (day.sales_minor > 0 && (!best || day.sales_minor > best.sales_minor))
      best = day;
  return best;
}

export const hasTrendActivity = (trend: Trend): boolean =>
  trend.some((day) => day.sales_minor > 0 || day.received_minor > 0);

const round = (value: number) => Math.round(value * 10) / 10;

/**
 * SVG path data for the two series, scaled to one shared maximum so sales and money received are comparable.
 * x spans 0..width evenly (a single day sits in the middle), y runs from `height - pad` (zero) up to `pad` (peak).
 */
export function chartPaths(
  trend: Trend,
  width: number,
  height: number,
  pad = 4,
) {
  const peak = trend.reduce(
    (best, day) => Math.max(best, day.sales_minor, day.received_minor),
    0,
  );
  const x = (index: number) =>
    trend.length <= 1 ? width / 2 : (index * width) / (trend.length - 1);
  const y = (minor: number) =>
    peak <= 0
      ? height - pad
      : height - pad - (Math.max(minor, 0) / peak) * (height - pad * 2);
  const line = (pick: (day: Trend[number]) => number) =>
    trend
      .map(
        (day, index) =>
          `${index === 0 ? "M" : "L"}${round(x(index))} ${round(y(pick(day)))}`,
      )
      .join(" ");
  const sales = line((day) => day.sales_minor);
  const salesArea =
    trend.length === 0
      ? ""
      : `${sales} L${round(x(trend.length - 1))} ${height - pad} L${round(x(0))} ${height - pad} Z`;
  return {
    peak,
    sales,
    salesArea,
    received: line((day) => day.received_minor),
    /** Horizontal position of each day as a fraction of the width, for hover targets. */
    slot: (index: number) => ({
      left: trend.length === 0 ? 0 : (index / trend.length) * width,
      width: trend.length === 0 ? width : width / trend.length,
    }),
  };
}

/** Customers a shop added itself: the walk-in customer is created by the system and never counts. */
export function countCustomers(
  clients: readonly { meta_json?: Record<string, unknown> | null }[],
): number {
  return clients.filter((client) => !isWalkIn(client.meta_json ?? undefined))
    .length;
}

export type SetupInput = {
  /** Customers the shop added; null while unknown. */
  customers: number | null;
  /** Items in the price book; null while unknown or when the price book is off. */
  items: number | null;
  /** Account entries the overview lists (any entry means the shop has started). */
  entries: number;
  /** Whether the price book step applies to this organization. */
  itemsApplicable: boolean;
  /** Whether the customers step applies (the clients module is on). */
  customersApplicable: boolean;
};

/**
 * Which steps of the "getting started" checklist are done. Recording an entry proves there is a customer (even when
 * it is the walk-in one), so the customer step is done as soon as any entry exists.
 */
export function setupProgress(input: SetupInput) {
  const customers =
    !input.customersApplicable ||
    input.entries > 0 ||
    (input.customers ?? 0) > 0;
  const items = input.itemsApplicable ? (input.items ?? 0) > 0 : true;
  const sale = input.entries > 0;
  return { customers, items, sale, complete: customers && items && sale };
}
