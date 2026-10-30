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
};
export type DuplicateRule = "update" | "skip";
/** The server accepts at most this many rows per import request. */
export const IMPORT_BATCH_SIZE = 500;

export type ItemFilters = {
  q?: string;
  category?: string;
  archived?: boolean;
  trackStock?: boolean;
  stock?: "low" | "negative";
  limit: number;
  offset: number;
};

function listQuery(filters: ItemFilters) {
  return {
    q: filters.q?.trim() || undefined,
    category: filters.category || undefined,
    archived: filters.archived ? true : undefined,
    track_stock: filters.trackStock,
    stock: filters.stock,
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
    match: { sku?: string; barcode?: string; archived?: boolean },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/items`, {
      context,
      signal,
      query: {
        sku: match.sku,
        barcode: match.barcode,
        archived: match.archived ? true : undefined,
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
  get: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/items/${id}`, {
      context,
      signal,
      schema: itemSchema,
    }),
  save: (
    api: ApiClient,
    context: RequestContext,
    body: ItemPayload,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/items${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        body,
        schema: itemSchema,
      },
    ),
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
    options: { dryRun: boolean; onDuplicate: DuplicateRule },
  ) =>
    api.request(`${orgPath(context)}/items/import`, {
      context,
      method: "POST",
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

/** Server-side name/SKU/barcode search for the item picker (small page, tenant-keyed, only while enabled). */
export function useItemSearch(text: string, enabled: boolean, limit = 8) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const q = text.trim();
  return useQuery({
    queryKey: queryKey(context, "items", "picker", q, limit),
    queryFn: ({ signal }) =>
      itemsApi.list(store.api, context, { q, limit, offset: 0 }, signal),
    enabled: enabled && q.length > 0,
    retry: false,
    staleTime: 15_000,
  });
}
