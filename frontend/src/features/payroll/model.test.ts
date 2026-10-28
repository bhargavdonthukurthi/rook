import { test, expect } from "vitest";
import {
  payrollActions,
  runDefaults,
  overridePayload,
  payrollRunSchema,
  disbursedNetForYear,
  disbursementYear,
  exceptionLabel,
  exceptionCounts,
  resolveEntries,
  lineQuantityText,
  formatDateOnly,
  type PayrollRun,
} from "./model";
test("default run follows local month bounds and next month fifth, including December rollover", () => {
  expect(runDefaults("KWD", "2026-12-16")).toMatchObject({
    title: "December 2026 Payroll",
    period_start: "2026-12-01",
    period_end: "2026-12-31",
    pay_date: "2027-01-05",
    currency: "KWD",
  });
});
test("only managers approve/pay/cancel/delete while members calculate and viewer reads", () => {
  expect(payrollActions("APPROVED", "member")).toEqual([]);
  expect(payrollActions("APPROVED", "admin")).toEqual(["pay", "cancel"]);
  expect(payrollActions("CALCULATED", "member")).toEqual(["edit", "calculate"]);
  expect(payrollActions("PAID", "owner")).toEqual([]);
  expect(payrollActions("DRAFT", "viewer")).toEqual([]);
});
test("override only passes selected unapproved entry IDs with explicit reason", () => {
  const ex = [
    { type: "UNAPPROVED_HOURS", entry_ids: [1, 2] },
    { type: "MISSING_AGREEMENT", entry_ids: [3] },
  ];
  expect(overridePayload(ex, [2], "Reviewed")).toEqual({
    override_entry_ids: [2],
    override_reason: "Reviewed",
  });
  expect(() => overridePayload(ex, [3], "Reviewed")).toThrow();
  expect(() => overridePayload(ex, [1], " ")).toThrow();
});
test("unsafe money never becomes a persisted payroll total", () => {
  expect(() =>
    payrollRunSchema.parse({
      id: 1,
      org_id: 21,
      title: "Run",
      period_start: "2026-01-01",
      period_end: "2026-01-31",
      pay_date: "2026-02-05",
      total_net_minor: 9007199254740992,
    }),
  ).toThrow();
});

const paid = (over: Record<string, unknown>): PayrollRun =>
  payrollRunSchema.parse({
    id: 1,
    org_id: 21,
    title: "Run",
    period_start: "2026-01-01",
    period_end: "2026-01-31",
    pay_date: "2026-02-05",
    status: "PAID",
    currency: "KWD",
    total_net_minor: 1000,
    ...over,
  });
test("disbursed net pay only counts paid runs in the requested year and never mixes currencies", () => {
  const runs = [
    paid({ id: 1, paid_date: "2026-03-01", total_net_minor: 1000 }),
    paid({ id: 2, paid_date: "2026-12-31", total_net_minor: 500 }),
    // Paid in 2025 although scheduled for 2026: excluded from 2026.
    paid({ id: 3, paid_date: "2025-12-30", total_net_minor: 7000 }),
    // No paid date: the scheduled pay date decides.
    paid({
      id: 4,
      paid_date: null,
      pay_date: "2026-02-05",
      total_net_minor: 250,
    }),
    paid({
      id: 5,
      paid_date: null,
      pay_date: "2025-02-05",
      total_net_minor: 9000,
    }),
    paid({
      id: 6,
      currency: "JPY",
      paid_date: "2026-05-05",
      total_net_minor: 25,
    }),
    paid({
      id: 7,
      status: "APPROVED",
      paid_date: "2026-05-05",
      total_net_minor: 4000,
    }),
  ];
  expect(disbursedNetForYear(runs, 2026)).toEqual([
    { currency: "KWD", minor: 1750 },
    { currency: "JPY", minor: 25 },
  ]);
  expect(disbursedNetForYear(runs, 2025)).toEqual([
    { currency: "KWD", minor: 16000 },
  ]);
  expect(disbursedNetForYear(runs, 2024)).toEqual([]);
});
test("a currency total beyond the safe-integer limit is reported instead of thrown", () => {
  const big = 9007199254740991;
  expect(
    disbursedNetForYear(
      [
        paid({ id: 1, paid_date: "2026-01-02", total_net_minor: big }),
        paid({ id: 2, paid_date: "2026-01-03", total_net_minor: big }),
      ],
      2026,
    ),
  ).toEqual([{ currency: "KWD", minor: null }]);
});
test("disbursement year falls back to the pay date and rejects unusable text", () => {
  expect(
    disbursementYear({ paid_date: "2026-03-01", pay_date: "2025-01-01" }),
  ).toBe(2026);
  expect(
    disbursementYear({ paid_date: undefined, pay_date: "2025-01-01" }),
  ).toBe(2025);
  expect(disbursementYear({ paid_date: null, pay_date: "soon" })).toBeNull();
});
test("exception types read as plain labels and are counted per type", () => {
  expect(exceptionLabel("UNAPPROVED_HOURS")).toBe("Unapproved hours");
  expect(exceptionLabel("SOMETHING_NEW")).toBe("Something new");
  expect(
    exceptionCounts([
      { type: "UNAPPROVED_HOURS" },
      { type: "MISSING_TIMESHEET_HOURS" },
      { type: "UNAPPROVED_HOURS" },
    ]),
  ).toEqual([
    { label: "Unapproved hours", count: 2 },
    { label: "Missing timesheet hours", count: 1 },
  ]);
});
test("entry ids resolve to employee, date and hours and degrade to the exception's employee", () => {
  const sheets = [
    {
      id: 4,
      employee_name: "Ada",
      work_date: "2026-10-05",
      total_hours: 0,
      regular_hours: 6,
      overtime_hours: 1.5,
    },
  ];
  expect(resolveEntries([4, 4, 9], "Fallback", sheets)).toEqual([
    { id: 4, employee: "Ada", date: "2026-10-05", hours: 7.5 },
    { id: 9, employee: "Fallback", date: null, hours: null },
  ]);
  expect(resolveEntries([4], "Fallback", undefined)).toEqual([
    { id: 4, employee: "Fallback", date: null, hours: null },
  ]);
});
test("PDF text helpers format dates and quantities", () => {
  expect(formatDateOnly("2026-10-05")).toBe("Oct 5, 2026");
  expect(formatDateOnly("2026-10-05T08:00:00Z")).toBe("Oct 5, 2026");
  expect(formatDateOnly("not a date")).toBe("not a date");
  expect(lineQuantityText({ quantity: 7.25, unit: "hours" })).toBe("7.25 h");
  expect(lineQuantityText({ quantity: 2, unit: "days" })).toBe("2 days");
  expect(lineQuantityText({ quantity: 1, unit: "" })).toBe("");
});
