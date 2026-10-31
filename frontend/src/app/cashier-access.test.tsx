import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import type { Role } from "../api/contracts";
import { coreOrg, coreSetup } from "../test/core-fixtures";
import { server } from "../test/identity-fixtures";
import { serveRetail } from "../test/overview-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  server.resetHandlers();
});
afterAll(() => server.close());

/** Every module on, so the nav shows exactly what the role allows. */
const everything = [
  "dashboard",
  "projects",
  "clients",
  "quotes",
  "invoices",
  "payments",
  "price_book",
  "customer_accounts",
  "sales",
  "inventory",
  "goods_ledger",
  "employees",
  "timesheets",
  "payroll",
  "letters",
  "payment-applications",
  "doc_stamper",
];

async function open(path: string, role: Role, modules = everything) {
  const requests: string[] = [];
  server.events.on("request:start", ({ request }) => {
    requests.push(new URL(request.url).pathname);
  });
  serveRetail();
  const route = await coreSetup(path, role, modules, {
    ...coreOrg,
    business_type: "agency",
  });
  serveRetail();
  return { ...route, requests };
}

function navLabels() {
  return within(screen.getByRole("navigation", { name: "Workspace" }))
    .getAllByRole("link")
    .map((link) => link.textContent);
}

test("a cashier's menu is the retail pages only: no Settings, Team, Projects, documents, Payments received, Employees", async () => {
  await open("/org/21/clients", "cashier");
  await screen.findByRole("heading", { name: "Clients" });
  expect(navLabels()).toEqual([
    "Dashboard",
    "Clients",
    "Price book",
    "Customer accounts",
    "Sales",
    "Inventory",
    "Goods held",
  ]);
  // No gear and no bell in the header either.
  expect(screen.queryByRole("link", { name: "Workspace settings" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Notifications" })).toBeNull();
});

test("an owner, a member and a viewer keep every page and Settings in the menu", async () => {
  for (const role of ["owner", "member", "viewer"] as const) {
    cleanup();
    await open("/org/21/clients", role);
    await screen.findByRole("heading", { name: "Clients" });
    const labels = navLabels();
    for (const label of [
      "Projects",
      "Invoices",
      "Payment Applications",
      "Team & Accounts",
      "Settings",
      "Reports",
    ])
      expect(labels, role).toContain(label);
    // Every module, Reports (under Sales), Payment Applications (shown with invoices or projects), Team & Accounts
    // and Settings.
    expect(labels.length, role).toBe(everything.length + 4);
  }
});

test("the header gear and the notification bell follow the role", async () => {
  for (const [role, gear, bell] of [
    ["owner", true, true],
    ["member", true, true],
    ["viewer", true, false],
  ] as const) {
    cleanup();
    await open("/org/21/clients", role);
    await screen.findByRole("heading", { name: "Clients" });
    expect(
      !!screen.queryByRole("link", { name: "Workspace settings" }),
      role,
    ).toBe(gear);
    expect(!!screen.queryByRole("link", { name: "Notifications" }), role).toBe(
      bell,
    );
  }
});

test.each([
  "projects",
  "projects/5",
  "invoices",
  "quotes/new",
  "payments",
  "employees",
  "timesheets",
  "payroll",
  "letters",
  "payment-applications",
  "doc_stamper",
  "team",
  "settings",
  "settings/profile",
  "settings/team",
  "clients/4",
])(
  "a cashier who opens /org/21/%s directly gets the access denied page, and no request for it",
  async (path) => {
    const { requests } = await open(`/org/21/${path}`, "cashier");
    expect(
      await screen.findByRole("heading", { name: "Access denied" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Return to workspace" }),
    ).toHaveAttribute("href", "/org/21");
    // The menu is still there around the error.
    expect(screen.getByRole("navigation", { name: "Workspace" })).toBeVisible();
    expect(
      requests.filter((url) =>
        /\/(projects|documents|payments|employees|members|dashboard)$/.test(
          url,
        ),
      ),
    ).toEqual([]);
  },
);

test("a member still opens Projects", async () => {
  await open("/org/21/projects", "member");
  expect(await screen.findByRole("heading", { name: "Projects" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Access denied" })).toBeNull();
});

test("a disabled module is still 'turned off' for a cashier on a retail page, not 'access denied'", async () => {
  await open("/org/21/inventory", "cashier", ["customer_accounts", "clients"]);
  expect(
    await screen.findByText(/This module is turned off for your organization/),
  ).toBeVisible();
});

test("a cashier lands on the dashboard, then the first retail page, never a forbidden one", async () => {
  const dashboard = await open("/org/21", "cashier");
  expect(
    await screen.findByRole("heading", { name: "Dashboard" }),
  ).toBeVisible();
  expect(dashboard.router.state.location.pathname).toBe("/org/21/dashboard");
  cleanup();
  const clients = await open("/org/21", "cashier", [
    "projects",
    "clients",
    "invoices",
  ]);
  expect(await screen.findByRole("heading", { name: "Clients" })).toBeVisible();
  expect(clients.router.state.location.pathname).toBe("/org/21/clients");
});
