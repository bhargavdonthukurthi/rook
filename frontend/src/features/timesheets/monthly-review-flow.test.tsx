import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { act, screen, within, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, shownOption } from "../../test/select";

const employee = (id: number, name: string) => ({ id, name, status: "Active", worker_type: "employee", joining_date: "2026-01-01" });
const entry = (id: number, employeeId: number, projectId: number, status: string) => ({
  id, employee_id: employeeId, employee_name: employeeId === 7 ? "Ada Worker" : "Bea Worker",
  project_id: projectId, project_name: projectId === 5 ? "Site" : "Office",
  work_date: "2026-10-12", total_hours: 8, regular_hours: 8, overtime_hours: 0,
  status, billable_amount_minor: 0, is_billable: false, meta_json: {},
});
let submitted: Record<string, unknown>[];
function setup() {
  submitted = [];
  server.use(
    http.get(`${base}/organizations/:org/employees`, () => HttpResponse.json([employee(7, "Ada Worker"), employee(8, "Bea Worker")])),
    http.get(`${base}/organizations/:org/workforce-policies/effective`, () =>
      HttpResponse.json({
        org_id: 21,
        as_of_date: "2026-10-01",
        org_today: "2026-10-12",
        timezone: "UTC",
        timezone_valid: true,
        policy_initialized: true,
        policy_token: "tok-review-v1",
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

test("manager opens monthly roster with one row per employee including no entries", async () => {
  setup();
  await coreSetup("/org/21/timesheets", "owner", ["employees", "projects", "timesheets"]);
  expect(await screen.findByRole("tab", { name: "Month" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText("Month", { selector: "input" })).toBeVisible();
  const table = await screen.findByRole("table", { name: "monthly employees" });
  expect(within(table).getAllByText("Ada Worker")).toHaveLength(1);
  expect(within(table).getAllByText("Bea Worker")).toHaveLength(1);
  expect(within(table).getByText("No entries")).toBeVisible();
  expect(screen.getByText(/Select employees to review submitted hours or prepare payroll/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve submitted hours" })).not.toBeInTheDocument();
});

test("monthly entry review opens that employee's existing weekly editor", async () => {
  setup();
  const { user } = await coreSetup("/org/21/timesheets", "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "monthly employees" });
  await user.click(screen.getByRole("button", { name: "Review Ada Worker" }));
  await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: /Open week of/ })[0]!);
  expect(await screen.findByRole("dialog", { name: "Weekly Timesheet" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Week", hidden: true })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
  expect(shownOption(within(screen.getByRole("dialog")).getByLabelText("Worker *"))).toBe("Ada Worker");
});

test("approval sends only visible submitted entry IDs and reports authoritative updated count", async () => {
  setup();
  const { user } = await coreSetup("/org/21/timesheets", "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "monthly employees" });
  await chooseOption(user, screen.getByRole("combobox", { name: "Project" }), "Site");
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select Ada Worker" })).toBeEnabled());
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  await user.click(screen.getByRole("button", { name: "Approve submitted hours" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm approve" }));
  await waitFor(() => expect(submitted).toEqual([{ timesheet_ids: [1], status: "APPROVED", rejection_reason: "" }]));
  expect(await screen.findByText("1 entry updated to Approved.")).toBeVisible();
});

test("viewer gets monthly details without approval or payroll controls", async () => {
  setup();
  const { user } = await coreSetup("/org/21/timesheets", "viewer", ["employees", "projects", "timesheets"]);
  await user.click(await screen.findByRole("tab", { name: "Month" }));
  await screen.findByRole("table", { name: "monthly employees" });
  expect(screen.queryByRole("button", { name: "Approve submitted hours" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Prepare payroll" })).not.toBeInTheDocument();
});

test("uncertain monthly approval blocks another POST until persisted month reload", async () => {
  setup();
  let posts = 0;
  server.use(http.post(`${base}/organizations/:org/timesheets/status`, () => {
    posts++;
    return HttpResponse.json({ detail: "Timeout" }, { status: 503 });
  }));
  const { user } = await coreSetup("/org/21/timesheets", "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "monthly employees" });
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  await user.click(screen.getByRole("button", { name: "Approve submitted hours" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm approve" }));
  expect(await within(screen.getByRole("dialog")).findByText(/outcome.*uncertain/i)).toBeVisible();
  expect(posts).toBe(1);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  expect(screen.getByRole("button", { name: "Approve submitted hours" })).toBeDisabled();
  expect(posts).toBe(1);
  await user.click(screen.getByRole("button", { name: "Reload persisted month" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Reload persisted month" })).not.toBeInTheDocument());
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  expect(screen.getByRole("button", { name: "Approve submitted hours" })).toBeEnabled();
  expect(posts).toBe(1);
});

test("late full-month reload cannot clear review uncertainty after filter scope changes", async () => {
  setup();
  server.use(http.post(`${base}/organizations/:org/timesheets/status`, () =>
    HttpResponse.json({ detail: "Timeout" }, { status: 503 })));
  const { user } = await coreSetup("/org/21/timesheets", "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "monthly employees" });
  await chooseOption(user, screen.getByRole("combobox", { name: "Project" }), "Site");
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select Ada Worker" })).toBeEnabled());
  await user.click(screen.getByRole("checkbox", { name: "Select Ada Worker" }));
  await user.click(screen.getByRole("button", { name: "Approve submitted hours" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm approve" }));
  expect(await within(screen.getByRole("dialog")).findByText(/outcome.*uncertain/i)).toBeVisible();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  let release!: () => void;
  let requested = false;
  server.use(http.get(`${base}/organizations/:org/timesheets`, async ({ request }) => {
    const url = new URL(request.url);
    if (!url.searchParams.has("project_id")) {
      requested = true;
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return HttpResponse.json([entry(1, 7, 5, "SUBMITTED"), entry(2, 7, 6, "SUBMITTED")]);
  }));
  await user.click(screen.getByRole("button", { name: "Reload persisted month" }));
  await waitFor(() => expect(requested).toBe(true));
  await chooseOption(user, screen.getByRole("combobox", { name: "Status" }), "Approved");
  await act(async () => release());
  await waitFor(() => expect(screen.getByRole("button", { name: "Reload persisted month" })).toBeVisible());
  // The filter change cleared the selection, so the review actions are gone entirely (they used to stay visible but
  // disabled); the recovery alert and its reload button must remain until a persisted reload succeeds.
  expect(screen.queryByRole("button", { name: "Approve submitted hours" })).not.toBeInTheDocument();
});
