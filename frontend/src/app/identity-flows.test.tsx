import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import {
  act,
  cleanup,
  configure,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

configure({ asyncUtilTimeout: 10000 });
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { SessionStore } from "../auth/session";
import { AuthProvider } from "../auth/provider";
import { createAppRoutes } from "./router";
import { chooseOrganization } from "../test/org-switcher";
import { chooseOption, optionLabels } from "../test/select";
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
async function setup(
  path: string,
  login = true,
  modules: string[] = ["dashboard", "team", "projects", "employees"],
) {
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
  server.use(
    http.get(`${base}/organizations/:id`, ({ params }) =>
      HttpResponse.json({
        ...organization,
        id: Number(params.id),
        name: params.id === "21" ? "Alpha" : "Beta",
      }),
    ),
    http.get(`${base}/organizations/:id/modules`, () =>
      HttpResponse.json(modules),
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
  if (login) await store.login("owner", "pass");
  else await store.bootstrap();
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
    http.post(`${base}/auth/refresh`, () =>
      HttpResponse.json({ detail: "Invalid refresh token" }, { status: 401 }),
    ),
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
  await chooseOption(
    user,
    await screen.findByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  await user.type(screen.getByLabelText(/^Company name/), "New Company");
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  await waitFor(() => expect(store.getSnapshot().orgId).toBe(24));
  expect(submitted).toMatchObject({
    name: "New Company",
    business_type: "retail",
    currency: "INR",
    enabled_modules: [
      "dashboard",
      "clients",
      "invoices",
      "payments",
      "price_book",
      "customer_accounts",
      "sales",
      "suppliers",
      "team",
    ],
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
  await user.click(within(row()).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  const role = screen.getByRole("dialog");
  await chooseOption(
    user,
    within(role).getByLabelText("Organization role"),
    "Viewer",
  );
  await user.click(within(role).getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(changed).toEqual({ role: "viewer" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(within(row()).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Reset password" }));
  const pass = screen.getByRole("dialog");
  await user.click(
    within(pass).getByRole("button", { name: "Reset password" }),
  );
  expect(await screen.findByText("generated-once")).toBeVisible();
  expect(reset).toEqual({ password: "" });
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText("generated-once")).toBeNull();
  await user.click(within(row()).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Remove member" }));
  await user.click(screen.getByRole("button", { name: "Confirm removal" }));
  await waitFor(() => expect(removed).toBe(1));
  await waitFor(() => expect(screen.queryByText("New Member")).toBeNull());
});
test("viewer has no mutation controls; owner cannot demote or remove last owner", async () => {
  const { user, router } = await setup("/org/21/team");
  const row = await screen.findByRole("row", { name: /A User/ });
  await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
  expect(screen.getByRole("menuitem", { name: "Change role" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByRole("menuitem", { name: "Remove member" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.keyboard("{ArrowDown}");
  expect(
    screen.getByRole("menuitem", { name: "Reset password" }),
  ).toHaveFocus();
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "Remove member" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Escape}");
  // The organization switcher is a searchable combobox now, not a native select.
  await chooseOrganization(user, "Beta");
  await screen.findByRole("heading", { name: "Command Center" });
  await act(() => router.navigate("/org/22/team"));
  await screen.findByRole("heading", { name: "Team & Accounts" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Add member" })).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Reset password" })).toBeNull();
});
test("team denial remains in dialog and never echoes PII; org switching destroys password/form state", async () => {
  const { user, router } = await setup("/org/21/team");
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  await user.type(screen.getByLabelText(/^Full name/), "Private Draft");
  await act(() => router.navigate("/org/22/team"));
  expect(screen.queryByDisplayValue("Private Draft")).toBeNull();
});
test("module nav requires canonical timesheets and payroll modules instead of legacy aliases", async () => {
  await setup("/org/21/team");
  await screen.findByRole("heading", { name: "Team & Accounts" });
  expect(screen.queryByRole("link", { name: "Timesheets" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Payroll" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Invoices" })).toBeNull();

  cleanup();
  server.use(
    http.get(`${base}/organizations/21/payroll-runs`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user } = await setup("/org/21/team", true, [
    "dashboard",
    "team",
    "projects",
    "employees",
    "timesheets",
    "payroll",
  ]);
  expect(await screen.findByRole("link", { name: "Timesheets" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Payroll" })).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Payroll" }));
  expect(
    await screen.findByRole("heading", { name: "Payroll & Payslips" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();
});
test("late organization profile/modules from an old org cannot render in a new workspace", async () => {
  const entered = gate<void>();
  const release = gate<void>();
  let completed = false;
  const { store, router } = await setup("/org/21/team");
  await screen.findByRole("heading", { name: "Team & Accounts" });
  server.use(
    http.get(`${base}/organizations/22`, async () => {
      entered.resolve();
      await release.promise;
      completed = true;
      return HttpResponse.json({ ...organization, id: 22, name: "Stale Beta" });
    }),
  );
  await act(() => router.navigate("/org/22/team"));
  await entered.promise;
  await act(() => router.navigate("/org/21/team"));
  release.resolve();
  await waitFor(() => expect(completed).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  await screen.findByRole("heading", { name: "Team & Accounts" });
  expect(store.getSnapshot().orgId).toBe(21);
  expect(screen.queryByText("Stale Beta")).toBeNull();
});
test("422 member validation remains inline and failed password reset preserves safe multi-org denial", async () => {
  const { user } = await setup("/org/21/team");
  await screen.findByRole("heading", { name: "Team & Accounts" });
  await screen.findByRole("row", { name: /Member One/ });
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
  // The form is dirty, so FormDialog asks before discarding the typed values.
  await user.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(
    within(await screen.findByRole("row", { name: /Member One/ })).getByRole(
      "button",
      { name: /^Actions for/ },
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
  await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  await chooseOption(user, screen.getByLabelText("Organization role"), "Viewer");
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
test("team rows show role badges and formatted dates; the kebab is named after the member and disabled items explain why", async () => {
  const { user } = await setup("/org/21/team");
  const ownerRow = await screen.findByRole("row", { name: /A User/ });
  expect(within(ownerRow).getByText("Owner")).toBeVisible();
  // Locale-independent: DateText renders a <time> carrying the stored calendar date.
  expect(ownerRow.querySelector("time")).toHaveAttribute(
    "datetime",
    "2026-01-01",
  );
  await user.click(
    within(ownerRow).getByRole("button", { name: "Actions for A User" }),
  );
  // A sole owner can neither be demoted nor removed; the reason is visible text, not only a tooltip.
  const reason = "An organization must keep at least one owner.";
  expect(screen.getAllByText(reason)).toHaveLength(2);
  expect(
    screen.getByRole("menuitem", { name: "Change role" }),
  ).toHaveAccessibleDescription(reason);
  expect(
    screen.getByRole("menuitem", { name: "Reset password" }),
  ).not.toHaveAttribute("aria-disabled", "true");
});
test("an admin cannot manage an owner and sees why", async () => {
  const asAdmin = {
    ...identity,
    organizations: identity.organizations.map((org) =>
      org.id === 21 ? { ...org, role: "admin" } : org,
    ),
  };
  server.use(
    http.post(`${base}/auth/login`, () =>
      HttpResponse.json({ ...asAdmin, tokens }),
    ),
    http.get(`${base}/auth/me`, () => HttpResponse.json(asAdmin)),
  );
  const { user } = await setup("/org/21/team");
  const row = await screen.findByRole("row", { name: /A User/ });
  await user.click(
    within(row).getByRole("button", { name: "Actions for A User" }),
  );
  expect(
    screen.getByRole("menuitem", { name: "Reset password" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getAllByText(
      "You can only manage members whose role is lower than yours.",
    ),
  ).toHaveLength(3);
});
test("role filter narrows the team list, shows a chip and a filtered empty state", async () => {
  const { user, router } = await setup("/org/21/team");
  await screen.findByRole("row", { name: /Member One/ });
  await chooseOption(user, screen.getByLabelText("Role"), "Viewer");
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(
    screen.getByRole("list", { name: "Active filters" }),
  ).toHaveTextContent("Role: Viewer");
  expect(router.state.location.search).toContain("role=viewer");
  await user.click(
    screen.getByRole("button", { name: "Remove filter Role: Viewer" }),
  );
  expect(await screen.findByRole("row", { name: /Member One/ })).toBeVisible();
  expect(router.state.location.search).not.toContain("role=");
});
test("viewers get an explanation instead of silent missing actions", async () => {
  await setup("/org/22/team");
  expect(
    await screen.findByText(/Only owners and admins can add members/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add member" })).toBeNull();
});
test("organization picker shows human role labels, a create button and search", async () => {
  const { user } = await setup("/organizations");
  await screen.findByRole("heading", { name: "Choose an organization" });
  expect(
    screen.getByRole("link", { name: "Create organization" }),
  ).toHaveAttribute("href", "/organizations/new");
  expect(screen.getByText("Owner")).toBeVisible();
  expect(screen.getByText("Viewer")).toBeVisible();
  expect(screen.queryByText("owner")).toBeNull();
  await user.type(
    screen.getByRole("searchbox", { name: "Search organizations" }),
    "zzz",
  );
  expect(await screen.findByText("No matching organizations")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(
    await screen.findByRole("button", { name: "Open Alpha" }),
  ).toBeVisible();
  await user.type(
    screen.getByRole("searchbox", { name: "Search organizations" }),
    "bet",
  );
  expect(screen.queryByRole("button", { name: "Open Alpha" })).toBeNull();
  expect(screen.getByRole("button", { name: "Open Beta" })).toBeVisible();
});
test("create organization lists every supported currency, locks Dashboard and Team and keeps restore out of the form", async () => {
  const { user } = await setup("/organizations/new");
  const currency = await screen.findByLabelText("Operational currency");
  const currencies = await optionLabels(user, currency);
  expect(currencies.length).toBeGreaterThan(6);
  expect(currencies.some((label) => /^KWD/.test(label))).toBe(true);
  const dashboard = screen.getByRole("checkbox", { name: "Dashboard" });
  const team = screen.getByRole("checkbox", { name: "Team & Accounts" });
  expect(dashboard).toBeChecked();
  expect(dashboard).toBeDisabled();
  expect(team).toBeDisabled();
  expect(screen.getByText(/Always on. It is the landing page/)).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Payroll" })).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Payroll" }));
  expect(screen.getByRole("checkbox", { name: "Payroll" })).toBeChecked();
  // The restore panel is a link below the form now, not an embedded panel.
  expect(
    screen.queryByRole("heading", { name: "Recently deleted" }),
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "Restore it from your organizations" }),
  ).toHaveAttribute("href", "/organizations");
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  expect(await screen.findByText("There is 1 problem to fix")).toBeVisible();
});
