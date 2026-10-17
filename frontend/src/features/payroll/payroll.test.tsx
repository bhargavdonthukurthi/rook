import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { writeRecovery } from "../employee-finance/recovery";
import { coreSetup } from "../../test/core-fixtures";
export const run = {
  id: 1,
  org_id: 21,
  run_number: "PAY-1",
  title: "October Payroll",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-05",
  currency: "KWD",
  status: "APPROVED",
  total_net_minor: 12345,
  total_gross_minor: 15000,
  total_deductions_minor: 2655,
  total_reimbursements_minor: 0,
  employees_count: 1,
  meta_json: { unknown: 1 },
  exceptions: [],
  overrides: [],
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
function handlers(status = "APPROVED") {
  server.use(
    http.get(`${base}/organizations/:org/payroll-runs`, () =>
      HttpResponse.json([{ ...run, status }]),
    ),
    http.get(`${base}/organizations/:org/payroll-runs/:id`, () =>
      HttpResponse.json({ ...run, status }),
    ),
    http.get(`${base}/organizations/:org/payslips`, () =>
      HttpResponse.json([]),
    ),
  );
}
test("uncertain payout cannot be submitted twice or reopened through remount while server still shows approved", async () => {
  handlers();
  let calls = 0;
  server.use(
    http.post(`${base}/organizations/21/payroll-runs/1/pay`, () => {
      calls++;
      return HttpResponse.error();
    }),
  );
  const { user, router } = await coreSetup("/org/21/payroll/1", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Disburse payroll" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payout" }));
  await screen.findByText(/The payout outcome is uncertain/i);
  expect(calls).toBe(1);
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await user.click(screen.getByRole("button", { name: "Review server state" }));
  await screen.findByText(/Payout remains blocked/i);
  expect(
    screen.queryByRole("button", { name: "Disburse payroll" }),
  ).not.toBeInTheDocument();
  await router.navigate("/org/21/payroll");
  await user.click(
    await screen.findByRole("link", { name: "October Payroll" }),
  );
  await screen.findByText(/outcome is uncertain/i);
  expect(calls).toBe(1);
});
test("members calculate without approval controls and selected override IDs use authoritative type field", async () => {
  handlers("CALCULATED");
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/1`, () =>
      HttpResponse.json({
        ...run,
        status: "CALCULATED",
        exceptions: [
          {
            type: "UNAPPROVED_HOURS",
            employee_id: 7,
            employee_name: "Ada",
            message: "Review hours",
            entry_ids: [4, 5],
          },
          {
            type: "MISSING_TIMESHEET_HOURS",
            message: "Missing",
            entry_ids: [],
          },
        ],
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1", "member", [
    "employees",
  ]);
  await screen.findByRole("button", { name: "Calculate payroll" });
  expect(
    screen.queryByRole("button", { name: "Approve payroll" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Override unapproved hours" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit payroll" }));
  expect(
    within(screen.getByRole("dialog")).getByLabelText("Currency"),
  ).toHaveValue("KWD");
});
test("viewer sees persisted payroll amounts without mutation controls", async () => {
  handlers();
  await coreSetup("/org/21/payroll", "viewer", ["employees"]);
  await screen.findByRole("link", { name: "October Payroll" });
  expect(screen.getByText(/12.345/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "New payroll run" }),
  ).not.toBeInTheDocument();
});

test("payroll list summarizes paid amounts separately for each currency and refreshes persisted runs", async () => {
  let calls = 0;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () => {
      calls++;
      return HttpResponse.json([
        { ...run, status: "PAID" },
        { ...run, id: 2, status: "PAID", currency: "JPY", total_net_minor: 25 },
        { ...run, id: 3, status: "CALCULATED" },
        { ...run, id: 4, status: "APPROVED" },
      ]);
    }),
  );
  const { user } = await coreSetup("/org/21/payroll", "owner", ["employees"]);
  await screen.findByText("Disbursed net pay");
  const summary = screen.getByRole("region", { name: "Payroll summary" });
  expect(within(summary).getByText(/12\.345/)).toBeVisible();
  expect(within(summary).getByText(/25/)).toBeVisible();
  expect(within(summary).getByText("Pending review")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Refresh payroll runs" }),
  );
  expect(calls).toBe(2);
});

test("an idempotent command still processing on server keeps payout blocked through dialog remount", async () => {
  handlers();
  server.use(
    http.post(`${base}/organizations/21/payroll-runs/1/pay`, () =>
      HttpResponse.json(
        {
          detail:
            "A request with this Idempotency-Key is still being processed",
        },
        { status: 409 },
      ),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees"]);
  await user.click(
    await screen.findByRole("button", { name: "Disburse payroll" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payout" }));
  expect(
    await screen.findByText(/The payout outcome is uncertain/),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(
    screen.queryByRole("button", { name: "Disburse payroll" }),
  ).not.toBeInTheDocument();
});

test("payroll refresh exposes partially repaid advance remaining while preserving the backend summary omission", async () => {
  let paid = false;
  const worker = {
    id: 7,
    org_id: 21,
    name: "Ada Worker",
    joining_date: "2026-01-01",
    status: "Active",
    currency: "KWD",
    pii_masked: true,
    salary: null,
  };
  server.use(
    http.get(`${base}/organizations/21/employees`, () =>
      HttpResponse.json([worker]),
    ),
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json(worker),
    ),
    http.get(`${base}/organizations/21/payroll-runs/1`, () =>
      HttpResponse.json({ ...run, status: paid ? "PAID" : "APPROVED" }),
    ),
    http.get(`${base}/organizations/21/payslips`, () => HttpResponse.json([])),
    http.post(`${base}/organizations/21/payroll-runs/1/pay`, () => {
      paid = true;
      return HttpResponse.json({ ...run, status: "PAID" });
    }),
    http.get(`${base}/organizations/21/advances`, () =>
      HttpResponse.json([
        {
          id: 1,
          employee_id: 7,
          advance_number: "ADV-PAY",
          currency: "KWD",
          amount_minor: 10000,
          repaid_amount_minor: paid ? 2500 : 0,
          status: paid ? "PARTIALLY_REPAID" : "DISBURSED",
          meta_json: {},
        },
      ]),
    ),
    http.get(`${base}/organizations/21/loans`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/reimbursements`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/employees/7/financial-summary`, () =>
      HttpResponse.json({
        employee_id: 7,
        total_advance_balance_minor: paid ? 0 : 10000,
        active_advances_count: paid ? 0 : 1,
        total_loan_balance_minor: 0,
        active_loans_count: 0,
        total_pending_reimbursement_minor: 0,
        pending_reimbursements_count: 0,
        net_receivable_minor: paid ? 0 : 10000,
        pending_requests_count: 0,
      }),
    ),
    http.get(`${base}/organizations/21/employees/7/ledger`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user, router } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Financial hub" }),
  );
  await screen.findByText("Advances balance");
  await router.navigate("/org/21/payroll/1");
  await user.click(
    await screen.findByRole("button", { name: "Disburse payroll" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payout" }));
  await screen.findByText("Paid");
  await router.navigate("/org/21/employees/7");
  await user.click(
    await screen.findByRole("button", { name: "Financial hub" }),
  );
  expect(
    await screen.findByText(/The summary excludes partially repaid advances/),
  ).toBeVisible();
  expect(
    screen.getByText("Advances balance").nextElementSibling,
  ).toHaveTextContent("0.000");
  await user.click(screen.getByRole("button", { name: "Advances" }));
  await user.click(await screen.findByText("View details ADV-PAY"));
  expect(screen.getByText(/^Remaining:/)).toHaveTextContent("7.500");
  expect(screen.queryByRole("button", { name: "Repay ADV-PAY" })).toBeNull();
});

test("uncertain create survives remount and failed reads until a fresh unfiltered persisted review allows a new intentional run", async () => {
  const rows: Record<string, unknown>[] = [];
  let readsFail = false;
  let calls = 0;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      readsFail
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(rows),
    ),
    http.post(`${base}/organizations/21/payroll-runs`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls++;
      const saved = { ...run, ...body, id: calls, status: "DRAFT" };
      rows.push(saved);
      if (calls === 1) {
        readsFail = true;
        return HttpResponse.error();
      }
      return HttpResponse.json(saved);
    }),
  );
  const { user, router } = await coreSetup("/org/21/payroll", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "New payroll run" }),
  );
  await user.clear(screen.getByLabelText(/^Payroll title/));
  await user.type(screen.getByLabelText(/^Payroll title/), "Uncertain run");
  await user.click(screen.getByRole("button", { name: "Save payroll" }));
  await screen.findByText(/The save outcome is uncertain/);
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await router.navigate("/org/21/team");
  await router.navigate("/org/21/payroll");
  expect(
    await screen.findByRole("button", { name: "New payroll run" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Refresh payroll runs" }),
  );
  expect(
    screen.getByRole("button", { name: "New payroll run" }),
  ).toBeDisabled();
  readsFail = false;
  await user.click(
    screen.getByRole("button", { name: "Refresh payroll runs" }),
  );
  await screen.findByRole("link", { name: "Uncertain run" });
  expect(screen.getByRole("button", { name: "New payroll run" })).toBeEnabled();
  expect(calls).toBe(1);
  await user.click(screen.getByRole("button", { name: "New payroll run" }));
  await user.clear(screen.getByLabelText(/^Payroll title/));
  await user.type(
    screen.getByLabelText(/^Payroll title/),
    "Intentional new run",
  );
  await user.click(screen.getByRole("button", { name: "Save payroll" }));
  await screen.findByRole("link", { name: "Intentional new run" });
  expect(calls).toBe(2);
  expect(rows.filter((row) => row.title === "Uncertain run")).toHaveLength(1);
});

test("payroll collection reads started before a write cannot acknowledge its later settled outcome", async () => {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let held = true;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, async () => {
      if (held) {
        entered();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return HttpResponse.json([run]);
    }),
  );
  const { user, store } = await coreSetup("/org/21/payroll", "owner", [
    "employees",
  ]);
  await started;
  const recovery = writeRecovery(store, store.capture(21), "payroll:create");
  await act(async () => {
    recovery.begin();
    recovery.settled([
      { operation: { kind: "save", label: "save" }, ok: false },
    ]);
    release();
  });
  await screen.findByRole("link", { name: "October Payroll" });
  expect(
    screen.getByRole("button", { name: "New payroll run" }),
  ).toBeDisabled();
  held = false;
  await user.click(
    screen.getByRole("button", { name: "Refresh payroll runs" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "New payroll run" }),
    ).toBeEnabled(),
  );
});

test("payroll list run and payslip use shared calendar dates and override timestamp presentation", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/1`, () =>
      HttpResponse.json({
        ...run,
        payment_reference: "REF",
        paid_date: "2026-11-06",
        overrides: [
          {
            reason: "Accepted",
            entry_ids: [4],
            user_id: 1,
            timestamp: "2026-10-17 08:30:00",
          },
        ],
      }),
    ),
    http.get(`${base}/organizations/21/payslips/9`, () =>
      HttpResponse.json({
        id: 9,
        org_id: 21,
        payroll_run_id: 1,
        employee_id: 7,
        employee_name: "Ada",
        payslip_number: "PS-9",
        period_start: run.period_start,
        period_end: run.period_end,
        pay_date: run.pay_date,
        currency: "KWD",
        status: "PAID",
        gross_pay_minor: 15000,
        total_deductions_minor: 2655,
        reimbursements_minor: 0,
        net_pay_minor: 12345,
        line_items: [
          {
            category: "EARNING",
            name: "Salary",
            amount_minor: 15000,
            work_dates: ["2026-10-02", "2026-10-03"],
          },
        ],
      }),
    ),
  );
  const { user, router } = await coreSetup("/org/21/payroll", "owner", [
    "employees",
  ]);
  await screen.findByRole("link", { name: "October Payroll" });
  expect(document.querySelector('time[datetime="2026-10-01"]')).toBeVisible();
  expect(document.querySelector('time[datetime="2026-10-31"]')).toBeVisible();
  await user.click(screen.getByRole("link", { name: "October Payroll" }));
  await screen.findByText(/Override by user/);
  for (const value of [
    run.period_start,
    run.period_end,
    run.pay_date,
    "2026-11-06",
    "2026-10-17T08:30:00Z",
  ])
    expect(document.querySelector(`time[datetime="${value}"]`)).toBeVisible();
  await act(async () => router.navigate("/org/21/payroll/1/payslips/9"));
  await screen.findByRole("heading", { name: "PS-9" });
  for (const value of [
    run.period_start,
    run.period_end,
    run.pay_date,
    "2026-10-02",
    "2026-10-03",
  ])
    expect(document.querySelector(`time[datetime="${value}"]`)).toBeVisible();
});
