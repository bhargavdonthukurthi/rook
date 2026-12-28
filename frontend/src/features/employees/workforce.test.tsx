import { File as NodeFile } from "node:buffer";
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor, within, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
const row = {
  id: 7,
  org_id: 21,
  name: "Ada Worker",
  email: "ada@example.test",
  first_name: "Ada",
  last_name: "Worker",
  joining_date: "2026-01-01",
  status: "Active",
  pii_masked: true,
  salary: null,
  national_id: "••1234",
  passport_number: "••4321",
  date_of_birth: null,
  meta_json: { keep: { deep: 1 }, bank_name: "Bank" },
  department: "Engineering",
  employee_code: "EMP-7",
  manager_id: null,
};
function handlers() {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([row, { ...row, id: 8, name: "Bea Worker" }]),
    ),
    http.get(`${base}/organizations/:org/employees/:id`, ({ params }) =>
      HttpResponse.json({
        ...row,
        id: Number(params.id),
        name: Number(params.id) === 8 ? "Bea Worker" : "Ada Worker",
      }),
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
    http.get(`${base}/organizations/:org/workforce-policies/effective`, () =>
      HttpResponse.json({
        org_id: 21,
        as_of_date: "2026-10-12",
        org_today: "2026-10-12",
        timezone: "UTC",
        timezone_valid: true,
        policy_token: "tok-org-v1",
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
        overtime_rates: {
          overtime_multiplier: 1.5,
          weekend_overtime_multiplier: 2.0,
          overtime_rate_minor: 0,
          source: "INHERIT_ORG",
          effective_from: "2026-01-01",
          effective_to: null,
        },
        warnings: [],
        mixed_versions: false,
      }),
    ),
    http.get(
      `${base}/organizations/:org/employees/:id/financial-summary`,
      () =>
        HttpResponse.json({
          total_advances_minor: 0,
          total_loans_minor: 0,
          total_reimbursements_minor: 0,
          net_balance_minor: 0,
          currency: "AED",
        }),
    ),
    http.get(`${base}/organizations/:org/employees/:id/ledger`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/advances`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/loans`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/reimbursements`, () =>
      HttpResponse.json([]),
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("directory mounts only with employee entitlement and respects viewer edit/manage floors", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees", "viewer", [
    "employees",
  ]);
  expect(await screen.findByRole("link", { name: "Ada Worker" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Add employee" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "Ada Worker" }));
  await screen.findByRole("heading", { name: "Ada Worker" });
  expect(
    screen.queryByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Edit employee" }),
  ).not.toBeInTheDocument();
});
test("masked edit submits no PII and preserves unknown metadata through real API", async () => {
  handlers();
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21/employees/7`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...row, ...payload });
    }),
  );
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  const dialog = screen.getByRole("dialog");
  await user.clear(within(dialog).getByLabelText("Phone"));
  await user.type(within(dialog).getByLabelText("Phone"), "123");
  await user.click(
    within(dialog).getByRole("button", { name: "Save employee" }),
  );
  await waitFor(() => expect(payload?.phone).toBe("123"));
  for (const key of [
    "salary",
    "national_id",
    "passport_number",
    "date_of_birth",
  ])
    expect(payload).not.toHaveProperty(key);
  expect(payload?.meta_json).toMatchObject({
    keep: { deep: 1 },
    bank_name: "Bank",
  });
});
test("audited reveal stays outside caches/storage and clears on employee route change and close", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, () =>
      HttpResponse.json({
        ...row,
        pii_masked: false,
        salary: 12345,
        national_id: "SECRET-ID",
        passport_number: "SECRET-PASSPORT",
        date_of_birth: "1980-01-01",
      }),
    ),
  );
  const { user, queryClient, router, storage } = await coreSetup(
    "/org/21/employees/7",
    "owner",
    ["employees"],
  );
  await user.click(
    await screen.findByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  expect(await screen.findByText("SECRET-ID")).toBeVisible();
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain("SECRET-ID");
  expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toContain(
    "SECRET-ID",
  );
  expect(JSON.stringify(storage)).not.toContain("SECRET-ID");
  await user.click(
    screen.getByRole("button", { name: "Hide personal details" }),
  );
  expect(screen.queryByText("SECRET-ID")).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await screen.findByText("SECRET-ID");
  await act(() => router.navigate("/org/21/employees/8"));
  await screen.findByRole("heading", { name: "Bea Worker" });
  expect(screen.queryByText("SECRET-ID")).not.toBeInTheDocument();
});
test("quick add returns a known saved identity even when list refresh fails, never resends create", async () => {
  handlers();
  let creates = 0,
    failed = false;
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/employees`, async ({ request }) => {
      creates++;
      payload = (await request.json()) as Record<string, unknown>;
      failed = true;
      return HttpResponse.json({ ...row, id: 10, name: "New worker" });
    }),
    http.get(`${base}/organizations/21/employees`, () =>
      failed
        ? HttpResponse.json({ detail: "Refresh failed" }, { status: 503 })
        : HttpResponse.json([row]),
    ),
    http.get(`${base}/organizations/21/employees/10`, () =>
      HttpResponse.json({ ...row, id: 10, name: "New worker" }),
    ),
  );
  const { user } = await coreSetup("/org/21/employees", "member", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Add employee" }));
  await user.type(screen.getByLabelText(/^Full name/), "New worker");
  await user.click(screen.getByRole("button", { name: "Add staff" }));
  await screen.findByRole("heading", { name: "New worker" });
  expect(creates).toBe(1);
  expect(payload).not.toHaveProperty("passport_number");
  expect(payload).not.toHaveProperty("employment_type");
  expect(payload).not.toHaveProperty("salary");
});
test("employee A edit and late reveal cannot survive navigation to employee B", async () => {
  handlers();
  let resolve: (() => void) | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, async () => {
      await new Promise<void>((r) => {
        resolve = r;
      });
      return HttpResponse.json({
        ...row,
        pii_masked: false,
        national_id: "LATE-SECRET",
      });
    }),
  );
  const { user, router } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  await user.type(screen.getByLabelText("Phone"), "UNSAVED-A");
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await waitFor(() => expect(resolve).toBeDefined());
  await act(() => router.navigate("/org/21/employees/8"));
  await user.click(await screen.findByRole("button", { name: "Leave page" }));
  await screen.findByRole("heading", { name: "Bea Worker" });
  await act(async () => resolve?.());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByText("LATE-SECRET")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit employee" }));
  expect(screen.getByLabelText("Phone")).not.toHaveValue("UNSAVED-A");
});
test("compensation edit preserves windows, components, schedule and unknown metadata", async () => {
  handlers();
  const revision = {
    id: 31,
    employee_id: 7,
    pay_type: "monthly_with_lop",
    rate_minor: 12501,
    currency: "KWD",
    overtime_rate_minor: 999,
    overtime_multiplier: 2,
    standard_hours_per_day: 7,
    standard_hours_per_week: 35,
    pay_group_id: 4,
    status: "ACTIVE",
    effective_from: "2026-01-01",
    effective_to: "2026-12-31",
    notes: "Keep notes",
    meta_json: { unknown: 9, lop_divisor: "26" },
    components: [
      {
        name: "Travel",
        component_type: "BENEFIT",
        amount_minor: 1234,
        percentage: 7,
        frequency: "ONE_TIME",
        is_taxable: false,
        meta_json: { keep: 2 },
      },
    ],
  };
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([revision]),
    ),
    http.put(
      `${base}/organizations/21/employees/7/compensations/31`,
      async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...revision, ...payload });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  // Row actions: the primary action is named after its row.
  await user.click(
    await screen.findByRole("button", { name: /^Edit monthly with lop revision/ }),
  );
  await user.clear(screen.getByLabelText("Revision notes"));
  await user.type(screen.getByLabelText("Revision notes"), "Changed");
  await user.click(screen.getByRole("button", { name: "Save revision" }));
  await waitFor(() => expect(payload?.notes).toBe("Changed"));
  expect(payload).toMatchObject({
    rate_minor: 12501,
    overtime_rate_minor: 999,
    standard_hours_per_day: 7,
    standard_hours_per_week: 35,
    pay_group_id: 4,
    effective_from: "2026-01-01",
    effective_to: "2026-12-31",
    meta_json: { unknown: 9, lop_divisor: "26" },
    components: revision.components,
  });
});
test("upload retains a saved receipt when document reconciliation fails and offers refresh without reupload", async () => {
  handlers();
  let uploads = 0;
  server.use(
    http.post(`${base}/organizations/21/employees/7/attachments`, () => {
      uploads++;
      return HttpResponse.json({
        id: 42,
        owner_type: "employee",
        owner_id: 7,
        filename: "proof.pdf",
        mime_type: "application/pdf",
        size_bytes: 5,
        created_at: "",
      });
    }),
    http.get(`${base}/organizations/21/employees/7/documents`, () =>
      uploads
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json([]),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  await user.click(
    await screen.findByRole("tab", { name: /Documents & Compliance/ }),
  );
  await user.upload(
    screen.getByLabelText(/^Choose file for Upload employee verification file/),
    new NodeFile(["proof"], "proof.pdf", {
      type: "application/pdf",
    }) as unknown as File,
  );
  await waitFor(() =>
    expect(
      uploads,
      screen
        .queryAllByRole("alert")
        .map((e) => e.textContent)
        .join(" | "),
    ).toBe(1),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Refresh file visibility" }),
    ).toBeEnabled(),
  );
  await screen.findByText(/proof.pdf uploaded/);
  expect(uploads).toBe(1);
  expect(
    await screen.findByRole("button", { name: "Refresh file visibility" }),
  ).toBeEnabled();
  await user.click(
    screen.getByRole("button", { name: "Refresh file visibility" }),
  );
  expect(uploads).toBe(1);
});
test("changing a structured name updates the canonical full name without dropping other fields", async () => {
  handlers();
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21/employees/7`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...row, ...payload });
    }),
  );
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  await user.clear(screen.getByLabelText("First name"));
  await user.type(screen.getByLabelText("First name"), "Grace");
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await waitFor(() => expect(payload?.name).toBe("Grace Worker"));
  expect(payload?.department).toBe("Engineering");
});
test("directory view replaces the table and keeps filtering controls", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees", "owner", ["employees"]);
  await screen.findByRole("link", { name: "Ada Worker" });
  await user.click(screen.getByRole("button", { name: "Cards view" }));
  expect(
    screen.queryByRole("table", { name: "Employees" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Ada Worker" })).toBeVisible();
  expect(screen.getByLabelText("Search employees")).toBeVisible();
});
test("workforce obligation keeps currencies separate, annual monthly equivalent and variable workers distinct", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees`, () =>
      HttpResponse.json([
        {
          ...row,
          id: 1,
          name: "USD Monthly",
          pii_masked: false,
          salary: 100,
          meta_json: { currency: "USD" },
        },
        {
          ...row,
          id: 2,
          name: "KWD Monthly",
          pii_masked: false,
          salary: 1.001,
          meta_json: { currency: "KWD" },
        },
        {
          ...row,
          id: 3,
          name: "USD Annual",
          pii_masked: false,
          salary: 1200,
          active_compensation: {
            id: 3,
            employee_id: 3,
            pay_type: "annual_salary",
            rate_minor: 120000,
            currency: "USD",
            effective_from: "2026-01-01",
          },
        },
        {
          ...row,
          id: 4,
          name: "Hourly",
          pii_masked: false,
          salary: 15,
          employment_type: "HOURLY",
        },
        row,
      ]),
    ),
  );
  await coreSetup("/org/21/employees", "owner", ["employees"]);
  const obligation = await screen.findByLabelText("Monthly base obligation");
  await waitFor(() => expect(obligation).toHaveTextContent("200.00"));
  expect(obligation).toHaveTextContent("1.001");
  expect(obligation).toHaveTextContent("1 variable/hourly");
  expect(obligation).toHaveTextContent("1 hidden");
});
test("termination submits dates and reassignment; reactivation preserves server lifecycle fields", async () => {
  handlers();
  let current = { ...row, direct_reports_count: 2 };
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json(current),
    ),
    http.post(
      `${base}/organizations/21/employees/7/terminate`,
      async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        current = { ...current, status: "Terminated", ...payload };
        return HttpResponse.json(current);
      },
    ),
    http.post(`${base}/organizations/21/employees/7/restore`, () => {
      current = { ...current, status: "Active" };
      return HttpResponse.json(current);
    }),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Terminate employment" }));
  await user.clear(screen.getByLabelText(/^Leaving date/));
  await user.type(screen.getByLabelText(/^Leaving date/), "2026-10-15");
  await chooseOption(
    user,
    screen.getByLabelText("Reassign direct reports"),
    "Bea Worker",
  );
  await user.type(screen.getByLabelText("Termination reason"), "Contract end");
  await user.click(screen.getByRole("button", { name: "Confirm termination" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      leaving_date: "2026-10-15",
      termination_reason: "Contract end",
      reassign_reports_to_manager_id: 8,
    }),
  );
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Terminate employment" })).not.toBeInTheDocument();
    expect(document.body.style.pointerEvents).not.toBe("none");
  });
  await user.click(await screen.findByRole("button", { name: "Actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Reactivate" }));
  await user.click(screen.getByRole("button", { name: "Confirm reactivate" }));
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Confirm reactivate" })).not.toBeInTheDocument();
    expect(document.body.style.pointerEvents).not.toBe("none");
  });
  expect(current).toMatchObject({
    status: "Active",
    leaving_date: "2026-10-15",
  });
});
test("denied reveal shows a safe error and never makes personal details visible", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, () =>
      HttpResponse.json({ detail: "PRIVATE backend trace" }, { status: 403 }),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).not.toHaveTextContent("PRIVATE");
  expect(screen.queryByText("SECRET-ID")).not.toBeInTheDocument();
});
test("late employee A file bytes never create a Blob URL after navigating to B", async () => {
  handlers();
  let resolve: (() => void) | undefined;
  let requested = false;
  let completed = false;
  server.use(
    http.get(`${base}/organizations/21/employees/7/attachments`, () =>
      HttpResponse.json([
        {
          id: 42,
          owner_type: "employee",
          owner_id: 7,
          filename: "A-private.pdf",
          mime_type: "application/pdf",
          size_bytes: 5,
        },
      ]),
    ),
    http.get(`${base}/organizations/21/attachments/42/content`, async () => {
      requested = true;
      await new Promise<void>((r) => {
        resolve = r;
      });
      completed = true;
      return new HttpResponse("private A file", {
        headers: { "Content-Type": "application/pdf" },
      });
    }),
  );
  const { user, router } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  await user.click(
    await screen.findByRole("tab", { name: /Documents & Compliance/ }),
  );
  await user.click(
    within(await screen.findByRole("row", { name: /A-private[.]pdf/ })).getByRole("button", { name: /^Download/ }),
  );
  await waitFor(() => expect(requested).toBe(true));
  await act(() => router.navigate("/org/21/employees/8"));
  await screen.findByRole("heading", { name: "Bea Worker" });
  await act(async () => resolve?.());
  await waitFor(() => expect(completed).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(
    screen.queryByRole("dialog", { name: "File ready" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("A-private.pdf")).not.toBeInTheDocument();
});
test(
  "compliance registration sends a masked-number source payload and known employee attachment only",
  async () => {
  handlers();
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.post(
      `${base}/organizations/21/employees/7/documents`,
      async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          ...payload,
          id: 51,
          employee_id: 7,
          document_number_masked: "•••• 1234",
        });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  await user.click(
    await screen.findByRole("tab", { name: /Documents & Compliance/ }),
  );
  await user.click(await screen.findByRole("button", { name: "Add document" }));
  await user.type(screen.getByLabelText("Title"), "Passport scan");
  await user.type(screen.getByLabelText("Document number"), "AA1234");
  await user.type(screen.getByLabelText("Expiry date"), "2027-10-15");
  await user.click(screen.getByRole("button", { name: "Register document" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      document_type: "PASSPORT",
      title: "Passport scan",
      status: "VERIFIED",
      document_number: "AA1234",
      expiry_date: "2027-10-15",
      attachment_id: null,
      file_url: "",
    }),
  );
  expect(screen.queryByDisplayValue("AA1234")).not.toBeInTheDocument();
}, 30000);
test("detailed create navigates to its committed identity without a stale unsaved prompt or duplicate save", async () => {
  handlers();
  let creates = 0;
  server.use(
    http.post(`${base}/organizations/21/employees`, async ({ request }) => {
      creates++;
      return HttpResponse.json({
        ...row,
        ...((await request.json()) as object),
        id: 10,
      });
    }),
    http.get(`${base}/organizations/21/employees/10`, () =>
      HttpResponse.json({ ...row, id: 10, name: "Detailed worker" }),
    ),
  );
  const { user } = await coreSetup("/org/21/employees", "member", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Add employee" }));
  await user.click(screen.getByRole("button", { name: "Open detailed form" }));
  await user.type(screen.getByLabelText(/^Full name/), "Detailed worker");
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await screen.findByRole("heading", { name: "Detailed worker" });
  expect(creates).toBe(1);
  expect(
    screen.queryByRole("alertdialog", { name: "Leave without saving?" }),
  ).not.toBeInTheDocument();
});
test("denied file bytes show a safe error with no download link", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7/attachments`, () =>
      HttpResponse.json([
        {
          id: 42,
          owner_type: "employee",
          owner_id: 7,
          filename: "private.pdf",
          mime_type: "application/pdf",
          size_bytes: 5,
        },
      ]),
    ),
    http.get(`${base}/organizations/21/attachments/42/content`, () =>
      HttpResponse.json({ detail: "PRIVATE trace" }, { status: 403 }),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  await user.click(
    await screen.findByRole("tab", { name: /Documents & Compliance/ }),
  );
  await user.click(
    within(await screen.findByRole("row", { name: /private[.]pdf/ })).getByRole("button", { name: /^Download/ }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).not.toHaveTextContent("PRIVATE");
  expect(
    screen.queryByRole("dialog", { name: "File ready" }),
  ).not.toBeInTheDocument();
});
test("profile exposes reporting relationships and retained termination date", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json({
        ...row,
        manager_id: 8,
        manager_name: "Bea Worker",
        termination_date: "2026-09-01",
      }),
    ),
    http.get(`${base}/organizations/21/employees`, () =>
      HttpResponse.json([
        row,
        { ...row, id: 8, name: "Bea Worker" },
        { ...row, id: 9, name: "Direct Report", manager_id: 7 },
      ]),
    ),
  );
  await coreSetup("/org/21/employees/7", "viewer", ["employees"]);
  await screen.findByRole("heading", { name: "Reporting lines & organization structure" });
  expect(
    await screen.findByRole("link", { name: "Direct Report" }),
  ).toHaveAttribute("href", "/org/21/employees/9");
  for (const manager of screen.getAllByRole("link", { name: "Bea Worker" }))
    expect(manager).toHaveAttribute("href", "/org/21/employees/8");
  // Locale-independent: DateText renders "Sep 1, 2026" in en-US but "1 Sept 2026" in en-IN.
  expect(document.querySelector('time[datetime="2026-09-01"]')).toBeVisible();
});
test("in-dialog audited reveal includes untouched revealed salary only in the explicit save payload", async () => {
  handlers();
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, () =>
      HttpResponse.json({
        ...row,
        pii_masked: false,
        salary: 12.501,
        national_id: "REVEALED-ID",
        passport_number: "REVEALED-PASSPORT",
        date_of_birth: "1980-01-01",
      }),
    ),
    http.put(`${base}/organizations/21/employees/7`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(row);
    }),
  );
  const { user, queryClient, storage } = await coreSetup(
    "/org/21/employees/7",
    "owner",
    ["employees"],
  );
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await screen.findByText(/Personal details revealed. Changes to these fields will be saved./);
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      salary: 12.501,
      national_id: "REVEALED-ID",
      passport_number: "REVEALED-PASSPORT",
      date_of_birth: "1980-01-01",
    }),
  );
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain("REVEALED-ID");
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(JSON.stringify(storage)).not.toContain("REVEALED-ID");
});
test("repeat reveal discards sensitive edits and uses the fresh snapshot while keeping unrelated edits", async () => {
  handlers();
  let reveals = 0;
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, () =>
      HttpResponse.json({
        ...row,
        pii_masked: false,
        salary: ++reveals === 1 ? 12.501 : 44.123,
        national_id: `FRESH-ID-${reveals}`,
        passport_number: `FRESH-PASSPORT-${reveals}`,
        date_of_birth: reveals === 1 ? "1980-01-01" : "1981-02-03",
      }),
    ),
    http.put(`${base}/organizations/21/employees/7`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(row);
    }),
  );
  const { user, queryClient, storage } = await coreSetup(
    "/org/21/employees/7",
    "owner",
    ["employees"],
  );
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  await user.type(screen.getByLabelText("Phone"), "777");
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await screen.findByLabelText("Revealed salary");
  for (const [label, value] of [
    ["Revealed salary", "999"],
    ["Revealed National ID", "DISCARDED-ID"],
    ["Revealed Passport number", "DISCARDED-PASSPORT"],
    ["Revealed Date of birth", "2027-01-01"],
  ]) {
    await user.clear(screen.getByLabelText(label!));
    await user.type(screen.getByLabelText(label!), value!);
  }
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await screen.findByText("Birth date cannot be after joining date.");
  expect(payload).toBeUndefined();
  await user.click(
    screen.getByRole("button", { name: "Hide personal details" }),
  );
  expect(
    screen.queryByText("Birth date cannot be after joining date."),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Phone")).toHaveValue("777");
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await screen.findByText("FRESH-ID-2");
  expect(
    screen.queryByText("Birth date cannot be after joining date."),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      phone: "777",
      salary: 44.123,
      national_id: "FRESH-ID-2",
      passport_number: "FRESH-PASSPORT-2",
      date_of_birth: "1981-02-03",
    }),
  );
  expect(reveals).toBe(2);
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain("FRESH-ID");
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(JSON.stringify(storage)).not.toContain("FRESH-ID");
});
test("hide after sensitive edits saves exact hidden omission while keeping unrelated edits", async () => {
  handlers();
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/pii`, () =>
      HttpResponse.json({
        ...row,
        pii_masked: false,
        salary: 12.501,
        national_id: "REVEALED-ID",
        passport_number: "REVEALED-PASSPORT",
        date_of_birth: "1980-01-01",
      }),
    ),
    http.put(`${base}/organizations/21/employees/7`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(row);
    }),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Edit employee" }),
  );
  await user.type(screen.getByLabelText("Phone"), "888");
  await user.click(
    screen.getByRole("button", { name: /Reveal (?:personal|sensitive) details/ }),
  );
  await screen.findByLabelText("Revealed salary");
  for (const [label, value] of [
    ["Revealed salary", "999"],
    ["Revealed National ID", "DISCARDED-ID"],
    ["Revealed Passport number", "DISCARDED-PASSPORT"],
    ["Revealed Date of birth", "1979-01-01"],
  ]) {
    await user.clear(screen.getByLabelText(label!));
    await user.type(screen.getByLabelText(label!), value!);
  }
  await user.click(
    screen.getByRole("button", { name: "Hide personal details" }),
  );
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  await waitFor(() => expect(payload?.phone).toBe("888"));
  for (const key of [
    "salary",
    "national_id",
    "passport_number",
    "date_of_birth",
  ])
    expect(payload).not.toHaveProperty(key);
});
test("late committed delete of A invalidates captured resources without navigating away from B", async () => {
  handlers();
  let release: (() => void) | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json({ ...row, status: "Archived" }),
    ),
    http.delete(`${base}/organizations/21/employees/7`, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user, router, queryClient } = await coreSetup(
    "/org/21/employees/7",
    "owner",
    ["employees"],
  );
  await user.click(await screen.findByRole("button", { name: "Actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Confirm delete" }));
  await waitFor(() => expect(release).toBeDefined());
  await act(() => router.navigate("/org/21/employees/8"));
  await screen.findByRole("heading", { name: "Bea Worker" });
  let invalidatedB = false;
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "invalidate" &&
      event.query.queryKey[4] === "employee" &&
      event.query.queryKey[5] === 8
    )
      invalidatedB = true;
  });
  await act(async () => release?.());
  await waitFor(() => expect(invalidatedB).toBe(true));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  unsubscribe();
  expect(router.state.location.pathname).toBe("/org/21/employees/8");
  expect(screen.getByRole("heading", { name: "Bea Worker" })).toBeVisible();
  expect(
    screen.queryByRole("alertdialog", { name: "Delete employee" }),
  ).not.toBeInTheDocument();
});
test("profile sections are real tabs addressable by ?tab= and fall back safely", async () => {
  handlers();
  const { user, router } = await coreSetup(
    "/org/21/employees/7?tab=documents",
    "owner",
    ["employees"],
  );
  const documents = await screen.findByRole("tab", {
    name: "Documents & Compliance",
  });
  expect(documents).toHaveAttribute("aria-selected", "true");
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  expect(router.state.location.search).toBe("");
  await user.click(screen.getByRole("tab", { name: "Employment & History" }));
  expect(router.state.location.search).toBe("?tab=employment");
  expect(
    await screen.findByRole("heading", { name: "Employment assignment history" }),
  ).toBeVisible();
});
test("a viewer cannot open the manager-only compensation tab through the URL", async () => {
  handlers();
  await coreSetup("/org/21/employees/7?tab=compensation", "viewer", [
    "employees",
  ]);
  const overview = await screen.findByRole("tab", { name: "Overview" });
  expect(overview).toHaveAttribute("aria-selected", "true");
  expect(
    screen.queryByRole("tab", { name: "Compensation & Pay" }),
  ).not.toBeInTheDocument();
});
test("bank account, IFSC and UPI are masked by default and only managers can reveal them", async () => {
  handlers();
  const bankRow = {
    ...row,
    pii_masked: false,
    meta_json: {
      bank_name: "Bank",
      account_number: "123456789012",
      ifsc_code: "HDFC0001234",
      upi_id: "ada@upi",
    },
  };
  server.use(
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json(bankRow),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  expect(screen.queryByText("123456789012")).not.toBeInTheDocument();
  expect(screen.queryByText("HDFC0001234")).not.toBeInTheDocument();
  expect(screen.queryByText("ada@upi")).not.toBeInTheDocument();
  expect(screen.getByText("••••••••9012")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Reveal bank details" }));
  expect(screen.getByText("123456789012")).toBeVisible();
  expect(screen.getByText("HDFC0001234")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Hide bank details" }));
  expect(screen.queryByText("123456789012")).not.toBeInTheDocument();
});
test("members and viewers see masked bank details with no way to reveal them", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7`, () =>
      HttpResponse.json({
        ...row,
        meta_json: { account_number: "123456789012" },
      }),
    ),
  );
  await coreSetup("/org/21/employees/7", "member", ["employees"]);
  await screen.findByRole("heading", { name: "Ada Worker" });
  expect(screen.getByText("••••••••9012")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Reveal bank details" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("123456789012")).not.toBeInTheDocument();
});
test("closing a dirty employee dialog asks before discarding changes", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Edit employee" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(
    screen.queryByRole("alertdialog", { name: "Discard changes?" }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Edit employee" })).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: "Edit employee" }));
  await user.type(screen.getByLabelText("Phone"), "555");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(
    await screen.findByRole("alertdialog", { name: "Discard changes?" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText("Phone")).toHaveValue("555");
});
test("a failed save keeps every section mounted, lists the errors and returns to the first one", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees/7", "member", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Edit employee" }));
  await user.clear(screen.getByLabelText(/^Full name/));
  await user.clear(screen.getByLabelText("First name"));
  await user.click(screen.getByRole("tab", { name: "Banking" }));
  await user.click(screen.getByRole("button", { name: "Save employee" }));
  expect(await screen.findByText(/There is 1 problem to fix/)).toBeVisible();
  expect(screen.getByRole("tab", { name: /Personal/, selected: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Full name" })).toBeVisible();
});
test("quick add rejects an invalid work email and offers a real currency list", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees", "member", [
    "employees",
  ]);
  await user.click(await screen.findByRole("button", { name: "Add employee" }));
  await user.type(screen.getByLabelText(/^Full name/), "New worker");
  await user.type(screen.getByLabelText("Work email"), "not-an-email");
  // Not optionLabels(): it closes the list with Escape, which also reaches the dialog's own Escape handling.
  await user.click(screen.getByLabelText("Currency"));
  expect(
    within(await screen.findByRole("listbox")).getByRole("option", { name: "KWD" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Add staff" }));
  expect(await screen.findByText("Enter a valid email address.")).toBeVisible();
});
test("filtered empty list offers Clear filters", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/employees", "owner", ["employees"]);
  await screen.findByRole("link", { name: "Ada Worker" });
  await user.type(screen.getByRole("searchbox"), "zzzz");
  expect(await screen.findByText("No matching results")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByRole("link", { name: "Ada Worker" })).toBeVisible();
});
test("an empty workforce shows a first-use call to action and a single search box", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/:org/employees`, () => HttpResponse.json([])),
  );
  await coreSetup("/org/21/employees", "owner", ["employees"]);
  expect(await screen.findByText("No employees yet")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Add employee" })).toHaveLength(2);
  expect(screen.getAllByRole("searchbox")).toHaveLength(1);
});
test("status filter is URL-addressable and uses registry labels", async () => {
  handlers();
  const { user, router } = await coreSetup("/org/21/employees?status=Active", "owner", [
    "employees",
  ]);
  await screen.findByRole("link", { name: "Ada Worker" });
  expect(shownOption(screen.getByLabelText("Status"))).toBe("Active");
  expect(await optionLabels(user, screen.getByLabelText("Status"))).toContain(
    "Notice period",
  );
  expect(router.state.location.search).toContain("status=Active");
});
test("working hours policy is top-level with inheritance, comparison warning, and legacy carry-forward", async () => {
  handlers();
  const legacyComp = {
    id: 55,
    employee_id: 7,
    pay_type: "monthly_salary",
    rate_minor: 300000,
    currency: "KWD",
    overtime_rate_minor: 0,
    overtime_multiplier: 1.5,
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
    working_hours_basis: "LEGACY_PINNED",
    overtime_rates_basis: "LEGACY_PINNED",
    status: "ACTIVE",
    effective_from: "2025-01-01",
    notes: "Legacy 40h",
    meta_json: {},
    components: [],
    calculation_supported: true,
    payroll_calculation_supported: true,
    automatic_timesheet_costing_supported: true,
  };
  let createdBody: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([legacyComp]),
    ),
    http.post(
      `${base}/organizations/21/employees/7/compensations`,
      async ({ request }) => {
        createdBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...legacyComp, ...createdBody, id: 56 });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  await user.click((await screen.findAllByRole("button", { name: "Add revision" }))[0]!);
  // Top-level Working hours & overtime policy defaults to Business defaults (8h/day · 48h/wk).
  expect(
    await screen.findByText(/Follows business defaults: 8h\/day · 48h\/wk/i),
  ).toBeVisible();
  // Switching to worker-specific 40h/wk with 6 org workdays shows comparison & non-blocking warning.
  await user.click(
    screen.getByRole("button", { name: "Set worker-specific hours" }),
  );
  const wk = screen.getByLabelText("Standard hours per week");
  await user.clear(wk);
  await user.type(wk, "40");
  expect(
    await screen.findByText(/Business: 8h\/day · 48h\/wk → Worker: 8h\/day · 40h\/wk/),
  ).toBeVisible();
  expect(
    screen.getByText(/6 scheduled days × 8h exceeds the 40h weekly regular threshold/i),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  // Revising a legacy agreement via "Revise (keep policy)" carries LEGACY_PINNED forward.
  await user.click(
    await screen.findByRole("button", { name: /^Actions for monthly salary revision/ }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Revise (keep policy)" }));
  expect(await screen.findByText(/Legacy pinned working hours/i)).toBeVisible();
  await user.click(
    screen.getByLabelText(/End previous open agreement/i),
  );
  await user.click(screen.getByRole("button", { name: "Save revision" }));
  await waitFor(() => expect(createdBody).toBeDefined());
  expect(createdBody?.working_hours_basis).toBe("LEGACY_PINNED");
  expect(createdBody?.overtime_rates_basis).toBe("LEGACY_PINNED");
  expect(createdBody?.standard_hours_per_week).toBe(40);
  expect(createdBody?.close_previous_open).toBe(true);
});
test("new pay agreement hides unsupported modes and unimplemented daily options", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  await user.click((await screen.findAllByRole("button", { name: "Add revision" }))[0]!);
  await user.click(await screen.findByLabelText("How is this person paid?"));
  const listbox = await screen.findByRole("listbox");
  expect(
    within(listbox).queryByRole("option", { name: /paid by timesheet hours/i }),
  ).not.toBeInTheDocument();
  expect(
    within(listbox).queryByRole("option", { name: /prorated by hours/i }),
  ).not.toBeInTheDocument();
  expect(
    within(listbox).queryByRole("option", { name: "Per shift" }),
  ).not.toBeInTheDocument();
  expect(
    within(listbox).queryByRole("option", { name: "Per piece" }),
  ).not.toBeInTheDocument();
  expect(
    within(listbox).queryByRole("option", { name: "Fixed project fee" }),
  ).not.toBeInTheDocument();
  await user.click(within(listbox).getByRole("option", { name: "Daily" }));
  expect(
    screen.getByText(/Daily payroll uses Threshold mode/i),
  ).toBeVisible();
  expect(
    screen.queryByLabelText("Daily qualification method"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Full day threshold (hours)"),
  ).not.toBeInTheDocument();
});
test("legacy unsupported agreement warns and preserves mode on unrelated edit", async () => {
  handlers();
  const legacy = {
    id: 41,
    employee_id: 7,
    pay_type: "monthly_timesheet_hours",
    rate_minor: 500000,
    currency: "KWD",
    overtime_rate_minor: 0,
    overtime_multiplier: 1.5,
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
    status: "ACTIVE",
    effective_from: "2025-01-01",
    notes: "Legacy note",
    meta_json: { prorate_by_hours: true },
    components: [],
    calculation_supported: false,
    calculation_support_reason: "Pay type 'monthly_timesheet_hours' is not supported.",
  };
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([legacy]),
    ),
    http.put(
      `${base}/organizations/21/employees/7/compensations/41`,
      async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...legacy, ...saved });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  expect(
    (await screen.findAllByText("Payroll: requires review")).length,
  ).toBeGreaterThan(0);
  expect(
    screen.getAllByText("Timesheet costing: needs an explicit rate").length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText(/\brole rate\b|\brole override\b/i)).not.toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: /^Edit monthly timesheet hours revision/ }),
  );
  await user.clear(screen.getByLabelText("Revision notes"));
  await user.type(screen.getByLabelText("Revision notes"), "Reviewed");
  await user.click(screen.getByRole("button", { name: "Save revision" }));
  await waitFor(() => expect(saved?.notes).toBe("Reviewed"));
  expect(saved?.pay_type).toBe("monthly_timesheet_hours");
  expect(saved?.meta_json).toMatchObject({ prorate_by_hours: true });
});
test("legacy daily proportional option can be explicitly switched to Threshold mode", async () => {
  handlers();
  const legacyDaily = {
    id: 42,
    employee_id: 7,
    pay_type: "daily",
    rate_minor: 15000,
    currency: "KWD",
    overtime_rate_minor: 0,
    overtime_multiplier: 1.5,
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
    status: "ACTIVE",
    effective_from: "2025-06-01",
    notes: "Legacy daily",
    meta_json: { daily_method: "PROPORTIONAL" },
    components: [],
    calculation_supported: false,
  };
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([legacyDaily]),
    ),
    http.put(
      `${base}/organizations/21/employees/7/compensations/42`,
      async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...legacyDaily, ...saved, calculation_supported: true });
      },
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  await user.click(await screen.findByRole("button", { name: /^Edit daily revision/ }));
  expect(await screen.findByText(/Unsupported daily option/i)).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Switch to supported Threshold mode" }),
  );
  await user.click(screen.getByRole("button", { name: "Save revision" }));
  await waitFor(() => expect(saved?.meta_json).toEqual({ daily_method: "THRESHOLD" }));
});
test("commission shows payroll supported separately from automatic timesheet costing", async () => {
  handlers();
  const commission = {
    id: 43,
    employee_id: 7,
    pay_type: "commission",
    rate_minor: 200000,
    currency: "KWD",
    overtime_rate_minor: 0,
    overtime_multiplier: 1.5,
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
    status: "ACTIVE",
    effective_from: "2026-01-01",
    notes: "",
    meta_json: {},
    components: [],
    calculation_supported: true,
    payroll_calculation_supported: true,
    automatic_timesheet_costing_supported: false,
  };
  server.use(
    http.get(`${base}/organizations/21/employees/7/compensations`, () =>
      HttpResponse.json([commission]),
    ),
  );
  const { user } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Compensation & Pay" }));
  expect(
    (await screen.findAllByText("Payroll: supported")).length,
  ).toBeGreaterThan(0);
  expect(
    screen.getAllByText("Timesheet costing: needs an explicit rate").length,
  ).toBeGreaterThan(0);
  expect(screen.getByText(/not linked to sales/i)).toBeVisible();
  expect(
    screen.getByText(/does not check individual project, site, or date overrides/i),
  ).toBeVisible();
  expect(screen.queryByText(/\brole rate\b|\brole override\b/i)).not.toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: /^Edit commission revision/ }),
  );
  expect(
    await screen.findByText(/owner\/admin manual cost rate/i),
  ).toBeVisible();
  expect(screen.queryByText(/\brole rate\b|\brole override\b/i)).not.toBeInTheDocument();
});
