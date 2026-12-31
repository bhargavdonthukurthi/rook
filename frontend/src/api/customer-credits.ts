import { z } from "zod";
import type { ApiClient, RequestContext } from "./client";
import { orgPath } from "./organizations";

const creditSchema = z.object({
  id: z.number().int().positive(), client_id: z.number().int().positive(), currency: z.string(),
  amount_minor: z.number().int().safe().positive(), available_minor: z.number().int().safe(),
  received_date: z.string(), method: z.string(), notes: z.string(), reversed_at: z.string().nullish(),
  source_kind: z.enum(["cash", "credit_note", "legacy"]).default("cash"), source_document_id: z.number().int().positive().nullish(), legacy_payment_id: z.number().int().positive().nullish(),
});
const applicationSchema = z.object({
  id: z.number().int().positive(), invoice_id: z.number().int().positive(), amount_minor: z.number().int().safe().positive(),
  created_at: z.string(), reversed_at: z.string().nullish(), reference: z.string().nullish(),
});
const invoiceApplicationSchema = applicationSchema.omit({ reference: true }).extend({
  credit_id: z.number().int().positive(), currency: z.string(), received_date: z.string(),
});
export type CustomerCredit = z.infer<typeof creditSchema>;
const cashEntrySchema = z.object({ entry_type: z.enum(["receipt", "refund"]), id: z.number().int().positive(), client_id: z.number().int().positive(), client_name: z.string(), entry_date: z.string(), currency: z.string(), amount_minor: z.number().int().safe(), method: z.string(), notes: z.string() });
export type CreditCashEntry = z.infer<typeof cashEntrySchema>;
export const customerCreditsApi = {
  cashEntries: (api: ApiClient, context: RequestContext, range: { date_from?: string; date_to?: string }, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/customer-credits/cash-entries`, { context, signal, query: range, schema: z.object({ data: z.array(cashEntrySchema) }) }),
  summary: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/customer-credits/summary`, { context, signal, schema: z.object({ data: z.array(z.object({ currency: z.string(), total_minor: z.number().int().safe(), this_month_minor: z.number().int().safe() })) }) }),
  export: (api: ApiClient, context: RequestContext, clientId: number) =>
    api.request(`${orgPath(context)}/customer-credits/export`, { context, query: { client_id: clientId }, response: "blob" }),
  list: (api: ApiClient, context: RequestContext, clientId: number, offset: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/customer-credits`, { context, signal, query: { client_id: clientId, offset }, schema: z.object({ data: z.array(creditSchema), has_more: z.boolean() }) }),
  create: (api: ApiClient, context: RequestContext, key: string, body: { client_id: number; currency: string; amount_minor: number; received_date: string; method: string; notes: string }) =>
    api.request(`${orgPath(context)}/customer-credits`, { context, method: "POST", idempotencyKey: key, body, schema: creditSchema }),
  applications: (api: ApiClient, context: RequestContext, id: number, offset: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/applications`, { context, signal, query: { offset }, schema: z.object({ data: z.array(applicationSchema), has_more: z.boolean() }) }),
  invoiceApplications: (api: ApiClient, context: RequestContext, id: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/invoices/${id}/credit-applications`, { context, signal, schema: z.object({ data: z.array(invoiceApplicationSchema) }) }),
  apply: (api: ApiClient, context: RequestContext, id: number, key: string, body: { invoice_id: number; amount_minor: number }) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/applications`, { context, method: "POST", idempotencyKey: key, body, schema: z.object({ application_id: z.number(), invoice_id: z.number() }) }),
  reverseApplication: (api: ApiClient, context: RequestContext, id: number, applicationId: number) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/applications/${applicationId}/reverse`, { context, method: "POST", schema: z.object({ reversed: z.boolean() }) }),
  reverseReceipt: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/reverse`, { context, method: "POST", schema: z.object({ reversed: z.boolean() }) }),
  refunds: (api: ApiClient, context: RequestContext, id: number, offset: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/refunds`, { context, signal, query: { offset }, schema: z.object({ data: z.array(z.object({ id: z.number().int().positive(), amount_minor: z.number().int().safe().positive(), refund_date: z.string(), method: z.string(), notes: z.string(), reversed_at: z.string().nullish() })), has_more: z.boolean() }) }),
  refund: (api: ApiClient, context: RequestContext, id: number, key: string, body: { amount_minor: number; refund_date: string; method: string; notes: string }) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/refunds`, { context, method: "POST", idempotencyKey: key, body, schema: z.object({ id: z.number().int().positive() }) }),
  reverseRefund: (api: ApiClient, context: RequestContext, id: number, refundId: number) =>
    api.request(`${orgPath(context)}/customer-credits/${id}/refunds/${refundId}/reverse`, { context, method: "POST", schema: z.object({ reversed: z.boolean() }) }),
  importLegacy: (api: ApiClient, context: RequestContext, paymentId: number, key: string, expectedAmount: number, selectedClientId?: number) =>
    api.request(`${orgPath(context)}/payments/${paymentId}/import-credit`, { context, method: "POST", idempotencyKey: key, body: { expected_unapplied_minor: expectedAmount, ...(selectedClientId ? { selected_client_id: selectedClientId, confirm_selected_client: true } : {}) }, schema: z.object({ credit_id: z.number().int().positive() }) }),
};
