import { expect, test } from "vitest";
import { toMinor } from "../../domain/money";
import {
  financeCurrency,
  loanPreview,
  financePayload,
  advanceSchema,
  loanSchema,
  reimbursementSchema,
  financeDefaults,
  financeActions,
  repaymentAmount,
  currencySummary,
  ledgerBalances,
} from "./model";
test("source repeated multiplication floating EMI is informational and zero-rate preview differs from backend floor", () => {
  expect(loanPreview(100.01, 0, 3)).toEqual({ emi: 100.01 / 3, total: 100.01 });
  expect(loanPreview(1000, 12, 12).emi).toBeCloseTo(88.8487886783, 9);
  expect(loanPreview(0, 12, 12)).toEqual({ emi: 0, total: 0 });
  // backend: _calculate_loan_installment(10001,0,3)=3333; not round(preview*100)=3334.
  expect(Math.round(loanPreview(100.01, 0, 3).emi * 100)).toBe(3334);
});
test("finance edit preserves unknown metadata, replaces owned metadata and omits computed EMI and totals", () => {
  const current = loanSchema.parse({
    id: 2,
    employee_id: 7,
    principal_minor: 10001,
    interest_rate: 0,
    term_months: 3,
    currency: "USD",
    meta_json: JSON.stringify({
      unknown: { keep: 1 },
      purpose: "old",
      start_deduction_date: "2026-11-01",
    }),
  });
  const form = financeDefaults("loans", "USD", current, "2026-10-15");
  form.purpose = "new";
  form.start_deduction_date = "";
  const body = financePayload("loans", 7, form, current);
  expect(body).toMatchObject({
    principal_minor: 10001,
    term_months: 3,
    meta_json: {
      unknown: { keep: 1 },
      purpose: "new",
      start_deduction_date: null,
    },
  });
  expect(body).not.toHaveProperty("monthly_installment_minor");
  expect(body).not.toHaveProperty("total_repayable_minor");
});
test.each([
  ["JPY", "125", 125],
  ["USD", "1.25", 125],
  ["KWD", "0.125", 125],
])(
  "currency %s scales values with safe minor units",
  (currency, amount, minor) => {
    const form = financeDefaults("advances", currency, undefined, "2026-10-15");
    form.amount = amount;
    form.purpose = "Travel";
    expect(financePayload("advances", 7, form)).toMatchObject({
      amount_minor: minor,
      currency,
    });
  },
);
test("repayment exact cap and suggested EMI minimum use persisted server values", () => {
  const loan = loanSchema.parse({
    id: 2,
    employee_id: 7,
    principal_minor: 2000,
    balance_minor: 123,
    monthly_installment_minor: 400,
    currency: "KWD",
  });
  expect(repaymentAmount("loans", loan)).toBe(123);
  expect(() =>
    financePayload("advances", 7, {
      ...financeDefaults("advances", "USD"),
      amount: "900719925474099100",
      purpose: "x",
    }),
  ).toThrow();
});
test("role and lifecycle floors follow backend without offering mutation on locked or paid records", () => {
  expect(financeActions("advances", "member", "REQUESTED", 100)).toEqual([]);
  expect(financeActions("advances", "member", undefined, 100)).toEqual([
    "create",
  ]);
  expect(financeActions("loans", "member", undefined, 100)).toEqual([]);
  expect(financeActions("loans", "owner", "ACTIVE", 100)).toEqual(["repay", "delete"]);
  expect(financeActions("reimbursements", "member", "DRAFT", 100)).toEqual([
    "edit",
    "submit",
  ]);
  expect(financeActions("reimbursements", "admin", "SUBMITTED", 100)).toEqual([
    "approve",
    "reject",
    "delete",
  ]);
  expect(financeActions("reimbursements", "admin", "APPROVED", 100)).toEqual([
    "pay",
    "delete",
  ]);
  expect(financeActions("reimbursements", "owner", "PAID", 100)).toEqual(["delete"]);
});
test("currency summary preserves source active predicates and no mixed sums; ledger does not trust mixed server running balance", () => {
  const a = (
    id: number,
    currency: string,
    status: string,
    amount: number,
    repaid = 0,
  ) =>
    advanceSchema.parse({
      id,
      employee_id: 7,
      currency,
      status,
      amount_minor: amount,
      repaid_amount_minor: repaid,
    });
  const l = loanSchema.parse({
    id: 3,
    employee_id: 7,
    currency: "USD",
    status: "ACTIVE",
    principal_minor: 500,
    balance_minor: 200,
  });
  const c = reimbursementSchema.parse({
    id: 4,
    employee_id: 7,
    currency: "USD",
    status: "APPROVED",
    amount_minor: 100,
    expense_date: "2026-10-15",
  });
  expect(
    currencySummary(
      [
        a(1, "USD", "DISBURSED", 200, 50),
        a(2, "JPY", "DISBURSED", 1000),
        a(8, "USD", "REQUESTED", 900),
      ],
      [l],
      [c],
      "KWD",
    ),
  ).toEqual([
    { currency: "USD", advances: 150, loans: 200, claims: 100, net: 250 },
    { currency: "JPY", advances: 1000, loans: 0, claims: 0, net: 1000 },
  ]);
  expect(
    ledgerBalances(
      [
        { currency: "USD", balance_after_minor: 200 },
        { currency: "JPY", balance_after_minor: 1200 },
      ],
      "USD",
    ),
  ).toEqual([null, null]);
});

test.each([
  ["JPY", 125],
  ["KWD", 125],
])(
  "loan edit retains exact stored principal minors for %s even if form state is altered",
  (currency, principal) => {
    const current = loanSchema.parse({
      id: 2,
      employee_id: 7,
      principal_minor: principal,
      currency,
      meta_json: { purpose: "Keep" },
    });
    const form = financeDefaults("loans", currency, current);
    form.amount = "900";
    expect(financePayload("loans", 7, form, current)).toMatchObject({
      principal_minor: principal,
      currency,
    });
  },
);
test("Python tie-to-even loan fixture differs from Dart preview display rounding without using frontend persistence math", () => {
  const preview = loanPreview(0.01, 1800, 1);
  expect(preview.emi).toBeCloseTo(0.025, 15);
  expect(toMinor(preview.emi, 2)).toBe(3);
  const saved = loanSchema.parse({
    id: 2,
    employee_id: 7,
    principal_minor: 1,
    monthly_installment_minor: 2,
  });
  expect(saved.monthly_installment_minor).toBe(2);
});

test("unavailable currency never fabricates USD in financial helpers", () => {
  expect(() => financeCurrency(undefined, "not-a-currency")).toThrow(
    "Financial currency is unavailable",
  );
});

test("metadata-only advance installments survive an unrelated purpose edit from an actual DTO", () => {
  const row = advanceSchema.parse({
    id: 41,
    employee_id: 7,
    amount_minor: 12345,
    currency: "KWD",
    status: "REQUESTED",
    recovery_method: "INSTALLMENTS",
    meta_json: {
      installments_count: 6,
      purpose: "Tools",
      keep: { unknown: true },
    },
  });
  expect("installments_count" in row).toBe(false);
  const form = financeDefaults("advances", "KWD", row);
  expect(form.installments_count).toBe("6");
  form.purpose = "Updated tools";
  expect(financePayload("advances", 7, form, row)).toMatchObject({
    installments_count: 6,
    meta_json: {
      installments_count: 6,
      purpose: "Updated tools",
      keep: { unknown: true },
    },
  });
});
