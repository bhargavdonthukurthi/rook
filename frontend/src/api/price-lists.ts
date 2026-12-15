import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { idSchema } from "./contracts";
import { itemsApi } from "./items";
import { orgPath } from "./organizations";
import { useResourceAction } from "./resource-hooks";
import { metadataSchema } from "./resource-schemas";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Price lists (docs/retail-api-contract.md, section "Price lists", module `price_book`). A list stores an override price
 * per item; an item without a row falls back to its base price. Money is integer minor units in the organization
 * currency. Every response is parsed with zod; features never call fetch.
 */
const minor = z.number().int().safe();
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const textOrNull = z
  .string()
  .nullish()
  .transform((value) => value ?? null);
const count = z
  .number()
  .int()
  .nullish()
  .transform((value) => value ?? 0);

export const priceListSchema = z.object({
  id: idSchema,
  name: z.string(),
  description: text,
  archived_at: textOrNull,
  item_count: count,
  assigned_customer_count: count,
  meta_json: metadataSchema,
  created_at: textOrNull,
  updated_at: textOrNull,
});
export type PriceList = z.infer<typeof priceListSchema>;

export const priceListItemRowSchema = z.object({
  item_id: idSchema,
  name: z.string(),
  sku: textOrNull,
  barcode: textOrNull,
  unit: z
    .string()
    .nullish()
    .transform((value) => value || "each"),
  category: text,
  archived_at: textOrNull,
  base_price_minor: minor,
  /** The list's own price; `null` when the item falls back to its base price. */
  price_minor: minor.nullish().transform((value) => value ?? null),
  effective_price_minor: minor,
  source: z.enum(["list", "base"]),
});
export type PriceListItemRow = z.infer<typeof priceListItemRowSchema>;

export const priceListAssignmentSchema = z.object({
  client_id: idSchema,
  client_name: text,
  price_list_id: idSchema.nullish().transform((value) => value ?? null),
  price_list_name: textOrNull,
  price_list_archived: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
});
export type PriceListAssignment = z.infer<typeof priceListAssignmentSchema>;

const pagedSchema = <T extends z.ZodType>(row: T) =>
  z.object({
    data: z.array(row),
    total: z.number().int().nonnegative(),
    limit: z.number().int(),
    offset: z.number().int(),
  });
export type PriceListPage = {
  data: PriceList[];
  total: number;
  limit: number;
  offset: number;
};
export type PriceListItemPage = {
  data: PriceListItemRow[];
  total: number;
  limit: number;
  offset: number;
};
export type AssignmentPage = {
  data: PriceListAssignment[];
  total: number;
  limit: number;
  offset: number;
};

export const priceUpdateActions = [
  "create",
  "update",
  "remove",
  "unchanged",
  "error",
] as const;
export type PriceUpdateAction = (typeof priceUpdateActions)[number];
export const priceUpdateReportSchema = z.object({
  dry_run: z.boolean(),
  created: count,
  updated: count,
  removed: count,
  unchanged: count,
  errors: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      field: text,
      message: z.string(),
    }),
  ),
  results: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      action: z.enum(priceUpdateActions),
      item_id: idSchema.nullish().transform((value) => value ?? null),
    }),
  ),
});
export type PriceUpdateReport = z.infer<typeof priceUpdateReportSchema>;

/** Request body for create and rename. */
export type PriceListPayload = {
  name: string;
  description?: string;
  meta_json?: Record<string, unknown>;
};
/** One row of the bulk update: name the item by exactly one of `item_id` or `sku`; `price_minor: null` removes it. */
export type PriceUpdateRow =
  | { item_id: number; sku?: undefined; price_minor: number | null }
  | { sku: string; item_id?: undefined; price_minor: number | null };
/** The server accepts at most this many rows per bulk price request. */
export const PRICE_BATCH_SIZE = 500;

export type PriceListParams = {
  include_archived?: boolean;
  archived_only?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
};
export type PriceListItemParams = {
  q?: string;
  category?: string;
  only_overridden?: boolean;
  archived?: boolean;
  limit?: number;
  offset?: number;
};
export type AssignmentParams = {
  client_id?: number;
  price_list_id?: number;
  q?: string;
  limit?: number;
  offset?: number;
};

const root = (context: RequestContext) => `${orgPath(context)}/price-lists`;
/** Drop empty strings and false flags so a cleared filter never reaches the server as `q=` or `archived=false`. */
function compact(
  query: Record<string, string | number | boolean | undefined>,
): Record<string, string | number | boolean | undefined> {
  return Object.fromEntries(
    Object.entries(query).filter(
      ([, value]) => value !== "" && value !== undefined && value !== false,
    ),
  );
}

export const priceListsApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    params: PriceListParams,
    signal?: AbortSignal,
  ): Promise<PriceListPage> =>
    api.request(root(context), {
      context,
      signal,
      query: compact({ ...params, q: params.q?.trim() }),
      schema: pagedSchema(priceListSchema),
    }),
  get: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/${id}`, {
      context,
      signal,
      schema: priceListSchema,
    }),
  create: (api: ApiClient, context: RequestContext, body: PriceListPayload) =>
    api.request(root(context), {
      context,
      method: "POST",
      body,
      schema: priceListSchema,
    }),
  update: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: PriceListPayload,
  ) =>
    api.request(`${root(context)}/${id}`, {
      context,
      method: "PUT",
      body,
      schema: priceListSchema,
    }),
  archive: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${root(context)}/${id}/archive`, {
      context,
      method: "POST",
      schema: priceListSchema,
    }),
  restore: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${root(context)}/${id}/restore`, {
      context,
      method: "POST",
      schema: priceListSchema,
    }),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${root(context)}/${id}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  items: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    params: PriceListItemParams,
    signal?: AbortSignal,
  ): Promise<PriceListItemPage> =>
    api.request(`${root(context)}/${id}/items`, {
      context,
      signal,
      query: compact({ ...params, q: params.q?.trim() }),
      schema: pagedSchema(priceListItemRowSchema),
    }),
  /**
   * One batch (1-500 rows). A committing batch with any row error is refused with 422 and writes nothing, so callers
   * re-run it as a dry run to learn which rows are at fault (the same way the item import does).
   */
  updateItems: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    rows: PriceUpdateRow[],
    options: { dryRun: boolean },
  ) =>
    api.request(`${root(context)}/${id}/items`, {
      context,
      method: "PUT",
      body: { rows, dry_run: options.dryRun },
      schema: priceUpdateReportSchema,
    }),
  assignments: (
    api: ApiClient,
    context: RequestContext,
    params: AssignmentParams,
    signal?: AbortSignal,
  ): Promise<AssignmentPage> =>
    api.request(`${root(context)}/assignments`, {
      context,
      signal,
      query: compact({ ...params, q: params.q?.trim() }),
      schema: pagedSchema(priceListAssignmentSchema),
    }),
  assign: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    priceListId: number | null,
  ) =>
    api.request(`${orgPath(context)}/customer-accounts/${clientId}/price-list`, {
      context,
      method: "PUT",
      body: { price_list_id: priceListId },
      schema: priceListAssignmentSchema,
    }),
};

/** What a price or assignment change makes stale: lists, item prices resolved through a list, and customer rows. */
export const priceListResources = ["price-lists", "items", "accounts"] as const;

/** Whether a previous query belongs to the same organization and session, so its page may stay on screen. */
function sameOrg(
  context: RequestContext,
  previousQuery: { queryKey: readonly unknown[] } | undefined,
) {
  return (
    previousQuery !== undefined &&
    previousQuery.queryKey.slice(0, 5).join("|") ===
      queryKey(context, "price-lists").join("|")
  );
}

export function usePriceLists(params: PriceListParams = {}, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "price-lists", "list", params),
    queryFn: ({ signal }) =>
      priceListsApi.list(store.api, context, params, signal),
    enabled,
    retry: false,
    placeholderData: (previous, previousQuery) =>
      sameOrg(context, previousQuery) ? previous : undefined,
  });
}

export function usePriceList(id: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "price-lists", "detail", id),
    queryFn: ({ signal }) => priceListsApi.get(store.api, context, id, signal),
    enabled: enabled && Number.isSafeInteger(id),
    retry: false,
  });
}

export function usePriceListItems(
  id: number,
  params: PriceListItemParams,
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "price-lists", "items", id, params),
    queryFn: ({ signal }) =>
      priceListsApi.items(store.api, context, id, params, signal),
    enabled: enabled && Number.isSafeInteger(id),
    retry: false,
    placeholderData: keepPreviousData,
  });
}

export function usePriceListAssignments(
  params: AssignmentParams,
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "price-lists", "assignments", params),
    queryFn: ({ signal }) =>
      priceListsApi.assignments(store.api, context, params, signal),
    enabled,
    retry: false,
    placeholderData: (previous, previousQuery) =>
      sameOrg(context, previousQuery) ? previous : undefined,
  });
}

/**
 * Wraps one typed request in `useResourceAction` (org-scoped, stale-safe, success/error toasts). `run` resolves to the
 * response, or `null` after a failure; `lastError` keeps the thrown error so a screen can react to its status.
 */
function useScopedMutation<Args extends unknown[], T>(
  request: (
    api: ApiClient,
    context: RequestContext,
    ...args: Args
  ) => Promise<T>,
  resources: readonly string[],
  message: string,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const lastError = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    lastError.current = error;
  });
  const { run: runAction, pending } = action;
  const run = useCallback(
    async (...args: Args): Promise<T | null> => {
      lastError.current = null;
      let result: T | null = null;
      const ok = await runAction(
        async () => {
          result = await request(store.api, context, ...args);
        },
        resources,
        message,
      );
      return ok ? result : null;
    },
    // `request`, `resources` and `message` are module constants at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runAction, store, context],
  );
  return { run, pending, lastError };
}

export function useCreatePriceList() {
  return useScopedMutation(
    priceListsApi.create,
    ["price-lists"],
    "Price list created.",
  );
}
export function useUpdatePriceList() {
  return useScopedMutation(
    priceListsApi.update,
    ["price-lists"],
    "Price list saved.",
  );
}
export function useArchivePriceList() {
  return useScopedMutation(
    priceListsApi.archive,
    priceListResources,
    "Price list archived.",
  );
}
export function useRestorePriceList() {
  return useScopedMutation(
    priceListsApi.restore,
    priceListResources,
    "Price list restored.",
  );
}
export function useDeletePriceList() {
  return useScopedMutation(
    priceListsApi.remove,
    priceListResources,
    "Price list deleted.",
  );
}

/**
 * Bulk price update for one batch. `run(id, rows, { dryRun })`: a dry run changes nothing, so it refreshes nothing and
 * shows no success toast; a committing batch refreshes the lists, the item prices and the customer rows. The caller owns
 * batching (`PRICE_BATCH_SIZE`) and the final summary message.
 */
export function useUpdatePriceListItems() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const lastError = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    lastError.current = error;
  });
  const { run: runAction, pending } = action;
  const run = useCallback(
    async (
      id: number,
      rows: PriceUpdateRow[],
      options: { dryRun: boolean },
    ): Promise<PriceUpdateReport | null> => {
      lastError.current = null;
      let report: PriceUpdateReport | null = null;
      const ok = await runAction(
        async () => {
          report = await priceListsApi.updateItems(
            store.api,
            context,
            id,
            rows,
            options,
          );
        },
        options.dryRun ? [] : priceListResources,
        "",
      );
      return ok ? report : null;
    },
    [runAction, store, context],
  );
  return { run, pending, lastError };
}

/** `PUT /customer-accounts/{client_id}/price-list`; `priceListId: null` puts the customer back on base prices. */
export function useAssignCustomerPriceList() {
  return useScopedMutation(
    priceListsApi.assign,
    priceListResources,
    "Price list updated.",
  );
}

/** The most rows "fill from base price" reads in one go (the server pages at 200). */
export const PRICE_FILL_ROW_LIMIT = 5000;
const FILL_PAGE = 200;

/**
 * Every row of a list that matches a search/category/priced filter, read page by page (for "fill from base price",
 * which acts on all filtered rows, not only the visible page). `truncated` is true when more than
 * `PRICE_FILL_ROW_LIMIT` rows match; the caller refuses to act on a partial set.
 */
export function usePriceListAllItems(
  id: number,
  filter: Omit<PriceListItemParams, "limit" | "offset">,
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "price-lists", "all-items", id, filter),
    queryFn: async ({ signal }) => {
      const rows: PriceListItemRow[] = [];
      let total = 0;
      for (let offset = 0; offset === 0 || offset < total; offset += FILL_PAGE) {
        const page = await priceListsApi.items(
          store.api,
          context,
          id,
          { ...filter, limit: FILL_PAGE, offset },
          signal,
        );
        total = page.total;
        if (total > PRICE_FILL_ROW_LIMIT) return { rows: [], total, truncated: true };
        rows.push(...page.data);
        if (page.data.length === 0) break;
      }
      return { rows, total, truncated: false };
    },
    enabled: enabled && Number.isSafeInteger(id),
    retry: false,
    gcTime: 0,
  });
}

/**
 * One item's effective price in each of the given lists (read-only "Prices by list" on the item dialog). It asks the item
 * route once per list, so the answer is the same resolution a sale uses.
 */
export function useItemPricesByList(
  itemId: number,
  lists: readonly PriceList[],
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQueries({
    queries: lists.map((list) => ({
      queryKey: queryKey(context, "items", "price-in-list", itemId, list.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        itemsApi.get(store.api, context, itemId, signal, {
          priceListId: list.id,
        }),
      enabled,
      retry: false,
    })),
  });
}
