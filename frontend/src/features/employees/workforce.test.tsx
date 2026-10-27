import { File as NodeFile } from "node:buffer";
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor, within, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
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
  await user.click(await screen.findByRole("button", { name: "Compensation & Pay" }));
  await user.click(
    await screen.findByRole("button", { name: "Edit" }),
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
  await user.click(
    await screen.findByRole("button", { name: "Documents & Compliance" }),
  );
  await user.upload(
    screen.getByLabelText("Select file"),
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
  await user.click(screen.getByRole("button", { name: "Directory cards view" }));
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
test("termination submits dates and reassignment; restore preserves server lifecycle fields", async () => {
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
  await user.selectOptions(
    screen.getByLabelText("Reassign direct reports"),
    "8",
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
  await user.click(screen.getByRole("menuitem", { name: "Restore" }));
  await user.click(screen.getByRole("button", { name: "Confirm restore" }));
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Confirm restore" })).not.toBeInTheDocument();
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
      return new HttpResponse("private A file", {
        headers: { "Content-Type": "application/pdf" },
      });
    }),
  );
  const { user, router } = await coreSetup("/org/21/employees/7", "owner", [
    "employees",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Documents & Compliance" }),
  );
  await user.click(
    within(await screen.findByRole("row", { name: /A-private[.]pdf/ })).getByRole("button", { name: "Download" }),
  );
  await waitFor(() => expect(requested).toBe(true));
  await act(() => router.navigate("/org/21/employees/8"));
  await screen.findByRole("heading", { name: "Bea Worker" });
  await act(async () => resolve?.());
  expect(
    screen.queryByRole("dialog", { name: "File ready" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("A-private.pdf")).not.toBeInTheDocument();
});
test("compliance registration sends a masked-number source payload and known employee attachment only", async () => {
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
  await user.click(
    await screen.findByRole("button", { name: "Documents & Compliance" }),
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
});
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
  await user.click(
    await screen.findByRole("button", { name: "Documents & Compliance" }),
  );
  await user.click(
    within(await screen.findByRole("row", { name: /private[.]pdf/ })).getByRole("button", { name: "Download" }),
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
  expect(screen.getByText("Sep 1, 2026")).toBeVisible();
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
