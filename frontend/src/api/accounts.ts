import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Customer accounts (docs/retail-api-contract.md, section customer_accounts). Money is integer minor units in the
 * organization currency. Settlement fields on an entry are derived by the server; this layer only validates and
 * types them. Every response is parsed with zod so a malformed payload never reaches the screens.
 */
const minor = z.number().int().safe();
const optionalMinor = minor.nullish().transform((value) => value ?? 0);
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const dateOrNull = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

export const entryTypes = [
  "SALE",
  "OPENING",
  "REFUND",
  "PAYMENT",
  "RETURN",
  "ADJUSTMENT",
] as const;
export type EntryType = (typeof entryTypes)[number];
export const paymentMethods = ["cash", "upi", "card", "bank"] as const;
export type PaymentMethod = (typeof paymentMethods)[number];

export const accountLineSchema = z.object({
  description: text,
  quantity: z.number().finite(),
  unit_price_minor: minor,
  amount_minor: minor,
  item_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  covered_minor: optionalMinor,
  coverage: z
    .enum(["covered", "partial", "open"])
    .nullish()
    .transform((value) => value ?? "open"),
});
export type AccountLine = z.infer<typeof accountLineSchema>;

export const settleSchema = z.object({
  entry_id: z.number().int(),
  reference_no: text,
  entry_date: z.string(),
  amount_minor: minor,
});
export type Settle = z.infer<typeof settleSchema>;

export const accountEntrySchema = z.object({
  id: z.number().int(),
  client_id: z.number().int(),
  entry_type: z.string(),
  direction: z.enum(["DEBIT", "CREDIT"]),
  amount_minor: minor,
  currency: text,
  entry_date: z.string(),
  due_date: dateOrNull,
  reference_no: text,
  method: z
    .string()
    .nullish()
    .transform((value) => value || null),
  note: text,
  lines: z
    .array(accountLineSchema)
    .nullish()
    .transform((value) => value ?? []),
  related_entry_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  status: z
    .string()
    .nullish()
    .transform((value) => value ?? "active"),
  void_reason: text,
  voided_at: dateOrNull,
  created_at: dateOrNull,
  created_by_user_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  running_balance_minor: minor.nullish().transform((value) => value ?? null),
  settled_minor: optionalMinor,
  remaining_minor: optionalMinor,
  settlement: z
    .enum(["open", "partly_settled", "settled"])
    .nullish()
    .transform((value) => value ?? null),
  overdue: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
  settles: z
    .array(settleSchema)
    .nullish()
    .transform((value) => value ?? []),
});
export type AccountEntry = z.infer<typeof accountEntrySchema>;

const pagedSchema = <T extends z.ZodType>(row: T) =>
  z.object({
    data: z.array(row),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
  });

export const accountRowSchema = z.object({
  client_id: z.number().int(),
  name: text,
  phone: text,
  balance_minor: minor,
  overdue_minor: optionalMinor,
  oldest_overdue_days: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  last_payment_date: dateOrNull,
  last_entry_date: dateOrNull,
});
export type AccountRow = z.infer<typeof accountRowSchema>;

export const accountsListSchema = pagedSchema(accountRowSchema).extend({
  summary: z.object({
    total_owed_minor: optionalMinor,
    customers_owing: z
      .number()
      .int()
      .nullish()
      .transform((value) => value ?? 0),
    overdue_minor: optionalMinor,
  }),
});
export type AccountsList = z.infer<typeof accountsListSchema>;

export const statementSchema = z.object({
  client: z.object({
    id: z.number().int(),
    name: text,
    phone: text,
    email: text,
  }),
  currency: text,
  from: dateOrNull,
  to: dateOrNull,
  opening_balance_minor: optionalMinor,
  closing_balance_minor: optionalMinor,
  entries: z.array(accountEntrySchema),
  summary: z.object({
    total_sales_minor: optionalMinor,
    total_received_minor: optionalMinor,
    balance_due_minor: optionalMinor,
    credit_balance_minor: optionalMinor,
    overdue_minor: optionalMinor,
    oldest_overdue_days: z
      .number()
      .int()
      .nullish()
      .transform((value) => value ?? null),
    last_payment_date: dateOrNull,
  }),
});
export type AccountStatement = z.infer<typeof statementSchema>;

export const settlementPreviewSchema = z.object({
  amount_minor: minor,
  settles: z.array(
    z.object({
      entry_id: z.number().int(),
      reference_no: text,
      entry_date: z.string(),
      amount_minor: minor,
      remaining_after_minor: optionalMinor,
    }),
  ),
  credit_left_minor: optionalMinor,
});
export type SettlementPreview = z.infer<typeof settlementPreviewSchema>;

const saleResultSchema = z.object({
  sale: accountEntrySchema,
  payment: accountEntrySchema.nullish().transform((value) => value ?? null),
});
export type SaleResult = z.infer<typeof saleResultSchema>;
const returnResultSchema = z.object({
  return: accountEntrySchema,
  refund: accountEntrySchema.nullish().transform((value) => value ?? null),
});
export type ReturnResult = z.infer<typeof returnResultSchema>;
const walkInSchema = z.object({
  client_id: z.number().int(),
  name: text,
});
export type WalkInClient = z.infer<typeof walkInSchema>;

/** A sale or return line as sent to the server; `quantity` is a decimal with at most three decimals. */
export type LinePayload = {
  description: string;
  quantity: number;
  unit_price_minor: number;
  item_id?: number;
};
export type SalePayload = {
  entry_date: string;
  due_date?: string;
  note?: string;
  reference_no?: string;
  lines?: LinePayload[];
  amount_minor?: number;
  paid_now_minor?: number;
  method?: PaymentMethod;
};
export type PaymentPayload = {
  entry_date: string;
  amount_minor: number;
  method: PaymentMethod;
  note?: string;
  reference_no?: string;
};
export type ReturnPayload = {
  entry_date: string;
  lines?: LinePayload[];
  amount_minor?: number;
  note?: string;
  refund_now?: boolean;
  refund_method?: PaymentMethod;
};
export type OpeningPayload = {
  entry_date: string;
  amount_minor: number;
  due_date?: string;
  note?: string;
};
export type AdjustmentPayload = {
  entry_date: string;
  direction: "DEBIT" | "CREDIT";
  amount_minor: number;
  note: string;
};
export type RefundPayload = {
  entry_date: string;
  amount_minor: number;
  method: PaymentMethod;
  note?: string;
  related_entry_id?: number;
};

export type AccountsListParams = {
  q?: string;
  only_owing?: boolean;
  overdue?: boolean;
  include_walk_in?: boolean;
  limit?: number;
  offset?: number;
};
export type StatementRange = { from?: string; to?: string };

const root = (context: RequestContext) =>
  `${orgPath(context)}/customer-accounts`;
const post = <T>(
  api: ApiClient,
  context: RequestContext,
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
) => api.request(path, { context, method: "POST", body, schema });

export const accountsApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    params: AccountsListParams,
    signal?: AbortSignal,
  ) =>
    api.request(root(context), {
      context,
      signal,
      query: { ...params },
      schema: accountsListSchema,
    }),
  statement: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    range: StatementRange,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/${clientId}/statement`, {
      context,
      signal,
      query: { from: range.from || undefined, to: range.to || undefined },
      schema: statementSchema,
    }),
  preview: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    amountMinor: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/${clientId}/settlement-preview`, {
      context,
      signal,
      query: { amount_minor: amountMinor },
      schema: settlementPreviewSchema,
    }),
  recordSale: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: SalePayload,
  ) =>
    post(api, context, `${root(context)}/${clientId}/sales`, body, saleResultSchema),
  recordPayment: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: PaymentPayload,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/payments`,
      body,
      accountEntrySchema,
    ),
  recordReturn: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: ReturnPayload,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/returns`,
      body,
      returnResultSchema,
    ),
  setOpeningBalance: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: OpeningPayload,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/opening-balance`,
      body,
      accountEntrySchema,
    ),
  recordAdjustment: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: AdjustmentPayload,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/adjustments`,
      body,
      accountEntrySchema,
    ),
  recordRefund: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: RefundPayload,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/refunds`,
      body,
      accountEntrySchema,
    ),
  voidEntry: (
    api: ApiClient,
    context: RequestContext,
    entryId: number,
    reason: string,
  ) =>
    post(
      api,
      context,
      `${root(context)}/entries/${entryId}/void`,
      { reason },
      accountEntrySchema,
    ),
  walkIn: (api: ApiClient, context: RequestContext) =>
    post(api, context, `${root(context)}/walk-in`, {}, walkInSchema),
};

/**
 * Resources an account entry makes stale. Sales, returns and voids also move stock, so the item and stock keys owned
 * by the price book and inventory screens are refreshed too (a no-op while those modules are off).
 */
export const accountResources = [
  "accounts",
  "items",
  "stock-movements",
  "stock-summary",
  "stock",
] as const;

export function useAccountsList(params: AccountsListParams) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "accounts", "list", params),
    queryFn: ({ signal }) => accountsApi.list(store.api, context, params, signal),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useStatement(clientId: number, range: StatementRange) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      "accounts",
      "statement",
      clientId,
      range.from ?? "",
      range.to ?? "",
    ),
    queryFn: ({ signal }) =>
      accountsApi.statement(store.api, context, clientId, range, signal),
    enabled: Number.isSafeInteger(clientId),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** What a payment of `amountMinor` would settle right now; disabled until there is a positive amount. */
export function useSettlementPreview(
  clientId: number | null,
  amountMinor: number | null,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const enabled =
    clientId !== null && amountMinor !== null && amountMinor > 0;
  return useQuery({
    queryKey: queryKey(
      context,
      "accounts",
      "preview",
      clientId ?? 0,
      amountMinor ?? 0,
    ),
    queryFn: ({ signal }) =>
      accountsApi.preview(
        store.api,
        context,
        clientId ?? 0,
        amountMinor ?? 0,
        signal,
      ),
    enabled,
    retry: false,
  });
}
