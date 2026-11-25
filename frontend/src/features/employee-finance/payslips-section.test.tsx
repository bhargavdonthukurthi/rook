import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

const employee = {
  id: 7,
  name: "Ada Worker",
  joining_date: "2026-01-01",
  status: "Active",
  currency: "KWD",
  pii_masked: true,
  salary: null,
};
const slip = (over: Record<string, unknown>) => ({
  org_id: 21,
  employee_id: 7,
  payslip_number: "PS-9",
  employee_name: "Ada Worker",
  employee_code: "EMP-7",
  employee_role: "Engineer",
  department: "Engineering",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-01",
  currency: "KWD",
  status: "PAID",
  notes: "",
  gross_pay_minor: 15000,
  total_deductions_minor: 2655,
  reimbursements_minor: 0,
  net_pay_minor: 12345,
  ...over,
});

let slips: Record<string, unknown>[];
function setup() {
  slips = [];
  server.use(
    http.get(`${base}/organizations/:org/members`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([employee]),
    ),
    http.get(`${base}/organizations/:org/employees/:id`, ({ params }) =>
      HttpResponse.json({ ...employee, id: Number(params.id) }),
    ),
    http.get(`${base}/organizations/:org/employees/:id/assignments`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/documents`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/attachments`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/compensations`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/pay-groups`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/payslips`, () =>
      HttpResponse.json(slips),
    ),
    http.get(
      `${base}/organizations/:org/employees/:id/financial-summary`,
      () =>
        HttpResponse.json({
          total_advance_balance_minor: 0,
          total_loan_balance_minor: 0,
          total_pending_reimbursement_minor: 0,
          active_advances_count: 0,
          active_loans_count: 0,
          pending_reimbursements_count: 0,
          net_receivable_minor: 0,
          pending_requests_count: 0,
        }),
    ),
    http.get(`${base}/organizations/:org/employees/:id/ledger`, () =>
      HttpResponse.json([]),
    ),
    ...["advances", "loans", "reimbursements"].map((kind) =>
      http.get(`${base}/organizations/:org/${kind}`, () =>
        HttpResponse.json([]),
      ),
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function openPayslips() {
  const app = await coreSetup("/org/21/employees/7", "owner", ["employees"]);
  await app.user.click(
    await screen.findByRole("tab", { name: "Financial Hub" }),
  );
  await app.user.click(screen.getByRole("tab", { name: "Payslips" }));
  return app;
}

test("payslip history lists slips newest-first with status and deep links to the payslip page", async () => {
  setup();
  // Backend order: period_end DESC, id DESC.
  slips = [
    slip({ id: 32, payroll_run_id: 10, payslip_number: "PS-10", status: "DRAFT", period_start: "2026-11-01", period_end: "2026-11-30", pay_date: "2026-12-01", net_pay_minor: 1000 }),
    slip({ id: 31, payroll_run_id: 9, payslip_number: "PS-9" }),
  ];
  await openPayslips();
  const table = await screen.findByRole("table", {
    name: "Employee payslips",
  });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  const [newest, older] = rows as [HTMLElement, HTMLElement];
  expect(newest).toHaveTextContent("PS-10");
  expect(older).toHaveTextContent("PS-9");
  expect(newest).toHaveTextContent("Draft");
  expect(older).toHaveTextContent("Paid");
  // Money renders through the shared formatter: 12345 minor in KWD (3 decimals).
  expect(older).toHaveTextContent("12.345");
  const link = within(older).getByRole("link", { name: "PS-9" });
  expect(link).toHaveAttribute("href", "/org/21/payroll/9/payslips/31");
});

test("payslip history shows its empty state when no run has been calculated", async () => {
  setup();
  await openPayslips();
  expect(await screen.findByText("No payslips yet")).toBeVisible();
  expect(
    screen.getByText(/Payslips appear here once a pay run is calculated/),
  ).toBeVisible();
});
