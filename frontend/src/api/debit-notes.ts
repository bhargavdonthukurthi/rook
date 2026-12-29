import { z } from "zod";
import type { ApiClient, RequestContext } from "./client";
import { orgPath } from "./organizations";

const noteSchema = z.object({
  id: z.number().int().positive(), reference: z.string().nullish(), status: z.string(), issue_date: z.string().nullish(),
  currency: z.string(), total_minor: z.number().int().safe(), balance_due_minor: z.number().int().safe().nullish(), archived_at: z.string().nullish(),
});
export const debitNotesApi = {
  list: (api: ApiClient, context: RequestContext, invoiceId: number, offset: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/debit-notes`, { context, signal, query: { offset }, schema: z.object({ data: z.array(noteSchema), has_more: z.boolean() }) }),
  create: (api: ApiClient, context: RequestContext, invoiceId: number, key: string, body: { description: string; amount_minor: number; tax_percent: number; prices_include_tax: boolean }) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/debit-notes`, { context, method: "POST", idempotencyKey: key, body, schema: z.object({ id: z.number().int().positive() }) }),
};
