import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import {
  accountLineSchema,
  entryTaxShape,
  taxBreakdownSchema,
  taxReceiptSchema,
} from "./accounts";
import { orgPath } from "./organizations";
import { keepPreviousWithin } from "./placeholder";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Sales register (docs/retail-api-contract.md, section "Sales", modules `sales` + `customer_accounts`). Read only: new
 * sales are recorded with `POST /customer-accounts/{client_id}/sales`. Money is integer minor units; the summary is
 * computed in the organization currency only. Settlement fields are derived by the server exactly like the customer
 * statement, so this layer only validates and types them.
 */
const minor = z.number().int().safe();
const count = z.number().int().nonnegative();
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const dateOrNull = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

export const saleStatuses = ["paid", "partly_paid", "unpaid", "void"] as const;
export type SaleStatus = (typeof saleStatuses)[number];
/** Sort orders the list route accepts. */
export const saleSorts = [
  "date_desc",
  "date_asc",
  "amount_desc",
  "amount_asc",
] as const;
export type SaleSort = (typeof saleSorts)[number];

export const saleRowSchema = z.object({
  id: z.number().int(),
  reference_no: text,
  client_id: z.number().int(),
  client_name: text,
  entry_date: z.string(),
  due_date: dateOrNull,
  amount_minor: minor,
  currency: text,
  settled_minor: minor,
  remaining_minor: minor,
  status: z.enum(saleStatuses),
  overdue: z.boolean(),
  is_cash_sale: z.boolean(),
  /** The cash sale's payment method (cash, upi, card, bank); null for every other sale. */
  method: z
    .string()
    .nullish()
    .transform((value) => value || null),
  line_count: count,
  items_summary: text,
  note: text,
  created_by_user_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  // Only a sale recorded with tax carries these (docs/retail-api-contract.md, "Sales tax"); the detail adds the rest.
  tax_minor: entryTaxShape.tax_minor,
  subtotal_minor: entryTaxShape.subtotal_minor,
  outlet: z.string().nullish(),
  salesperson: z.string().nullish(),
  vehicle: z.string().nullish(),
  payment_reference: z.string().nullish(),
  is_interstate: z.boolean().nullish(),
});
export type SaleRow = z.infer<typeof saleRowSchema>;

export const salesPageSchema = z.object({
  data: z.array(saleRowSchema),
  total: count,
  limit: z.number().int(),
  offset: z.number().int(),
});
export type SalesPage = z.infer<typeof salesPageSchema>;

export const settledBySchema = z.object({
  /** The payment entry. */
  id: z.number().int(),
  reference_no: text,
  entry_date: z.string(),
  method: z
    .string()
    .nullish()
    .transform((value) => value || null),
  /** What this payment applied to THIS sale. */
  amount_minor: minor,
  /** The payment's full amount. */
  payment_amount_minor: minor,
  /** True for a cash sale's own payment. */
  is_linked: z.boolean(),
});
export type SettledBy = z.infer<typeof settledBySchema>;

export const linkedPaymentSchema = z.object({
  id: z.number().int(),
  reference_no: text,
  entry_date: z.string(),
  method: z
    .string()
    .nullish()
    .transform((value) => value || null),
  amount_minor: minor,
  status: z.string(),
});
export type LinkedPayment = z.infer<typeof linkedPaymentSchema>;

export const saleDetailSchema = saleRowSchema.extend({
  lines: z.array(accountLineSchema),
  settled_by: z.array(settledBySchema),
  linked_payment: linkedPaymentSchema.nullish().transform((value) => value ?? null),
  void: z
    .object({ reason: text, voided_at: dateOrNull })
    .nullish()
    .transform((value) => value ?? null),
  created_at: dateOrNull,
  tax_rate: entryTaxShape.tax_rate,
  prices_include_tax: entryTaxShape.prices_include_tax,
  tax_breakdown: entryTaxShape.tax_breakdown,
  /** The receipt header: label and registration number of the organization, and its current settings. */
  tax: taxReceiptSchema.nullish(),
  bill_discount_value: z.number().finite().nullish(),
  bill_discount_is_percent: z.boolean().nullish(),
});
export type SaleDetail = z.infer<typeof saleDetailSchema>;

const topItemSchema = z.object({
  item_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  name: text,
  quantity: z.number().finite(),
  revenue_minor: minor,
});
export type TopItem = z.infer<typeof topItemSchema>;

export const salesSummarySchema = z.object({
  currency: text,
  as_of: z.string(),
  date_from: z.string(),
  date_to: z.string(),
  sales_count: count,
  sales_total_minor: minor,
  average_sale_minor: minor,
  /** Money actually settled against these sales, as of today. */
  paid_minor: minor,
  /** What is still open on them; `paid_minor + credit_minor = sales_total_minor`. */
  credit_minor: minor,
  cash_sales_total_minor: minor,
  credit_sales_total_minor: minor,
  voided_count: count,
  other_currency_count: count,
  by_day: z.array(
    z.object({ date: z.string(), count, total_minor: minor }),
  ),
  by_method: z.array(
    z.object({ method: z.string(), count, total_minor: minor }),
  ),
  top_items: z.object({
    by_revenue: z.array(topItemSchema),
    by_quantity: z.array(topItemSchema),
  }),
  top_customers: z.array(
    z.object({
      client_id: z.number().int(),
      name: text,
      sales_count: count,
      sales_total_minor: minor,
    }),
  ),
  /** Null for a cashier or viewer (cost is hidden from them): the margin tile is hidden, never shown as zero. */
  margin: z
    .object({
      known_cost_revenue_minor: minor,
      known_cost_cogs_minor: minor,
      margin_minor: minor,
      /** Share of the sales total whose lines have a known cost, one decimal (0.0 to 100.0). */
      coverage_percent: z.number().finite(),
    })
    .nullable(),
  /** Tax of the active sales of the range (always present on the server; absent from an older one, read as none). */
  tax_total_minor: minor.nullish(),
  /** Ascending by rate; `taxable_minor` is before tax. */
  by_tax_rate: z.array(taxBreakdownSchema).nullish(),
  today: z.object({
    date: z.string(),
    sales_count: count,
    sales_total_minor: minor,
  }),
  month_to_date: z.object({
    date_from: z.string(),
    date_to: z.string(),
    sales_count: count,
    sales_total_minor: minor,
  }),
});
export type SalesSummary = z.infer<typeof salesSummarySchema>;

/** The server's page size for the register (default 50, maximum 200). */
export const SALES_PAGE_SIZE = 50;

export type SalesListParams = {
  date_from?: string;
  date_to?: string;
  client_id?: number;
  status?: SaleStatus;
  /** Cash sales only: cash, upi, card or bank. */
  payment_method?: string;
  overdue?: boolean;
  include_void?: boolean;
  /** Customer name or reference number. */
  q?: string;
  sort?: SaleSort;
  limit?: number;
  offset?: number;
};
export type SalesRange = { date_from?: string; date_to?: string };

const root = (context: RequestContext) => `${orgPath(context)}/sales`;

export const salesApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    params: SalesListParams,
    signal?: AbortSignal,
  ) =>
    api.request(root(context), {
      context,
      signal,
      query: { ...params },
      schema: salesPageSchema,
    }),
  summary: (
    api: ApiClient,
    context: RequestContext,
    range: SalesRange,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/summary`, {
      context,
      signal,
      query: { ...range },
      schema: salesSummarySchema,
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
      schema: saleDetailSchema,
    }),
};

/**
 * One page of the register. The key sits under "sales", which `accountResources` and `ledgerResources` refresh, so recording a sale,
 * payment or return and voiding an entry refresh it. The previous page stays on screen while the next one loads, but
 * never across organizations or sessions.
 */
export function useSales(params: SalesListParams, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "sales", "list", params),
    queryFn: ({ signal }) => salesApi.list(store.api, context, params, signal),
    enabled,
    retry: false,
    placeholderData: keepPreviousWithin(queryKey(context, "sales")),
  });
}

/** KPIs and insights for a date range (default: this month so far, decided by the server). */
export function useSalesSummary(range: SalesRange, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "sales", "summary", range),
    queryFn: ({ signal }) =>
      salesApi.summary(store.api, context, range, signal),
    enabled,
    retry: false,
    placeholderData: keepPreviousWithin(queryKey(context, "sales")),
  });
}

export function useSale(id: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "sales", "detail", id),
    queryFn: ({ signal }) => salesApi.get(store.api, context, id, signal),
    enabled: enabled && Number.isSafeInteger(id) && id > 0,
    retry: false,
  });
}
