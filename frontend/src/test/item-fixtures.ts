import { http, HttpResponse } from "msw";
import { base, server } from "./identity-fixtures";

/** Price book fixtures and a paging/filtering msw handler that follows docs/retail-api-contract.md. */
export type ItemRow = {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  category: string;
  price_minor: number;
  cost_price_minor: number | null;
  tax_rate: number | null;
  track_stock: boolean;
  reorder_level_milli: number | null;
  archived_at: string | null;
  stock_on_hand_milli: number | null;
  meta_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};
export const rice: ItemRow = {
  id: 1,
  name: "Basmati rice 5 kg",
  sku: "RICE-5",
  barcode: "8901234567890",
  unit: "bag",
  category: "Groceries",
  price_minor: 12500,
  cost_price_minor: 9800,
  tax_rate: 5,
  track_stock: true,
  reorder_level_milli: 5000,
  archived_at: null,
  stock_on_hand_milli: 12500,
  meta_json: { keep: 1 },
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
};
export const bag: ItemRow = {
  ...rice,
  id: 2,
  name: "Carrier bag",
  sku: null,
  barcode: null,
  unit: "each",
  category: "Supplies",
  price_minor: 100,
  cost_price_minor: null,
  tax_rate: null,
  track_stock: false,
  reorder_level_milli: null,
  stock_on_hand_milli: null,
  meta_json: {},
};

/** Records every list request's query string so tests can assert on filters and paging. */
export function itemListHandlers(
  rows: readonly ItemRow[],
  requests: URLSearchParams[] = [],
) {
  return [
    http.get(`${base}/organizations/:id/items/categories`, () =>
      HttpResponse.json([
        ...new Set(rows.map((row) => row.category).filter(Boolean)),
      ]),
    ),
    http.get(`${base}/organizations/:id/items`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      requests.push(query);
      const q = (query.get("q") ?? "").toLowerCase();
      const archived = query.get("archived") === "true";
      const limit = Number(query.get("limit") ?? 50);
      const offset = Number(query.get("offset") ?? 0);
      const matches = rows.filter(
        (row) =>
          Boolean(row.archived_at) === archived &&
          (!query.get("category") || row.category === query.get("category")) &&
          (!query.get("barcode") || row.barcode === query.get("barcode")) &&
          (!query.get("sku") || row.sku === query.get("sku")) &&
          (!q ||
            [row.name, row.sku, row.barcode, row.category]
              .filter(Boolean)
              .some((value) => String(value).toLowerCase().includes(q))),
      );
      return HttpResponse.json({
        data: matches.slice(offset, offset + limit),
        total: matches.length,
        limit,
        offset,
      });
    }),
  ];
}

export function registerItemList(
  rows: readonly ItemRow[],
  requests: URLSearchParams[] = [],
) {
  server.use(...itemListHandlers(rows, requests));
  return requests;
}
