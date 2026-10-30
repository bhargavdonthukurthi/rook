import { http, HttpResponse } from "msw";
import { base, server } from "./identity-fixtures";
import type { ItemRow } from "./item-fixtures";

/**
 * Price list fixtures and a stateful msw handler set that follows docs/retail-api-contract.md ("Price lists"): list,
 * create, rename, archive/restore/delete, the per-list price grid, the bulk price update (dry run by default, 422 report
 * on a committing batch with row errors) and the customer assignment. State lives in the returned `world`.
 */
export type ListRow = {
  id: number;
  name: string;
  description: string;
  archived_at: string | null;
  item_count: number;
  assigned_customer_count: number;
  meta_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};
export type AssignmentRow = {
  client_id: number;
  client_name: string;
  price_list_id: number | null;
};

export const wholesale: ListRow = {
  id: 7,
  name: "Wholesale",
  description: "Trade customers",
  archived_at: null,
  item_count: 0,
  assigned_customer_count: 0,
  meta_json: {},
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
};
export const staff: ListRow = {
  ...wholesale,
  id: 8,
  name: "Staff",
  description: "",
};
export const oldList: ListRow = {
  ...wholesale,
  id: 9,
  name: "Old prices",
  description: "",
  archived_at: "2026-09-01T00:00:00Z",
};

export type Recorded = {
  method: string;
  path: string;
  query: URLSearchParams;
  body?: unknown;
};
export type PriceWorld = {
  lists: ListRow[];
  items: ItemRow[];
  /** list id -> item id -> the list's price in minor units. */
  prices: Map<number, Map<number, number>>;
  assignments: AssignmentRow[];
  requests: Recorded[];
};

const notFound = () =>
  HttpResponse.json({ detail: "Resource not found" }, { status: 404 });
const page = <T>(rows: T[], query: URLSearchParams) => {
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return {
    data: rows.slice(offset, offset + limit),
    total: rows.length,
    limit,
    offset,
  };
};

export function priceListWorld(
  initial: {
    lists?: ListRow[];
    items?: ItemRow[];
    prices?: Record<number, Record<number, number>>;
    assignments?: AssignmentRow[];
  } = {},
): PriceWorld {
  return {
    lists: (initial.lists ?? []).map((list) => ({ ...list })),
    items: [...(initial.items ?? [])],
    prices: new Map(
      Object.entries(initial.prices ?? {}).map(([id, rows]) => [
        Number(id),
        new Map(
          Object.entries(rows).map(([item, price]) => [Number(item), price]),
        ),
      ]),
    ),
    assignments: [...(initial.assignments ?? [])],
    requests: [],
  };
}

/** Counts that the server derives on every read. */
function withCounts(world: PriceWorld, list: ListRow): ListRow {
  const priced = world.prices.get(list.id) ?? new Map<number, number>();
  return {
    ...list,
    item_count: world.items.filter(
      (item) => !item.archived_at && priced.has(item.id),
    ).length,
    assigned_customer_count: world.assignments.filter(
      (row) => row.price_list_id === list.id,
    ).length,
  };
}

export function priceListHandlers(world: PriceWorld) {
  const root = `${base}/organizations/:orgId/price-lists`;
  const record = (
    method: string,
    request: Request,
    body?: unknown,
  ): URLSearchParams => {
    const url = new URL(request.url);
    world.requests.push({
      method,
      path: url.pathname.replace(/^.*\/organizations\/\d+/, ""),
      query: url.searchParams,
      body,
    });
    return url.searchParams;
  };
  const find = (id: unknown) =>
    world.lists.find((list) => list.id === Number(id));
  const nameTaken = (name: string, except?: number) =>
    world.lists.some(
      (list) =>
        list.id !== except &&
        !list.archived_at &&
        list.name.toLowerCase() === name.trim().toLowerCase(),
    );

  return [
    http.get(root, ({ request }) => {
      const query = record("GET", request);
      const q = (query.get("q") ?? "").toLowerCase();
      const all = query.get("include_archived") === "true";
      const rows = world.lists
        .filter((list) => all || !list.archived_at)
        .filter(
          (list) =>
            !q ||
            list.name.toLowerCase().includes(q) ||
            list.description.toLowerCase().includes(q),
        )
        .sort(
          (a, b) =>
            Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)) ||
            a.name.localeCompare(b.name),
        )
        .map((list) => withCounts(world, list));
      return HttpResponse.json(page(rows, query));
    }),
    http.post(root, async ({ request }) => {
      const body = (await request.json()) as {
        name: string;
        description?: string;
      };
      record("POST", request, body);
      if (nameTaken(body.name))
        return HttpResponse.json(
          { detail: "A price list with this name already exists" },
          { status: 409 },
        );
      const created: ListRow = {
        ...wholesale,
        id: 100 + world.lists.length,
        name: body.name.trim(),
        description: body.description ?? "",
        archived_at: null,
      };
      world.lists.push(created);
      return HttpResponse.json(withCounts(world, created), { status: 201 });
    }),
    http.get(`${root}/assignments`, ({ request }) => {
      const query = record("GET", request);
      const listId = query.get("price_list_id");
      const clientId = query.get("client_id");
      const rows = world.assignments
        .filter((row) =>
          clientId ? row.client_id === Number(clientId) : row.price_list_id !== null,
        )
        .filter((row) => !listId || row.price_list_id === Number(listId))
        .map((row) => {
          const list = row.price_list_id === null ? undefined : find(row.price_list_id);
          return {
            client_id: row.client_id,
            client_name: row.client_name,
            price_list_id: row.price_list_id,
            price_list_name: list?.name ?? null,
            price_list_archived: Boolean(list?.archived_at),
          };
        });
      return HttpResponse.json(page(rows, query));
    }),
    http.get(`${root}/:id`, ({ params, request }) => {
      record("GET", request);
      const list = find(params.id);
      return list ? HttpResponse.json(withCounts(world, list)) : notFound();
    }),
    http.put(`${root}/:id`, async ({ params, request }) => {
      const body = (await request.json()) as {
        name: string;
        description?: string;
      };
      record("PUT", request, body);
      const list = find(params.id);
      if (!list) return notFound();
      if (!list.archived_at && nameTaken(body.name, list.id))
        return HttpResponse.json(
          { detail: "A price list with this name already exists" },
          { status: 409 },
        );
      list.name = body.name.trim();
      list.description = body.description ?? "";
      return HttpResponse.json(withCounts(world, list));
    }),
    http.post(`${root}/:id/archive`, ({ params, request }) => {
      record("POST", request);
      const list = find(params.id);
      if (!list) return notFound();
      list.archived_at ??= "2026-10-30T00:00:00Z";
      return HttpResponse.json(withCounts(world, list));
    }),
    http.post(`${root}/:id/restore`, ({ params, request }) => {
      record("POST", request);
      const list = find(params.id);
      if (!list) return notFound();
      if (nameTaken(list.name, list.id))
        return HttpResponse.json(
          { detail: "A price list with this name already exists" },
          { status: 409 },
        );
      list.archived_at = null;
      return HttpResponse.json(withCounts(world, list));
    }),
    http.delete(`${root}/:id`, ({ params, request }) => {
      record("DELETE", request);
      const list = find(params.id);
      if (!list) return notFound();
      if (world.assignments.some((row) => row.price_list_id === list.id))
        return HttpResponse.json(
          {
            detail:
              "This price list is assigned to customers; unassign them or archive it instead",
          },
          { status: 409 },
        );
      world.lists = world.lists.filter((row) => row.id !== list.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${root}/:id/items`, ({ params, request }) => {
      const query = record("GET", request);
      const list = find(params.id);
      if (!list) return notFound();
      const priced = world.prices.get(list.id) ?? new Map<number, number>();
      const q = (query.get("q") ?? "").toLowerCase();
      const archived = query.get("archived") === "true";
      const rows = world.items
        .filter((item) => Boolean(item.archived_at) === archived)
        .filter((item) => !query.get("category") || item.category === query.get("category"))
        .filter((item) => query.get("only_overridden") !== "true" || priced.has(item.id))
        .filter(
          (item) =>
            !q ||
            [item.name, item.sku, item.barcode, item.category]
              .filter(Boolean)
              .some((value) => String(value).toLowerCase().includes(q)),
        )
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((item) => {
          const own = priced.get(item.id) ?? null;
          return {
            item_id: item.id,
            name: item.name,
            sku: item.sku,
            barcode: item.barcode,
            unit: item.unit,
            category: item.category,
            archived_at: item.archived_at,
            base_price_minor: item.price_minor,
            price_minor: own,
            effective_price_minor: own ?? item.price_minor,
            source: own === null ? "base" : "list",
          };
        });
      return HttpResponse.json(page(rows, query));
    }),
    http.put(`${root}/:id/items`, async ({ params, request }) => {
      const body = (await request.json()) as {
        rows: { item_id?: number; sku?: string; price_minor: number | null }[];
        dry_run?: boolean;
      };
      record("PUT", request, body);
      const list = find(params.id);
      if (!list) return notFound();
      if (list.archived_at)
        return HttpResponse.json(
          {
            detail:
              "This price list is archived; restore it to change its prices",
          },
          { status: 409 },
        );
      const dryRun = body.dry_run ?? true;
      const priced = world.prices.get(list.id) ?? new Map<number, number>();
      const report = {
        dry_run: dryRun,
        created: 0,
        updated: 0,
        removed: 0,
        unchanged: 0,
        errors: [] as { index: number; field: string; message: string }[],
        results: [] as { index: number; action: string; item_id: number | null }[],
      };
      const seen = new Map<number, number>();
      const writes: [number, number | null][] = [];
      body.rows.forEach((row, index) => {
        const item =
          row.item_id !== undefined
            ? world.items.find((candidate) => candidate.id === row.item_id)
            : world.items.find(
                (candidate) =>
                  candidate.sku?.toLowerCase() === row.sku?.trim().toLowerCase(),
              );
        const fail = (field: string, message: string) => {
          report.errors.push({ index, field, message });
          report.results.push({ index, action: "error", item_id: null });
        };
        if (!item)
          return fail(
            row.item_id !== undefined ? "item_id" : "sku",
            row.item_id !== undefined ? "Unknown item" : "Unknown SKU",
          );
        if (seen.has(item.id))
          return fail(
            "item_id",
            `Duplicate row for this item (also row ${seen.get(item.id)})`,
          );
        seen.set(item.id, index);
        if (row.price_minor !== null && item.archived_at)
          return fail("item_id", "Item is archived");
        const current = priced.get(item.id);
        let action: string;
        if (row.price_minor === null) {
          action = current === undefined ? "unchanged" : "remove";
          if (action === "remove") report.removed += 1;
          else report.unchanged += 1;
        } else if (current === undefined) {
          action = "create";
          report.created += 1;
        } else if (current === row.price_minor) {
          action = "unchanged";
          report.unchanged += 1;
        } else {
          action = "update";
          report.updated += 1;
        }
        report.results.push({ index, action, item_id: item.id });
        writes.push([item.id, row.price_minor]);
      });
      if (!dryRun && report.errors.length > 0)
        return HttpResponse.json({ detail: report }, { status: 422 });
      if (!dryRun) {
        for (const [itemId, price] of writes) {
          if (price === null) priced.delete(itemId);
          else priced.set(itemId, price);
        }
        world.prices.set(list.id, priced);
      }
      return HttpResponse.json(report);
    }),
    http.put(
      `${base}/organizations/:orgId/customer-accounts/:clientId/price-list`,
      async ({ params, request }) => {
        const body = (await request.json()) as { price_list_id: number | null };
        record("PUT", request, body);
        const row = world.assignments.find(
          (candidate) => candidate.client_id === Number(params.clientId),
        );
        if (!row) return notFound();
        const list = body.price_list_id === null ? undefined : find(body.price_list_id);
        if (body.price_list_id !== null && !list) return notFound();
        if (list?.archived_at)
          return HttpResponse.json(
            { detail: "An archived price list cannot be assigned to a customer" },
            { status: 409 },
          );
        row.price_list_id = body.price_list_id;
        return HttpResponse.json({
          client_id: row.client_id,
          client_name: row.client_name,
          price_list_id: row.price_list_id,
          price_list_name: list?.name ?? null,
          price_list_archived: false,
        });
      },
    ),
    // The item route with price resolution, for "Prices by list" on the item dialog.
    http.get(`${base}/organizations/:orgId/items/:itemId`, ({ params, request }) => {
      // `categories` and `suggest-sku` belong to the item fixtures; let those handlers answer.
      if (!/^\d+$/.test(String(params.itemId))) return undefined;
      const query = record("GET", request);
      const item = world.items.find((row) => row.id === Number(params.itemId));
      if (!item) return notFound();
      const listId = query.get("price_list_id");
      if (!listId) return HttpResponse.json(item);
      const own = world.prices.get(Number(listId))?.get(item.id);
      return HttpResponse.json({
        ...item,
        effective_price_minor: own ?? item.price_minor,
        price_source: own === undefined ? "base" : "list",
        price_list_id: own === undefined ? null : Number(listId),
      });
    }),
  ];
}

export function registerPriceLists(world: PriceWorld = priceListWorld()) {
  server.use(...priceListHandlers(world));
  return world;
}
