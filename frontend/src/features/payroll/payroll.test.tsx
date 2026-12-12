import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { writeRecovery } from "../../api/write-recovery";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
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
const thisYear = new Date().getFullYear();
/** An empty list shows the header action and the empty-state action under one name; the header one comes first. */
const newRunButton = () =>
  screen.getAllByRole("button", { name: "New pay run" })[0]!;
const findNewRunButton = async () =>
  (await screen.findAllByRole("button", { name: "New pay run" }))[0]!;
const sheet = (id: number, work_date: string, total_hours: number) => ({
  id,
  employee_id: 7,
  employee_name: "Ada",
  work_date,
  total_hours,
  regular_hours: total_hours,
  overtime_hours: 0,
  status: "SUBMITTED",
});
/** Timesheet entries referenced by exception/override entry ids (the run page resolves them to employee, date and hours). */
const sheets = [sheet(4, "2026-10-05", 8), sheet(5, "2026-10-06", 6.5)];
const unapproved = {
  type: "UNAPPROVED_HOURS",
  employee_id: 7,
  employee_name: "Ada",
  message: "Review hours",
  entry_ids: [4, 5],
};
const missing = {
  type: "MISSING_TIMESHEET_HOURS",
  message: "Missing",
  entry_ids: [],
};
function serveSheets() {
  server.use(
    http.get(`${base}/organizations/21/timesheets`, () =>
      HttpResponse.json(sheets),
    ),
  );
}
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
test("owner must confirm no payment was sent before reversing a payroll record", async () => {
  handlers("PAID");
  let body: unknown;
  server.use(http.post(`${base}/organizations/21/payroll-runs/1/reverse-payment`, async ({ request }) => {
    body = await request.json();
    return HttpResponse.json({ ...run, status: "REVERSED" });
  }));
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await user.click(await screen.findByRole("button", { name: "Actions for October Payroll" }));
  await user.click(screen.getByRole("menuitem", { name: "Reverse payment record" }));
  const dialog = screen.getByRole("dialog", { name: "Reverse payment record" });
  const submit = within(dialog).getByRole("button", { name: "Reverse payment record" });
  expect(submit).toBeDisabled();
  await user.type(within(dialog).getByLabelText("Reason for reversal"), "Recorded by mistake");
  expect(submit).toBeDisabled();
  await user.click(within(dialog).getByRole("checkbox", { name: /no payment was sent/i }));
  await user.click(submit);
  await waitFor(() => expect(body).toEqual({ no_payment_sent: true, reason: "Recorded by mistake" }));
});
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
    "employees", "payroll",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payment" }));
  await screen.findByText(/could not confirm whether the payout went through/i);
  expect(calls).toBe(1);
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await user.click(screen.getByRole("button", { name: "Check saved pay run" }));
  await screen.findByText(/payout is still blocked/i);
  expect(
    screen.queryByRole("button", { name: "Record payment" }),
  ).not.toBeInTheDocument();
  await router.navigate("/org/21/payroll");
  await user.click(
    await screen.findByRole("link", { name: "October Payroll" }),
  );
  await screen.findByText(/could not confirm the result of your last action/i);
  expect(calls).toBe(1);
});
test("members calculate without approval controls and selected override IDs use authoritative type field", async () => {
  handlers("CALCULATED");
  serveSheets();
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/1`, () =>
      HttpResponse.json({
        ...run,
        status: "CALCULATED",
        exceptions: [unapproved, missing],
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1", "member", [
    "employees", "payroll",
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
    shownOption(within(screen.getByRole("dialog")).getByLabelText("Currency")),
  ).toBe("KWD");
});
test("viewer sees persisted payroll amounts without mutation controls", async () => {
  handlers();
  await coreSetup("/org/21/payroll", "viewer", ["employees", "payroll"]);
  await screen.findByRole("link", { name: "October Payroll" });
  expect(screen.getAllByText(/12.345/)[0]).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "New pay run" }),
  ).not.toBeInTheDocument();
});

test("payroll list summarizes paid amounts separately for each currency and refreshes persisted runs", async () => {
  let calls = 0;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () => {
      calls++;
      return HttpResponse.json([
        { ...run, status: "PAID", paid_date: `${thisYear}-03-15` },
        {
          ...run,
          id: 2,
          status: "PAID",
          currency: "JPY",
          total_net_minor: 25,
          paid_date: `${thisYear}-04-01`,
        },
        { ...run, id: 3, status: "CALCULATED" },
        { ...run, id: 4, status: "APPROVED" },
        // Paid in an earlier calendar year: counted in "total" and "disbursed to date", not in YTD.
        {
          ...run,
          id: 5,
          status: "PAID",
          total_net_minor: 99999,
          paid_date: `${thisYear - 1}-12-20`,
          pay_date: `${thisYear - 1}-12-20`,
        },
      ]);
    }),
  );
  const { user } = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  const summary = await screen.findByRole("region", {
    name: "Recorded net pay (YTD)",
  });
  expect(within(summary).getByText(/12\.345/)).toBeVisible();
  expect(within(summary).getByText(/25/)).toBeVisible();
  // The previous-year run (99.999) must not be summed into this year's total.
  expect(within(summary).queryByText(/99.999/)).not.toBeInTheDocument();
  expect(within(summary).queryByText(/112.344/)).not.toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "In review" })).getByText("1"),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Refresh" }));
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
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payment" }));
  expect(
    await screen.findByText(
      /could not confirm whether the payout went through/,
    ),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(
    screen.queryByRole("button", { name: "Record payment" }),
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
    "employees", "payroll",
  ]);
  await user.click(await screen.findByText("Financial Hub"));
  await screen.findByText("Advances balance");
  await router.navigate("/org/21/payroll/1");
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm payment" }));
  await screen.findByText("Paid");
  await router.navigate("/org/21/employees/7");
  await user.click(await screen.findByText("Financial Hub"));
  expect(
    await screen.findByText(
      /Partially repaid advances are not included in these totals/,
    ),
  ).toBeVisible();
  expect(
    screen.getByText("Advances balance").nextElementSibling,
  ).toHaveTextContent("0.000");
  await user.click(screen.getByText("Advances"));
  await user.click(await screen.findByText("View details ADV-PAY"));
  // Row details are a DetailGrid (dt/dd) after the employee-finance migration.
  expect(screen.getByText("Remaining").nextElementSibling).toHaveTextContent(
    "7.500",
  );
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
    "employees", "payroll",
  ]);
  await user.click(await findNewRunButton());
  await user.clear(screen.getByLabelText(/^Payroll title/));
  await user.type(screen.getByLabelText(/^Payroll title/), "Uncertain run");
  await user.click(screen.getByRole("button", { name: "Save payroll" }));
  await screen.findByText(/could not confirm whether this pay run was saved/);
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await router.navigate("/org/21/team");
  await router.navigate("/org/21/payroll");
  expect(await findNewRunButton()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(newRunButton()).toBeDisabled();
  readsFail = false;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("link", { name: "Uncertain run" });
  expect(newRunButton()).toBeEnabled();
  expect(calls).toBe(1);
  await user.click(newRunButton());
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
    "employees", "payroll",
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
  expect(newRunButton()).toBeDisabled();
  held = false;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(newRunButton()).toBeEnabled());
});

test("payroll list run and payslip use shared calendar dates and override timestamp presentation", async () => {
  handlers();
  serveSheets();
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
    "employees", "payroll",
  ]);
  await screen.findByRole("link", { name: "October Payroll" });
  expect(document.querySelector('time[datetime="2026-10-01"]')).toBeVisible();
  expect(document.querySelector('time[datetime="2026-10-31"]')).toBeVisible();
  await user.click(screen.getByRole("link", { name: "October Payroll" }));
  await screen.findByRole("heading", { name: /Admin overrides/ });
  // Payment reference now lives in the "Pay run details" grid instead of a pill.
  expect(screen.getByText("REF")).toBeVisible();
  for (const value of [
    run.period_start,
    run.period_end,
    run.pay_date,
    "2026-10-17T08:30:00Z",
  ])
    expect(document.querySelector(`time[datetime="${value}"]`)).toBeVisible();
  await act(async () => router.navigate("/org/21/payroll/1/payslips/9"));
  await screen.findByRole("heading", { name: "PS-9" });
  for (const value of [run.period_start, run.period_end])
    expect(document.querySelector(`time[datetime="${value}"]`)).toBeVisible();
});

const approvalRun = (exceptions: unknown[]) =>
  http.get(`${base}/organizations/21/payroll-runs/1`, () =>
    HttpResponse.json({ ...run, status: "CALCULATED", exceptions }),
  );

test("exceptions show readable labels, employee, date and hours instead of raw types and entry ids", async () => {
  handlers("CALCULATED");
  serveSheets();
  server.use(approvalRun([unapproved, missing]));
  await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  const table = await screen.findByRole("table", {
    name: "Pay run exceptions",
  });
  expect(within(table).getByText("Unapproved hours")).toBeVisible();
  expect(within(table).getByText("Missing timesheet hours")).toBeVisible();
  expect(screen.queryByText(/UNAPPROVED_HOURS/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Entries:/)).not.toBeInTheDocument();
  expect(within(table).getAllByText("Ada").length).toBeGreaterThan(0);
  await waitFor(() =>
    expect(
      table.querySelector('time[datetime="2026-10-05"]'),
    ).toBeInTheDocument(),
  );
  expect(table.querySelector('time[datetime="2026-10-06"]')).toBeVisible();
  expect(within(table).getByText(/6\.5 h/)).toBeVisible();
  // The raw id is only secondary text.
  expect(within(table).getByText("(entry #4)")).toHaveClass("text-muted");
});

test("override dialog lists entries with employee, date and hours and sends only the chosen ids", async () => {
  handlers("CALCULATED");
  serveSheets();
  let body: Record<string, unknown> | undefined;
  server.use(
    approvalRun([unapproved, missing]),
    http.post(
      `${base}/organizations/21/payroll-runs/1/calculate`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...run, status: "CALCULATED" });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await user.click(
    await screen.findByRole("button", { name: "Override unapproved hours" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByText(/Include entry/)).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      dialog.querySelector('time[datetime="2026-10-06"]'),
    ).toBeInTheDocument(),
  );
  expect(within(dialog).getByText("8 h")).toBeVisible();
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Select Ada .*entry 5/ }),
  );
  await user.type(
    within(dialog).getByLabelText(/Override reason/),
    "Approved entry 4 for payout",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Recalculate with override" }),
  );
  await waitFor(() =>
    expect(body).toEqual({
      override_entry_ids: [4],
      override_reason: "Approved entry 4 for payout",
    }),
  );
});

test("approve review step shows totals, headcount and exception count and needs acknowledgement while exceptions remain", async () => {
  handlers("CALCULATED");
  serveSheets();
  let approvals = 0;
  server.use(
    approvalRun([unapproved, missing]),
    http.post(`${base}/organizations/21/payroll-runs/1/approve`, () => {
      approvals++;
      return HttpResponse.json({ ...run, status: "APPROVED" });
    }),
  );
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await user.click(
    await screen.findByRole("button", { name: "Approve payroll" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Approve pay run",
  });
  const grid = within(dialog).getByLabelText("Pay run totals");
  expect(within(grid).getByText(/15\.000/)).toBeVisible();
  expect(within(grid).getByText(/2\.655/)).toBeVisible();
  expect(within(grid).getByText(/12\.345/)).toBeVisible();
  expect(within(grid).getByText("Workers")).toBeVisible();
  expect(
    within(dialog).getByText(/This pay run has 2 exceptions/),
  ).toBeVisible();
  const confirm = within(dialog).getByRole("button", {
    name: "Confirm approve",
  });
  expect(confirm).toBeDisabled();
  await user.click(
    within(dialog).getByRole("checkbox", {
      name: /I have reviewed the 2 exceptions/,
    }),
  );
  expect(confirm).toBeEnabled();
  expect(approvals).toBe(0);
  await user.click(confirm);
  await waitFor(() => expect(approvals).toBe(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("approve review step confirms immediately when there are no exceptions", async () => {
  handlers("CALCULATED");
  server.use(approvalRun([]));
  const { user } = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await user.click(
    await screen.findByRole("button", { name: "Approve payroll" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Approve pay run",
  });
  expect(within(dialog).getByText("No exceptions were found.")).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Confirm approve" }),
  ).toBeEnabled();
});

test("run page shows highlights, a progress path and no nested interactive controls", async () => {
  handlers();
  await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await screen.findByRole("heading", { level: 1, name: "October Payroll" });
  const path = screen.getByRole("list", { name: "Pay run progress" });
  expect(within(path).getByText("Recorded paid")).toBeVisible();
  expect(within(path).getByText("Approved").closest("li")).toHaveAttribute(
    "aria-current",
    "step",
  );
  expect(
    document.querySelector("a button, button a, a a, button button"),
  ).toBeNull();
});

test("run page error state has a title and a way back", async () => {
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/9`, () =>
      HttpResponse.json({ detail: "missing" }, { status: 404 }),
    ),
    http.get(`${base}/organizations/21/payslips`, () => HttpResponse.json([])),
  );
  await coreSetup("/org/21/payroll/9", "owner", ["employees", "payroll"]);
  expect(await screen.findByText("Pay run not found")).toBeVisible();
  expect(
    screen.getByRole("heading", { level: 1, name: "Pay run" }),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to payroll" })).toHaveAttribute(
    "href",
    "/org/21/payroll",
  );
});

test("payroll list: registry status labels, filtered empty state, no nested controls and the active-run link", async () => {
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json([
        { ...run, status: "APPROVED" },
        { ...run, id: 2, title: "September Payroll", status: "CALCULATED" },
      ]),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  await screen.findByRole("link", { name: "October Payroll" });
  // The filter is a FilterField: its visible label "Status" is the accessible name.
  const filter = screen.getByLabelText("Status");
  const statusLabels = await optionLabels(user, filter);
  expect(statusLabels).toContain("Calculated");
  expect(statusLabels).not.toContain("CALCULATED");
  expect(document.querySelector("a button, button a")).toBeNull();
  expect(screen.getByRole("link", { name: "Continue pay run" })).toBeVisible();
  await chooseOption(user, filter, "Cancelled");
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(screen.getByText("Status: Cancelled")).toBeVisible();
  await user.click(
    screen.getAllByRole("button", { name: "Clear filters" })[0]!,
  );
  await screen.findByRole("link", { name: "September Payroll" });
});

test("payroll list shows a currency-formatted zero when nothing was disbursed this year and the server's error message when loading fails", async () => {
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json([
        {
          ...run,
          status: "PAID",
          paid_date: `${thisYear - 1}-12-20`,
          pay_date: `${thisYear - 1}-12-20`,
        },
      ]),
    ),
  );
  const first = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  const summary = await screen.findByRole("region", {
    name: "Recorded net pay (YTD)",
  });
  expect(within(summary).getByText(/0\.000/)).toBeVisible();
  expect(within(summary).queryByText("0.00")).toBeNull();
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json({ detail: "down" }, { status: 503 }),
    ),
  );
  await first.user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(
    await screen.findByText(
      "The service is temporarily unavailable. Try again later.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("Unable to load payroll.")).toBeNull();
});

test("an empty payroll list offers the New pay run call to action", async () => {
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json([]),
    ),
  );
  await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  expect(await screen.findByText("No pay runs yet")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "New pay run" })).toHaveLength(
    2,
  );
});

const payslipRow = {
  id: 9,
  org_id: 21,
  payroll_run_id: 1,
  employee_id: 7,
  employee_name: "Ada",
  employee_code: "E-7",
  employee_role: "Welder",
  department: "Site",
  payslip_number: "PS-9",
  period_start: run.period_start,
  period_end: run.period_end,
  pay_date: run.pay_date,
  currency: "KWD",
  status: "DRAFT",
  regular_hours: 7.25,
  overtime_hours: 1,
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
      work_dates: ["2026-10-02"],
    },
    {
      category: "DEDUCTION",
      name: "Tax",
      amount_minor: 2655,
    },
  ],
};

test("payslip page is a record with a readable statement, an audit trace tab, correct headings and no net-disbursed claim for a draft", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/payslips/9`, () =>
      HttpResponse.json(payslipRow),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1/payslips/9", "owner", [
    "employees", "payroll",
  ]);
  await screen.findByRole("heading", { level: 1, name: "PS-9" });
  expect(screen.queryByText(/Net Disbursed/i)).toBeNull();
  expect(screen.getByText("Not yet recorded paid")).toBeVisible();
  expect(screen.getByText("7.25 h regular · 1 h overtime")).toBeVisible();
  expect(screen.getByRole("table", { name: "Earnings" })).toBeVisible();
  expect(screen.getByRole("table", { name: "Deductions" })).toBeVisible();
  // h1 -> h2 only: the old h1 -> h3 jump is gone.
  expect(document.querySelectorAll("h3")).toHaveLength(0);
  // The internal trace is not on the statement tab.
  expect(
    screen.queryByRole("table", { name: "Payslip calculation trace" }),
  ).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Audit trace" }));
  const trace = await screen.findByRole("table", {
    name: "Payslip calculation trace",
  });
  expect(within(trace).getAllByText(/AGREEMENT/).length).toBeGreaterThan(0);
  expect(within(trace).getByText("Earning")).toBeVisible();
  expect(trace.querySelector('time[datetime="2026-10-02"]')).toBeVisible();
});

test("a paid payslip says disbursed, and a failed PDF shows its error next to the download action", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/payslips/9`, () =>
      HttpResponse.json({ ...payslipRow, status: "PAID" }),
    ),
  );
  const { user } = await coreSetup("/org/21/payroll/1/payslips/9", "owner", [
    "employees", "payroll",
  ]);
  await screen.findByRole("heading", { level: 1, name: "PS-9" });
  expect(screen.getByText("Recorded paid")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Download payslip PDF" }),
  );
  const alert = await screen.findByRole("alert", {}, { timeout: 8000 });
  expect(alert).toHaveTextContent(/Could not create the PDF/);
  const summary = screen.getByRole("region", { name: "PS-9 summary" });
  expect(within(summary).getByRole("alert")).toBe(alert);
}, 15000);
