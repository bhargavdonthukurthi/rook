import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  itemsRoute,
  lentils,
  modules,
  movementsRoute,
  rice,
  sugar,
  summary,
} from "../../test/inventory-fixtures";
import {
  captureDownloads,
  exportRoute,
  fileFor,
} from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

async function open(path: string, role: Role = "owner", ready = "Rice") {
  cleanup();
  const route = await coreSetup(path, role, modules);
  server.use(
    movementsRoute(3),
    http.get(`${base}/organizations/21/stock/summary`, () =>
      HttpResponse.json(summary),
    ),
    http.get(`${base}/organizations/21/items/categories`, () =>
      HttpResponse.json(["Dairy", "Produce"]),
    ),
    itemsRoute([rice, lentils, sugar]),
  );
  await route.queryClient.invalidateQueries();
  await screen.findByRole("link", { name: ready });
  return route;
}

test("the stock page offers Export to the read roles and never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["admin", true],
    ["member", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/inventory", role);
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("Export carries the stock level, category and search on the page and saves stock-<date>.csv", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    "/org/21/inventory?stock=low&category=Dairy&table.q=lent",
    "owner",
    "Lentils",
  );
  server.use(exportRoute("stock/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.pathname).toBe("/api/v1/organizations/21/stock/export");
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    q: "lent",
    category: "Dairy",
    stock: "low",
  });
  expect(saved[0]!.name).toBe(fileFor("stock"));
});

test("with no filter the stock export has no parameters", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/inventory", "viewer");
  server.use(exportRoute("stock/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect([...requests[0]!.searchParams.keys()]).toEqual([]);
});
