import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type { WriteOptions } from "./idempotency";
import { keepPreviousWithin } from "./placeholder";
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

/**
 * Optional sales tax (docs/retail-api-contract.md, "Sales tax"). Every field is additive and absent on an entry recorded
 * while tax was off, so each is optional and nothing is invented for an old entry.
 */
const taxRate = z.number().finite().nullish();
export const taxBreakdownSchema = z.object({
  /** Percent. */
  rate: z.number().finite(),
  /** Before tax. */
  taxable_minor: minor,
  tax_minor: minor,
});
export type TaxBreakdown = z.infer<typeof taxBreakdownSchema>;
/** The receipt header the server sends on a statement or a sale: the organization's current settings. */
export const taxReceiptSchema = z.object({
  enabled: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
  label: text,
  registration_number: text,
  prices_include_tax: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
  default_rate: taxRate,
});
export type TaxReceipt = z.infer<typeof taxReceiptSchema>;
/** The tax fields of an entry or a sale row, shared by the statement, the sale responses and the sales register. */
export const entryTaxShape = {
  tax_minor: minor.nullish(),
  /** The amount before tax, in both modes. */
  subtotal_minor: minor.nullish(),
  /** A plain-total sale's rate; null for a sale made from lines. */
  tax_rate: taxRate,
  /** The mode the entry was recorded in. */
  prices_include_tax: z.boolean().nullish(),
  tax_breakdown: z.array(taxBreakdownSchema).nullish(),
};

/**
 * Customer credit terms (docs/retail-api-contract.md, "Credit terms and limits"). Additive: the server sends them only for a
 * customer with a credit term set, so each is optional and nothing is invented for a customer without terms.
 */
export const creditPolicies = ["off", "warn", "block"] as const;
export type CreditPolicy = (typeof creditPolicies)[number];
const creditShape = {
  credit_days: z.number().int().nullish(),
  credit_limit_minor: minor.nullish(),
  /** What the customer owes now (never negative), organization currency. */
  credit_used_minor: minor.nullish(),
  /** Null without a limit. */
  credit_available_minor: minor.nullish(),
  over_limit: z.boolean().nullish(),
};
/** `credit_warning` of a sale recorded over the limit under the "warn" policy. */
export const creditWarningSchema = z.object({
  limit_minor: minor,
  balance_after_minor: minor,
  over_by_minor: minor,
});
export type CreditWarning = z.infer<typeof creditWarningSchema>;
export const creditCheckSchema = z.object({
  limit_minor: minor.nullish().transform((value) => value ?? null),
  balance_minor: minor,
  balance_after_minor: minor,
  over_by_minor: optionalMinor,
  policy: z.enum(creditPolicies),
  allowed: z.boolean(),
});
export type CreditCheck = z.infer<typeof creditCheckSchema>;
export const creditTermsSchema = z.object({
  client_id: z.number().int(),
  credit_days: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  credit_limit_minor: minor.nullish().transform((value) => value ?? null),
  credit_used_minor: optionalMinor,
  credit_available_minor: minor.nullish().transform((value) => value ?? null),
  over_limit: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
});
export type CreditTerms = z.infer<typeof creditTermsSchema>;
/** A key that is not sent stays as it is; null clears it. */
export type CreditTermsPayload = {
  credit_days?: number | null;
  credit_limit_minor?: number | null;
};

export const accountLineSchema = z.object({
  description: text,
  quantity: z.number().finite(),
  unit_price_minor: minor,
  amount_minor: minor,
  tax_rate: taxRate,
  tax_minor: minor.nullish(),
  /** What the customer owes for the line (`amount_minor` plus its tax when exclusive). */
  total_minor: minor.nullish(),
  item_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  sku: z.string().nullish(),
  unit: z.string().nullish(),
  hsn_code: z.string().nullish(),
  discount_value: z.number().finite().nullish(),
  discount_is_percent: z.boolean().nullish(),
  meta_json: z.record(z.string(), z.unknown()).nullish(),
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
  bill_discount_value: z.number().finite().nullish(),
  bill_discount_is_percent: z.boolean().nullish(),
  outlet: z.string().nullish(),
  salesperson: z.string().nullish(),
  vehicle: z.string().nullish(),
  payment_reference: z.string().nullish(),
  is_interstate: z.boolean().nullish(),
  ...entryTaxShape,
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
  account_code: z.string().nullish(),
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
  ...creditShape,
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
    overdue_accounts_count: z.number().int().nullish(),
    /** Present once some customer has a credit limit. */
    customers_over_limit: z.number().int().nullish(),
  }),
});
export type AccountsList = z.infer<typeof accountsListSchema>;

/** Retail dashboard overview (docs/retail-api-contract.md, "Retail dashboard overview"). */
const overviewTotalsSchema = z.object({
  owed_minor: optionalMinor,
  overdue_minor: optionalMinor,
  overdue_accounts_count: z.number().int().nullish(),
  customers_over_limit: z.number().int().nullish(),
  customers_owing: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? 0),
  sales_today_minor: optionalMinor,
  sales_month_minor: optionalMinor,
  sales_count_month: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? 0),
  received_today_minor: optionalMinor,
  received_month_minor: optionalMinor,
  payments_count_month: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? 0),
});
export const accountsOverviewSchema = z.object({
  scope: z.enum(["operational", "report"]).optional(),
  currency: text,
  as_of: z.string(),
  has_overdue: z.boolean().optional(),
  has_over_limit: z.boolean().optional(),
  totals: overviewTotalsSchema.nullable(),
  trend: z.array(
    z.object({
      date: z.string(),
      sales_minor: optionalMinor,
      received_minor: optionalMinor,
    }),
  ),
  top_debtors: z.array(
    z.object({
      client_id: z.number().int(),
      name: text,
      balance_minor: minor,
      overdue_minor: optionalMinor,
      oldest_overdue_days: z
        .number()
        .int()
        .nullish()
        .transform((value) => value ?? null),
    }),
  ),
  recent: z.array(
    z.object({
      id: z.number().int(),
      client_id: z.number().int(),
      client_name: text,
      entry_type: z.string(),
      direction: z.enum(["DEBIT", "CREDIT"]),
      amount_minor: minor,
      entry_date: z.string(),
      reference_no: text,
      status: z
        .string()
        .nullish()
        .transform((value) => value ?? "active"),
    }),
  ),
});
export type AccountsOverview = z.infer<typeof accountsOverviewSchema>;
export type OverviewDebtor = AccountsOverview["top_debtors"][number];
export type OverviewEntry = AccountsOverview["recent"][number];
/** Trend window the server accepts is an integer from 7 to 90; the dashboard offers three of them. */
export const OVERVIEW_DEFAULT_DAYS = 30;

export const statementSchema = z.object({
  client: z.object({
    id: z.number().int(),
    account_code: z.string().nullish(),
    name: text,
    phone: text,
    email: text,
    ...creditShape,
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
    /** Tax of the active sales minus tax of the returns made from lines; only when tax is on or an entry carries it. */
    total_tax_minor: minor.nullish(),
  }),
  tax: taxReceiptSchema.nullish(),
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
  credit_warning: creditWarningSchema
    .nullish()
    .transform((value) => value ?? null),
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
  sku?: string;
  unit?: string;
  hsn_code?: string;
  discount_value?: number;
  discount_is_percent?: boolean;
  /** Percent (0 = zero-rated). Sent only while the organization charges tax; the server ignores it otherwise. */
  tax_rate?: number;
};
export type SalePayload = {
  entry_date: string;
  due_date?: string;
  note?: string;
  reference_no?: string;
  lines?: LinePayload[];
  amount_minor?: number;
  /** A plain-total sale's rate (percent); ignored by the server when `lines` are sent or tax is off. */
  tax_rate?: number;
  paid_now_minor?: number;
  method?: PaymentMethod;
  /** Owner / admin only: allow a sale that takes the customer over their limit under the "block" policy. */
  override_credit_limit?: boolean;
  bill_discount_value?: number;
  bill_discount_is_percent?: boolean;
  outlet?: string;
  salesperson?: string;
  vehicle?: string;
  payment_reference?: string;
  is_interstate?: boolean;
  tenders?: {
    method: PaymentMethod;
    amount_minor: number;
    payment_reference?: string;
  }[];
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
  over_limit?: boolean;
  sort?:
    | "name_asc"
    | "name_desc"
    | "balance_asc"
    | "balance_desc"
    | "overdue_asc"
    | "overdue_desc"
    | "last_payment_asc"
    | "last_payment_desc";
  limit?: number;
  offset?: number;
};
export type StatementRange = { from?: string; to?: string };

/** Every write takes the dialog's `Idempotency-Key` (see `useWriteKey`), so a retry never records an entry twice. */
export type { WriteOptions };

const root = (context: RequestContext) =>
  `${orgPath(context)}/customer-accounts`;
const post = <T>(
  api: ApiClient,
  context: RequestContext,
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  write?: WriteOptions,
) =>
  api.request(path, {
    context,
    method: "POST",
    body,
    schema,
    idempotencyKey: write?.idempotencyKey,
  });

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
  getOverview: (
    api: ApiClient,
    context: RequestContext,
    days: number,
    signal?: AbortSignal,
    scope: "operational" | "report" = "report",
  ) =>
    api.request(`${root(context)}/overview`, {
      context,
      signal,
      query: { days, scope },
      schema: accountsOverviewSchema,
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
    entryDate?: string,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/${clientId}/settlement-preview`, {
      context,
      signal,
      query: { amount_minor: amountMinor, entry_date: entryDate || undefined },
      schema: settlementPreviewSchema,
    }),
  creditCheck: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    amountMinor: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${root(context)}/${clientId}/credit-check`, {
      context,
      signal,
      query: { amount_minor: amountMinor },
      schema: creditCheckSchema,
    }),
  setCreditTerms: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: CreditTermsPayload,
  ) =>
    api.request(`${root(context)}/${clientId}/credit-terms`, {
      context,
      method: "PUT",
      body,
      schema: creditTermsSchema,
    }),
  recordSale: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: SalePayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/sales`,
      body,
      saleResultSchema,
      write,
    ),
  recordPayment: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: PaymentPayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/payments`,
      body,
      accountEntrySchema,
      write,
    ),
  recordReturn: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: ReturnPayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/returns`,
      body,
      returnResultSchema,
      write,
    ),
  setOpeningBalance: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: OpeningPayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/opening-balance`,
      body,
      accountEntrySchema,
      write,
    ),
  recordAdjustment: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: AdjustmentPayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/adjustments`,
      body,
      accountEntrySchema,
      write,
    ),
  recordRefund: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: RefundPayload,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/${clientId}/refunds`,
      body,
      accountEntrySchema,
      write,
    ),
  voidEntry: (
    api: ApiClient,
    context: RequestContext,
    entryId: number,
    reason: string,
    write?: WriteOptions,
  ) =>
    post(
      api,
      context,
      `${root(context)}/entries/${entryId}/void`,
      { reason },
      accountEntrySchema,
      write,
    ),
  walkIn: (api: ApiClient, context: RequestContext) =>
    post(api, context, `${root(context)}/walk-in`, {}, walkInSchema),
};

/**
 * Resources a sale, a return or a void makes stale. They also move stock, so the item and stock keys owned by the price
 * book and inventory screens are refreshed too (a no-op while those modules are off).
 */
export const accountResources = [
  "accounts",
  "items",
  "stock-movements",
  "stock-summary",
  // The Sales register and its KPIs (api/sales.ts); a no-op while the sales module is off.
  "sales",
  // Reports and the day's figures (api/reports.ts): every entry moves them; a no-op while the sales module is off.
  "reports",
] as const;
/**
 * A payment, opening balance, adjustment or refund only moves the customer's ledger. A payment also settles sales, so
 * the Sales register (paid and balance of each sale, the KPIs) is refreshed too.
 */
export const ledgerResources = ["accounts", "sales", "reports"] as const;

/** How long a customer list or search stays fresh; saving an entry still refreshes it at once. */
export const ACCOUNTS_STALE_MS = 30_000;

export type AccountsListOptions = { enabled?: boolean; staleTime?: number };

export function useAccountsList(
  params: AccountsListParams,
  { enabled = true, staleTime = ACCOUNTS_STALE_MS }: AccountsListOptions = {},
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "accounts", "list", params),
    queryFn: ({ signal }) => accountsApi.list(store.api, context, params, signal),
    enabled,
    staleTime,
    // The previous page stays on screen while the next one loads, but never across organizations or sessions.
    placeholderData: keepPreviousWithin(queryKey(context, "accounts")),
    retry: false,
  });
}

/** Customers shown by the sale dialog's picker: the server searches by name or phone and returns each balance. */
export const CUSTOMER_SEARCH_LIMIT = 50;
export function useCustomerSearch(q: string, enabled = true) {
  return useAccountsList(
    { q: q.trim() || undefined, limit: CUSTOMER_SEARCH_LIMIT, offset: 0 },
    { enabled },
  );
}

/**
 * One call for the retail dashboard. The key sits under "accounts", so recording a sale or payment (which refreshes
 * `accountResources`) refreshes it too. The previous window stays on screen while another one loads.
 */
export function useAccountsOverview(
  days: number = OVERVIEW_DEFAULT_DAYS,
  enabled = true,
  scope: "operational" | "report" = "report",
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "accounts", "overview", scope, days),
    queryFn: ({ signal }) =>
      accountsApi.getOverview(store.api, context, days, signal, scope),
    enabled,
    // Keep the previous window on screen, but never across organizations or sessions.
    placeholderData: keepPreviousWithin(
      queryKey(context, "accounts", "overview", scope),
    ),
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
    // A changed date range keeps the old rows on screen meanwhile; another customer or organization never does.
    placeholderData: keepPreviousWithin(
      queryKey(context, "accounts", "statement", clientId),
    ),
    retry: false,
  });
}

/**
 * What a payment of `amountMinor` made on `entryDate` would settle; disabled until there is a positive amount. The date
 * is part of the key, so a back-dated payment never shows the preview of today's, and a superseded request is aborted.
 */
export function useSettlementPreview(
  clientId: number | null,
  amountMinor: number | null,
  entryDate?: string,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const enabled =
    clientId !== null && amountMinor !== null && amountMinor > 0;
  const date = entryDate && /^\d{4}-\d{2}-\d{2}$/.test(entryDate) ? entryDate : "";
  return useQuery({
    queryKey: queryKey(
      context,
      "accounts",
      "preview",
      clientId ?? 0,
      amountMinor ?? 0,
      date,
    ),
    queryFn: ({ signal }) =>
      accountsApi.preview(
        store.api,
        context,
        clientId ?? 0,
        amountMinor ?? 0,
        date || undefined,
        signal,
      ),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

/**
 * What taking `amountMinor` more on credit would do to the customer's balance under the organization's policy (read only).
 * Disabled until there is a customer and a positive amount; the amount is part of the key, so a superseded answer is never
 * shown for another amount, and a superseded request is aborted. Sits under "accounts", so a recorded sale refreshes it.
 */
export function useCreditCheck(
  clientId: number | null,
  amountMinor: number | null,
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const active =
    enabled && clientId !== null && amountMinor !== null && amountMinor > 0;
  return useQuery({
    queryKey: queryKey(
      context,
      "accounts",
      "credit-check",
      clientId ?? 0,
      amountMinor ?? 0,
    ),
    queryFn: ({ signal }) =>
      accountsApi.creditCheck(
        store.api,
        context,
        clientId ?? 0,
        amountMinor ?? 0,
        signal,
      ),
    enabled: active,
    staleTime: 0,
    retry: false,
  });
}
