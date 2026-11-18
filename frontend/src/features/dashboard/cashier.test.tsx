import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { server } from "../../test/identity-fixtures";
import {
  overviewResponse,
  retailModules,
  retailOrg,
  serveRetail,
  stockSummary,
  type RetailServe,
} from "../../test/overview-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

async function setup(role: Role, serve: RetailServe = {}) {
  const requests = serveRetail(serve);
  const route = await coreSetup("/org/21/dashboard", role, retailModules, retailOrg);
  serveRetail(serve, requests);
  return route;
}

test("a cashier gets Record sale and Record payment but no Add item and no setup checklist", async () => {
  await setup("cashier", { overview: overviewResponse });
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(screen.getByRole("link", { name: "Record sale" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Record payment" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Add item" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Get your business ready" })).toBeNull();
});

test("the low stock card leaves out Stock value when the server hides it (null), instead of showing zero", async () => {
  await setup("cashier", {
    overview: overviewResponse,
    stock: { ...stockSummary, stock_value_minor: null },
  });
  const heading = await screen.findByRole("heading", { name: "Low stock" });
  const card = heading.closest("section")!;
  expect(await within(card).findByText("3 items")).toBeVisible();
  expect(within(card).queryByText("Stock value")).toBeNull();
  expect(within(card).queryByText(/0\.000/)).toBeNull();
});

test("an owner still sees the Stock value", async () => {
  await setup("owner", { overview: overviewResponse });
  const heading = await screen.findByRole("heading", { name: "Low stock" });
  expect(await within(heading.closest("section")!).findByText("Stock value")).toBeVisible();
});

/** What the browser asked for while a cashier's dashboard loaded. */
function watchRequests() {
  const paths: string[] = [];
  server.events.on("request:start", ({ request }) => {
    paths.push(new URL(request.url).pathname);
  });
  return paths;
}
afterEach(() => server.events.removeAllListeners());

test("a cashier in a shop that also invoices gets no invoices card and no request for documents or the command center", async () => {
  const paths = watchRequests();
  // The shop is "retail" and has invoices on: an owner sees the card, a cashier does not.
  serveRetail({ overview: overviewResponse, invoices: 3 });
  const route = await coreSetup(
    "/org/21/dashboard",
    "cashier",
    [...retailModules, "invoices"],
    retailOrg,
  );
  serveRetail({ overview: overviewResponse, invoices: 3 });
  expect(route.router.state.location.pathname).toBe("/org/21/dashboard");
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(screen.queryByRole("heading", { name: "Invoices" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(paths.filter((path) => /\/(documents|dashboard)$/.test(path))).toEqual([]);
});

test("in a non-retail organization a cashier gets the retail sections and the till links, not the command center or error panels", async () => {
  const paths = watchRequests();
  serveRetail({ overview: overviewResponse });
  await coreSetup(
    "/org/21/dashboard",
    "cashier",
    ["dashboard", "clients", "customer_accounts", "sales", "invoices", "projects"],
    { ...coreOrg, business_type: "agency" },
  );
  serveRetail({ overview: overviewResponse });
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(screen.getByRole("link", { name: "Record sale" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Record payment" })).toBeVisible();
  expect(screen.queryByRole("group", { name: "Dashboard period" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(paths.filter((path) => /\/(documents|dashboard)$/.test(path))).toEqual([]);
});

test("a cashier whose organization has no customer accounts sees a plain welcome", async () => {
  const paths = watchRequests();
  serveRetail();
  await coreSetup(
    "/org/21/dashboard",
    "cashier",
    ["dashboard", "clients", "projects"],
    { ...coreOrg, business_type: "agency" },
  );
  serveRetail();
  expect(await screen.findByRole("heading", { name: "Welcome" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(paths.filter((path) => /\/(documents|dashboard)$/.test(path))).toEqual([]);
});

test("an owner of the same non-retail organization still gets the command center", async () => {
  serveRetail({ overview: overviewResponse });
  await coreSetup(
    "/org/21/dashboard",
    "owner",
    ["dashboard", "clients", "customer_accounts", "invoices"],
    { ...coreOrg, business_type: "agency" },
  );
  serveRetail({ overview: overviewResponse });
  expect(
    await screen.findByRole("group", { name: "Dashboard period" }),
  ).toBeVisible();
});
