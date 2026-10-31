import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import {
  priceListWorld,
  registerPriceLists,
  wholesale,
} from "../../test/price-list-fixtures";
import {
  captureDownloads,
  exportRoute,
  fileFor,
} from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  registerItemList([rice, bag]);
  registerPriceLists(
    priceListWorld({ lists: [wholesale], items: [rice, bag], prices: { 7: { 1: 11000 } } }),
  );
  server.use(
    http.get(`${base}/organizations/:id/stock/summary`, () =>
      HttpResponse.json({
        tracked_items: 3,
        low_stock_count: 2,
        negative_count: 0,
        stock_value_minor: 0,
      }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

const modules = ["clients", "price_book"];

async function open(path: string, role: Role = "owner") {
  cleanup();
  const route = await coreSetup(path, role, modules);
  // Filtered views may list no item at all: the page title is the one thing every view shows.
  await screen.findByRole("heading", { name: "Price book", level: 1 });
  return route;
}

test("the items page offers Export to the read roles and never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["admin", true],
    ["member", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/price_book", role);
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("items Export carries the search, category and archived filters", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    `/org/21/price_book?category=${rice.category}&table.q=rice`,
  );
  server.use(exportRoute("items/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests[0]!.pathname).toBe("/api/v1/organizations/21/items/export");
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    q: "rice",
    category: rice.category,
  });
  expect(saved[0]!.name).toBe(fileFor("items"));
});

test("items Export sends archived=true on the archived view and nothing when unfiltered", async () => {
  const requests: URL[] = [];
  captureDownloads();
  server.use(exportRoute("items/export", requests));
  const first = await open("/org/21/price_book?archived=true", "member");
  await first.user.click(await screen.findByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    archived: "true",
  });
});

test("an unfiltered items export has no parameters", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/price_book", "owner");
  server.use(exportRoute("items/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect([...requests[0]!.searchParams.keys()]).toEqual([]);
});

const LIST_PAGE = "/org/21/price_book/price-lists/7";

test("a price list offers Export to the read roles and never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    cleanup();
    await coreSetup(LIST_PAGE, role, modules);
    await screen.findByRole("heading", { name: "Wholesale" });
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("a price list Export names the list and carries the search, category and priced-only filters", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  cleanup();
  const { user } = await coreSetup(
    `${LIST_PAGE}?show=priced&category=${rice.category}&table.q=ri`,
    "member",
    modules,
  );
  await screen.findByRole("heading", { name: "Wholesale" });
  server.use(exportRoute("price-lists/7/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests[0]!.pathname).toBe(
    "/api/v1/organizations/21/price-lists/7/export",
  );
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    q: "ri",
    category: rice.category,
    only_overridden: "true",
  });
  expect(saved[0]!.name).toBe(fileFor("price-list-wholesale"));
});

test("an unfiltered price list export has no parameters", async () => {
  const requests: URL[] = [];
  captureDownloads();
  cleanup();
  const { user } = await coreSetup(LIST_PAGE, "owner", modules);
  await screen.findByRole("heading", { name: "Wholesale" });
  server.use(exportRoute("price-lists/7/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect([...requests[0]!.searchParams.keys()]).toEqual([]);
});
