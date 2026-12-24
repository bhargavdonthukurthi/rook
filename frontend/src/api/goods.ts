import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { ApiClient, type RequestContext } from "./client";
import type { WriteOptions } from "./idempotency";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * goods_ledger (docs/retail-api-contract.md): goods the shop HOLDS for customers. One holding is an IN entry; each
 * release is an OUT entry that points at it. Quantities are integer thousandths (`*_milli`). This module owns its
 * zod schemas, request bodies and hooks so it stays independent of the shared resource schemas.
 */
const id = z.number().int().positive();
const milli = z.number().int().safe();
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");

export const goodsReleaseSchema = z.object({
  id,
  parent_entry_id: id,
  quantity_milli: milli,
  entry_date: z.string(),
  note: text,
  created_at: z.string().nullish(),
  archived_at: z.string().nullish(),
});

/** The status stays a plain string: the shared registry shows an "Unknown (...)" badge for a new server value. */
export const goodsHoldingSchema = z.object({
  id,
  client_id: id,
  client_name: text,
  direction: z.string().default("IN"),
  description: z.string(),
  quantity_milli: milli,
  unit: text,
  entry_date: z.string(),
  ticket_ref: text,
  note: text,
  released_milli: milli,
  held_milli: milli,
  status: z.string(),
  releases: z.array(goodsReleaseSchema).default([]),
  created_at: z.string().nullish(),
});

export const goodsPageSchema = z.object({
  data: z.array(goodsHoldingSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
});

export const goodsSummarySchema = z.object({
  data: z.array(
    z.object({
      client_id: id,
      client_name: text,
      open_holdings: z.number().int().nonnegative(),
      // What is still held for this customer, grouped by description and unit.
      held_lines: z
        .array(
          z.object({
            description: text,
            unit: text,
            held_milli: z.number().int(),
          }),
        )
        .nullish(),
    }),
  ),
  total_open_holdings: z.number().int().nonnegative(),
});

export type GoodsRelease = z.infer<typeof goodsReleaseSchema>;
export type GoodsHolding = z.infer<typeof goodsHoldingSchema>;
export type GoodsPage = z.infer<typeof goodsPageSchema>;
export type GoodsSummary = z.infer<typeof goodsSummarySchema>;

/** "held" means anything still held (including partly released); the server default is "held". */
export type GoodsStatusFilter = "held" | "released" | "all";

export type GoodsListParams = {
  clientId?: number;
  status?: GoodsStatusFilter;
  q?: string;
  olderThanDays?: number;
  limit?: number;
  offset?: number;
};

export type ReceiveGoodsBody = {
  client_id: number;
  description: string;
  quantity_milli: number;
  unit?: string;
  entry_date?: string;
  ticket_ref?: string;
  note?: string;
};
export type ReleaseGoodsBody = {
  quantity_milli: number;
  entry_date?: string;
  note?: string;
};
export type UpdateGoodsBody = {
  description?: string;
  unit?: string;
  ticket_ref?: string;
  note?: string;
};

export const goodsApi = {
  archived: (api: ApiClient, context: RequestContext, signal?: AbortSignal) => api.request(`${orgPath(context)}/goods-ledger/archived`, { context, signal, schema: z.array(z.object({ id, direction: z.string(), description: z.string(), entry_date: z.string() })) }),
  archive: (api: ApiClient, context: RequestContext, entryId: number) => api.request(`${orgPath(context)}/goods-ledger/${entryId}/archive`, { context, method: "POST", schema: z.object({ id, archived: z.boolean() }) }),
  restore: (api: ApiClient, context: RequestContext, entryId: number) => api.request(`${orgPath(context)}/goods-ledger/${entryId}/restore`, { context, method: "POST", schema: z.object({ id, archived: z.boolean() }) }),
  list: (
    api: ApiClient,
    context: RequestContext,
    params: GoodsListParams,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/goods-ledger`, {
      context,
      signal,
      query: {
        client_id: params.clientId,
        status: params.status,
        q: params.q || undefined,
        older_than_days: params.olderThanDays,
        limit: params.limit,
        offset: params.offset,
      },
      schema: goodsPageSchema,
    }),
  summary: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/goods-ledger/summary`, {
      context,
      signal,
      schema: goodsSummarySchema,
    }),
  /** `write.idempotencyKey` (one per dialog open, see `useWriteKey`) makes a retry replay instead of recording twice. */
  receive: (
    api: ApiClient,
    context: RequestContext,
    body: ReceiveGoodsBody,
    write?: WriteOptions,
  ) =>
    api.request(`${orgPath(context)}/goods-ledger/receipts`, {
      context,
      method: "POST",
      body,
      schema: goodsHoldingSchema,
      idempotencyKey: write?.idempotencyKey,
    }),
  release: (
    api: ApiClient,
    context: RequestContext,
    entryId: number,
    body: ReleaseGoodsBody,
    write?: WriteOptions,
  ) =>
    api.request(`${orgPath(context)}/goods-ledger/${entryId}/releases`, {
      context,
      method: "POST",
      body,
      schema: goodsHoldingSchema,
      idempotencyKey: write?.idempotencyKey,
    }),
  update: (
    api: ApiClient,
    context: RequestContext,
    entryId: number,
    body: UpdateGoodsBody,
  ) =>
    api.request(`${orgPath(context)}/goods-ledger/${entryId}`, {
      context,
      method: "PUT",
      body,
      schema: goodsHoldingSchema,
    }),
  /** Deletes a holding (IN) or one release (OUT); the server refuses an IN that still has releases (409). */
  remove: (api: ApiClient, context: RequestContext, entryId: number) =>
    api.request(`${orgPath(context)}/goods-ledger/${entryId}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
};

/** Cache key root for every goods query; `useResourceAction(..., ["goods"])` invalidates all of them. */
export const GOODS_RESOURCE = "goods";

export function useGoodsList(params: GoodsListParams, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, GOODS_RESOURCE, "list", params),
    queryFn: ({ signal }) => goodsApi.list(store.api, context, params, signal),
    enabled,
    retry: false,
  });
}

export function useGoodsSummary(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, GOODS_RESOURCE, "summary"),
    queryFn: ({ signal }) => goodsApi.summary(store.api, context, signal),
    enabled,
    retry: false,
  });
}
