import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { server } from "../../test/identity-fixtures";
import {
  overviewResponse,
  retailModules,
  retailOrg,
  serveRetail,
  type RetailServe,
} from "../../test/overview-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  server.resetHandlers();
});
afterAll(() => server.close());

async function setup(role: Role, serve: RetailServe = {}) {
  const requests = serveRetail(serve);
  const route = await coreSetup("/org/21/dashboard", role, retailModules, retailOrg);
  serveRetail(serve, requests);
  return route;
}

/** What the browser asked for while a dashboard route loaded. */
function watchRequests() {
  const paths: string[] = [];
  server.events.on("request:start", ({ request }) => {
    paths.push(new URL(request.url).pathname);
  });
  return paths;
}

test("a cashier who opens /org/21/dashboard in a retail org gets Access denied and makes no dashboard requests", async () => {
  const paths = watchRequests();
  await setup("cashier", { overview: overviewResponse });
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeVisible();
  expect(
    paths.filter((path) => /\/(documents|dashboard|customer-accounts\/overview)$/.test(path)),
  ).toEqual([]);
});

test("a cashier who opens /org/21/dashboard in a non-retail org gets Access denied and makes no dashboard requests", async () => {
  const paths = watchRequests();
  serveRetail({ overview: overviewResponse });
  await coreSetup(
    "/org/21/dashboard",
    "cashier",
    ["dashboard", "clients", "customer_accounts", "sales", "invoices", "projects"],
    { ...coreOrg, business_type: "agency" },
  );
  serveRetail({ overview: overviewResponse });
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeVisible();
  expect(
    paths.filter((path) => /\/(documents|dashboard|customer-accounts\/overview)$/.test(path)),
  ).toEqual([]);
});

test("an owner of a retail org still sees the Stock value on the dashboard", async () => {
  await setup("owner", { overview: overviewResponse });
  const heading = await screen.findByRole("heading", { name: "Low stock" });
  expect(
    await within(heading.closest("section")!).findByText("Stock value"),
  ).toBeVisible();
});

test("an owner of a non-retail org still gets the command center", async () => {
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
