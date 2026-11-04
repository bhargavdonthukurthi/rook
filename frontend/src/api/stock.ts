import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import type { WriteOptions } from "./idempotency";
import { orgPath } from "./organizations";
import { keepPreviousWithin } from "./placeholder";
import { itemsApi, type Item } from "./items";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/** Reasons a person can record (the server also returns `sale` and `void_restore`, which are system-only). */
export const recordableReasons = [
  "opening",
  "purchase",
  "adjustment",
  "return",
] as const;
export type RecordableReason = (typeof recordableReasons)[number];

const movementSchema = z.object({
  id: z.number().int(),
  item_id: z.number().int(),
  item_name: z.string(),
  quantity_milli: z.number().int(),
  reason: z.string(),
  reference_type: z.string().nullish(),
  reference_id: z.union([z.number(), z.string()]).nullish(),
  unit_cost_minor: z.number().int().nullish(),
  note: z.string().nullish(),
  movement_date: z.string(),
  created_by_user_id: z.number().int().nullish(),
  created_at: z.string().nullish(),
});
export type StockMovement = z.infer<typeof movementSchema>;

const pagedSchema = <T extends z.ZodType>(row: T) =>
  z.object({
    data: z.array(row),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
  });
export type Paged<T> = {
  data: T[];
  total: number;
  limit: number;
  offset: number;
};

const summarySchema = z.object({
  tracked_items: z.number().int(),
  low_stock_count: z.number().int(),
  negative_count: z.number().int(),
  /** Null for a cashier or viewer (cost is hidden from them): the tile is hidden, never shown as zero. */
  stock_value_minor: z.number().int().nullable(),
  /** The part of the value that belongs to archived items; null with the value. */
  archived_stock_value_minor: z.number().int().nullish(),
  archived_items_with_stock: z.number().int().nullish(),
});
export type StockSummary = z.infer<typeof summarySchema>;

/** Items (with `stock_on_hand_milli`) come from the price book adapter. */
export type StockItem = Item;

export type MovementFilters = {
  item_id?: number;
  reason?: string;
  date_from?: string;
  date_to?: string;
  limit: number;
  offset: number;
};
export type MovementPayload = {
  item_id: number;
  quantity_milli: number;
  reason: RecordableReason;
  unit_cost_minor?: number;
  note?: string;
  movement_date?: string;
};

/** Empty strings are dropped so a cleared filter never reaches the server as `reason=`. */
function compact<
  T extends Record<string, string | number | boolean | undefined>,
>(query: T): Record<string, string | number | boolean | undefined> {
  return Object.fromEntries(
    Object.entries(query).filter(
      ([, value]) => value !== "" && value !== undefined,
    ),
  );
}

export const stockApi = {
  movements: (
    api: ApiClient,
    context: RequestContext,
    filters: MovementFilters,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/stock-movements`, {
      context,
      signal,
      query: compact(filters),
      schema: pagedSchema(movementSchema),
    }),
  /** `write.idempotencyKey` (one per dialog open, see `useWriteKey`) makes a retry replay instead of recording twice. */
  record: (
    api: ApiClient,
    context: RequestContext,
    body: MovementPayload,
    write?: WriteOptions,
  ) =>
    api.request(`${orgPath(context)}/stock-movements`, {
      context,
      method: "POST",
      body,
      schema: movementSchema,
      idempotencyKey: write?.idempotencyKey,
    }),
  summary: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/stock/summary`, {
      context,
      signal,
      schema: summarySchema,
    }),
};

/** Resources a recorded movement makes stale (item lists and details carry the on-hand quantity). */
export const stockResources = [
  "stock-movements",
  "stock-summary",
  "items",
] as const;

export function useStockSummary(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "stock-summary"),
    queryFn: ({ signal }) => stockApi.summary(store.api, context, signal),
    enabled,
    retry: false,
  });
}

export function useStockItem(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "items", "stock-item", id),
    queryFn: ({ signal }) => itemsApi.get(store.api, context, id, signal),
    enabled: Number.isSafeInteger(id),
    retry: false,
  });
}

export function useStockMovements(filters: MovementFilters, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "stock-movements", filters),
    queryFn: ({ signal }) =>
      stockApi.movements(store.api, context, filters, signal),
    enabled,
    // The previous page stays on screen while the next filter loads, but never across organizations or sessions.
    placeholderData: keepPreviousWithin(queryKey(context, "stock-movements")),
    retry: false,
  });
}
