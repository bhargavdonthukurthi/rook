import { test, expect } from "vitest";
import { payslipSpec } from "./payslip-page";
import { payslipSchema } from "./model";

const row = payslipSchema.parse({
  id: 9,
  org_id: 21,
  payroll_run_id: 1,
  employee_id: 7,
  employee_name: "Ada",
  employee_code: "E-7",
  employee_role: "Welder",
  department: "Site",
  payslip_number: "PS-9",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-05",
  currency: "KWD",
  status: "PAID",
  regular_hours: 7.25,
  overtime_hours: 1.5,
  basic_salary_minor: 15000,
  gross_pay_minor: 15000,
  total_deductions_minor: 2655,
  reimbursements_minor: 0,
  net_pay_minor: 12345,
  line_items: [
    {
      category: "EARNING",
      name: "Salary",
      amount_minor: 15000,
      quantity: 7.25,
      unit: "hours",
      rate_source: "AGREEMENT",
      rule_used: "hourly",
      source_type: "AGREEMENT",
      source_ids: [3],
      work_dates: ["2026-10-02", "2026-10-03"],
    },
  ],
});
const org = { id: 21, name: "Alpha", currency: "KWD" };
const texts = () =>
  payslipSpec(org, row)
    .blocks.filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text);

test("payslip PDF formats dates and hours for the employee", () => {
  const all = texts().join("\n");
  expect(all).toContain("Oct 1, 2026 to Oct 31, 2026");
  expect(all).toContain("Pay date: Nov 5, 2026");
  expect(all).toContain("7.25 h regular / 1.5 h overtime");
  expect(all).not.toMatch(/\d{4}-\d{2}-\d{2}/);
});

test("payslip PDF drops the internal rate, rule and source trace", () => {
  const all = texts().join("\n");
  expect(all).not.toMatch(/Rate source|Rule:|Source:|Work dates|AGREEMENT/);
  expect(all).toContain("Earnings");
  expect(all).not.toContain("EARNING");
});
