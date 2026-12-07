import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { server } from "../../test/identity-fixtures";
import { serveRetail } from "../../test/overview-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});
afterAll(() => server.close());

const NOTICE = "Track items and prices, customer credit statements, sales and stock.";

const customOrg = { ...coreOrg, business_type: "custom" };

async function open(
  modules: string[],
  role: Role = "owner",
  org: Record<string, unknown> = customOrg,
) {
  serveRetail();
  const route = await coreSetup("/org/21/dashboard", role, modules, org);
  serveRetail();
  return route;
}

test("an owner of an organization with no retail module sees the card and its two actions", async () => {
  await open(["dashboard", "invoices", "clients"]);
  expect(await screen.findByText(NOTICE)).toBeVisible();
  expect(screen.getByText("New: retail tools")).toBeVisible();
  expect(screen.getByRole("link", { name: "Choose modules" })).toHaveAttribute(
    "href",
    "/org/21/settings/modules",
  );
  expect(screen.getByRole("button", { name: "Not now" })).toBeVisible();
  // It sits in the command center.
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
});

test("admins see it too, members and viewers do not", async () => {
  await open(["dashboard", "invoices", "clients"], "admin");
  expect(await screen.findByText(NOTICE)).toBeVisible();
  cleanup();
  for (const role of ["member", "viewer"] as const) {
    await open(["dashboard", "invoices", "clients"], role);
    await screen.findByRole("heading", { name: "Command Center" });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    cleanup();
  }
});

test.each(["price_book", "customer_accounts", "sales", "inventory", "goods_ledger"])(
  "it is not shown once %s is on",
  async (retail) => {
    await open(["dashboard", "invoices", "clients", retail]);
    await screen.findByRole("heading", { name: /Command Center|Dashboard/ });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  },
);

test("it is not shown to a retail, subcontractor, agency, or professional business preset", async () => {
  for (const businessType of ["retail", "subcontractor", "agency", "professional"] as const) {
    await open(["dashboard", "clients", "invoices"], "owner", {
      ...coreOrg,
      business_type: businessType,
    });
    await screen.findByRole("heading", { level: 1, name: /Dashboard|Command Center/ });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    cleanup();
  }
});

test("Not now hides it and the choice is remembered for this person and organization", async () => {
  const { user } = await open(["dashboard", "invoices", "clients"]);
  await user.click(await screen.findByRole("button", { name: "Not now" }));
  expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  const keys = Object.keys(window.localStorage).filter((key) =>
    key.startsWith("solohq-retail-notice-dismissed:"),
  );
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/:21$/);
  cleanup();
  // A fresh visit in the same browser keeps it hidden.
  await open(["dashboard", "invoices", "clients"]);
  await screen.findByRole("heading", { name: "Command Center" });
  expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
});

test("it still shows and can be dismissed when storage is blocked", async () => {
  const { user } = await open(["dashboard", "invoices", "clients"]);
  await screen.findByText(NOTICE);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  await user.click(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument(),
  );
});
