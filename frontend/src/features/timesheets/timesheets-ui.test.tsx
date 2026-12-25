import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { weekSaveHandler } from "../../test/timesheet-week";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";

const employee = {
  id: 7,
  name: "Ada Worker",
  joining_date: "2026-01-01",
  status: "Active",
  worker_type: "employee",
  active_compensation: {
    id: 31,
    employee_id: 7,
    pay_type: "hourly",
    rate_minor: 100,
    currency: "KWD",
    standard_hours_per_day: 8,
    standard_hours_per_week: 48,
    effective_from: "2026-01-01",
  },
};
const entry = {
  id: 1,
  employee_id: 7,
  employee_name: "Ada Worker",
  project_id: 5,
  project_name: "Site",
  work_date: "2026-10-12",
  total_hours: 7.25,
  regular_hours: 7.25,
  overtime_hours: 0,
  status: "DRAFT",
  billable_amount_minor: 12345,
  is_billable: true,
  notes: "",
  meta_json: {},
};
let rows: (typeof entry)[];
let writes: Record<string, unknown>[];
let leaves: Record<string, unknown>[];
let leavePosts: Record<string, unknown>[];
const leave = (over: Record<string, unknown> = {}) => ({
  id: 90,
  employee_id: 7,
  leave_type: "PAID",
  start_date: "2026-10-13",
  end_date: "2026-10-13",
  days_count: 1,
  hours_count: 8,
  status: "APPROVED",
  reason: "",
  ...over,
});
function setup(initial = [{ ...entry }]) {
  rows = initial;
  writes = [];
  leaves = [];
  leavePosts = [];
  server.use(
    http.get(`${base}/organizations/:org/leaves`, () => HttpResponse.json(leaves)),
    http.post(
      `${base}/organizations/:org/employees/:id/leaves`,
      async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        leavePosts.push({ employee_id: Number(params.id), ...body });
        return HttpResponse.json(leave({ ...body, employee_id: Number(params.id) }));
      },
    ),
    http.get(`${base}/organizations/:org/members`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([employee]),
    ),
    http.get(`${base}/organizations/:org/workforce-policies/effective`, () =>
      HttpResponse.json({
        org_id: 21,
        employee_id: 7,
        as_of_date: "2026-10-12",
        org_today: "2026-10-12",
        timezone: "UTC",
        timezone_valid: true,
        policy_token: "tok-ui-v1",
        org_policy_version_id: 1,
        org_policy_version_number: 1,
        effective_window: { from: "2026-01-01", to: null },
        workweek: {
          schedule: "mon_sat",
          week_start_day: 0,
          work_days_of_week: [0, 1, 2, 3, 4, 5],
          source: "ORG_POLICY",
        },
        safety_limits: {
          max_daily: 24,
          max_weekly: 0,
          max_enforcement: "hard_block",
          allow_rest_day_logging: true,
          source: "ORG_POLICY",
        },
        approvals: {
          team_lead_approval: false,
          require_timesheet_approval_for_payroll: false,
        },
        working_hours: {
          standard_hours_per_day: 7,
          standard_hours_per_week: 42,
          overtime_calculation_mode: "daily",
          half_day_hours_threshold: 3.5,
          source: "INHERIT_ORG",
          source_label: "Business default · v1",
          effective_from: "2026-01-01",
          effective_to: null,
        },
        warnings: [],
        mixed_versions: false,
        range_policy_varies: false,
      }),
    ),
    http.get(`${base}/organizations/:org/timesheets/summary`, () =>
      HttpResponse.json({
        entries_count: rows.length,
        total_hours: 7.25,
        regular_hours: 7.25,
        overtime_hours: 0,
        billable_hours: 7.25,
        billable_amount_minor: 12345,
        status_breakdown: {},
      }),
    ),
    http.get(`${base}/organizations/:org/timesheets`, () =>
      HttpResponse.json(rows),
    ),
    weekSaveHandler({
      template: entry,
      rows: { get: () => rows, set: (next) => (rows = next) },
      writes,
    }),
    http.post(`${base}/organizations/:org/timesheets`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push(body);
      const row = { ...entry, ...body, id: 40 + writes.length } as typeof entry;
      rows.push(row);
      return HttpResponse.json(row);
    }),
    http.put(
      `${base}/organizations/:org/timesheets/:id`,
      async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push(body);
        rows = rows.map((r) =>
          r.id === Number(params.id) ? { ...r, ...body } : r,
        );
        return HttpResponse.json(rows.find((r) => r.id === Number(params.id)));
      },
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const WEEK_URL = "/org/21/timesheets?view=weekly&week=2026-10-14";
async function openGrid() {
  const app = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  await app.user.click(
    screen.getByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Weekly Timesheet" });
  await within(dialog).findByLabelText("Site Mon hours");
  return { ...app, dialog: within(dialog) };
}

test("view, week and month live in the URL, are validated, and only the active view is mounted", async () => {
  setup();
  const { user, router } = await coreSetup(WEEK_URL, "owner", [
    "employees",
    "projects",
    "timesheets",
  ]);
  expect(
    await screen.findByRole("tab", { name: "Week" }),
  ).toHaveAttribute("aria-selected", "true");
  // Any day inside the week resolves to its Monday.
  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
  // One page heading, and no hidden second copy of the other view.
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(screen.queryByLabelText("Month", { selector: "input" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Month" }));
  // Owner with Employees: monthly is the default view, so the param is dropped; week survives the switch.
  await waitFor(() => expect(screen.getByLabelText("Month", { selector: "input" })).toBeVisible());
  expect(router.state.location.search).not.toContain("view=");
  expect(router.state.location.search).toContain("week=2026-10-14");
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Month", { selector: "input" }), {
    target: { value: "2026-09" },
  });
  await waitFor(() =>
    expect(router.state.location.search).toContain("month=2026-09"),
  );
  await user.click(screen.getByRole("tab", { name: "Week" }));
  expect(router.state.location.search).toContain("view=weekly");
  // The month chosen while in Month view carries back: its first week opens.
  expect(await screen.findByLabelText("Jump to date")).toHaveValue(
    "2026-08-31",
  );
});

test("Week and Month share one period control with previous, next and a way back to the current period", async () => {
  setup();
  const { user, router } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(screen.getByRole("button", { name: "Previous week" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Next week" })).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Month" }));
  await user.click(await screen.findByRole("button", { name: "Previous month" }));
  await waitFor(() => expect(router.state.location.search).toContain("month=2026-09"));
  await user.click(screen.getByRole("button", { name: "Current Month" }));
  await waitFor(() => expect(router.state.location.search).not.toContain("month="));
  expect(screen.getByLabelText("Month", { selector: "input" })).toHaveValue(new Date().toISOString().slice(0, 7));
});

test("invalid view and month params fall back to safe defaults without crashing", async () => {
  setup();
  await coreSetup("/org/21/timesheets?view=nope&month=2026-99", "owner", [
    "employees",
    "projects",
    "timesheets",
  ]);
  expect(
    await screen.findByRole("tab", { name: "Month" }),
  ).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText<HTMLInputElement>("Month", { selector: "input" }).value).toMatch(
    /^\d{4}-(0[1-9]|1[0-2])$/,
  );
});

test("weekly, totals and by-day tables use card mode with a labelled cell per day on phones", async () => {
  setup();
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(table.closest(".data-table")).toHaveClass("data-table-cards");
  const row = within(table).getAllByRole("row")[1]!;
  const labels = within(row).getAllByRole("cell").map((c) => c.getAttribute("data-label"));
  expect(labels).toEqual(expect.arrayContaining(["Worker", "Mon 12 Oct", "Sun 18 Oct", "Total"]));
  expect(screen.getByRole("table", { name: "Week totals" }).closest(".data-table")).toHaveClass("data-table-cards");
  await user.click(screen.getByRole("button", { name: "By day" }));
  expect((await screen.findByRole("table", { name: "Daily timesheets" })).closest(".data-table")).toHaveClass("data-table-cards");
});

test("hours read as 7.25 h (never 7.3), headings carry the month and status filter uses registry labels", async () => {
  setup();
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(
    within(table).getByRole("columnheader", { name: /Mon 12 Oct/ }),
  ).toBeVisible();
  expect(within(table).getAllByText("7.25 h").length).toBeGreaterThan(0);
  expect(within(table).queryByText(/7\.3/)).not.toBeInTheDocument();
  const status = screen.getByLabelText("Status");
  const labels = await optionLabels(user, status);
  expect(labels).toContain("Submitted");
  expect(labels).not.toContain("SUBMITTED");
  // Grand total row for the week.
  const totals = screen.getByRole("table", { name: "Week totals" });
  expect(within(totals).getAllByText("7.25 h").length).toBeGreaterThan(0);
});

test("Approve All asks for confirmation that states the count and total hours before writing", async () => {
  setup([
    { ...entry, status: "SUBMITTED" },
    { ...entry, id: 2, work_date: "2026-10-13", status: "SUBMITTED" },
  ]);
  let posted: Record<string, unknown> | undefined;
  server.use(
    http.post(
      `${base}/organizations/:org/timesheets/status`,
      async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ updated: 2, status: "APPROVED" });
      },
    ),
  );
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await user.click(await screen.findByRole("button", { name: /Approve All \(2\)/ }));
  const confirm = screen.getByRole("alertdialog");
  expect(confirm).toHaveTextContent("2 entries (14.5 h)");
  expect(posted).toBeUndefined();
  await user.click(
    within(confirm).getByRole("button", { name: "Confirm approve" }),
  );
  await waitFor(() =>
    expect(posted).toMatchObject({ status: "APPROVED", timesheet_ids: [1, 2] }),
  );
  expect(await screen.findByText("2 entries updated to Approved.")).toBeVisible();
});

test("grid cells are named by project and weekday, with arrow, Enter and Home/End navigation", async () => {
  setup();
  const { user, dialog } = await openGrid();
  await user.click(dialog.getByRole("button", { name: "Add project row" }));
  const monSite = dialog.getByLabelText("Site Mon hours") as HTMLInputElement;
  expect(dialog.getByLabelText("General / Overhead Mon hours")).toBeVisible();
  monSite.focus();
  monSite.setSelectionRange(monSite.value.length, monSite.value.length);
  await user.keyboard("{ArrowRight}");
  expect(dialog.getByLabelText("Site Tue hours")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(dialog.getByLabelText("General / Overhead Tue hours")).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(dialog.getByLabelText("Site Tue hours")).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(dialog.getByLabelText("General / Overhead Tue hours")).toHaveFocus();
  // Enter walks the grid and never submits the form.
  expect(writes).toHaveLength(0);
  await user.keyboard("{End}");
  expect(dialog.getByLabelText("General / Overhead Sun hours")).toHaveFocus();
  await user.keyboard("{Home}");
  expect(dialog.getByLabelText("General / Overhead Mon hours")).toHaveFocus();
  expect(
    dialog.getByRole("button", { name: "Remove General / Overhead row" }),
  ).toBeVisible();
});

test("pasting a tab/newline block fills cells and adds rows for overflow", async () => {
  setup();
  const { dialog } = await openGrid();
  const cell = dialog.getByLabelText("Site Tue hours");
  fireEvent.paste(cell, {
    clipboardData: { getData: () => "1\t2\r\n3\t4\r\n" },
  });
  await waitFor(() =>
    expect(dialog.getByLabelText("Site Tue hours")).toHaveValue("1"),
  );
  expect(dialog.getByLabelText("Site Wed hours")).toHaveValue("2");
  expect(dialog.getByLabelText("General / Overhead Tue hours")).toHaveValue("3");
  expect(dialog.getByLabelText("General / Overhead Wed hours")).toHaveValue("4");
  expect(dialog.getByText(/Pasted 4 cells, adding 1 row/)).toBeVisible();
});

test("HH:MM entry is accepted and saved as decimal hours", async () => {
  setup();
  const { user, dialog } = await openGrid();
  await user.type(dialog.getByLabelText("Site Tue hours"), "7:30");
  expect(document.querySelector(".week-footer-total")).toHaveTextContent("Total 14.75 h");
  await user.click(dialog.getByRole("button", { name: "Save Timesheet" }));
  // Saving rewrites every filled cell (Monday is re-sent unchanged) plus the new Tuesday entry.
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes.find((w) => w.work_date === "2026-10-13")).toMatchObject({
    total_hours: 7.5,
  });
});

test("invalid cells get an error state and a message naming the project and day", async () => {
  setup();
  const { user, dialog } = await openGrid();
  await user.type(dialog.getByLabelText("Site Tue hours"), "7:75");
  await user.click(dialog.getByRole("button", { name: "Save Timesheet" }));
  expect(
    await dialog.findByText(/Site, Tue: Use hours from 0 to 24\./),
  ).toBeVisible();
  expect(dialog.getByLabelText("Site Tue hours")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(writes).toHaveLength(0);
});

test("closing the week editor with unsaved hours asks before discarding", async () => {
  setup();
  const { user, dialog } = await openGrid();
  await user.type(dialog.getByLabelText("Site Tue hours"), "3");
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  const prompt = await screen.findByRole("alertdialog", {
    name: "Discard changes?",
  });
  await user.click(within(prompt).getByRole("button", { name: "Keep editing" }));
  expect(screen.getByRole("dialog", { name: "Weekly Timesheet" })).toBeVisible();
  expect(screen.getByLabelText("Site Tue hours")).toHaveValue("3");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Discard",
    }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Weekly Timesheet" }),
    ).not.toBeInTheDocument(),
  );
});

test("a pristine week editor closes without a prompt", async () => {
  setup();
  const { user, dialog } = await openGrid();
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Weekly Timesheet" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

test("the attention panel names workers with no hours, overtime, and offers to log or lock", async () => {
  setup([
    { ...entry, status: "APPROVED", overtime_hours: 2, regular_hours: 5.25 },
  ]);
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        employee,
        { ...employee, id: 8, name: "Bea Worker", status: "Active" },
        { ...employee, id: 9, name: "Old Hand", status: "Terminated" },
      ]),
    ),
  );
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const panel = await screen.findByRole("region", { name: "Needs your attention" });
  expect(panel).toHaveTextContent("No hours yet from Bea Worker.");
  expect(panel).not.toHaveTextContent("Old Hand");
  expect(panel).toHaveTextContent("1 worker has 2 h of overtime.");
  expect(
    within(panel).getByRole("button", { name: "Log week for Bea Worker" }),
  ).toBeVisible();
  await user.click(
    within(panel).getByRole("button", { name: /Lock Approved \(1\)/ }),
  );
  expect(screen.getByRole("alertdialog")).toHaveTextContent("1 entry (7.25 h)");
});

test("members get no manager hints in the attention panel", async () => {
  setup([{ ...entry, status: "APPROVED", overtime_hours: 2 }]);
  await coreSetup(WEEK_URL, "member", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(screen.queryByRole("region", { name: "Needs your attention" })).not.toBeInTheDocument();
});

test("the grid has one row per worker, summing projects per day and flagging missing workdays", async () => {
  setup([
    { ...entry, total_hours: 4, regular_hours: 4 },
    { ...entry, id: 2, project_id: 6, project_name: "Office", total_hours: 3, regular_hours: 3 },
  ]);
  await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  const row = within(table).getByRole("row", { name: /Ada Worker/ });
  expect(within(table).getAllByRole("row", { name: /Ada Worker/ })).toHaveLength(1);
  expect(row).toHaveTextContent("2 projects");
  // Both projects land on Monday: 4 h + 3 h.
  expect(within(row).getByRole("button", { name: "Edit Ada Worker Mon" })).toHaveTextContent("7 h");
  // Tuesday is a past workday with nothing logged.
  expect(within(row).getByRole("button", { name: "Edit Ada Worker Tue" })).toHaveTextContent("No hours logged");
});

test("workers with no hours get a row, and clicking a day opens that worker's week", async () => {
  setup();
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([employee, { ...employee, id: 8, name: "Bea Worker", status: "Active" }]),
    ),
  );
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  const bea = await within(table).findByRole("row", { name: /Bea Worker/ });
  expect(bea).toHaveTextContent("No hours");
  await user.click(within(bea).getByRole("button", { name: "Edit Bea Worker Wed" }));
  const dialog = await screen.findByRole("dialog", { name: "Weekly Timesheet" });
  expect(shownOption(within(dialog).getByLabelText("Worker *"))).toBe("Bea Worker");
});

test("viewers see the grid without editable cells", async () => {
  setup();
  await coreSetup(WEEK_URL, "viewer", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(within(table).queryByRole("button", { name: /^Edit Ada Worker/ })).not.toBeInTheDocument();
});

test("the by-day view lists who logged, who is missing, and opens a worker's week", async () => {
  setup([
    { ...entry, total_hours: 9, regular_hours: 8, overtime_hours: 1 },
    { ...entry, id: 2, employee_id: 8, employee_name: "Bea Worker", work_date: "2026-10-13" },
  ]);
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        employee,
        { ...employee, id: 8, name: "Bea Worker", status: "Active" },
      ]),
    ),
  );
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  await user.click(screen.getByRole("button", { name: "By day" }));
  expect(screen.queryByRole("table", { name: "Weekly timesheets" })).not.toBeInTheDocument();

  // The week is in the past, so the view opens on Monday: only Ada logged, with overtime.
  expect(screen.getByRole("button", { name: /^Mon 12 Oct$/ })).toHaveAttribute("aria-pressed", "true");
  const table = await screen.findByRole("table", { name: "Daily timesheets" });
  expect(screen.getByText(/1 worker logged/)).toHaveTextContent("1 worker logged 9 h, including 1 h of overtime. 1 still to log.");
  const rows = within(table).getAllByRole("row").slice(1);
  // Whoever still owes hours is listed first.
  expect(rows[0]).toHaveTextContent("Bea Worker");
  expect(rows[0]).toHaveTextContent("Missing");
  expect(rows[1]).toHaveTextContent("Ada Worker");
  expect(rows[1]).toHaveTextContent("Site 9 h");

  await user.click(screen.getByRole("button", { name: /^Tue 13 Oct$/ }));
  const tue = await screen.findByRole("table", { name: "Daily timesheets" });
  expect(within(tue).getByRole("row", { name: /Bea Worker/ })).toHaveTextContent("Site 7.25 h");

  await user.click(within(tue).getByRole("button", { name: "Edit Ada Worker Tue" }));
  const dialog = await screen.findByRole("dialog", { name: "Weekly Timesheet" });
  expect(shownOption(within(dialog).getByLabelText("Worker *"))).toBe("Ada Worker");
});

test("rest days read as rest days in the by-day view", async () => {
  setup([{ ...entry }]);
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  await user.click(screen.getByRole("button", { name: "By day" }));
  await user.click(screen.getByRole("button", { name: /^Sun 18 Oct$/ }));
  const table = await screen.findByRole("table", { name: "Daily timesheets" });
  expect(within(table).getByRole("row", { name: /Ada Worker/ })).toHaveTextContent("Rest day");
  expect(screen.getByText(/0 workers logged/)).toHaveTextContent("A rest day.");
});

test("approved leave shows as leave, not as a missing day", async () => {
  setup([{ ...entry }]);
  leaves = [leave(), leave({ id: 91, start_date: "2026-10-14", end_date: "2026-10-14", leave_type: "UNPAID" })];
  await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  const table = await screen.findByRole("table", { name: "Weekly timesheets" });
  const row = within(table).getByRole("row", { name: /Ada Worker/ });
  const tue = await within(row).findByRole("button", { name: "Edit Ada Worker Tue" });
  expect(tue).toHaveTextContent("Leave");
  expect(tue).not.toHaveTextContent("No hours logged");
  expect(within(row).getByRole("button", { name: "Edit Ada Worker Wed" })).toHaveTextContent("Unpaid leave");
  // Thursday has neither hours nor leave.
  expect(within(row).getByRole("button", { name: "Edit Ada Worker Thu" })).toHaveTextContent("No hours logged");
});

test("a worker on leave all week is not listed as having logged nothing", async () => {
  setup([{ ...entry, employee_id: 8, employee_name: "Bea Worker", id: 5 }]);
  leaves = [leave({ employee_id: 7, start_date: "2026-10-12", end_date: "2026-10-17", days_count: 6 })];
  await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "Needs your attention" })).not.toHaveTextContent(
      "No hours yet from Ada Worker",
    ),
  );
});

test("the by-day view marks workers on leave", async () => {
  setup([{ ...entry, work_date: "2026-10-12" }]);
  leaves = [leave({ employee_id: 8, start_date: "2026-10-12", end_date: "2026-10-12" })];
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([employee, { ...employee, id: 8, name: "Bea Worker", status: "Active" }]),
    ),
  );
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  await user.click(screen.getByRole("button", { name: "By day" }));
  const table = await screen.findByRole("table", { name: "Daily timesheets" });
  await waitFor(() =>
    expect(within(table).getByRole("row", { name: /Bea Worker/ })).toHaveTextContent("Leave"),
  );
  expect(screen.getByText(/1 on leave/)).toBeVisible();
});

test("marking leave sends the working-day count and leave type, and warns about unpaid leave", async () => {
  setup();
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await user.click(await screen.findByRole("button", { name: "Mark leave" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark leave" });
  fireEvent.change(within(dialog).getByLabelText(/^From/), { target: { value: "2026-10-12" } });
  fireEvent.change(within(dialog).getByLabelText(/^To/), { target: { value: "2026-10-18" } });
  // This organization works a six-day week (7 h days), so Mon to Sat count and Sunday does not.
  expect(
    await within(dialog).findByText("6 working days of leave."),
  ).toBeVisible();
  await chooseOption(user, within(dialog).getByLabelText(/^Leave type/), "Unpaid leave");
  expect(within(dialog).getByText(/deducted from payroll/)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save leave" }));
  await waitFor(() => expect(leavePosts).toHaveLength(1));
  expect(leavePosts[0]).toMatchObject({
    employee_id: 7,
    leave_type: "UNPAID",
    start_date: "2026-10-12",
    end_date: "2026-10-18",
    days_count: 6,
    hours_count: 7,
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("leave on a rest day alone is refused before anything is sent", async () => {
  setup();
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await user.click(await screen.findByRole("button", { name: "Mark leave" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark leave" });
  fireEvent.change(within(dialog).getByLabelText(/^From/), { target: { value: "2026-10-18" } });
  fireEvent.change(within(dialog).getByLabelText(/^To/), { target: { value: "2026-10-18" } });
  expect(
    await within(dialog).findByText("0 working days of leave."),
  ).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save leave" }));
  expect(await within(dialog).findByText(/no working days/)).toBeVisible();
  expect(leavePosts).toHaveLength(0);
});

test("only managers can mark leave from the timesheet screen", async () => {
  setup();
  await coreSetup(WEEK_URL, "member", ["employees", "projects", "timesheets"]);
  await screen.findByRole("table", { name: "Weekly timesheets" });
  expect(screen.queryByRole("button", { name: "Mark leave" })).not.toBeInTheDocument();
});

test("leave dialog respects worker override, preserves user-edited hours across lookup, and blocks errors or varying ranges", async () => {
  setup();
  let mode: "override" | "error" | "varies" = "override";
  let resolveSlow: (() => void) | undefined;
  server.use(
    http.get(`${base}/organizations/:org/workforce-policies/effective`, async ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get("employee_id") === "7" && resolveSlow) {
        const wait = resolveSlow;
        resolveSlow = undefined;
        await new Promise<void>((r) => {
          setTimeout(() => {
            wait();
            r();
          }, 15);
        });
      }
      if (mode === "error") {
        return HttpResponse.json({ detail: "Unavailable" }, { status: 503 });
      }
      return HttpResponse.json({
        org_id: 21,
        employee_id: Number(url.searchParams.get("employee_id") || 0) || undefined,
        as_of_date: url.searchParams.get("date") || "2026-10-12",
        org_today: "2026-12-25",
        timezone: "UTC",
        timezone_valid: true,
        policy_initialized: true,
        policy_token: "tok-leave",
        org_policy_version_id: 1,
        org_policy_version_number: 1,
        effective_window: { from: "2026-01-01", to: null },
        workweek: {
          schedule: "mon_fri",
          week_start_day: 0,
          work_days_of_week: [0, 1, 2, 3, 4],
          source: "ORG_POLICY",
        },
        safety_limits: {
          max_daily: 24,
          max_weekly: 0,
          max_enforcement: "hard_block",
          allow_rest_day_logging: true,
          source: "ORG_POLICY",
        },
        approvals: {
          team_lead_approval: false,
          require_timesheet_approval_for_payroll: false,
        },
        working_hours: {
          standard_hours_per_day: 6,
          standard_hours_per_week: 30,
          overtime_calculation_mode: "daily",
          half_day_hours_threshold: 3,
          source: "OVERRIDE",
          source_label: "Worker schedule · since 2026-01-01",
          effective_from: "2026-01-01",
          effective_to: null,
        },
        warnings: [],
        mixed_versions: false,
        range_policy_varies: mode === "varies",
      });
    }),
  );

  // Worker override (6h/day) applies instead of org meta 7h/day, and user edit survives async resolution.
  const { user } = await coreSetup(WEEK_URL, "owner", ["employees", "projects", "timesheets"]);
  await user.click(await screen.findByRole("button", { name: "Mark leave" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark leave" });
  const hrs = within(dialog).getByLabelText(/^Hours per day/);
  await waitFor(() => expect(hrs).toHaveValue(6));
  await user.clear(hrs);
  await user.type(hrs, "4.5");
  fireEvent.change(within(dialog).getByLabelText(/^From/), { target: { value: "2026-10-15" } });
  fireEvent.change(within(dialog).getByLabelText(/^To/), { target: { value: "2026-10-15" } });
  expect(hrs).toHaveValue(4.5);

  // Multi-policy range blocks saving with clear explanation.
  mode = "varies";
  fireEvent.change(within(dialog).getByLabelText(/^To/), { target: { value: "2026-10-16" } });
  expect(await within(dialog).findByText("Multiple policies in date range")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Save leave" })).toBeDisabled();

  // Policy lookup error blocks saving (no silent 8h fallback) and offers Retry policy.
  mode = "error";
  fireEvent.change(within(dialog).getByLabelText(/^To/), { target: { value: "2026-10-17" } });
  expect(await within(dialog).findByRole("button", { name: "Retry policy" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Save leave" })).toBeDisabled();
  expect(hrs).toHaveValue(4.5);
});
