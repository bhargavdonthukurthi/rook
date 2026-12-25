import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { act, fireEvent, screen, within, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, shownOption } from "../../test/select";
// The selection bar is now the shared BulkActionBar ("N selected"), and success copy uses registry labels ("Rejected").

const employee = (id: number, name: string) => ({ id, name, status: "Active", worker_type: "employee", joining_date: "2026-01-01" });
const entry = (id: number, employeeId: number, projectId: number, status: string) => ({
  id, employee_id: employeeId, employee_name: employeeId === 7 ? "Ada Worker" : "Bea Worker",
  project_id: projectId, project_name: projectId === 5 ? "Site" : "Office",
  work_date: "2026-10-12", total_hours: 8, regular_hours: 8, overtime_hours: 0,
  status, billable_amount_minor: 0, is_billable: false, meta_json: {},
});
import { writeRecovery } from "../../api/write-recovery";
import { weekRecoveryKey } from "./hooks";

let submitted: Record<string, unknown>[];
function setup() {
  submitted = [];
  server.use(
    http.get(`${base}/organizations/:org/members`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/employees`, () => HttpResponse.json([employee(7, "Ada Worker"), employee(8, "Bea Worker")])),
    http.get(`${base}/organizations/:org/workforce-policies/effective`, () =>
      HttpResponse.json({
        org_id: 21,
        as_of_date: "2026-10-01",
        org_today: "2026-10-12",
        timezone: "UTC",
        timezone_valid: true,
        policy_initialized: true,
        policy_token: "tok-monthly-v1",
        org_policy_version_id: 1,
        org_policy_version_number: 1,
        effective_window: { from: "2026-01-01", to: null },
        workweek: { schedule: "mon_fri", week_start_day: 0, work_days_of_week: [0, 1, 2, 3, 4], source: "ORG_POLICY" },
        safety_limits: { max_daily: 24, max_weekly: 0, max_enforcement: "hard_block", allow_rest_day_logging: true, source: "ORG_POLICY" },
        approvals: { team_lead_approval: false, require_timesheet_approval_for_payroll: false },
        working_hours: { standard_hours_per_day: 8, standard_hours_per_week: 40, overtime_calculation_mode: "daily", half_day_hours_threshold: 4, source: "INHERIT_ORG", source_label: "Business default · v1", effective_from: "2026-01-01", effective_to: null },
        warnings: [],
        mixed_versions: false,
      }),
    ),
    http.get(`${base}/organizations/:org/projects`, () => HttpResponse.json([{ id: 5, name: "Site" }, { id: 6, name: "Office" }])),
    http.get(`${base}/organizations/:org/timesheets/summary`, () => HttpResponse.json({ entries_count: 0, total_hours: 0, regular_hours: 0, overtime_hours: 0, billable_hours: 0, non_billable_hours: 0, billable_amount_minor: 0, status_breakdown: {} })),
    http.get(`${base}/organizations/:org/timesheets`, ({ request }) => {
      const project = new URL(request.url).searchParams.get("project_id");
      const entries = [entry(1, 7, 5, "SUBMITTED"), entry(2, 7, 6, "SUBMITTED"), entry(3, 7, 6, "APPROVED")];
      return HttpResponse.json(project ? entries.filter((item) => String(item.project_id) === project) : entries);
    }),
    http.post(`${base}/organizations/:org/timesheets/status`, async ({ request }) => {
      submitted.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ updated: 1, status: submitted.at(-1)?.status });
    }),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function monthly() {
  const app = await coreSetup("/org/21/timesheets?month=2026-10", "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("checkbox", { name: "Select Ada Worker" });
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select Ada Worker" })).toBeEnabled());
  return app;
}

test("monthly rejection requires nonblank reason and sends the trimmed reason with selected submitted IDs", async () => {
  setup();
  const { user } = await monthly();
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  await user.click(screen.getByRole("button", { name: "Reject submitted hours" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.type(dialog.getByLabelText("Rejection reason"), "   ");
  await user.click(dialog.getByRole("button", { name: "Confirm reject" }));
  expect(await dialog.findByText("Rejection reason is required.")).toBeVisible();
  expect(submitted).toEqual([]);
  await user.clear(dialog.getByLabelText("Rejection reason"));
  await user.type(dialog.getByLabelText("Rejection reason"), "  Please correct hours  ");
  await user.click(dialog.getByRole("button", { name: "Confirm reject" }));
  await waitFor(() => expect(submitted).toEqual([{ timesheet_ids: [1, 2], status: "REJECTED", rejection_reason: "Please correct hours" }]));
  expect(await screen.findByText("1 entry updated to Rejected.")).toBeVisible();
});

test.each(["project", "status", "search", "month", "view"] as const)("monthly selection is cleared on %s change", async (scope) => {
  setup();
  const { user } = await monthly();
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  expect(screen.getByRole("region", { name: "Monthly selection" })).toHaveTextContent("1 selected");
  if (scope === "project") await chooseOption(user, screen.getByRole("combobox", { name: "Project" }), "Site");
  if (scope === "status") await chooseOption(user, screen.getByRole("combobox", { name: "Status" }), "Submitted");
  if (scope === "search") await user.type(screen.getByRole("searchbox", { name: "Search monthly employees" }), "Ada");
  if (scope === "month") {
    fireEvent.change(screen.getByLabelText("Month", { selector: "input" }), { target: { value: "2026-09" } });
    fireEvent.change(screen.getByLabelText("Month", { selector: "input" }), { target: { value: "2026-10" } });
  }
  if (scope === "view") {
    await user.click(screen.getByRole("tab", { name: "Week" }));
    await user.click(screen.getByRole("tab", { name: "Month" }));
  }
  expect(await screen.findByRole("checkbox", { name: "Select Ada Worker" })).not.toBeChecked();
  expect(screen.queryByRole("region", { name: "Monthly selection" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Prepare payroll" })).not.toBeInTheDocument();
});

test.each(["month", "view", "tenant"] as const)("late persisted-month response after %s change cannot acknowledge review recovery", async (scope) => {
  setup();
  const { user, store, router } = await monthly();
  const oldOwner = writeRecovery(store, store.capture(21), "monthly-status:2026-10");
  act(() => { oldOwner.begin(); oldOwner.settled(); });
  let release!: () => void;
  let requested = false;
  let completed = false;
  server.use(http.get(`${base}/organizations/:org/timesheets`, async ({ request, params }) => {
    if (params.org === "22") return HttpResponse.json([]);
    const filter = new URL(request.url).searchParams;
    if (filter.get("start_date") === "2026-10-01" && !requested) {
      requested = true;
      await new Promise<void>((resolve) => { release = resolve; });
      completed = true;
    }
    return HttpResponse.json([entry(1, 7, 5, "SUBMITTED")]);
  }));
  await user.click(screen.getByRole("button", { name: "Reload persisted month" }));
  await waitFor(() => expect(requested).toBe(true));
  try {
    if (scope === "month") fireEvent.change(screen.getByLabelText("Month", { selector: "input" }), { target: { value: "2026-09" } });
    if (scope === "view") await user.click(screen.getByRole("tab", { name: "Week" }));
    if (scope === "tenant") {
      server.use(http.get(`${base}/organizations/22/employees`, () => HttpResponse.json([employee(9, "Tenant Beta Worker")])));
      await act(async () => { store.switchOrg(22); await router.navigate("/org/22/timesheets?month=2026-10"); });
      await screen.findByRole("heading", { name: "Workforce timesheets" });
      await user.click(screen.getByRole("tab", { name: "Month" }));
      expect(await within(await screen.findByRole("table", { name: "monthly employees" })).findByText("Tenant Beta Worker")).toBeVisible();
    }
    const currentOwner = scope === "tenant" ? writeRecovery(store, store.capture(22), "monthly-status:2026-10") : oldOwner;
    if (scope === "tenant") act(() => { currentOwner.begin(); currentOwner.settled(); });
    const expected = currentOwner.snapshot();
    await act(async () => release());
    await waitFor(() => expect(completed).toBe(true));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(currentOwner.snapshot()).toEqual(expected);
    expect(currentOwner.snapshot().required).toBe(true);
    if (scope === "tenant") {
      expect(within(screen.getByRole("table", { name: "monthly employees" })).queryByText("Ada Worker")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Monthly selection" })).not.toBeInTheDocument();
    }
    if (scope === "month") fireEvent.change(screen.getByLabelText("Month", { selector: "input" }), { target: { value: "2026-10" } });
    if (scope === "view") await user.click(screen.getByRole("tab", { name: "Month" }));
    if (scope !== "tenant") expect(await screen.findByRole("button", { name: "Reload persisted month" })).toBeVisible();
  } finally { release(); }
});

test("monthly refresh leaves weekly receipts unresolved", async () => {
  setup();
  const { user, store } = await monthly();
  const recovery = writeRecovery(store, store.capture(21), weekRecoveryKey(7, "2026-10-12"));
  const receipts = [{ operation: { kind: "save" as const, label: "2026-10-13" }, ok: true, id: 42 }];
  act(() => { recovery.begin(); recovery.settled(receipts); });
  const expected = recovery.snapshot();
  let monthlyReads = 0;
  server.use(http.get(`${base}/organizations/:org/timesheets`, ({ request }) => {
    if (new URL(request.url).searchParams.get("start_date") === "2026-10-01") monthlyReads++;
    return HttpResponse.json([entry(1, 7, 5, "SUBMITTED")]);
  }));
  await user.click(screen.getByRole("button", { name: "Refresh timesheets" }));
  await waitFor(() => expect(monthlyReads).toBe(1));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select Ada Worker" })).toBeEnabled());
  expect(recovery.snapshot()).toEqual(expected);
  expect(recovery.snapshot().receipts).toEqual(receipts);
});

test("repeated monthly handoffs after a saved weekly edit open fresh requests without replay on view toggle", async () => {
  setup();
  let persisted = { ...entry(1, 7, 5, "DRAFT"), notes: "Original notes" };
  const edits: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/:org/timesheets`, () => HttpResponse.json([persisted])),
    http.post(`${base}/organizations/:org/timesheets/week`, async ({ request }) => {
      const body = await request.json() as { entries: Record<string, unknown>[] };
      edits.push(...body.entries);
      persisted = { ...persisted, notes: String(body.entries[0]?.notes) };
      return HttpResponse.json({ entries: [persisted], created: 0, updated: body.entries.length, deleted: 0 });
    }),
  );
  const { user } = await monthly();
  async function handoff(save = false) {
    await user.click(screen.getByRole("button", { name: "Review Ada Worker" }));
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: /Open week of/ })[0]!);
    const dialog = within(await screen.findByRole("dialog", { name: "Weekly Timesheet" }));
    expect(shownOption(dialog.getByLabelText("Worker *"))).toBe("Ada Worker");
    expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
    if (save) {
      await user.clear(dialog.getByLabelText("Work Description / Notes (Optional)"));
      await user.type(dialog.getByLabelText("Work Description / Notes (Optional)"), "Saved weekly correction");
      await user.click(dialog.getByRole("button", { name: "Save Timesheet" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ notes: "Saved weekly correction" });
    } else {
      expect(dialog.getByLabelText("Work Description / Notes (Optional)")).toHaveValue("Saved weekly correction");
      await user.click(dialog.getByRole("button", { name: "Cancel" }));
    }
  }
  await handoff(true);
  fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-05" } });
  await user.click(screen.getByRole("tab", { name: "Month" }));
  await handoff();
  fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-26" } });
  await user.click(screen.getByRole("tab", { name: "Month" }));
  await user.click(screen.getByRole("tab", { name: "Week" }));
  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-26");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});


test("tenant replacement clears selected employee identities and monthly bulk controls", async () => {
  setup();
  const { user, store, router } = await monthly();
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  expect(screen.getByRole("region", { name: "Monthly selection" })).toHaveTextContent("1 selected");
  server.use(
    http.get(`${base}/organizations/22/employees`, () => HttpResponse.json([employee(9, "Tenant Beta Worker")])),
    http.get(`${base}/organizations/22/timesheets`, () => HttpResponse.json([])),
  );
  await act(async () => { store.switchOrg(22); await router.navigate("/org/22/timesheets?month=2026-10"); });
  await user.click(await screen.findByRole("tab", { name: "Month" }));
  expect(await within(await screen.findByRole("table", { name: "monthly employees" })).findByText("Tenant Beta Worker")).toBeVisible();
  expect(screen.queryByText("Ada Worker")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Monthly selection" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Prepare payroll" })).not.toBeInTheDocument();
});
