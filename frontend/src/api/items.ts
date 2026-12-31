import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { idSchema } from "./contracts";
import { orgPath } from "./organizations";
import { metadataSchema } from "./resource-schemas";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Price book adapter (docs/retail-api-contract.md, module `price_book`). Own zod row schemas, tenant-keyed hooks and
 * typed request functions; features never call fetch. Money is integer minor units in the organization currency and
 * quantities are integer thousandths.
 */

const optionalMinor = z
  .number()
  .int()
  .safe()
  .nullish()
  .transform((value) => value ?? null);
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? null);
const flag = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform((value) => value === true || value === 1);

export const itemSchema = z.object({
  id: idSchema,
  name: z.string(),
  sku: optionalText,
  barcode: optionalText,
  unit: z
    .string()
    .nullish()
    .transform((value) => value || "each"),
  category: z
    .string()
    .nullish()
    .transform((value) => value ?? ""),
  price_minor: z.number().int().safe(),
  cost_price_minor: optionalMinor,
  tax_rate: z
    .number()
    .finite()
    .nullish()
    .transform((value) => value ?? null),
  track_stock: flag,
  reorder_level_milli: optionalMinor,
  archived_at: optionalText,
  /** Null unless the inventory module is on and the item is stock-tracked. */
  stock_on_hand_milli: optionalMinor,
  /**
   * Price resolution (docs/retail-api-contract.md, "Price resolution"): only present when the request named a price
   * list or a customer. `price_minor` stays the base price; the sale price is `effective_price_minor`.
   */
  effective_price_minor: z.number().int().safe().optional(),
  price_source: z.enum(["list", "base"]).optional(),
  price_list_id: idSchema.nullable().optional(),
  meta_json: metadataSchema,
  created_at: optionalText,
  updated_at: optionalText,
});
export type Item = z.infer<typeof itemSchema>;

const pagedSchema = <T extends z.ZodType>(row: T) =>
  z.object({
    data: z.array(row),
    total: z.number().int().nonnegative(),
    limit: z.number().int(),
    offset: z.number().int(),
  });
export type ItemPage = {
  data: Item[];
  total: number;
  limit: number;
  offset: number;
};
export const itemPageSchema: z.ZodType<ItemPage> = pagedSchema(itemSchema);

export const suggestedSkuSchema = z.object({ sku: z.string().min(1) });

export const importActions = ["create", "update", "skip", "error"] as const;
export type ImportAction = (typeof importActions)[number];
export const importReportSchema = z.object({
  dry_run: z.boolean(),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      field: z
        .string()
        .nullish()
        .transform((value) => value ?? ""),
      message: z.string(),
    }),
  ),
  results: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      action: z.enum(importActions),
      item_id: idSchema.nullish(),
    }),
  ),
  /** Only present when some row carried an opening stock: how many will be recorded, and the rows where it is ignored. */
  opening_stock_set: z.number().int().nonnegative().optional(),
  warnings: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        field: z
          .string()
          .nullish()
          .transform((value) => value ?? ""),
        message: z.string(),
      }),
    )
    .optional(),
});
export type ImportReport = z.infer<typeof importReportSchema>;

/** Request body for create/update and for each import row. Unknown fields are rejected by the server. */
export type ItemPayload = {
  name: string;
  sku?: string | null;
  barcode?: string | null;
  unit?: string;
  category?: string;
  price_minor: number;
  cost_price_minor?: number | null;
  tax_rate?: number | null;
  track_stock?: boolean;
  reorder_level_milli?: number | null;
  meta_json?: Record<string, unknown>;
  /** Import rows only: an exact decimal quantity in the item's unit as text, such as "7.250" (up to 3 decimals); the server records an opening stock movement. */
  opening_stock?: string;
};
export type DuplicateRule = "update" | "skip";
/** The server accepts at most this many rows per import request. */
export const IMPORT_BATCH_SIZE = 500;

export type ItemFilters = {
  q?: string;
  matchWords?: boolean;
  category?: string;
  archived?: boolean;
  trackStock?: boolean;
  stock?: "low" | "negative";
  itemType?: "product" | "service";
  /** Resolve prices through this list, or through this customer's default list (the list wins when both are set). */
  priceListId?: number | null;
  clientId?: number | null;
  limit: number;
  offset: number;
};

/** The two optional price-resolution query params; sent only when set so an unpriced request is unchanged. */
function resolutionQuery(options: {
  priceListId?: number | null;
  clientId?: number | null;
}) {
  return {
    price_list_id: options.priceListId ?? undefined,
    client_id: options.clientId ?? undefined,
  };
}

function listQuery(filters: ItemFilters) {
  return {
    q: filters.q?.trim() || undefined,
    match_words: filters.matchWords || undefined,
    category: filters.category || undefined,
    archived: filters.archived ? true : undefined,
    track_stock: filters.trackStock,
    stock: filters.stock,
    item_type: filters.itemType,
    ...resolutionQuery(filters),
    limit: filters.limit,
    offset: filters.offset,
  };
}

export const itemsApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    filters: ItemFilters,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/items`, {
      context,
      signal,
      query: listQuery(filters),
      schema: itemPageSchema,
    }),
  /** Exact lookups for the barcode scan and duplicate checks. */
  exact: (
    api: ApiClient,
    context: RequestContext,
    match: {
      sku?: string;
      barcode?: string;
      archived?: boolean;
      priceListId?: number | null;
      clientId?: number | null;
    },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/items`, {
      context,
      signal,
      query: {
        sku: match.sku,
        barcode: match.barcode,
        archived: match.archived ? true : undefined,
        ...resolutionQuery(match),
        limit: 5,
        offset: 0,
      },
      schema: itemPageSchema,
    }),
  categories: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/items/categories`, {
      context,
      signal,
      schema: z.array(z.string()),
    }),
  /**
   * The next free SKU for a category (`GRO-0001`; `ITM-0001` without one). Read-only: nothing is reserved, so the save
   * can still answer 409 if another item took it meanwhile.
   */
  suggestSku: (
    api: ApiClient,
    context: RequestContext,
    input: { category?: string; name?: string },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/items/suggest-sku`, {
      context,
      signal,
      query: {
        category: input.category?.trim() || undefined,
        name: input.name?.trim() || undefined,
      },
      schema: suggestedSkuSchema,
    }),
  get: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
    options: { priceListId?: number | null; clientId?: number | null } = {},
  ) =>
    api.request(`${orgPath(context)}/items/${id}`, {
      context,
      signal,
      query: resolutionQuery(options),
      schema: itemSchema,
    }),
  save: (
    api: ApiClient,
    context: RequestContext,
    body: ItemPayload,
    id?: number,
    idempotencyKey?: string,
  ) =>
    api.request(
      `${orgPath(context)}/items${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        body,
        idempotencyKey: id === undefined ? idempotencyKey : undefined,
        schema: itemSchema,
      },
    ),
  updatePrice: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    price_minor: number,
  ) =>
    api.request(`${orgPath(context)}/items/${id}/price`, {
      context,
      method: "PATCH",
      body: { price_minor },
      schema: itemSchema,
    }),
  archive: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/items/${id}/archive`, {
      context,
      method: "POST",
      schema: itemSchema,
    }),
  restore: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/items/${id}/restore`, {
      context,
      method: "POST",
      schema: itemSchema,
    }),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/items/${id}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  /** One batch (1-500 rows). A committing batch with any row error is refused with 422 and writes nothing. */
  importBatch: (
    api: ApiClient,
    context: RequestContext,
    rows: ItemPayload[],
    options: {
      dryRun: boolean;
      onDuplicate: DuplicateRule;
      /** One per committing batch (see `useBatchKeys`), so a retry after a timeout cannot import the rows twice. Not used by a dry run. */
      idempotencyKey?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/items/import`, {
      context,
      method: "POST",
      idempotencyKey: options.dryRun ? undefined : options.idempotencyKey,
      body: {
        rows,
        dry_run: options.dryRun,
        on_duplicate: options.onDuplicate,
      },
      schema: importReportSchema,
    }),
};

/**
 * Which unique field a 409 refers to. The server error text is not a public message, so the form asks the list route
 * whether another item (active or archived) already holds this SKU or barcode.
 */
export async function findItemConflicts(
  api: ApiClient,
  context: RequestContext,
  values: { sku?: string | null; barcode?: string | null },
  currentId?: number,
): Promise<{ sku: boolean; barcode: boolean }> {
  const taken = async (
    field: "sku" | "barcode",
    value: string | null | undefined,
  ) => {
    if (!value) return false;
    for (const archived of [false, true]) {
      const page = await itemsApi.exact(api, context, {
        [field]: value,
        archived,
      });
      const lowered = value.toLowerCase();
      if (
        page.data.some(
          (item) =>
            item.id !== currentId &&
            (field === "barcode"
              ? item.barcode === value
              : item.sku?.toLowerCase() === lowered),
        )
      )
        return true;
    }
    return false;
  };
  return {
    sku: await taken("sku", values.sku),
    barcode: await taken("barcode", values.barcode),
  };
}

export function useItems(filters: ItemFilters, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "items", "list", filters),
    queryFn: ({ signal }) => itemsApi.list(store.api, context, filters, signal),
    enabled,
    retry: false,
    // Keep the previous page on screen while the next filter/page loads, but never across organizations or sessions.
    placeholderData: (previous, previousQuery) =>
      previousQuery &&
      previousQuery.queryKey.slice(0, 5).join("|") ===
        queryKey(context, "items").join("|")
        ? previous
        : undefined,
  });
}

export function useItemCategories(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "items", "categories"),
    queryFn: ({ signal }) => itemsApi.categories(store.api, context, signal),
    enabled,
    retry: false,
  });
}

/**
 * Preload active price-book items into memory for instant 0ms filtering on POS `Code` and `Item` pickers.
 * Loads up to 1,000 items (five pages of 200) per organization/price-list context and flags whether more exist on server.
 */
export const CATALOG_PAGE_SIZE = 200;
export const CATALOG_MAX_ITEMS = 1000;

export function useItemCatalog(
  enabled: boolean,
  opts: {
    priceListId?: number | null;
    clientId?: number | null;
  } = {},
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const priceListId = opts.priceListId ?? null;
  const clientId = opts.clientId ?? null;
  return useQuery({
    queryKey: queryKey(context, "items", "catalog", priceListId, clientId),
    queryFn: async ({ signal }) => {
      const first = await itemsApi.list(
        store.api,
        context,
        { limit: CATALOG_PAGE_SIZE, offset: 0, priceListId, clientId },
        signal,
      );
      const items = [...first.data];
      let offset = items.length;
      while (
        items.length < first.total &&
        items.length < CATALOG_MAX_ITEMS &&
        !signal?.aborted
      ) {
        const next = await itemsApi.list(
          store.api,
          context,
          { limit: CATALOG_PAGE_SIZE, offset, priceListId, clientId },
          signal,
        );
        if (next.data.length === 0) break;
        items.push(...next.data);
        offset += next.data.length;
      }
      return {
        items,
        total: first.total,
        complete: items.length >= first.total,
      };
    },
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Server-side name/SKU/barcode search for the item picker (small page, tenant-keyed, only while enabled). With a price
 * list or a customer the rows also carry `effective_price_minor` / `price_source` / `price_list_id`.
 */
export function useItemSearch(
  text: string,
  enabled: boolean,
  opts: {
    priceListId?: number | null;
    clientId?: number | null;
    limit?: number;
  } = {},
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const q = text.trim();
  const limit = opts.limit ?? 8;
  const priceListId = opts.priceListId ?? null;
  const clientId = opts.clientId ?? null;
  return useQuery({
    queryKey: queryKey(
      context,
      "items",
      "picker",
      q,
      limit,
      priceListId,
      clientId,
    ),
    queryFn: ({ signal }) =>
      itemsApi.list(
        store.api,
        context,
        { q, matchWords: true, limit, offset: 0, priceListId, clientId },
        signal,
      ),
    enabled: enabled && q.length > 0,
    retry: false,
    staleTime: 15_000,
  });
}
