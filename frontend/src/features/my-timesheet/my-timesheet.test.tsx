import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { AuthProvider } from "../../auth/provider";
import { SessionStore } from "../../auth/session";
import { memoryStorage } from "../../test/identity-fixtures";
import { localCalendarDate } from "../../domain/dates";
import { shiftDate, weekDates } from "../timesheets/public";
import InvitePage from "./invite-page";

const thisMonday = weekDates(localCalendarDate(new Date()))[0]!;
const lastMonday = shiftDate(thisMonday, -7);

const me = {
  employee: {
    id: 7,
    name: "Ada Worker",
    email: "ada@example.com",
    role: "Welder",
    department: "Site",
    status: "Active",
  },
  team: { enabled: false, reports: 0 },
  organization: { id: 21, name: "Alpha Builders" },
  standards: { daily: 8, weekly: 40 },
  editable_weeks: [thisMonday, lastMonday],
};
const entry = (over: Record<string, unknown> = {}) => ({
  id: 1,
  employee_id: 7,
  employee_name: "Ada Worker",
  project_id: 5,
  project_name: "Site",
  work_date: thisMonday,
  total_hours: 6,
  regular_hours: 6,
  overtime_hours: 0,
  status: "DRAFT",
  is_billable: true,
  notes: "",
  meta_json: {},
  ...over,
});

let rows: ReturnType<typeof entry>[];
let saves: Record<string, unknown>[];
let submits: Record<string, unknown>[];
let requested: string[];

function setup(initial = [entry()]) {
  rows = initial;
  saves = [];
  submits = [];
  requested = [];
  server.events.on("request:start", ({ request }) => {
    requested.push(`${request.method} ${new URL(request.url).pathname}`);
  });
  server.use(
    http.get(`${base}/organizations/:org/me`, () => HttpResponse.json(me)),
    http.get(`${base}/organizations/:org/me/workforce-policy`, () =>
      HttpResponse.json({
        org_id: 21,
        employee_id: 7,
        as_of_date: thisMonday,
        org_today: thisMonday,
        timezone: "UTC",
        timezone_valid: true,
        policy_token: "tok-me-v1",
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
          standard_hours_per_day: 8,
          standard_hours_per_week: 40,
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
    http.get(`${base}/organizations/:org/me/projects`, () =>
      HttpResponse.json([{ id: 5, name: "Site" }]),
    ),
    http.get(`${base}/organizations/:org/me/timesheets`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      const from = query.get("start_date") ?? "";
      const to = query.get("end_date") ?? "";
      return HttpResponse.json(
        rows.filter((r) => r.work_date >= from && r.work_date <= to),
      );
    }),
    http.post(`${base}/organizations/:org/me/timesheets/week`, async ({ request }) => {
      const body = (await request.json()) as {
        entries: Record<string, unknown>[];
        delete_ids: number[];
      };
      saves.push(body);
      for (const saved of body.entries)
        rows = rows.map((r) => (r.id === saved.id ? { ...r, ...saved } : r));
      return HttpResponse.json({
        entries: rows,
        created: 0,
        updated: body.entries.length,
        deleted: 0,
      });
    }),
    http.post(`${base}/organizations/:org/me/timesheets/submit`, async ({ request }) => {
      submits.push((await request.json()) as Record<string, unknown>);
      rows = rows.map((r) => ({ ...r, status: "SUBMITTED" }));
      return HttpResponse.json({ submitted: rows.length });
    }),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());

test("a worker lands on their own timesheet and never asks for the organization or its modules", async () => {
  setup();
  await coreSetup("/org/21", "employee", []);
  expect(
    await screen.findByRole("heading", { level: 1, name: "My timesheet" }),
  ).toBeVisible();
  expect(screen.getByText(/Ada Worker · Alpha Builders/)).toBeVisible();
  const list = await screen.findByRole("list", { name: "Hours by day" });
  expect(within(list).getByText("6 h")).toBeVisible();
  expect(within(list).getByText("Site")).toBeVisible();
  // Only the worker's own routes were read.
  const forbidden = requested.filter(
    (r) =>
      /\/organizations\/21(\/modules|\/projects|\/employees|\/timesheets|\/leaves)?$/.test(
        r.split(" ")[1]!,
      ) && !r.includes("/me"),
  );
  expect(forbidden).toEqual([]);
  expect(screen.queryByRole("link", { name: /payroll|clients|invoices/i })).not.toBeInTheDocument();
});

test("a worker can switch between this week and last week only", async () => {
  setup([entry(), entry({ id: 2, work_date: lastMonday, total_hours: 3 })]);
  const { user, router } = await coreSetup("/org/21", "employee", []);
  const list = await screen.findByRole("list", { name: "Hours by day" });
  expect(within(list).getByText("6 h")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Last week" }));
  await waitFor(() => expect(router.state.location.search).toContain(`week=${lastMonday}`));
  expect(
    within(await screen.findByRole("list", { name: "Hours by day" })).getByText("3 h"),
  ).toBeVisible();
  // A week outside the window falls back to this week.
  await router.navigate(`/org/21?week=${shiftDate(thisMonday, -21)}`);
  await waitFor(() =>
    expect(
      within(screen.getByRole("list", { name: "Hours by day" })).getByText("6 h"),
    ).toBeVisible(),
  );
});

test("editing hours saves through the worker's own week route", async () => {
  setup();
  const { user } = await coreSetup("/org/21", "employee", []);
  await screen.findByRole("list", { name: "Hours by day" });
  await user.click(screen.getByRole("button", { name: "Edit hours" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Weekly Timesheet" }));
  const monday = await dialog.findByLabelText("Site Mon hours");
  await user.clear(monday);
  await user.type(monday, "7.5");
  await user.click(dialog.getByRole("button", { name: "Save Timesheet" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  const sent = saves[0]!.entries as Record<string, unknown>[];
  expect(sent[0]).toMatchObject({ id: 1, work_date: thisMonday, total_hours: 7.5, project_id: 5 });
  expect(requested).not.toContain("POST /api/v1/organizations/21/timesheets/week");
});

test("submitting asks first, then sends the week and shows it as submitted", async () => {
  setup();
  const { user } = await coreSetup("/org/21", "employee", []);
  await screen.findByRole("list", { name: "Hours by day" });
  await user.click(screen.getByRole("button", { name: "Submit for approval" }));
  const confirm = within(await screen.findByRole("alertdialog"));
  expect(submits).toHaveLength(0);
  await user.click(confirm.getByRole("button", { name: "Submit" }));
  await waitFor(() => expect(submits).toEqual([{ week_start: thisMonday }]));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit for approval" })).toBeDisabled(),
  );
});

test("a rejected week shows the reason and can be submitted again", async () => {
  setup([entry({ status: "REJECTED", rejection_reason: "Missing Friday" })]);
  await coreSetup("/org/21", "employee", []);
  expect(await screen.findByText(/Missing Friday/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Submit for approval" })).toBeEnabled();
});

test("an approved week is read-only", async () => {
  setup([entry({ status: "APPROVED" })]);
  await coreSetup("/org/21", "employee", []);
  expect(await screen.findByText(/This week is approved/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit hours" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Submit for approval" })).toBeDisabled();
});

function renderInvite() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider store={store}>
        <MemoryRouter initialEntries={["/invite/tok-123"]}>
          <Routes>
            <Route path="/invite/:token" element={<InvitePage />} />
            <Route path="/login" element={<p>Sign in page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

test("a new worker sets a password from the invite link and is sent to sign in", async () => {
  const accepted: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/auth/invites/tok-123`, () =>
      HttpResponse.json({
        organization: "Alpha Builders",
        employee: "Ada Worker",
        email: "ada@example.com",
        has_login: false,
      }),
    ),
    http.post(`${base}/auth/invites/tok-123/accept`, async ({ request }) => {
      accepted.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ email: "ada@example.com", organization: "Alpha Builders" });
    }),
  );
  const user = renderInvite();
  expect(await screen.findByRole("heading", { name: "Welcome, Ada Worker" })).toBeVisible();
  await user.type(screen.getByLabelText(/Choose a password/), "short");
  await user.type(screen.getByLabelText(/Repeat the password/), "short");
  await user.click(screen.getByRole("button", { name: "Create my login" }));
  expect(await screen.findByText(/at least 10 characters/)).toBeVisible();
  expect(accepted).toEqual([]);

  await user.clear(screen.getByLabelText(/Choose a password/));
  await user.type(screen.getByLabelText(/Choose a password/), "a-long-enough-password");
  await user.clear(screen.getByLabelText(/Repeat the password/));
  await user.type(screen.getByLabelText(/Repeat the password/), "different-password-here");
  await user.click(screen.getByRole("button", { name: "Create my login" }));
  expect(await screen.findByText("The two passwords do not match.")).toBeVisible();

  await user.clear(screen.getByLabelText(/Repeat the password/));
  await user.type(screen.getByLabelText(/Repeat the password/), "a-long-enough-password");
  await user.click(screen.getByRole("button", { name: "Create my login" }));
  expect(await screen.findByRole("heading", { name: "You are all set" })).toBeVisible();
  expect(accepted).toEqual([{ password: "a-long-enough-password" }]);
});

test("someone who already has a login proves it with their current password", async () => {
  server.use(
    http.get(`${base}/auth/invites/tok-123`, () =>
      HttpResponse.json({
        organization: "Alpha Builders",
        employee: "Ada Worker",
        email: "ada@example.com",
        has_login: true,
      }),
    ),
    http.post(`${base}/auth/invites/tok-123/accept`, () =>
      HttpResponse.json({ detail: "wrong" }, { status: 401 }),
    ),
  );
  const user = renderInvite();
  await screen.findByRole("heading", { name: "Welcome, Ada Worker" });
  expect(screen.queryByLabelText(/Repeat the password/)).not.toBeInTheDocument();
  await user.type(screen.getByLabelText(/Your current password/), "nope");
  await user.click(screen.getByRole("button", { name: "Link my login" }));
  expect(await screen.findByText("That is not the right password for this email.")).toBeVisible();
});

test("an invite that is no longer valid says so", async () => {
  server.use(
    http.get(`${base}/auth/invites/tok-123`, () =>
      HttpResponse.json({ detail: "This invite is no longer valid." }, { status: 404 }),
    ),
  );
  renderInvite();
  expect(await screen.findByRole("heading", { name: "This invite cannot be used" })).toBeVisible();
});

test("a team lead approves a report's week and sends another back with a reason", async () => {
  setup();
  const report = (id: number, name: string, over: Record<string, unknown> = {}) =>
    entry({ id, employee_id: id, employee_name: name, status: "SUBMITTED", ...over });
  let team = [report(21, "Bo Report"), report(22, "Cy Report", { total_hours: 5 })];
  const reviews: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/:org/me`, () =>
      HttpResponse.json({ ...me, team: { enabled: true, reports: 2 } }),
    ),
    http.get(`${base}/organizations/:org/me/team/timesheets`, () =>
      HttpResponse.json(team),
    ),
    http.post(`${base}/organizations/:org/me/team/timesheets/status`, async ({ request }) => {
      const body = (await request.json()) as {
        timesheet_ids: number[];
        status: string;
      };
      reviews.push(body);
      team = team.filter((r) => !body.timesheet_ids.includes(r.id));
      return HttpResponse.json({ updated: body.timesheet_ids.length, status: body.status });
    }),
  );
  const { user } = await coreSetup("/org/21", "employee", []);
  const panel = await screen.findByRole("region", { name: "Team approvals" });
  expect(await within(panel).findByText("Bo Report")).toBeVisible();

  await user.click(within(panel).getByRole("button", { name: /Approve Bo Report/ }));
  await waitFor(() => expect(reviews).toHaveLength(1));
  expect(reviews[0]).toMatchObject({ status: "APPROVED", timesheet_ids: [21] });
  await waitFor(() => expect(within(panel).queryByText("Bo Report")).not.toBeInTheDocument());

  await user.click(within(panel).getByRole("button", { name: /Send back Cy Report/ }));
  const dialog = await screen.findByRole("dialog", { name: "Send this week back?" });
  await user.click(within(dialog).getByRole("button", { name: "Send back" }));
  expect(await within(dialog).findByText("A reason is required.")).toBeVisible();
  expect(reviews).toHaveLength(1);
  await user.type(within(dialog).getByLabelText("Reason"), "Wrong site");
  await user.click(within(dialog).getByRole("button", { name: "Send back" }));
  await waitFor(() => expect(reviews).toHaveLength(2));
  expect(reviews[1]).toMatchObject({
    status: "REJECTED",
    timesheet_ids: [22],
    rejection_reason: "Wrong site",
  });
});

test("a worker with no team sees no approvals panel", async () => {
  setup();
  await coreSetup("/org/21", "employee", []);
  await screen.findByRole("list", { name: "Hours by day" });
  expect(screen.queryByRole("region", { name: "Team approvals" })).not.toBeInTheDocument();
});
