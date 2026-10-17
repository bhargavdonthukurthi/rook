import { test, expect } from "vitest";
import {
  payrollActions,
  runDefaults,
  overridePayload,
  payrollRunSchema,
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
