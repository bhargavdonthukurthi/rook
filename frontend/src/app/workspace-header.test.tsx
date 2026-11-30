import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../test/core-fixtures";
import { base, server } from "../test/identity-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("owner header links real settings routes without prefetching notifications and signs out through the account disclosure", async () => {
  let notifications = 0;
  server.use(
    http.get(`${base}/organizations/:id/notification-drafts`, () => {
      notifications++;
      return HttpResponse.json([]);
    }),
  );
  const { user, store } = await coreSetup("/org/21/clients", "owner", [
    "clients",
  ]);
  const header = await screen.findByRole("banner");
  expect(
    await screen.findByRole("heading", { name: "Clients", level: 1 }),
  ).toBeVisible();
  expect(
    within(header).getByRole("link", { name: "Workspace settings" }),
  ).toHaveAttribute("href", "/org/21/settings/profile");
  expect(
    within(header).getByRole("link", { name: "Notifications" }),
  ).toHaveAttribute("href", "/org/21/notifications");
  expect(
    screen.getAllByRole("combobox", { name: "Organization" }),
  ).toHaveLength(1);
  expect(notifications).toBe(0);
  await user.click(
    within(header).getByRole("button", { name: "Account menu" }),
  );
  // The account control is a real menu now, and the role is shown as a label ("Owner").
  const menu = await screen.findByRole("menu", { name: "Account menu" });
  expect(within(menu).getByText("A User")).toBeVisible();
  expect(within(menu).getByText("Owner")).toBeVisible();
  await user.click(within(menu).getByRole("menuitem", { name: "Sign out" }));
  expect(
    await screen.findByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("viewer workspace exposes named disabled bell with no unauthorized notification link or request", async () => {
  let notifications = 0;
  server.use(
    http.get(`${base}/organizations/:id/notification-drafts`, () => {
      notifications++;
      return HttpResponse.json([], { status: 403 });
    }),
  );
  await coreSetup("/org/21/clients", "viewer", ["clients"]);
  expect(
    await screen.findByRole("heading", { name: "Clients", level: 1 }),
  ).toBeVisible();
  const header = screen.getByRole("banner");
  expect(
    within(header).queryByRole("link", { name: "Notifications" }),
  ).toBeNull();
  expect(
    within(header).getByRole("button", { name: "Notifications" }),
  ).toBeDisabled();
  expect(
    within(header).getByRole("link", { name: "Workspace settings" }),
  ).toHaveAttribute("href", "/org/21/settings/profile");
  expect(notifications).toBe(0);
});

test("settings workspace preserves organization switcher and displays settings breadcrumb", async () => {
  await coreSetup("/org/21/settings/profile", "owner", ["clients"]);
  const header = await screen.findByRole("banner");
  expect(within(header).getByRole("combobox", { name: "Organization" })).toBeVisible();
  expect(within(header).getByText("Settings")).toBeVisible();
});

test("global + quick-create menu shows retail and subcontracting actions by preset and role", async () => {
  const { user } = await coreSetup("/org/21/clients", "owner", [
    "clients",
    "projects",
    "sales",
    "customer_accounts",
    "price_book",
    "suppliers",
    "quotes",
    "invoices",
    "payment_applications",
  ]);
  const header = await screen.findByRole("banner");
  const trigger = await within(header).findByRole("button", {
    name: "Quick create",
  });
  expect(trigger).toBeVisible();
  await user.click(trigger);

  const menu = await screen.findByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: /New POS Sale/i })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /Purchase Bill/i })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /New Quote/i })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /New Invoice/i })).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: /Payment Application/i })).toBeVisible();
});
