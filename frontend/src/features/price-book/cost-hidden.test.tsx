import { beforeAll, afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice, type ItemRow } from "../../test/item-fixtures";
import { priceListWorld, registerPriceLists, wholesale } from "../../test/price-list-fixtures";
import { itemSchema, type Item } from "../../api/items";
import { itemFormDefaults, itemPayload } from "./schemas";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  registerPriceLists(priceListWorld({ lists: [wholesale] }));
  server.use(
    http.get(`${base}/organizations/:id/stock/summary`, () =>
      HttpResponse.json({
        tracked_items: 1,
        low_stock_count: 0,
        negative_count: 0,
        stock_value_minor: null,
        archived_stock_value_minor: null,
        archived_items_with_stock: 0,
      }),
    ),
  );
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book", "inventory"];
/** What the server sends a cashier or viewer: every cost field is null (docs/retail-api-contract.md, Hidden fields). */
const hidden: ItemRow = { ...rice, cost_price_minor: null };

test("an item whose cost the server hides parses, with the cost as null", () => {
  const parsed = itemSchema.parse(hidden);
  expect(parsed.cost_price_minor).toBeNull();
});

const stored = (cost: number | null): Item => itemSchema.parse({ ...rice, cost_price_minor: cost });

test("a role that sees cost sends the cost from the form", () => {
  const current = stored(9800);
  const form = { ...itemFormDefaults(current), cost_price_minor: 10000 };
  expect(itemPayload(form, current, true).cost_price_minor).toBe(10000);
  const cleared = { ...itemFormDefaults(current), cost_price_minor: null };
  expect(itemPayload(cleared, current, true)).toHaveProperty("cost_price_minor", null);
});

test("a role that cannot see cost OMITS cost_price_minor, so it never sends null over a real cost", () => {
  // The server showed this role `null`; the payload must not carry the key at all.
  const current = stored(null);
  const payload = itemPayload(itemFormDefaults(current), current, false);
  expect(payload).not.toHaveProperty("cost_price_minor");
  expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty("cost_price_minor");
  expect(itemPayload(itemFormDefaults(undefined), undefined, false)).not.toHaveProperty("cost_price_minor");
});

test("an owner re-saving an item without touching the cost field keeps the stored cost", () => {
  const current = stored(9800);
  expect(itemPayload(itemFormDefaults(current), current, false).cost_price_minor).toBe(9800);
});

test.each(["owner", "member"] as const)("the items table shows a Cost column to an %s", async (role) => {
  registerItemList([rice]);
  await coreSetup("/org/21/price_book", role, modules);
  const table = await screen.findByRole("table", { name: /items/i });
  expect(within(table).getByRole("columnheader", { name: "Cost" })).toBeVisible();
  expect(within(table).getByText(/9[.,]800/)).toBeVisible();
});

test("for a cashier the null cost never shows as zero or as an empty Cost column, and they can edit only the sale price", async () => {
  registerItemList([hidden, { ...bag, cost_price_minor: null }]);
  let patched: Record<string, unknown> | undefined;
  server.use(
    http.patch(`${base}/organizations/21/items/1/price`, async ({ request }) => {
      patched = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...hidden, ...patched });
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "cashier", modules);
  const table = await screen.findByRole("table", { name: /items/i });
  expect(within(table).queryByRole("columnheader", { name: "Cost" })).toBeNull();
  expect(within(table).getByText(rice.name)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  await user.click(screen.getByRole("button", { name: `Edit price ${rice.name}` }));
  const dialog = await screen.findByRole("dialog", { name: `Edit price · ${rice.name}` });
  expect(within(dialog).queryByLabelText(/^Cost price/)).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Save price" }));
  await waitFor(() => expect(patched).toEqual({ price_minor: hidden.price_minor }));
});

test("a viewer sees the same read-only table without cost", async () => {
  registerItemList([hidden]);
  await coreSetup("/org/21/price_book", "viewer", modules);
  const table = await screen.findByRole("table", { name: /items/i });
  expect(within(table).queryByRole("columnheader", { name: "Cost" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
});

test("the item dialog of a member shows the Cost price field, and it saves the typed cost", async () => {
  registerItemList([rice]);
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21/items/1`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...rice, ...body });
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "member", modules);
  await screen.findByText(rice.name);
  await user.click(screen.getByRole("button", { name: /^Edit/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByLabelText(/^Cost price/)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(body).toBeDefined());
  expect(body!.cost_price_minor).toBe(9800);
});
