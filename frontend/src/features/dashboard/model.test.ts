import { expect, test } from "vitest";
import { documentRowSchema } from "../documents/public";
import {
  groupedInvoiceMetrics,
  inPeriod,
  maturedRetentions,
  monthlyInvoiced,
  periodInvoiced,
  periodRange,
} from "./model";
const now = new Date("2026-11-01T00:00:00Z");
const row = (values: Record<string, unknown>) =>
  documentRowSchema.parse({
    id: 1,
    org_id: 21,
    kind: "invoice",
    status: "draft",
    issue_date: "2020-01-01",
    currency: "USD",
    created_at: "2026-11-01 00:00:00",
    total_minor: 123,
    retention_amount_minor: 12,
    retention_percent: 10,
    retention_status: "held",
    retention_release_date: "2026-10-31",
    ...values,
  });
test("source UTC created month excludes draft, open, pending_approval, void, previous month and quote; retention requires paid_retention held", () => {
  expect(
    groupedInvoiceMetrics(
      [
        row({}),
        row({ id: 2, status: "void", total_minor: 900 }),
        row({ id: 3, status: "approved", created_at: "2026-10-31T23:59:59Z", total_minor: 800 }),
        row({ id: 4, kind: "quote", status: "approved", total_minor: 700 }),
        row({ id: 5, status: "paid_retention", total_minor: 50 }),
        row({
          id: 6,
          status: "paid_retention",
          retention_status: "released",
          total_minor: 20,
        }),
        row({ id: 7, status: "open", total_minor: 10 }),
        row({ id: 8, status: "pending_approval", total_minor: 40 }),
        row({ id: 9, status: "approved", total_minor: 123 }),
      ],
      "USD",
      now,
    ),
  ).toEqual([{ currency: "USD", month: 193, held: 12 }]);
});
test("0/2/3 exponent groups preserve saved minors; never combine currencies or use rounded major values", () => {
  expect(
    groupedInvoiceMetrics(
      [
        row({ status: "approved", currency: "JPY", total_minor: 123, total: 999 }),
        row({ status: "approved", currency: "USD", total_minor: 123, total: 999 }),
        row({ status: "approved", currency: "KWD", total_minor: 123, total: 999 }),
      ],
      "USD",
      now,
    ),
  ).toEqual([
    { currency: "JPY", month: 123, held: 0 },
    { currency: "KWD", month: 123, held: 0 },
    { currency: "USD", month: 123, held: 0 },
  ]);
});
test("matured alerts have the independent held, nonvoid, positive retention, past-release predicate", () => {
  const rows = [
    row({}),
    row({ id: 2, status: "paid_retention", retention_status: "released" }),
    row({ id: 3, status: "void" }),
    row({ id: 4, retention_percent: 0 }),
    row({ id: 5, retention_release_date: "2026-11-01T00:00:00Z" }),
    row({ id: 6, retention_release_date: null }),
  ];
  expect(maturedRetentions(rows, now).map((r) => r.id)).toEqual([1]);
});

const today = "2026-11-15";
const issued = (values: Record<string, unknown>) =>
  row({ status: "open", created_at: "2026-01-01 00:00:00", ...values });
test("period ranges are half-open calendar months, quarters and years; all time has no range", () => {
  expect(periodRange("month", today)).toEqual({
    start: "2026-11-01",
    end: "2026-12-01",
  });
  expect(periodRange("quarter", today)).toEqual({
    start: "2026-10-01",
    end: "2027-01-01",
  });
  expect(periodRange("year", "2026-01-01")).toEqual({
    start: "2026-01-01",
    end: "2027-01-01",
  });
  expect(periodRange("all", today)).toBeNull();
  expect(inPeriod("2026-11-30", "month", today)).toBe(true);
  expect(inPeriod("2026-12-01", "month", today)).toBe(false);
  expect(inPeriod("2026-10-31", "month", today)).toBe(false);
  expect(inPeriod("2026-10-01", "quarter", today)).toBe(true);
  expect(inPeriod("2026-09-30", "quarter", today)).toBe(false);
  expect(inPeriod("2025-12-31", "year", today)).toBe(false);
  expect(inPeriod("2020-01-01", "all", today)).toBe(true);
  expect(inPeriod("not-a-date", "month", today)).toBe(false);
});
test("period invoiced counts issued invoices by issue date per currency, reports drafts apart and skips voids and quotes", () => {
  const rows = [
    issued({ id: 1, issue_date: "2026-11-02", total_minor: 100 }),
    issued({ id: 2, issue_date: "2026-10-30", total_minor: 40 }),
    issued({
      id: 3,
      issue_date: "2026-11-03",
      total_minor: 7,
      status: "draft",
    }),
    issued({
      id: 4,
      issue_date: "2026-11-04",
      total_minor: 999,
      status: "void",
    }),
    issued({ id: 5, issue_date: "2026-11-05", kind: "quote", total_minor: 55 }),
    issued({
      id: 6,
      issue_date: "2026-11-06",
      currency: "KWD",
      total_minor: 3000,
    }),
  ];
  const month = periodInvoiced(rows, "USD", "month", today);
  expect(month).toEqual([
    { currency: "KWD", invoiced: 3000, count: 1, draft: 0, draftCount: 0 },
    { currency: "USD", invoiced: 100, count: 1, draft: 7, draftCount: 1 },
  ]);
  expect(
    periodInvoiced(rows, "USD", "quarter", today).find(
      (g) => g.currency === "USD",
    ),
  ).toMatchObject({ invoiced: 140, count: 2 });
  expect(periodInvoiced([], "USD", "month", today)).toEqual([
    { currency: "USD", invoiced: 0, count: 0, draft: 0, draftCount: 0 },
  ]);
});
test("monthly series covers the last six months oldest first, per currency, excluding drafts and voids", () => {
  const series = monthlyInvoiced(
    [
      issued({ id: 1, issue_date: "2026-11-02", total_minor: 100 }),
      issued({ id: 2, issue_date: "2026-11-20", total_minor: 50 }),
      issued({ id: 3, issue_date: "2026-06-01", total_minor: 9 }),
      issued({ id: 4, issue_date: "2026-05-31", total_minor: 8 }),
      issued({ id: 5, issue_date: "2026-11-02", status: "draft" }),
      issued({ id: 6, issue_date: "2026-11-02", status: "void" }),
      issued({
        id: 7,
        issue_date: "2026-09-01",
        currency: "KWD",
        total_minor: 5,
      }),
    ],
    "USD",
    today,
  );
  expect(series.map((s) => s.currency)).toEqual(["KWD", "USD"]);
  const usd = series.find((s) => s.currency === "USD")!;
  expect(usd.points.map((p) => p.month)).toEqual([
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10",
    "2026-11",
  ]);
  expect(usd.points.map((p) => p.minor)).toEqual([9, 0, 0, 0, 0, 150]);
  expect(monthlyInvoiced([], "USD", today)).toEqual([]);
});
