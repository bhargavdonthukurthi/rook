import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, act, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, searchAndChoose, shownOption } from "../../test/select";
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
    http.delete(`${base}/organizations/:org/timesheets/:id`, ({ params }) => {
      deletes.push(Number(params.id));
      rows = rows.filter((r) => r.id !== Number(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
async function openWeek(
  role: "owner" | "viewer" | "member" = "owner",
  modules = ["employees", "projects"],
) {
  const app = await coreSetup("/org/21/timesheets", role, modules);
  await screen.findByRole("heading", { name: "Workforce timesheets" });
  await app.user.click(screen.getByRole("tab", { name: "Weekly entry" }));
  fireEvent.change(screen.getByLabelText("Jump to date"), { target: { value: "2026-10-12" } });

  expect(screen.getByLabelText("Jump to date")).toHaveValue("2026-10-12");
  return app;
}
test("source any-module route mounts timesheets with projects alone but never reads disabled roster or finance", async () => {
  setup();
  let roster = 0;
  server.use(
    http.get(`${base}/organizations/:org/employees`, () => {
      roster++;
      return HttpResponse.json([]);
    }),
  );
  await openWeek("viewer", ["projects"]);
  expect(
    await within(
      await screen.findByRole("table", { name: "Weekly timesheets" }),
    ).findByText("Ada Worker"),
  ).toBeVisible();
  expect(roster).toBe(0);
  expect(
    screen.queryByRole("button", { name: /log week timesheet/i }),
  ).not.toBeInTheDocument();
});
test("projects-only manager keeps weekly entry and can inspect historical monthly records", async () => {
  setup();
  const { user } = await coreSetup("/org/21/timesheets", "owner", ["projects"]);
  expect(await screen.findByRole("tab", { name: "Weekly entry" })).toHaveAttribute("aria-selected", "true");
  await user.click(screen.getByRole("tab", { name: "Monthly review" }));
  expect(await screen.findByText(/Employees module is needed to review the full roster/)).toBeVisible();
  expect(await within(await screen.findByRole("table", { name: "monthly employees" })).findByText("Ada Worker")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Select Ada Worker" })).toBeDisabled();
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
  await coreSetup("/org/21/timesheets?employee_id=7&project_id=5", "owner", ["employees", "projects"]);
  expect(await screen.findByRole("tab", { name: "Weekly entry" })).toHaveAttribute("aria-selected", "true");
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
test("partial save keeps exact receipts, refetches persisted rows and does not duplicate successful creates on retry", async () => {
  setup();
  failDay = "2026-10-13";
  const { user } = await openWeek();
  await user.click(
    await screen.findByRole("button", { name: /log week timesheet/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Site Tue hours"), "4");
  await user.type(within(dialog).getByLabelText("Site Wed hours"), "5");
  const prior = reads;
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  expect(await within(dialog).findByText(/Some entries failed/)).toBeVisible();
  expect(
    await within(dialog).findByText(/2026-10-14.*Saved.*#43/),
  ).toBeVisible();
  await waitFor(() => expect(reads).toBeGreaterThan(prior));
  expect(within(dialog).getByLabelText("Site Wed hours")).toHaveValue("5");
  expect(within(dialog).getByLabelText("Site Tue hours")).toHaveValue("");
  failDay = "";
  await user.type(within(dialog).getByLabelText("Site Tue hours"), "4");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(writes.filter((w) => w.work_date === "2026-10-14")).toHaveLength(2);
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
    screen.queryByRole("button", { name: "Delete week" }),
  ).not.toBeInTheDocument();
});
test("late weekly save cannot close a replacement week or populate its form", async () => {
  setup();
  let release!: () => void;
  server.use(
    http.put(`${base}/organizations/:org/timesheets/:id`, async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return HttpResponse.json(entry);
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
test("weekly delete partial receipts match persisted leftovers and never replay successful deletes", async () => {
  setup();
  rows.push({ ...entry, id: 2, work_date: "2026-10-13" });
  server.use(
    http.delete(`${base}/organizations/:org/timesheets/:id`, ({ params }) => {
      deletes.push(Number(params.id));
      if (Number(params.id) === 2)
        return HttpResponse.json(
          { detail: "Cannot delete shift" },
          { status: 400 },
        );
      rows = rows.filter((r) => r.id !== Number(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete week" }));
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm delete" }),
  );
  expect(
    await within(dialog).findByText(/2026-10-12.*Deleted.*#1/),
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
    ["employees", "projects"],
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
  await user.click(screen.getByRole("tab", { name: "Weekly entry" }));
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
      // Two project rows for one worker: row actions are named "<worker> – <project>"; the unlocked one is "Other".
      await screen.findByRole("button", { name: "Edit Ada Worker – Other" }),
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

test("newly denied sibling retains accepted project identity and retry never duplicates its create", async () => {
  setup();
  let deny = true;
  server.use(
    http.put(
      `${base}/organizations/:org/timesheets/:id`,
      async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push(body);
        if (deny && Number(params.id) === 1) {
          rows = rows.map((r) => (r.id === 1 ? { ...r, status: "LOCKED" } : r));
          return HttpResponse.json(
            { detail: "Locked timesheets cannot be modified" },
            { status: 400 },
          );
        }
        rows = rows.map((r) =>
          r.id === Number(params.id) ? { ...r, ...body } : r,
        );
        return HttpResponse.json(rows.find((r) => r.id === Number(params.id)));
      },
    ),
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
    await within(dialog).findByText(/Failed.*Check the entered information/),
  ).toBeVisible();
  expect(
    await within(dialog).findByText(/2026-10-13.*Saved.*#42/),
  ).toBeVisible();
  await waitFor(() =>
    expect(within(dialog).getByLabelText("Site Mon hours")).toBeDisabled(),
  );
  expect(within(dialog).getByLabelText("General / Overhead Tue hours")).toHaveValue("3");
  deny = false;
  await user.type(within(dialog).getByLabelText("General / Overhead Wed hours"), "2");
  await user.click(
    within(dialog).getByRole("button", { name: "Save Timesheet" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(rows.filter((r) => r.work_date === "2026-10-13")).toHaveLength(1);
  expect(writes.filter((w) => w.work_date === "2026-10-12")).toHaveLength(1);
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
        await user.click(screen.getByRole("tab", { name: "Weekly entry" }));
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

test("weekly delete close and reopen after failed reload excludes known deleted IDs and retries only unfinished rows", async () => {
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
    http.delete(`${base}/organizations/:org/timesheets/:id`, ({ params }) => {
      const id = Number(params.id);
      deletes.push(id);
      failReload = true;
      if (id === 2 && failSecond)
        return HttpResponse.json(
          { detail: "Cannot delete shift" },
          { status: 400 },
        );
      rows = rows.filter((r) => r.id !== id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = await openWeek();
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete week" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm delete",
    }),
  );
  expect(
    await within(screen.getByRole("dialog")).findByText(
      /2026-10-12.*Deleted.*#1/,
    ),
  ).toBeVisible();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /^Close$/ }),
  );
  expect(
    screen.getByRole("region", { name: "Weekly deletion receipts" }),
  ).toHaveTextContent("Deleted");
  failSecond = false;
  failReload = false;
  await user.click(screen.getByRole("button", { name: /Try again|Retry/i }));
  await user.click(await screen.findByRole("button", { name: "Actions for Ada Worker" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete week" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "1 entry (8 h)",
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm delete",
    }),
  );
  await waitFor(() => expect(deletes).toEqual([1, 2, 2]));
  await within(screen.getByRole("dialog")).findByText(/2026-10-13.*Deleted.*#2/);
  await waitFor(()=>expect(within(screen.getByRole("dialog")).getByRole("button",{name:/^Close$/})).toBeEnabled());
  await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:/^Close$/}));
  await waitFor(() =>
    expect(
      within(
        screen.getByRole("region", { name: "Weekly deletion receipts" }),
      ).queryByText(/2026-10-13.*Failed/),
    ).not.toBeInTheDocument(),
  );
  expect(
    within(
      screen.getByRole("region", { name: "Weekly deletion receipts" }),
    ).getByText(/2026-10-13.*Deleted.*#2/),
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
  await user.click(await screen.findByRole("button", { name: /log week timesheet/i }));
  const dialog = within(screen.getByRole("dialog"));
  await searchAndChoose(user, dialog.getByLabelText("Worker *"), "0250", "Crew Member 0250");
  expect(shownOption(dialog.getByLabelText("Worker *"))).toBe("Crew Member 0250");
  const siteCell = await dialog.findByLabelText("Project for Site");
  expect(shownOption(siteCell)).toBe("Site");
  await searchAndChoose(user, siteCell, "harb", "Harbour Tower");
  expect(shownOption(siteCell)).toBe("Harbour Tower");
});
