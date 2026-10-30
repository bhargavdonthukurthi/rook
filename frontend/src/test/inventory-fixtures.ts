import { http, HttpResponse } from "msw";
import { base, server } from "./identity-fixtures";
import { coreSetup } from "./core-fixtures";
import type { Role } from "../api/contracts";

/** Shared fixtures for the inventory screens' tests (items, movements and routes that follow docs/retail-api-contract.md). */
export const modules = ["dashboard", "clients", "invoices", "price_book", "inventory"];
export const item = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  name: `Item ${id}`,
  sku: `SKU-${id}`,
  barcode: null,
  unit: "kg",
  category: "Produce",
  price_minor: 1500,
  cost_price_minor: 1000,
  tax_rate: null,
  track_stock: true,
  reorder_level_milli: 5000,
  archived_at: null,
  stock_on_hand_milli: 12500,
  meta_json: {},
  ...over,
});
export const rice = item(1, { name: "Rice", stock_on_hand_milli: 12500 });
export const lentils = item(2, { name: "Lentils", stock_on_hand_milli: 4000 });
export const sugar = item(3, {
  name: "Sugar",
  stock_on_hand_milli: -250,
  reorder_level_milli: null,
});
export const salt = item(4, {
  name: "Salt",
  sku: "SALT-1",
  unit: "bag",
  track_stock: false,
  reorder_level_milli: null,
  stock_on_hand_milli: null,
  cost_price_minor: 250,
  tax_rate: 5,
  meta_json: { keep: { nested: 1 } },
});
export const flour = item(5, {
  name: "Flour",
  sku: "FLOUR-1",
  track_stock: false,
  reorder_level_milli: null,
  stock_on_hand_milli: null,
});
export const summary = {
  tracked_items: 3,
  low_stock_count: 1,
  negative_count: 1,
  stock_value_minor: 123456,
};
export const movement = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  item_id: 1,
  item_name: "Rice",
  quantity_milli: 5000,
  reason: "purchase",
  reference_type: null,
  reference_id: null,
  unit_cost_minor: null,
  note: null,
  movement_date: "2026-10-05",
  created_by_user_id: 7,
  created_at: "2026-10-05T10:00:00Z",
  ...over,
});
export const paged = (data: unknown[], total = data.length, offset = 0) => ({
  data,
  total,
  limit: 20,
  offset,
});

/** Items route that follows the contract for q, track_stock, limit and offset. */
export const itemsRoute = (rows: unknown[], requests: URL[] = []) =>
  http.get(`${base}/organizations/21/items`, ({ request }) => {
    const url = new URL(request.url);
    requests.push(url);
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const tracking = url.searchParams.get("track_stock");
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const matches = (rows as Record<string, unknown>[]).filter(
      (row) =>
        (tracking === null || String(row.track_stock) === tracking) &&
        (!q ||
          [row.name, row.sku].some((value) =>
            String(value).toLowerCase().includes(q),
          )),
    );
    return HttpResponse.json(
      paged(matches.slice(offset, offset + limit), matches.length, offset),
    );
  });
/** `movementTotal` is how many movements any item has: 0 means "no history yet". */
export const movementsRoute = (movementTotal = 3) =>
  http.get(`${base}/organizations/21/stock-movements`, () =>
    HttpResponse.json(paged(movementTotal ? [movement(1)] : [], movementTotal)),
  );

export async function openStock(
  role: Role = "owner",
  rows: unknown[] = [rice, lentils, sugar, salt, flour],
  movementTotal = 3,
) {
  const requests: URL[] = [];
  const setup = await coreSetup("/org/21/inventory", role, modules);
  server.use(
    movementsRoute(movementTotal),
    http.get(`${base}/organizations/21/stock/summary`, () =>
      HttpResponse.json(summary),
    ),
    http.get(`${base}/organizations/21/items/categories`, () =>
      HttpResponse.json(["Dairy", "Produce"]),
    ),
    itemsRoute(rows, requests),
  );
  await setup.queryClient.invalidateQueries();
  return { ...setup, requests };
}

