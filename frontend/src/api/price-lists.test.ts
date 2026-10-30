import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import { itemSchema, itemsApi } from "./items";
import {
  priceListAssignmentSchema,
  priceListItemRowSchema,
  priceListSchema,
  priceListsApi,
  priceUpdateReportSchema,
} from "./price-lists";
import { base, server } from "../test/identity-fixtures";
import { rice } from "../test/item-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const api = new ApiClient("http://api.test", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});
const wire = {
  id: 7,
  name: "Wholesale",
  description: null,
  archived_at: null,
  item_count: 3,
  assigned_customer_count: 2,
  meta_json: "{}",
  created_at: "2026-10-01T00:00:00Z",
  updated_at: null,
};

/** The query strings and bodies the adapter sends, answered with an empty page / the given row. */
function spy() {
  const seen: { method: string; url: URL; body?: unknown }[] = [];
  const record = async (request: Request) => {
    seen.push({
      method: request.method,
      url: new URL(request.url),
      body: request.method === "GET" ? undefined : await request.json().catch(() => undefined),
    });
  };
  const empty = { data: [], total: 0, limit: 50, offset: 0 };
  server.use(
    http.get(`${base}/organizations/21/price-lists/assignments`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(empty);
    }),
    http.get(`${base}/organizations/21/price-lists/:id/items`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(empty);
    }),
    http.put(`${base}/organizations/21/price-lists/:id/items`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        dry_run: true,
        created: 1,
        updated: 0,
        removed: 0,
        unchanged: 0,
        errors: [],
        results: [{ index: 0, action: "create", item_id: 1 }],
      });
    }),
    http.get(`${base}/organizations/21/price-lists`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(empty);
    }),
    http.put(`${base}/organizations/21/customer-accounts/4/price-list`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        client_id: 4,
        client_name: "Legal Client",
        price_list_id: null,
        price_list_name: null,
        price_list_archived: false,
      });
    }),
    http.get(`${base}/organizations/21/items`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(empty);
    }),
    http.get(`${base}/organizations/21/items/1`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(rice);
    }),
  );
  return seen;
}

test("a price list row fills its defaults and reads meta_json sent as text", () => {
  expect(priceListSchema.parse(wire)).toMatchObject({
    id: 7,
    description: "",
    archived_at: null,
    item_count: 3,
    assigned_customer_count: 2,
    meta_json: {},
    updated_at: null,
  });
  expect(() => priceListSchema.parse({ ...wire, id: "x" })).toThrow();
});

test("a grid row keeps null when the item uses the base price, and 0 is a price", () => {
  const row = {
    item_id: 1,
    name: "Rice",
    sku: "RICE-5",
    barcode: null,
    unit: "bag",
    category: "Groceries",
    archived_at: null,
    base_price_minor: 12500,
    price_minor: null,
    effective_price_minor: 12500,
    source: "base",
  };
  expect(priceListItemRowSchema.parse(row)).toMatchObject({ price_minor: null, source: "base" });
  expect(
    priceListItemRowSchema.parse({ ...row, price_minor: 0, effective_price_minor: 0, source: "list" }),
  ).toMatchObject({ price_minor: 0, source: "list" });
  expect(() => priceListItemRowSchema.parse({ ...row, source: "other" })).toThrow();
  expect(() => priceListItemRowSchema.parse({ ...row, base_price_minor: 2 ** 60 })).toThrow();
});

test("an assignment names the customer's list, or none", () => {
  expect(
    priceListAssignmentSchema.parse({ client_id: 4, client_name: "A", price_list_id: null }),
  ).toEqual({
    client_id: 4,
    client_name: "A",
    price_list_id: null,
    price_list_name: null,
    price_list_archived: false,
  });
});

test("the bulk update report keeps every count and per-row result", () => {
  const report = priceUpdateReportSchema.parse({
    dry_run: false,
    created: 1,
    updated: 2,
    removed: 3,
    unchanged: 4,
    errors: [{ index: 5, field: "sku", message: "Unknown SKU" }],
    results: [{ index: 5, action: "error", item_id: null }],
  });
  expect(report).toMatchObject({ created: 1, updated: 2, removed: 3, unchanged: 4 });
  expect(report.errors[0]).toEqual({ index: 5, field: "sku", message: "Unknown SKU" });
  expect(() =>
    priceUpdateReportSchema.parse({ ...report, results: [{ index: 0, action: "weird", item_id: 1 }] }),
  ).toThrow();
});

test("list queries drop empty text and false flags, and trim the search", async () => {
  const seen = spy();
  await priceListsApi.list(api, context, { q: "  whole ", include_archived: true, limit: 50, offset: 0 });
  await priceListsApi.list(api, context, { q: "  ", include_archived: false });
  expect(seen[0]!.url.searchParams.get("q")).toBe("whole");
  expect(seen[0]!.url.searchParams.get("include_archived")).toBe("true");
  expect(seen[1]!.url.searchParams.has("q")).toBe(false);
  expect(seen[1]!.url.searchParams.has("include_archived")).toBe(false);
});

test("grid queries send the category and the priced-only flag only when set", async () => {
  const seen = spy();
  await priceListsApi.items(api, context, 7, { limit: 50, offset: 100, category: "Snacks", only_overridden: true });
  await priceListsApi.items(api, context, 7, { limit: 50, offset: 0, only_overridden: false });
  const [first, second] = seen;
  expect(first!.url.pathname.endsWith("/price-lists/7/items")).toBe(true);
  expect(Object.fromEntries(first!.url.searchParams)).toEqual({
    category: "Snacks",
    only_overridden: "true",
    limit: "50",
    offset: "100",
  });
  expect(second!.url.searchParams.has("only_overridden")).toBe(false);
});

test("bulk updates carry dry_run explicitly and null prices; assignment sends the key even when clearing", async () => {
  const seen = spy();
  await priceListsApi.updateItems(api, context, 7, [{ sku: "A", price_minor: null }, { item_id: 2, price_minor: 0 }], {
    dryRun: false,
  });
  await priceListsApi.assign(api, context, 4, null);
  expect(seen[0]!.body).toEqual({
    rows: [{ sku: "A", price_minor: null }, { item_id: 2, price_minor: 0 }],
    dry_run: false,
  });
  expect(seen[1]!.body).toEqual({ price_list_id: null });
  expect(seen[1]!.url.pathname).toBe("/api/v1/organizations/21/customer-accounts/4/price-list");
});

test("assignments filter by customer or list", async () => {
  const seen = spy();
  await priceListsApi.assignments(api, context, { client_id: 4 });
  await priceListsApi.assignments(api, context, { price_list_id: 7, limit: 10 });
  expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ client_id: "4" });
  expect(Object.fromEntries(seen[1]!.url.searchParams)).toEqual({ price_list_id: "7", limit: "10" });
});

test("items send price_list_id and client_id only when set, on the list, exact lookups and the single item", async () => {
  const seen = spy();
  await itemsApi.list(api, context, { q: "x", limit: 8, offset: 0 });
  await itemsApi.list(api, context, { q: "x", limit: 8, offset: 0, priceListId: 7, clientId: 4 });
  await itemsApi.exact(api, context, { barcode: "123" });
  await itemsApi.exact(api, context, { barcode: "123", priceListId: 7 });
  await itemsApi.exact(api, context, { sku: "A", clientId: 4 });
  await itemsApi.get(api, context, 1);
  await itemsApi.get(api, context, 1, undefined, { priceListId: 7 });
  const query = (index: number) => Object.fromEntries(seen[index]!.url.searchParams);
  expect(query(0)).toEqual({ q: "x", limit: "8", offset: "0" });
  expect(query(1)).toMatchObject({ price_list_id: "7", client_id: "4" });
  expect(query(2)).not.toHaveProperty("price_list_id");
  expect(query(3)).toMatchObject({ barcode: "123", price_list_id: "7" });
  expect(query(3)).not.toHaveProperty("client_id");
  expect(query(4)).toMatchObject({ sku: "A", client_id: "4" });
  expect(query(5)).toEqual({});
  expect(query(6)).toEqual({ price_list_id: "7" });
});

test("an item only carries the resolved price fields when they were asked for", () => {
  expect(itemSchema.parse(rice)).not.toHaveProperty("effective_price_minor");
  expect(
    itemSchema.parse({ ...rice, effective_price_minor: 11000, price_source: "list", price_list_id: 7 }),
  ).toMatchObject({ price_minor: 12500, effective_price_minor: 11000, price_source: "list", price_list_id: 7 });
  expect(
    itemSchema.parse({ ...rice, effective_price_minor: 12500, price_source: "base", price_list_id: null }),
  ).toMatchObject({ price_source: "base", price_list_id: null });
});

test("the price list business-rule messages are shown, anything else is generic", () => {
  for (const detail of [
    "A price list with this name already exists",
    "This price list is archived; restore it to change its prices",
    "An archived price list cannot be assigned to a customer",
    "This price list is assigned to customers; unassign them or archive it instead",
  ])
    expect(ApiError.from(409, { detail }).message).toBe(detail);
  expect(ApiError.from(409, { detail: "Some other server text" }).message).toBe(
    "This action conflicts with the current record. Reload and try again.",
  );
});
