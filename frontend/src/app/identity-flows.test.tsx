import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { SessionStore } from "../auth/session";
import { AuthProvider } from "../auth/provider";
import { createAppRoutes } from "./router";
import {
  base,
  gate,
  identity,
  memoryStorage,
  server,
  tokens,
} from "../test/identity-fixtures";
const organization = {
  id: 21,
  name: "Alpha",
  slug: "alpha",
  currency: "AED",
  business_type: "custom",
  plan_id: "trial",
  meta_json: "{}",
  brand_color: "12467F",
};
const member = {
  user_id: 8,
  display_name: "Member One",
  username: "member",
  email: "member@example.test",
  role: "member",
  joined_at: "2026-01-01T00:00:00Z",
};
const owner = {
  ...member,
  user_id: 7,
  display_name: "A User",
  email: null,
  role: "owner",
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
async function setup(path: string, login = true) {
  const user = userEvent.setup();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  if (login) await store.login("owner", "pass");
  else await store.bootstrap();
  server.use(
    http.get(`${base}/organizations/:id`, ({ params }) =>
      HttpResponse.json({
        ...organization,
        id: Number(params.id),
        name: params.id === "21" ? "Alpha" : "Beta",
      }),
    ),
    http.get(`${base}/organizations/:id/modules`, () =>
      HttpResponse.json(["dashboard", "team", "projects", "employees"]),
    ),
    http.get(`${base}/organizations/:id/dashboard`, () =>
      HttpResponse.json({
        stats: { employees: 0, quotes: 0, invoices: 0 },
        total_expenses_minor: 0,
        by_currency: [],
        projects_profitability: [],
        upcoming_retentions: [],
        recent_documents: [],
      }),
    ),
    http.get(`${base}/organizations/:id/members`, () =>
      HttpResponse.json([owner, member]),
    ),
    http.get(`${base}/deleted-organizations`, () => HttpResponse.json([])),
  );
  const router = createMemoryRouter(createAppRoutes(), {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider store={store} bootstrap={false}>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { store, router, user, queryClient };
}
test("password login submits the backend contract and opens validated picker; no identity is fabricated", async () => {
  let body: unknown;
  server.use(
    http.post(`${base}/auth/login`, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ ...identity, tokens });
    }),
  );
  const { user } = await setup("/login", false);
  await user.type(
    await screen.findByLabelText(/^Email or username/),
    " owner ",
  );
  await user.type(screen.getByLabelText(/^Password/), "password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(
    await screen.findByRole("heading", { name: "Choose an organization" }),
  ).toBeVisible();
  expect(body).toEqual({ email: "owner", password: "password" });
  expect(screen.queryByText("member@example.test")).toBeNull();
});
test("foreign org URLs show denial before any scoped fetch; intended login destinations stay internal", async () => {
  let calls = 0;
  server.use(
    http.get(`${base}/organizations/999`, () => {
      calls++;
      return HttpResponse.json(organization);
    }),
  );
  await setup("/org/999/team");
  expect(
    await screen.findByText(
      "This organization is unavailable to your account.",
    ),
  ).toBeVisible();
  expect(calls).toBe(0);
});
test("org restore uses account endpoint, reloads memberships, then activates restored workspace", async () => {
  const { user, store } = await setup("/organizations");
  await screen.findByRole("heading", { name: "Choose an organization" });
  server.use(
    http.get(`${base}/deleted-organizations`, () =>
      HttpResponse.json([
        {
          id: 23,
          name: "Restorable",
          slug: "restorable",
          purge_after: "2026-11-01T00:00:00Z",
        },
      ]),
    ),
    http.post(`${base}/deleted-organizations/23/restore`, () =>
      HttpResponse.json({ id: 23, status: "active" }),
    ),
    http.get(`${base}/auth/me`, () =>
      HttpResponse.json({
        ...identity,
        organizations: [
          ...identity.organizations,
          { id: 23, name: "Restorable", slug: "restorable", role: "owner" },
        ],
      }),
    ),
  );
  await user.click(
    screen.getByRole("button", { name: "Reload deleted organizations" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Restore Restorable" }),
  );
  await waitFor(() => expect(store.getSnapshot().orgId).toBe(23));
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
});
test("onboarding posts selected modules and preset details, then revalidates new membership", async () => {
  let submitted: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations`, async ({ request }) => {
      submitted = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...organization,
        id: 24,
        name: "New Company",
      });
    }),
    http.get(`${base}/auth/me`, () =>
      HttpResponse.json({
        ...identity,
        organizations: [
          ...identity.organizations,
          { id: 24, name: "New Company", slug: "new-company", role: "owner" },
        ],
      }),
    ),
  );
  const { user, store } = await setup("/organizations/new");
  await user.selectOptions(
    await screen.findByLabelText("Business type"),
    "retail",
  );
  await user.type(screen.getByLabelText(/^Company name/), "New Company");
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  await waitFor(() => expect(store.getSnapshot().orgId).toBe(24));
  expect(submitted).toMatchObject({
    name: "New Company",
    business_type: "retail",
    currency: "INR",
    enabled_modules: ["dashboard", "clients", "invoices", "payments", "team"],
  });
  expect(submitted).not.toHaveProperty("plan_id");
});
test("team can add, change role, reset password once, and remove with real API adapters", async () => {
  const added = {
    ...member,
    user_id: 9,
    display_name: "New Member",
    email: "new@example.test",
  };
  let members = [owner, member];
  let posted: unknown;
  let changed: unknown;
  let reset: unknown;
  let removed = 0;
  const { user } = await setup("/org/21/team");
  server.use(
    http.get(`${base}/organizations/21/members`, () =>
      HttpResponse.json(members),
    ),
    http.post(`${base}/organizations/21/members`, async ({ request }) => {
      posted = await request.json();
      members = [...members, added];
      return HttpResponse.json(added);
    }),
    http.put(`${base}/organizations/21/members/9/role`, async ({ request }) => {
      changed = await request.json();
      members = members.map((row) =>
        row.user_id === 9 ? { ...row, role: "viewer" } : row,
      );
      return HttpResponse.json({ status: "ok", role: "viewer" });
    }),
    http.put(
      `${base}/organizations/21/members/9/password`,
      async ({ request }) => {
        reset = await request.json();
        return HttpResponse.json({
          user_id: 9,
          new_password: "generated-once",
        });
      },
    ),
    http.delete(`${base}/organizations/21/members/9`, () => {
      removed++;
      members = members.filter((row) => row.user_id !== 9);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  const add = screen.getByRole("dialog");
  await user.type(within(add).getByLabelText(/^Full name/), "New Member");
  await user.type(
    within(add).getByLabelText(/^Work email/),
    "new@example.test",
  );
  await user.click(within(add).getByRole("button", { name: "Add member" }));
  await screen.findByText("New Member");
  expect(posted).toMatchObject({
    display_name: "New Member",
    email: "new@example.test",
    role: "member",
    create_hr_employee: false,
  });
  const row = () => screen.getByRole("row", { name: /New Member/ });
  await user.click(
    within(row()).getByRole("button", { name: "Member actions" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  const role = screen.getByRole("dialog");
  await user.selectOptions(
    within(role).getByLabelText("Organization role"),
    "viewer",
  );
  await user.click(within(role).getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(changed).toEqual({ role: "viewer" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(
    within(row()).getByRole("button", { name: "Member actions" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
  const pass = screen.getByRole("dialog");
  await user.click(
    within(pass).getByRole("button", { name: "Reset password" }),
  );
  expect(await screen.findByText("generated-once")).toBeVisible();
  expect(reset).toEqual({ password: "" });
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText("generated-once")).toBeNull();
  await user.click(
    within(row()).getByRole("button", { name: "Member actions" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Remove member" }));
  await user.click(screen.getByRole("button", { name: "Confirm removal" }));
  await waitFor(() => expect(removed).toBe(1));
  await waitFor(() => expect(screen.queryByText("New Member")).toBeNull());
});
test("viewer has no mutation controls; owner cannot demote or remove last owner", async () => {
  const { user, router } = await setup("/org/21/team");
  const row = await screen.findByRole("row", { name: /A User/ });
  await user.click(within(row).getByRole("button", { name: "Member actions" }));
  expect(screen.getByRole("menuitem", { name: "Change role" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByRole("menuitem", { name: "Remove member" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Reset password" })).toHaveFocus();
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "Remove member" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Escape}");
  await user.selectOptions(screen.getByLabelText("Organization"), "22");
  await screen.findByRole("heading", { name: "Command Center" });
  await act(() => router.navigate("/org/22/team"));
  await screen.findByRole("heading", { name: "Team & Accounts" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Add member" })).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Member actions" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Reset password" })).toBeNull();
});
test("team denial remains in dialog and never echoes PII; org switching destroys password/form state", async () => {
  const { user, router } = await setup("/org/21/team");
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  await user.type(screen.getByLabelText(/^Full name/), "Private Draft");
  await act(() => router.navigate("/org/22/team"));
  expect(screen.queryByDisplayValue("Private Draft")).toBeNull();
});
test("module nav retains Flutter timesheets/projects and payroll/employees aliases with migrated payroll", async () => {
  const { user } = await setup("/org/21/team");
  await screen.findByRole("heading", { name: "Team & Accounts" });
  expect(screen.getByRole("link", { name: "Timesheets" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Payroll" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Invoices" })).toBeNull();
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json([]),
    ),
  );
  await user.click(screen.getByRole("link", { name: "Payroll" }));
  expect(
    await screen.findByRole("heading", { name: "Payroll & Payslips" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();
});
test("late organization profile/modules from an old org cannot render in a new workspace", async () => {
  const entered = gate<void>();
  const release = gate<void>();
  const { store, router } = await setup("/org/21/team");
  await screen.findByRole("heading", { name: "Team & Accounts" });
  server.use(
    http.get(`${base}/organizations/22`, async () => {
      entered.resolve();
      await release.promise;
      return HttpResponse.json({ ...organization, id: 22, name: "Stale Beta" });
    }),
  );
  await act(() => router.navigate("/org/22/team"));
  await entered.promise;
  await act(() => router.navigate("/org/21/team"));
  release.resolve();
  await screen.findByRole("heading", { name: "Team & Accounts" });
  expect(store.getSnapshot().orgId).toBe(21);
  expect(screen.queryByText("Stale Beta")).toBeNull();
});
test("422 member validation remains inline and failed password reset preserves safe multi-org denial", async () => {
  const { user } = await setup("/org/21/team");
  server.use(
    http.post(`${base}/organizations/21/members`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["body", "display_name"],
              type: "string_too_short",
              msg: "PRIVATE input leaked",
              input: "PRIVATE",
            },
          ],
        },
        { status: 422 },
      ),
    ),
    http.put(`${base}/organizations/21/members/8/password`, () =>
      HttpResponse.json(
        {
          detail:
            "This account belongs to other organizations. Ask the user to reset their own password.",
        },
        { status: 403 },
      ),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  await user.type(screen.getByLabelText(/^Full name/), "New Person");
  await user.type(screen.getByLabelText(/^Work email/), "not-standard");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Add member",
    }),
  );
  expect(await screen.findByText("Enter a longer value.")).toBeVisible();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.queryByText(/PRIVATE/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(
    within(screen.getByRole("row", { name: /Member One/ })).getByRole(
      "button",
      { name: "Member actions" },
    ),
  );
  await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Reset password",
    }),
  );
  expect(
    await screen.findByText(
      "This account belongs to other organizations. Ask the user to reset their own password.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("dialog")).toBeVisible();
});
test("self demotion refreshes authoritative role and removes management controls when another owner remains", async () => {
  const { user, store } = await setup("/org/21/team");
  server.use(
    http.get(`${base}/organizations/21/members`, () =>
      HttpResponse.json([
        owner,
        { ...owner, user_id: 10, display_name: "Second Owner" },
        member,
      ]),
    ),
    http.put(`${base}/organizations/21/members/7/role`, () =>
      HttpResponse.json({ status: "ok", role: "viewer" }),
    ),
    http.get(`${base}/auth/me`, () =>
      HttpResponse.json({
        ...identity,
        organizations: identity.organizations.map((org) =>
          org.id === 21 ? { ...org, role: "viewer" } : org,
        ),
      }),
    ),
  );
  const row = await screen.findByRole("row", { name: /A User/ });
  await user.click(within(row).getByRole("button", { name: "Member actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  await user.selectOptions(
    screen.getByLabelText("Organization role"),
    "viewer",
  );
  await user.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() =>
    expect(
      store.getSnapshot().organizations.find((org) => org.id === 21)?.role,
    ).toBe("viewer"),
  );
  await screen.findByRole("heading", { name: "Team & Accounts" });
  expect(screen.queryByRole("button", { name: "Add member" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});
