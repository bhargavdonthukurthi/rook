import { useInfiniteQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

/**
 * Money received through customer accounts (docs/retail-api-contract.md, "Money received (payments list)").
 * A payment recorded in Customer accounts is an account entry, not an invoice payment, so the Payments Received screen
 * reads this list next to the invoice payments. Amounts are integer minor units in the entry's own currency.
 */
const minor = z.number().int().safe();
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");

export const accountPaymentSettleSchema = z.object({
  entry_id: z.number().int(),
  reference_no: text,
  entry_date: z.string(),
  amount_minor: minor,
});
export type AccountPaymentSettle = z.infer<typeof accountPaymentSettleSchema>;

export const accountPaymentSchema = z.object({
  id: z.number().int(),
  client_id: z.number().int(),
  client_name: text,
  amount_minor: minor,
  currency: text,
  entry_date: z.string(),
  method: text,
  reference_no: text,
  note: text,
  related_entry_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  settles: z
    .array(accountPaymentSettleSchema)
    .nullish()
    .transform((value) => value ?? []),
});
export type AccountPayment = z.infer<typeof accountPaymentSchema>;

export const accountPaymentsPageSchema = z.object({
  data: z.array(accountPaymentSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type AccountPaymentsPage = z.infer<typeof accountPaymentsPageSchema>;

/** The server's page size for this list (default 50, maximum 200). */
export const ACCOUNT_PAYMENTS_PAGE_SIZE = 50;

export type AccountPaymentsParams = {
  date_from?: string;
  date_to?: string;
  /** One of the account methods: cash, upi, card or bank. */
  method?: string;
  /** Customer name or reference number. */
  q?: string;
  limit?: number;
  offset?: number;
};

export const accountPaymentsApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    params: AccountPaymentsParams,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/customer-accounts/payments`, {
      context,
      signal,
      query: { ...params },
      schema: accountPaymentsPageSchema,
    }),
};

/**
 * Pages of the list, newest first, fetched on demand with `fetchNextPage`. The key sits under "accounts", so recording a
 * payment (which refreshes the account resources) refreshes this list too. `enabled` is false while the module is off.
 */
export function useAccountPayments(
  filters: Omit<AccountPaymentsParams, "limit" | "offset"> = {},
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useInfiniteQuery({
    queryKey: queryKey(context, "accounts", "payments", filters),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      accountPaymentsApi.list(
        store.api,
        context,
        { ...filters, limit: ACCOUNT_PAYMENTS_PAGE_SIZE, offset: pageParam },
        signal,
      ),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.data.length, 0);
      return last.data.length > 0 && loaded < last.total ? loaded : undefined;
    },
    enabled,
    retry: false,
  });
}
