import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function openModules(initial: string[]) {
  let modules = initial;
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.put(`${base}/organizations/21/modules`, async ({ request }) => {
      modules = ((await request.json()) as { enabled_modules: string[] })
        .enabled_modules;
      return HttpResponse.json(modules);
    }),
  );
  await queryClient.invalidateQueries();
  await user.click(
    await screen.findByText(/Advanced: Industry presets & individual modules/i),
  );
  await screen.findByRole("switch", { name: "Inventory" });
  return { user };
}

const names = (group: HTMLElement) =>
  within(group)
    .getAllByRole("switch")
    .map((row) => row.getAttribute("aria-label"));

test("modules are grouped, with billing first and each module in its own group", async () => {
  await openModules(["dashboard", "team", "clients"]);
  expect(names(screen.getByRole("region", { name: "Billing" }))).toEqual([
    "Quotes",
    "Invoices",
    "Payments Received",
  ]);
  expect(names(screen.getByRole("region", { name: "Projects" }))).toEqual([
    "Projects",
    "Clients",
    "Payment Applications",
  ]);
  expect(names(screen.getByRole("region", { name: "People" }))).toEqual([
    "Team & Accounts",
    "Employees",
    "Timesheets",
    "Payroll",
  ]);
  expect(names(screen.getByRole("region", { name: "Documents" }))).toEqual([
    "Letters",
    "Doc Stamper",
  ]);
  const retail = screen.getByRole("region", { name: "Retail" });
  expect(names(retail)).toEqual([
    "Price book",
    "Customer accounts",
    "Sales",
    "Inventory",
    "Goods held",
    "Suppliers",
  ]);
  // Anything the groups do not name is still shown, under Other.
  expect(names(screen.getByRole("region", { name: "Other" }))).toEqual([
    "Dashboard",
  ]);
});

test("each retail row says what it does in plain words and shows what it needs as a chip", async () => {
  await openModules(["dashboard", "team", "clients"]);
  const retail = screen.getByRole("region", { name: "Retail" });
  expect(
    within(retail).getByText(/Your items and prices\. Needed for stock\./),
  ).toBeVisible();
  const accounts = within(retail).getByRole("switch", {
    name: "Customer accounts",
  });
  expect(
    within(accounts).getByText(/Credit sales, payments and a statement/),
  ).toBeVisible();
  expect(within(accounts).getByText("Needs: Clients")).toBeVisible();
  expect(
    within(within(retail).getByRole("switch", { name: "Sales" })).getByText(
      "Needs: Customer accounts",
    ),
  ).toBeVisible();
  expect(
    within(within(retail).getByRole("switch", { name: "Inventory" })).getByText(
      "Needs: Price book",
    ),
  ).toBeVisible();
  // The sentence is part of the switch's description for assistive technology.
  expect(accounts).toHaveAccessibleDescription(/Credit sales, payments/);
  // Price book needs nothing, so it has no chip.
  expect(
    within(
      within(retail).getByRole("switch", { name: "Price book" }),
    ).queryByText(/^Needs:/),
  ).toBeNull();
});

test("the notice about turned-on requirements appears beside the module that caused it, not at the top", async () => {
  const { user } = await openModules(["dashboard", "team", "clients"]);
  await user.click(screen.getByRole("switch", { name: "Inventory" }));
  const notice = await screen.findByText(
    "Inventory needs Price book, so Price book was turned on too.",
  );
  const item = notice.closest(".settings-module-item") as HTMLElement;
  expect(item).not.toBeNull();
  expect(within(item).getByRole("switch", { name: "Inventory" })).toBeVisible();
  // It is not repeated above the list.
  expect(screen.getAllByText(/was turned on too/)).toHaveLength(1);
});

test("the notice about a module that cannot be turned off appears on that module's row", async () => {
  const { user } = await openModules([
    "dashboard",
    "team",
    "price_book",
    "inventory",
  ]);
  await user.click(screen.getByRole("switch", { name: "Price book" }));
  const notice = await screen.findByText(
    "Price book cannot be turned off while Inventory is on. Turn it off first.",
  );
  const item = notice.closest(".settings-module-item") as HTMLElement;
  expect(within(item).getByRole("switch", { name: "Price book" })).toBeVisible();
  // Clicking another module clears the old notice.
  await user.click(screen.getByRole("switch", { name: "Letters" }));
  await waitFor(() =>
    expect(screen.queryByText(/cannot be turned off while/)).toBeNull(),
  );
});

test("turning Sales on turns on everything it chains to and names them", async () => {
  const { user } = await openModules(["dashboard", "team"]);
  await user.click(screen.getByRole("switch", { name: "Sales" }));
  const notice = await screen.findByText(
    /Sales needs Customer accounts and Clients/,
  );
  expect(
    within(notice.closest(".settings-module-item") as HTMLElement).getByRole(
      "switch",
      { name: "Sales" },
    ),
  ).toBeVisible();
});
