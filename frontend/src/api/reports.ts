import { useCallback, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { taxReceiptSchema } from "./accounts";
import { safeMessage } from "./errors";
import { useWriteKey, type WriteOptions } from "./idempotency";
import { orgPath } from "./organizations";
import { keepPreviousWithin } from "./placeholder";
import { useOptionalToast } from "../design-system/toast";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Reports and the daily close (docs/retail-api-contract.md, "Reports and day close"; modules `sales` + `customer_accounts`, the
 * stock valuation also `inventory`). Money is integer minor units in the organization currency. The shapes below are the
 * contract's, field for field. Every report is read only; closing and reopening a day are the only writes. `null` on a cost
 * or value field means "not shown to this role" (or not known), never zero.
 */
const minor = z.number().int().safe();
const nullableMinor = minor.nullable();
const count = z.number().int().nonnegative();
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const textOrNull = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

/* ---------------------------------------------------------------- aging */
/** How late an open amount is, by days past its due date (an entry without a due date counts from its entry date). */
export const agingBuckets = [
  "not_due",
  "days_1_30",
  "days_31_60",
  "days_61_90",
  "over_90",
] as const;
export type AgingBucket = (typeof agingBuckets)[number];
const bucketAmounts = z.object({
  not_due: minor,
  days_1_30: minor,
  days_31_60: minor,
  days_61_90: minor,
  over_90: minor,
});
export const agingRowSchema = z.object({
  client_id: z.number().int(),
  name: text,
  phone: text,
  buckets: bucketAmounts,
  total_minor: minor,
  /** Days past due of the oldest open amount; null when nothing is late. */
  oldest_days_past_due: z.number().int().nullable(),
});
export type AgingRow = z.infer<typeof agingRowSchema>;
export const agingSchema = z.object({
  currency: text,
  as_of: z.string(),
  /** Open amounts in another currency are never mixed in: only counted. */
  other_currency_count: count,
  data: z.array(agingRowSchema),
  total: count,
  limit: z.number().int(),
  offset: z.number().int(),
  /** Of every customer matching the filters, not just the page. */
  totals: bucketAmounts.extend({ total_minor: minor, customers: count }),
});
export type AgingReport = z.infer<typeof agingSchema>;

/* ------------------------------------------------------------- sales by */
export const salesByGroups = [
  "item",
  "customer",
  "category",
  "day",
  "method",
] as const;
export type SalesByGroup = (typeof salesByGroups)[number];
export const salesByRowSchema = z.object({
  /** A customer id, an item id, a category name (empty: uncategorised), a day, a payment method or "credit". */
  key: z.string(),
  label: text,
  count,
  /** Items only. */
  quantity: z.number().finite().nullable(),
  /** Before tax. */
  revenue_minor: minor,
  tax_minor: minor,
  /** `revenue_minor + tax_minor`: what was billed. */
  total_minor: minor,
  known_cost_revenue_minor: nullableMinor,
  cost_minor: nullableMinor,
  margin_minor: nullableMinor,
  share_percent: z.number().finite(),
});
export type SalesByRow = z.infer<typeof salesByRowSchema>;
export const salesBySchema = z.object({
  currency: text,
  group_by: z.enum(salesByGroups),
  date_from: z.string(),
  date_to: z.string(),
  other_currency_count: count,
  data: z.array(salesByRowSchema),
  /** Rows before the limit cut them. */
  total: count,
  limit: z.number().int(),
  /** Echoes the request's `offset` (additive). */
  offset: z.number().int().optional(),
  totals: salesByRowSchema,
});
export type SalesByReport = z.infer<typeof salesBySchema>;

/* ---------------------------------------------------------- stock value */
export const stockViews = ["item", "category"] as const;
export type StockView = (typeof stockViews)[number];
export const stockItemRowSchema = z.object({
  item_id: z.number().int(),
  name: text,
  sku: textOrNull,
  category: text,
  unit: text,
  /** An archived item is listed only while it still holds stock. */
  archived: z.boolean(),
  on_hand_milli: z.number().int().safe(),
  unit_cost_minor: nullableMinor,
  value_minor: nullableMinor,
});
export type StockItemRow = z.infer<typeof stockItemRowSchema>;
export const stockCategoryRowSchema = z.object({
  key: z.string(),
  label: text,
  item_count: count,
  archived_item_count: count,
  value_minor: nullableMinor,
});
export type StockCategoryRow = z.infer<typeof stockCategoryRowSchema>;
const stockTotals = z.object({
  tracked_items: count,
  stock_value_minor: nullableMinor,
  archived_stock_value_minor: nullableMinor,
  archived_items_with_stock: count,
  items_without_cost: count,
  negative_count: count.optional().default(0),
});
const stockEnvelope = {
  currency: text,
  total: count,
  limit: z.number().int(),
  offset: z.number().int(),
  totals: stockTotals,
};
export const stockItemsSchema = z.object({
  ...stockEnvelope,
  group_by: z.literal("item"),
  data: z.array(stockItemRowSchema),
});
export const stockCategoriesSchema = z.object({
  ...stockEnvelope,
  group_by: z.literal("category"),
  data: z.array(stockCategoryRowSchema),
});
export type StockItemsReport = z.infer<typeof stockItemsSchema>;
export type StockCategoriesReport = z.infer<typeof stockCategoriesSchema>;

/* ------------------------------------------------------------------ tax */
const taxSlot = z.object({
  sales_taxable_minor: minor,
  sales_tax_minor: minor,
  returns_taxable_minor: minor,
  returns_tax_minor: minor,
  net_taxable_minor: minor,
  net_tax_minor: minor,
});
export const vat201Schema = z.object({
  standard_rated_supplies_minor: minor.default(0),
  standard_rated_vat_minor: minor.default(0),
  zero_rated_supplies_minor: minor.default(0),
  exempt_supplies_minor: minor.default(0),
  reverse_charge_supplies_minor: minor.default(0),
  total_output_vat_minor: minor.default(0),
  recoverable_input_base_minor: minor.default(0),
  recoverable_input_vat_minor: minor.default(0),
  net_vat_payable_minor: minor.default(0),
});
export const taxSummarySchema = z.object({
  currency: text,
  as_of: z.string(),
  date_from: z.string(),
  date_to: z.string(),
  other_currency_count: count.optional().default(0),
  tax_regime: z.string().nullish(),
  tax: taxReceiptSchema,
  sales_count: count,
  returns_count: count,
  b2b_invoices_count: count.optional().default(0),
  b2b_credit_notes_count: count.optional().default(0),
  input_purchases_count: count.optional().default(0),
  vat_201: vat201Schema.nullish(),
  totals: taxSlot,
  by_rate: z.array(taxSlot.extend({ rate: z.number().finite() })),
  by_month: z.array(taxSlot.extend({ month: z.string() })),
});
export type TaxSummary = z.infer<typeof taxSummarySchema>;
export type TaxSlot = z.infer<typeof taxSlot>;

/* ---------------------------------------------------------- daily close */
/** The four ways money comes in; the order of every list of them. */
export const closeMethods = ["cash", "upi", "card", "bank"] as const;
export type CloseMethod = (typeof closeMethods)[number];
const perMethod = z.record(z.string(), minor);
export const closeRecordSchema = z.object({
  id: z.number().int(),
  close_date: z.string(),
  status: z.enum(["closed", "reopened"]),
  expected: perMethod,
  /** Only the methods that were counted. */
  counted: perMethod,
  /** counted - expected, per counted method: negative is short, positive is over. */
  variance: perMethod,
  variance_total_minor: minor,
  note: text,
  closed_by_user_id: z.number().int().nullable(),
  closed_by_name: text,
  closed_at: textOrNull,
  reopened_by_user_id: z.number().int().nullable(),
  reopened_by_name: text,
  reopened_at: textOrNull,
  reopen_reason: text,
});
export type CloseRecord = z.infer<typeof closeRecordSchema>;
export const dayMethodSchema = z.object({
  method: z.string(),
  received_minor: minor,
  /** Money taken when a sale was recorded (a cash sale's payment). */
  from_sales_minor: minor,
  /** Payments received later, on account. */
  from_payments_minor: minor,
  refunded_minor: minor,
  payments_count: count,
  refunds_count: count,
  /** `received - refunded`: what should be in the till (or the account) for this method. */
  expected_minor: minor,
});
export type DayMethod = z.infer<typeof dayMethodSchema>;
export const dailyCloseSchema = z.object({
  date: z.string(),
  today: z.string(),
  is_today: z.boolean(),
  is_future: z.boolean(),
  currency: text,
  sales: z.object({
    count,
    total_minor: minor,
    cash_sales_minor: minor,
    credit_sales_minor: minor,
  }),
  returns: z.object({ count, total_minor: minor }),
  voided: z.object({ count, total_minor: minor }),
  methods: z.array(dayMethodSchema),
  totals: z.object({
    received_minor: minor,
    refunded_minor: minor,
    expected_minor: minor,
    /**
     * Payments minus refunds whose method is none of the four (an older or empty one). Always sent, 0 normally. NOT part of any
     * method row or of the totals above.
     */
    unclassified_minor: minor.default(0),
  }),
  /** How many payments and refunds are in `totals.unclassified_minor`. Always sent, 0 normally. */
  unclassified_count: count.default(0),
  cash_expenses_minor: count.optional().default(0),
  expected_cash_minor: minor,
  /** True while the day is closed: entries dated that day cannot be recorded or voided. */
  locked: z.boolean(),
  close: closeRecordSchema.nullable(),
});
export type DailyClose = z.infer<typeof dailyCloseSchema>;
export const closeHistorySchema = z.object({
  data: z.array(closeRecordSchema),
  total: count,
  limit: z.number().int(),
  offset: z.number().int(),
});
export type CloseHistory = z.infer<typeof closeHistorySchema>;

/** What "Close day" sends: the counted amount of each method that was counted, in minor units. */
export type ClosePayload = {
  date: string;
  counted: Partial<Record<CloseMethod, number>>;
  note?: string;
};

export type AgingParams = {
  as_of?: string;
  q?: string;
  min_balance?: number;
  bucket?: AgingBucket;
  limit?: number;
  offset?: number;
};
export type SalesByParams = {
  group_by: SalesByGroup;
  date_from?: string;
  date_to?: string;
  limit?: number;
};
export type StockParams = { group_by: StockView; limit?: number; offset?: number };
export type TaxParams = { date_from?: string; date_to?: string };

const root = (context: RequestContext) => `${orgPath(context)}/reports`;

export const reportsApi = {
  aging: (
    api: ApiClient,
    context: RequestContext,
    params: AgingParams,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/aging`, {
      context,
      signal,
      query: { ...params },
      schema: agingSchema,
    }),
  salesBy: (
    api: ApiClient,
    context: RequestContext,
    params: SalesByParams,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/sales-by`, {
      context,
      signal,
      query: { ...params },
      schema: salesBySchema,
    }),
  profitMargin: (
    api: ApiClient,
    context: RequestContext,
    params: Omit<SalesByParams, "group_by">,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/profit-margin`, {
      context,
      signal,
      query: { ...params },
      schema: salesBySchema,
    }),
  stockItems: (
    api: ApiClient,
    context: RequestContext,
    params: Omit<StockParams, "group_by">,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/stock-valuation`, {
      context,
      signal,
      query: { ...params, group_by: "item" },
      schema: stockItemsSchema,
    }),
  stockCategories: (
    api: ApiClient,
    context: RequestContext,
    params: Omit<StockParams, "group_by">,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/stock-valuation`, {
      context,
      signal,
      query: { ...params, group_by: "category" },
      schema: stockCategoriesSchema,
    }),
  tax: (
    api: ApiClient,
    context: RequestContext,
    params: TaxParams,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/tax-summary`, {
      context,
      signal,
      query: { ...params },
      schema: taxSummarySchema,
    }),
  dailyClose: (
    api: ApiClient,
    context: RequestContext,
    date: string | undefined,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/daily-close`, {
      context,
      signal,
      query: date ? { date } : {},
      schema: dailyCloseSchema,
    }),
  history: (
    api: ApiClient,
    context: RequestContext,
    params: { limit?: number; offset?: number },
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/daily-close/history`, {
      context,
      signal,
      query: { ...params },
      schema: closeHistorySchema,
    }),
  closeDay: (
    api: ApiClient,
    context: RequestContext,
    body: ClosePayload,
    write?: WriteOptions,
  ) =>
    api.request(`${root(context)}/daily-close`, {
      context,
      method: "POST",
      body,
      schema: dailyCloseSchema,
      idempotencyKey: write?.idempotencyKey,
    }),
  reopenDay: (
    api: ApiClient,
    context: RequestContext,
    date: string,
    reason: string,
    write?: WriteOptions,
  ) =>
    api.request(`${root(context)}/daily-close/${date}/reopen`, {
      context,
      method: "POST",
      body: { reason },
      schema: dailyCloseSchema,
      idempotencyKey: write?.idempotencyKey,
    }),
};

/**
 * Query keys sit under "reports", which `accountResources` and `ledgerResources` refresh: recording or voiding an entry
 * refreshes every open report (and the day's figures). Closing or reopening a day refreshes them too (`reportResources`).
 */
export const reportResources = ["reports"] as const;

const REPORT_STALE_MS = 15_000;

/** The previous report stays on screen while another filter loads, but never across organizations or sessions. */
function useReportQuery<T>(
  parts: readonly unknown[],
  run: (
    api: ApiClient,
    context: RequestContext,
    signal: AbortSignal,
  ) => Promise<T>,
  enabled: boolean,
  /** How many leading parts must be the same for the previous answer to stay on screen (the report and its grouping). */
  keep = 1,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "reports", ...parts),
    queryFn: ({ signal }) => run(store.api, context, signal),
    enabled,
    retry: false,
    staleTime: REPORT_STALE_MS,
    placeholderData: keepPreviousWithin(
      queryKey(context, "reports", ...parts.slice(0, keep)),
    ),
  });
}

export function useAgingReport(params: AgingParams, enabled = true) {
  return useReportQuery(
    ["aging", params],
    (api, context, signal) => reportsApi.aging(api, context, params, signal),
    enabled,
  );
}
export function useSalesByReport(params: SalesByParams, enabled = true) {
  // The grouping is part of the scope: rows of another grouping are never shown while this one loads.
  return useReportQuery(
    ["sales-by", params.group_by, params],
    (api, context, signal) => reportsApi.salesBy(api, context, params, signal),
    enabled,
    2,
  );
}
export function useProfitMarginReport(
  params: Omit<SalesByParams, "group_by">,
  enabled = true,
) {
  return useReportQuery(
    ["profit-margin", params],
    (api, context, signal) =>
      reportsApi.profitMargin(api, context, params, signal),
    enabled,
    2,
  );
}
export function useStockItems(
  params: Omit<StockParams, "group_by">,
  enabled = true,
) {
  return useReportQuery(
    ["stock", "item", params],
    (api, context, signal) =>
      reportsApi.stockItems(api, context, params, signal),
    enabled,
    2,
  );
}
export function useStockCategories(
  params: Omit<StockParams, "group_by">,
  enabled = true,
) {
  return useReportQuery(
    ["stock", "category", params],
    (api, context, signal) =>
      reportsApi.stockCategories(api, context, params, signal),
    enabled,
    2,
  );
}
export function useTaxSummary(params: TaxParams, enabled = true) {
  return useReportQuery(
    ["tax", params],
    (api, context, signal) => reportsApi.tax(api, context, params, signal),
    enabled,
  );
}
/**
 * One day's figures and its close record. `date` undefined asks for today in the organization's timezone. The date is part of
 * the scope that keeps the previous answer on screen, so the figures of another day are never shown (or counted against)
 * while a new day loads.
 */
export function useDailyClose(date: string | undefined, enabled = true) {
  return useReportQuery(
    ["daily-close", date ?? "today"],
    (api, context, signal) => reportsApi.dailyClose(api, context, date, signal),
    enabled,
    2,
  );
}
export function useCloseHistory(
  params: { limit?: number; offset?: number } = { limit: 50 },
  enabled = true,
) {
  return useReportQuery(
    ["history", params],
    (api, context, signal) => reportsApi.history(api, context, params, signal),
    enabled,
  );
}

/**
 * Close a day. It is meant for a confirmation dialog: a refusal (already closed, a day that has not happened, nothing counted)
 * is thrown as an Error carrying the server's plain message, which the dialog shows and stays open on. One Idempotency-Key per
 * dialog open, so a retry after a timeout replays the first outcome. On success every open report is refreshed.
 */
export function useCloseDay() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const toast = useOptionalToast();
  const write = useWriteKey();
  const { once, key, renew } = write;
  // The body of the last attempt: a retry with other counted amounts is another request, not a replay of the first.
  const lastBody = useRef<string | null>(null);
  return useCallback(
    async (body: ClosePayload): Promise<void> => {
      await once(async () => {
        const signature = JSON.stringify(body);
        if (lastBody.current !== null && lastBody.current !== signature) renew();
        lastBody.current = signature;
        try {
          await reportsApi.closeDay(store.api, context, body, {
            idempotencyKey: key(),
          });
        } catch (error) {
          throw new Error(safeMessage(error), { cause: error });
        }
        if (!store.isCurrent(context)) return;
        renew();
        lastBody.current = null;
        await cache.invalidateQueries({
          queryKey: queryKey(context, "reports"),
        });
        if (store.isCurrent(context))
          toast?.notify({ tone: "success", title: "Day closed." });
      });
    },
    [once, key, renew, store, context, cache, toast],
  );
}
