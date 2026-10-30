import { expect, test } from "vitest";
import {
  chartPaths,
  countCustomers,
  dashboardMode,
  hasTrendActivity,
  overdueLabel,
  peakSalesDay,
  plural,
  setupProgress,
  trendDays,
  trendTotals,
} from "./retail-model";

const day = (date: string, sales_minor: number, received_minor: number) => ({
  date,
  sales_minor,
  received_minor,
});

test("the layout depends on the business type and the customer accounts module", () => {
  expect(dashboardMode("retail", [])).toBe("retail");
  expect(dashboardMode("retail", ["customer_accounts"])).toBe("retail");
  expect(dashboardMode("agency", ["customer_accounts", "clients"])).toBe(
    "mixed",
  );
  expect(dashboardMode("agency", ["invoices"])).toBe("standard");
  expect(dashboardMode("custom", [])).toBe("standard");
});

test("labels pluralise and windows map to the days the server takes", () => {
  expect(plural(1, "customer", "customers")).toBe("customer");
  expect(plural(0, "customer", "customers")).toBe("customers");
  expect(overdueLabel(1)).toBe("1 day overdue");
  expect(overdueLabel(40)).toBe("40 days overdue");
  expect(trendDays("7")).toBe(7);
  expect(trendDays("90")).toBe(90);
});

test("trend totals add minor units exactly and the peak day is the best sales day", () => {
  const trend = [
    day("2026-10-28", 100, 0),
    day("2026-10-29", 800, 50),
    day("2026-10-30", 800, 25),
  ];
  expect(trendTotals(trend)).toEqual({ sales: 1700, received: 75 });
  // A tie keeps the earlier day.
  expect(peakSalesDay(trend)?.date).toBe("2026-10-29");
  expect(peakSalesDay([day("2026-10-30", 0, 5)])).toBeNull();
  expect(hasTrendActivity(trend)).toBe(true);
  expect(hasTrendActivity([day("2026-10-30", 0, 0)])).toBe(false);
  expect(hasTrendActivity([])).toBe(false);
});

test("chart paths share one scale, start at the left and put zero on the baseline", () => {
  const trend = [day("a", 0, 0), day("b", 1000, 500), day("c", 0, 1000)];
  const paths = chartPaths(trend, 200, 100, 4);
  expect(paths.peak).toBe(1000);
  // x spans 0..200 evenly; y runs from 96 (zero) to 4 (peak).
  expect(paths.sales).toBe("M0 96 L100 4 L200 96");
  expect(paths.received).toBe("M0 96 L100 50 L200 4");
  expect(paths.salesArea).toBe("M0 96 L100 4 L200 96 L200 96 L0 96 Z");
  expect(paths.slot(1).left).toBeCloseTo(200 / 3);
  expect(paths.slot(1).width).toBeCloseTo(200 / 3);
});

test("a single day sits in the middle and an all-zero trend stays on the baseline", () => {
  expect(chartPaths([day("a", 10, 0)], 200, 100, 4).sales).toBe("M100 4");
  const flat = chartPaths([day("a", 0, 0), day("b", 0, 0)], 200, 100, 4);
  expect(flat.sales).toBe("M0 96 L200 96");
  expect(chartPaths([], 200, 100).sales).toBe("");
});

test("the walk-in customer is never counted as one the shop added", () => {
  expect(
    countCustomers([
      { meta_json: {} },
      { meta_json: { walk_in: true } },
      {},
      { meta_json: null },
    ]),
  ).toBe(3);
});

test("setup progress: entries imply a customer, items need the price book, and it completes when every step is done", () => {
  const base = {
    customers: 0,
    items: 0,
    entries: 0,
    itemsApplicable: true,
    customersApplicable: true,
  };
  expect(setupProgress(base)).toEqual({
    customers: false,
    items: false,
    sale: false,
    complete: false,
  });
  expect(setupProgress({ ...base, customers: 2, items: 5 })).toMatchObject({
    customers: true,
    items: true,
    sale: false,
    complete: false,
  });
  // Any entry means a customer exists (even the walk-in one) and a sale was recorded.
  expect(setupProgress({ ...base, entries: 1, items: 1 }).complete).toBe(true);
  expect(setupProgress({ ...base, entries: 1, items: 0 }).complete).toBe(false);
  // Steps that do not apply to the organization count as done.
  expect(
    setupProgress({
      ...base,
      entries: 1,
      itemsApplicable: false,
      items: null,
    }).complete,
  ).toBe(true);
  expect(
    setupProgress({ ...base, customersApplicable: false, customers: null })
      .customers,
  ).toBe(true);
});
