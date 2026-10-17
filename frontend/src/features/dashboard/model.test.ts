import { expect, test } from "vitest";
import { documentRowSchema } from "../documents/model";
import { groupedInvoiceMetrics, maturedRetentions } from "./model";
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
test("source UTC created month includes draft but excludes void, previous month and quote; retention requires paid_retention held", () => {
  expect(
    groupedInvoiceMetrics(
      [
        row({}),
        row({ id: 2, status: "void", total_minor: 900 }),
        row({ id: 3, created_at: "2026-10-31T23:59:59Z", total_minor: 800 }),
        row({ id: 4, kind: "quote", total_minor: 700 }),
        row({ id: 5, status: "paid_retention", total_minor: 50 }),
        row({
          id: 6,
          status: "paid_retention",
          retention_status: "released",
          total_minor: 20,
        }),
        row({ id: 7, status: "open", total_minor: 10 }),
      ],
      "USD",
      now,
    ),
  ).toEqual([{ currency: "USD", month: 203, held: 12 }]);
});
test("0/2/3 exponent groups preserve saved minors; never combine currencies or use rounded major values", () => {
  expect(
    groupedInvoiceMetrics(
      [
        row({ currency: "JPY", total_minor: 123, total: 999 }),
        row({ currency: "USD", total_minor: 123, total: 999 }),
        row({ currency: "KWD", total_minor: 123, total: 999 }),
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
