import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, act, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, searchAndChoose, shownOption } from "../../test/select";
import { weekSaveHandler } from "../../test/timesheet-week";
// Design-standard migration (phase 5): the view switch is a tablist; week-grid cells are named "<project> <day> hours";
// row actions use RowActions ("Actions for <worker>"); bulk confirmations are ConfirmDialogs; hours use formatHours.
const employee = {
  id: 7,
  name: "Ada Worker",
  joining_date: "2026-01-01",
  status: "Active",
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
  total_hours: 8,
  regular_hours: 8,
  overtime_hours: 0,
  status: "DRAFT",
  billable_amount_minor: 12345,
  is_billable: true,
  notes: "Existing notes",
  meta_json: { keep: 1 },
};
let rows: (typeof entry)[],
  writes: Record<string, unknown>[],
  deletes: number[],
  failDay: string,
  reads: number,
  postDays: string[];
function setup() {
  rows = [{ ...entry }];
  writes = [];
  deletes = [];
  failDay = "";
  reads = 0;
  postDays = [];
  server.use(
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
        policy_token: "tok-ts-v1",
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
          standard_hours_per_day: 8,
          standard_hours_per_week: 48,
          overtime_calculation_mode: "daily",
          half_day_hours_threshold: 4,
          source: "INHERIT_ORG",
          source_label: "Business default · v1",
          effective_from: "2026-01-01",
          effective_to: null,
        },
        warnings: [],
        mixed_versions: false,
      }),
    ),
    http.get(`${base}/organizations/:org/timesheets`, () => {
      reads++;
      return HttpResponse.json(rows);
    }),
    http.get(`${base}/organizations/:org/timesheets/summary`, () =>
      HttpResponse.json({
        entries_count: rows.length,
        total_hours: 8,
        regular_hours: 8,
        overtime_hours: 0,
        billable_hours: 8,
        billable_amount_minor: 12345,
        cost_amount_minor: 999,
        status_breakdown: { DRAFT: 1 },
      }),
    ),
    weekSaveHandler({
      template: entry,
      rows: { get: () => rows, set: (next) => (rows = next) },
      writes,
      deletes,
      onCreate: (e) => postDays.push(String(e.work_date)),
      reject: (body) =>
        body.entries.some((e) => e.work_date === failDay)
          ? HttpResponse.json({ detail: "Denied shift" }, { status: 400 })
          : undefined,
    }),
    http.post(`${base}/organizations/:org/timesheets`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push(body);
      postDays.push(String(body.work_date));
      if (body.work_date === failDay)
        return HttpResponse.json({ detail: "Denied shift" }, { status: 400 });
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
    http.post(`${base}/organizations/:org/timesheets/:id/archive`, ({ params }) => {
      deletes.push(Number(params.id));
      const archived = rows.find((r) => r.id === Number(params.id));
      rows = rows.filter((r) => r.id !== Number(params.id));
      return HttpResponse.json(archived);
    }),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
async function openWeek(
  role: "owner" | "viewer" | "member" = "owner",
  modules = ["employees", "projects", "timesheets"],
) {
  const app = await coreSetup("/org/21/timesheets", role, modules);
  await screen.findByRole("heading", { name: "Workforce timesheets" });
  await app.user.click(screen.getByRole("tab", { name: "Week" }));
  fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-12" } });

  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
  return app;
}
test("projects alone cannot open timesheets without timesheets and employees enabled", async () => {
  setup();
  await coreSetup("/org/21/timesheets", "owner", ["projects"]);
  await screen.findByText("This page is unavailable in your workspace.");
  expect(reads).toBe(0);
});
test("employees plus timesheets works even when projects module is disabled", async () => {
  setup();
  await openWeek("owner", ["employees", "timesheets"]);
  expect(
    await within(
      await screen.findByRole("table", { name: "Weekly timesheets" }),
    ).findByText("Ada Worker"),
  ).toBeVisible();
});
test("weekly Active Workers counts one employee across multiple projects once", async () => {
  setup();
  rows.push({ ...entry, id: 2, project_id: 6, project_name: "Office" });
  server.use(http.get(`${base}/organizations/:org/timesheets/summary`, () => HttpResponse.json({
    entries_count: 2, total_hours: 16, regular_hours: 16, overtime_hours: 0,
    billable_hours: 16, billable_amount_minor: 24690, status_breakdown: { DRAFT: 2 },
  })));
  await openWeek();
  expect(await screen.findByText("Active Workers")).toBeVisible();
  expect(screen.getByText("Active Workers").closest("div")?.parentElement).toHaveTextContent("1");
});
test("no feature reads with all source modules disabled", async () => {
  setup();
  await coreSetup("/org/21/timesheets", "owner", []);
  await screen.findByText("This page is unavailable in your workspace.");
  expect(reads).toBe(0);
});
test("employee and project deep links open the existing weekly workflow", async () => {
  setup();
  await coreSetup("/org/21/timesheets?employee_id=7&project_id=5", "owner", ["employees", "projects", "timesheets"]);
  expect(await screen.findByRole("tab", { name: "Week" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(shownOption(screen.getByLabelText("Worker"))).toBe("Ada Worker"));
  await waitFor(() => expect(shownOption(screen.getByLabelText("Project"))).toBe("Site"));
});
test("weekly editor quick fill honors compensation, clear deletes existing, multi-project save sends ordered explicit zero splits", async () => {
  setup();
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: /Fill first row: 8 h Mon–Sat/ }),
  );
  expect(within(dialog).getByLabelText("Site Sat hours")).toHaveValue("8");
  expect(within(dialog).getByLabelText("Site Sun hours")).toHaveValue("");
  await user.click(within(dialog).getByRole("button", { name: "Clear all hours" }));
  await user.type(within(dialog).getByLabelText("Site Sun hours"), "4");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    work_date: "2026-10-18",
    regular_hours: 0,
    overtime_hours: 4,
  });
  expect(deletes).toEqual([1]);
});
test("POLICY_CHANGED 409 preserves entered hours and refetches policy", async () => {
  setup();
  let policyFetches = 0;
  server.use(
    http.get(`${base}/organizations/:org/workforce-policies/effective`, () => {
      policyFetches++;
      return HttpResponse.json({
        org_id: 21,
        employee_id: 7,
        as_of_date: "2026-10-12",
        org_today: "2026-10-12",
        timezone: "UTC",
        timezone_valid: true,
        policy_token: policyFetches === 1 ? "tok-old" : "tok-new",
        org_policy_version_id: policyFetches,
        org_policy_version_number: policyFetches,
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
          standard_hours_per_day: 8,
          standard_hours_per_week: policyFetches === 1 ? 48 : 40,
          overtime_calculation_mode: "daily",
          half_day_hours_threshold: 4,
          source: "INHERIT_ORG",
          source_label: `Business default · v${policyFetches}`,
          effective_from: "2026-01-01",
          effective_to: null,
        },
        warnings: [],
        mixed_versions: false,
      });
    }),
    weekSaveHandler({
      template: entry,
      rows: { get: () => rows, set: (next) => (rows = next) },
      writes,
      reject: (body) =>
        (body as Record<string, unknown>).expected_policy_token === "tok-old"
          ? HttpResponse.json(
              {
                detail: {
                  code: "POLICY_CHANGED",
                  message: "changed",
                  current_policy_token: "tok-new",
                },
              },
              { status: 409 },
            )
          : undefined,
    }),
  );
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByText("Business default · v1");
  await user.type(within(dialog).getByLabelText("Site Tue hours"), "6");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  expect(await within(dialog).findByText("Policy changed")).toBeVisible();
  expect(within(dialog).getByLabelText("Site Tue hours")).toHaveValue("6");
  await waitFor(() => expect(policyFetches).toBeGreaterThanOrEqual(2));
  expect(await within(dialog).findByText("Business default · v2")).toBeVisible();
});
test("a week the server rejects saves nothing, keeps the typed hours and saves once fixed", async () => {
  setup();
  failDay = "2026-10-13";
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Site Tue hours"), "4");
  await user.type(within(dialog).getByLabelText("Site Wed hours"), "5");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  expect(
    await within(dialog).findByText(/Check the entered information/),
  ).toBeVisible();
  // Nothing was written, nothing needs reloading, and the typed hours are still there.
  expect(writes).toHaveLength(0);
  expect(rows).toHaveLength(1);
  expect(within(dialog).queryByText(/Some entries failed/)).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText("Site Tue hours")).toHaveValue("4");
  expect(within(dialog).getByLabelText("Site Wed hours")).toHaveValue("5");
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Save Timesheet" })).toBeEnabled());
  failDay = "";
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(rows.filter((r) => r.work_date === "2026-10-13")).toHaveLength(1);
  expect(rows.filter((r) => r.work_date === "2026-10-14")).toHaveLength(1);
});
test("reject requires trimmed reason, approved locking uses status endpoint and locked week has no edit/delete", async () => {
  setup();
  rows = [{ ...entry, status: "SUBMITTED" }];
  let body: Record<string, unknown> | undefined;
  server.use(
    http.post(
      `${base}/organizations/:org/timesheets/status`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        rows = rows.map((r) => ({ ...r, status: String(body?.status) }));
        return HttpResponse.json({ updated: 1, status: body.status });
      },
    ),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Reject week" }));
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm reject" }),
  );
  expect(body).toBeUndefined();
  await user.type(
    within(dialog).getByLabelText("Rejection reason"),
    " revise hours ",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm reject" }),
  );
  await waitFor(() =>
    expect(body).toMatchObject({
      rejection_reason: "revise hours",
      status: "REJECTED",
      timesheet_ids: [1],
    }),
  );
  rows = [{ ...entry, status: "LOCKED" }];
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  // The status select also lists "Locked" (registry label), so look inside the table.
  await within(screen.getByRole("table", { name: "Weekly timesheets" })).findByText("Locked");
  expect(
    screen.queryByRole("button", { name: "Edit Ada Worker" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Archive week" }),
  ).not.toBeInTheDocument();
});
test("late weekly save cannot close a replacement week or populate its form", async () => {
  setup();
  let release!: () => void;
  server.use(
    weekSaveHandler({
      template: entry,
      rows: { get: () => rows, set: (next) => (rows = next) },
      writes,
      gate: () =>
        new Promise<void>((r) => {
          release = r;
        }),
    }),
  );
  const { user, router } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Save Timesheet",
    }),
  );
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await act(() => router.navigate("/org/21/team"));
  await act(async () => release());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("confirmed saves retain receipts after failed refresh without replaying writes", async () => {
  setup();
  let refreshReads = 0,
    failRefresh = true;
  server.use(
    http.get(`${base}/organizations/:org/timesheets`, () => {
      if (writes.length) {
        refreshReads++;
        if (failRefresh)
          return HttpResponse.json(
            { detail: "Refresh offline" },
            { status: 503 },
          );
      }
      return HttpResponse.json(rows);
    }),
  );
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Site Tue hours"), "4");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  expect(
    await within(dialog).findByText(
      /Reload persisted rows before saving again/,
    ),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  ).toBeDisabled();
  expect(refreshReads).toBeGreaterThanOrEqual(1);
  expect(writes).toHaveLength(2);
  failRefresh = false;
  await user.click(
    within(dialog).getByRole("button", { name: "Reload persisted rows" }),
  );
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Save Timesheet" }),
    ).toBeEnabled(),
  );
  expect(writes).toHaveLength(2);
  expect(
    await within(dialog).findByText(/2026-10-13.*Saved.*#42/),
  ).toBeVisible();
});
test("weekly archive partial receipts match persisted leftovers and never replay successful operations", async () => {
  setup();
  rows.push({ ...entry, id: 2, work_date: "2026-10-13" });
  server.use(
    http.post(`${base}/organizations/:org/timesheets/:id/archive`, ({ params }) => {
      deletes.push(Number(params.id));
      if (Number(params.id) === 2)
        return HttpResponse.json(
          { detail: "Cannot delete shift" },
          { status: 400 },
        );
      const archived = rows.find((r) => r.id === Number(params.id));
      rows = rows.filter((r) => r.id !== Number(params.id));
      return HttpResponse.json(archived);
    }),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive week" }));
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm archive" }),
  );
  expect(
    await within(dialog).findByText(/2026-10-12.*Archived.*#1/),
  ).toBeVisible();
  expect(await within(dialog).findByText(/2026-10-13.*Failed/)).toBeVisible();
  expect(deletes).toEqual([1, 2]);
  await user.click(within(dialog).getByRole("button", { name: /^Close$/ }));
  expect(rows.map((r) => r.id)).toEqual([2]);
  expect(deletes).toEqual([1, 2]);
});

test.each(["-1", "not-hours"])(
  "invalid existing cell %s gives an inline error without saving or deleting",
  async (value) => {
    setup();
    const { user } = await openWeek();
    await user.click(
      await screen.findByRole("button", { name: /log week timesheet/i }),
    );
    const dialog = screen.getByRole("dialog");
    await user.clear(within(dialog).getByLabelText("Site Mon hours"));
    await user.type(within(dialog).getByLabelText("Site Mon hours"), value);
    await user.click(
      within(dialog).getByRole("button", { name: "Save Timesheet" }),
    );
    expect(
      await within(dialog).findByText(/Use hours from 0 to 24./),
    ).toBeVisible();
    expect(writes).toHaveLength(0);
    expect(deletes).toHaveLength(0);
  },
);

test("status feedback uses authoritative updated count rather than submitted IDs", async () => {
  setup();
  server.use(
    http.post(`${base}/organizations/:org/timesheets/status`, () =>
      HttpResponse.json({ updated: 0, status: "SUBMITTED" }),
    ),
  );
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /Submit Drafts/ }),
  );
  // Bulk submit now goes through ConfirmDialog (alertdialog) and states the count and total hours.
  const confirm = screen.getByRole("alertdialog");
  expect(confirm).toHaveTextContent("1 entry (8 h)");
  await user.click(within(confirm).getByRole("button", { name: "Confirm submit" }));
  expect(
    await screen.findByText("0 entries updated to Submitted."),
  ).toBeVisible();
});

test("unknown organization currency keeps hours readable and does not invent USD billable values", async () => {
  setup();
  const { user } = await coreSetup(
    "/org/21/timesheets",
    "owner",
    ["employees", "projects", "timesheets"],
    {
      id: 21,
      name: "Alpha",
      slug: "alpha",
      currency: "not-a-currency",
      business_type: "custom",
      plan_id: "trial",
      meta_json: {},
    },
  );
  await screen.findByRole("heading", { name: "Workforce timesheets" });
  await user.click(screen.getByRole("tab", { name: "Week" }));
  fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-12" } });

  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
  expect(
    await screen.findByText(/Timesheet currency is unavailable/),
  ).toBeVisible();
  expect(
    await screen.findByRole("table", { name: "Weekly timesheets" }),
  ).toContainHTML("Ada Worker");
});

test.each([
  ["owner", "LOCKED"],
  ["member", "APPROVED"],
] as const)(
  "%s edits an unlocked project beside a %s sibling without rewriting restricted entries",
  async (role, status) => {
    setup();
    rows = [
      { ...entry, status },
      { ...entry, id: 2, project_id: 6, project_name: "Other", total_hours: 2 },
    ];
    const { user } = await openWeek(role);
    await user.click(
      // One row per worker, even with several projects; the editor lists every project row.
      await screen.findByRole("button", { name: "Edit Ada Worker" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Site Mon hours")).toBeDisabled();
    expect(within(dialog).getByLabelText("Other Mon hours")).toBeEnabled();
    await user.click(
      within(dialog).getByRole("button", { name: "Clear all hours" }),
    );
    expect(within(dialog).getByLabelText("Site Mon hours")).toHaveValue("8");
    await user.type(within(dialog).getByLabelText("Other Mon hours"), "4");
    await user.click(
      within(dialog).getByRole("button", { name: "Save Timesheet" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      project_id: 6,
      total_hours: 4,
      regular_hours: 0,
      overtime_hours: 4,
    });
    expect(deletes).toEqual([]);
    expect(rows.find((r) => r.id === 1)).toMatchObject({
      total_hours: 8,
      status,
    });
  },
);

test("a week refused because a sibling was locked meanwhile writes nothing and retries without duplicates", async () => {
  setup();
  let deny = true;
  server.use(
    weekSaveHandler({
      template: entry,
      rows: { get: () => rows, set: (next) => (rows = next) },
      writes,
      reject: (body) => {
        if (!deny || !body.entries.some((e) => e.id === 1)) return undefined;
        rows = rows.map((r) => (r.id === 1 ? { ...r, status: "LOCKED" } : r));
        return HttpResponse.json(
          { detail: "Locked timesheets cannot be modified" },
          { status: 400 },
        );
      },
    }),
  );
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Add project row" }),
  );
  await user.type(within(dialog).getByLabelText("General / Overhead Tue hours"), "3");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  expect(
    await within(dialog).findByText(/Check the entered information/),
  ).toBeVisible();
  expect(writes).toHaveLength(0);
  expect(rows.filter((r) => r.work_date === "2026-10-13")).toHaveLength(0);
  expect(within(dialog).getByLabelText("General / Overhead Tue hours")).toHaveValue("3");
  deny = false;
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(rows.filter((r) => r.work_date === "2026-10-13")).toHaveLength(1);
});

test("a mixed-status project row exposes editing of its unlocked day", async () => {
  setup();
  rows = [
    { ...entry, status: "LOCKED" },
    { ...entry, id: 2, work_date: "2026-10-13" },
  ];
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: "Edit Ada Worker" }),
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("Site Mon hours")).toBeDisabled();
  expect(within(dialog).getByLabelText("Site Tue hours")).toBeEnabled();
});

test.each(["close", "worker", "week", "route"] as const)(
  "week recovery survives %s after a confirmed create and failed persisted reload",
  async (change) => {
    setup();
    let failReads = true;
    server.use(
      http.get(`${base}/organizations/:org/employees`, () =>
        HttpResponse.json([
          employee,
          { ...employee, id: 8, name: "Bea Worker" },
        ]),
      ),
      http.get(`${base}/organizations/:org/timesheets`, () =>
        writes.length && failReads
          ? HttpResponse.json({}, { status: 503 })
          : HttpResponse.json(rows),
      ),
    );
    const { user, router } = await openWeek();
    await user.click(
      screen.getByRole("button", { name: /log week timesheet/i }),
    );
    await user.type(screen.getByLabelText("Site Tue hours"), "4");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Save Timesheet",
      }),
    );
    await within(screen.getByRole("dialog")).findByText(
      /Reload persisted rows before saving again/,
    );
    if (change === "worker") {
      await chooseOption(user, within(screen.getByRole("dialog")).getByLabelText("Worker *"), "Bea Worker");
      await waitFor(() => expect(
        within(screen.getByRole("dialog")).queryByText(
          /2026-10-13.*Saved.*#42/,
        ),
      ).not.toBeInTheDocument());
      await chooseOption(user, await within(screen.getByRole("dialog")).findByLabelText("Worker *"), "Ada Worker");
    } else {
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );
      if (change === "route") {
        await act(() => router.navigate("/org/21/team"));
        await act(() => router.navigate("/org/21/timesheets"));
        await screen.findByRole("heading", { name: "Workforce timesheets" });
        await user.click(screen.getByRole("tab", { name: "Week" }));
      }
      if (change === "week") {
        fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-19" } });

        expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-19");
      }
      fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-12" } });

      expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
      await user.click(
        screen.getByRole("button", { name: /log week timesheet/i }),
      );
    }
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(/2026-10-13.*Saved.*#42/),
    ).toBeVisible();
    const save = within(dialog).queryByRole("button", {
      name: "Save Timesheet",
    });
    if (save) expect(save).toBeDisabled();
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Reload persisted rows",
      }),
    );
    expect(postDays.filter((d) => d === "2026-10-13")).toHaveLength(1);
    failReads = false;
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Reload persisted rows",
      }),
    );
    expect(await within(dialog).findByLabelText("Site Tue hours")).toHaveValue(
      "4",
    );
    await user.type(within(dialog).getByLabelText("Site Wed hours"), "3");
    await user.click(
      within(dialog).getByRole("button", { name: "Save Timesheet" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(postDays.filter((d) => d === "2026-10-13")).toHaveLength(1);
    expect(rows.filter((r) => r.work_date === "2026-10-13")).toHaveLength(1);
  },
);

test("weekly archive close and reopen after failed reload excludes completed IDs and retries only unfinished rows", async () => {
  setup();
  rows.push({ ...entry, id: 2, work_date: "2026-10-13" });
  let failReload = false,
    failSecond = true;
  server.use(
    http.get(`${base}/organizations/:org/timesheets`, () =>
      failReload
        ? HttpResponse.json({ detail: "Reload failed" }, { status: 503 })
        : HttpResponse.json(rows),
    ),
    http.post(`${base}/organizations/:org/timesheets/:id/archive`, ({ params }) => {
      const id = Number(params.id);
      deletes.push(id);
      failReload = true;
      if (id === 2 && failSecond)
        return HttpResponse.json(
          { detail: "Cannot delete shift" },
          { status: 400 },
        );
      const archived = rows.find((r) => r.id === id);
      rows = rows.filter((r) => r.id !== id);
      return HttpResponse.json(archived);
    }),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive week" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm archive",
    }),
  );
  expect(
    await within(screen.getByRole("dialog")).findByText(
      /2026-10-12.*Archived.*#1/,
    ),
  ).toBeVisible();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /^Close$/ }),
  );
  expect(
    screen.getByRole("region", { name: "Weekly archive receipts" }),
  ).toHaveTextContent("Archived");
  failSecond = false;
  failReload = false;
  await user.click(screen.getByRole("button", { name: /Try again|Retry/i }));
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive week" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "1 entry (8 h)",
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm archive",
    }),
  );
  await waitFor(() => expect(deletes).toEqual([1, 2, 2]));
  await within(screen.getByRole("dialog")).findByText(/2026-10-13.*Archived.*#2/);
  await waitFor(()=>expect(within(screen.getByRole("dialog")).getByRole("button",{name:/^Close$/})).toBeEnabled());
  await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:/^Close$/}));
  await waitFor(() =>
    expect(
      within(
        screen.getByRole("region", { name: "Weekly archive receipts" }),
      ).queryByText(/2026-10-13.*Failed/),
    ).not.toBeInTheDocument(),
  );
  expect(
    within(
      screen.getByRole("region", { name: "Weekly archive receipts" }),
    ).getByText(/2026-10-13.*Archived.*#2/),
  ).toBeVisible();
});
function onlyDatesInRange() {
  server.use(
    http.get(`${base}/organizations/:org/timesheets`, ({ request }) => {
      const url = new URL(request.url);
      const from = url.searchParams.get("start_date") ?? "";
      const to = url.searchParams.get("end_date") ?? "9999-12-31";
      return HttpResponse.json(rows.filter((r) => r.work_date >= from && r.work_date <= to));
    }),
  );
}
test("copy last week fills the same weekdays and project from the previous week", async () => {
  setup();
  rows = [
    { ...entry, id: 1, work_date: "2026-10-05", total_hours: 6, regular_hours: 6 },
    { ...entry, id: 2, work_date: "2026-10-07", total_hours: 4, regular_hours: 4 },
  ];
  onlyDatesInRange();
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: /log week timesheet/i }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Copy last week" }));
  expect(await within(dialog).findByText(/Copied 2 days from 5 Oct – 11 Oct 2026/)).toBeVisible();
  expect(within(dialog).getByLabelText(/Mon hours$/)).toHaveValue("6");
  expect(within(dialog).getByLabelText(/Wed hours$/)).toHaveValue("4");
  expect(within(dialog).getByLabelText(/Tue hours$/)).toHaveValue("");
  await user.click(within(dialog).getByRole("button", { name: "Save Timesheet" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes.map((w) => [w.work_date, w.total_hours, w.project_id, w.status])).toEqual([
    ["2026-10-12", 6, 5, "DRAFT"],
    ["2026-10-14", 4, 5, "DRAFT"],
  ]);
});
test("copy last week never overwrites hours already typed and says when nothing was logged", async () => {
  setup();
  // Last week's hours have no project, like the blank row the dialog opens with.
  rows = [
    { ...entry, id: 1, work_date: "2026-10-05", total_hours: 6, regular_hours: 6, project_id: null as unknown as number, project_name: "" },
  ];
  onlyDatesInRange();
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: /log week timesheet/i }));
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/Mon hours$/), "2");
  await user.click(within(dialog).getByRole("button", { name: "Copy last week" }));
  expect(await within(dialog).findByText(/Nothing copied/)).toBeVisible();
  expect(within(dialog).getByLabelText(/Mon hours$/)).toHaveValue("2");
});
test("the week dialog tells the user when Sunday hours earn special pay for the worker", async () => {
  setup();
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        {
          ...employee,
          active_compensation: { ...employee.active_compensation, meta_json: { sunday_multiplier: 2 } },
        },
      ]),
    ),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: /log week timesheet/i }));
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByText(/Sunday hours for this worker are paid at 2×/)).toBeVisible();
});

test("week dialog worker and project pickers are searchable for long lists", async () => {
  setup();
  // A second project reaches the picker through the persisted entries (the projects handler belongs to coreSetup).
  rows.push({ ...entry, id: 2, project_id: 6, project_name: "Harbour Tower" });
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        employee,
        ...Array.from({ length: 300 }, (_, index) => ({
          ...employee,
          id: 100 + index,
          name: `Crew Member ${String(index + 1).padStart(4, "0")}`,
        })),
      ]),
    ),
  );
  const { user } = await openWeek();
  let projectSearch = "";
  server.use(http.get(`${base}/organizations/:org/projects/search`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    const q = (params.get("q") ?? "").toLowerCase();
    if (q) projectSearch = q;
    const projects = [
      { id: 5, org_id: 21, name: "Site", status: "Active", start_date: "2026-10-10", meta_json: {} },
      { id: 6, org_id: 21, name: "Harbour Tower", status: "Active", start_date: "2026-10-10", meta_json: {} },
    ];
    const data = projects.filter((project) => (!params.get("id") || String(project.id) === params.get("id")) && project.name.toLowerCase().includes(q));
    return HttpResponse.json({ data, total: data.length, limit: 50, offset: 0 });
  }));
  await user.click(await screen.findByRole("button", { name: /log week timesheet/i }));
  const dialog = within(screen.getByRole("dialog"));
  await searchAndChoose(user, dialog.getByLabelText("Worker *"), "0250", "Crew Member 0250");
  expect(shownOption(dialog.getByLabelText("Worker *"))).toBe("Crew Member 0250");
  const siteCell = await dialog.findByLabelText("Project for Site");
  expect(shownOption(siteCell)).toBe("Site");
  await searchAndChoose(user, siteCell, "harb", "Harbour Tower");
  expect(shownOption(siteCell)).toBe("Harbour Tower");
  expect(projectSearch).toBe("harb");
  expect((await dialog.findAllByLabelText(/^Harbour Tower.*Mon hours$/)).length).toBeGreaterThan(0);
});

test("client sign-off with attachment and admin signature waiver show separate badges", async () => {
  setup();
  let signBody: Record<string, unknown> | undefined;
  let waiveBody: Record<string, unknown> | undefined;
  rows = [
    {
      ...entry,
      id: 21,
      status: "APPROVED",
    },
  ];
  server.use(
    http.post(`${base}/organizations/:org/timesheets/client-sign`, async ({ request }) => {
      signBody = (await request.json()) as Record<string, unknown>;
      rows = [{ ...rows[0]!, status: "CLIENT_SIGNED" }];
      return HttpResponse.json({ updated: 1, status: "CLIENT_SIGNED", attachment_id: null });
    }),
    http.post(`${base}/organizations/:org/timesheets/waive-signature`, async ({ request }) => {
      waiveBody = (await request.json()) as Record<string, unknown>;
      rows = [
        {
          ...rows[0]!,
          status: "APPROVED",
          signature_waived_at: "2026-10-15T12:00:00Z",
          signature_waiver_reason: String(waiveBody.reason ?? ""),
        } as typeof entry,
      ];
      return HttpResponse.json({ updated: 1, waived: true });
    }),
  );

  const { user } = await openWeek();
  // 1. Admin waives client signature -> status stays Approved, separate Signature waived badge shows
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Waive client signature" }));
  const waiveDlg = await screen.findByRole("dialog", { name: "Waive client signature" });
  await user.type(within(waiveDlg).getByLabelText("Waiver reason (required)"), "Legacy approved hours");
  await user.click(within(waiveDlg).getByRole("button", { name: "Waive signature" }));
  await waitFor(() => expect(waiveBody).toEqual({ timesheet_ids: [21], reason: "Legacy approved hours" }));
  await waitFor(() => expect(screen.getByText("Signature waived")).toBeVisible());
  expect(screen.getByText("Approved")).toBeVisible();

  // 2. Client sign-off updates status to CLIENT_SIGNED
  await user.click(await screen.findByRole("button", { name: /Client Sign/ }));
  const signDlg = await screen.findByRole("dialog", { name: "Record client sign-off" });
  await user.type(within(signDlg).getByLabelText(/Signed by \(client representative\)/), "Site Eng Khalid");
  await user.click(within(signDlg).getByRole("button", { name: "Confirm client sign-off" }));
  await waitFor(() =>
    expect(signBody).toMatchObject({ timesheet_ids: [21], client_signed_by: "Site Eng Khalid" }),
  );
  await waitFor(() => expect(screen.getByText("Client signed")).toBeVisible());
});
