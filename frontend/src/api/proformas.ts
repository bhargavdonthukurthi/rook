import { z } from "zod";
import type { ApiClient, RequestContext } from "./client";
import { orgPath } from "./organizations";
import { documentRowSchema } from "../features/documents/model";

const proformaSchema = z.object({
  id: z.number().int().positive(),
  source_invoice_id: z.number().int().positive(),
  reference: z.string().min(1),
  currency: z.string().min(1),
  total_minor: z.number().int().safe().nonnegative(),
  source_revision: z.number().int().positive().safe(),
  created_at: z.string(),
  archived_at: z.string().nullish(),
  issued_at: z.string().nullish(),
  converted_invoice_id: z.number().int().positive().nullish(),
  email_status: z.enum(["pending", "sent", "uncertain"]).nullish(),
  email_attempted_at: z.string().nullish(),
});
export type ProformaDraft = z.infer<typeof proformaSchema>;
const snapshotSchema = proformaSchema.extend({ snapshot_json: documentRowSchema });
export const proformasApi = {
  list: (api: ApiClient, context: RequestContext, invoiceId: number, archived: boolean, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/proforma-drafts`, { context, signal, query: { archived }, schema: z.object({ data: z.array(proformaSchema) }) }),
  archived: (api: ApiClient, context: RequestContext, query: { q: string; limit: number; offset: number }, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/proforma-drafts/archived`, { context, signal, query, schema: z.object({ data: z.array(proformaSchema), has_more: z.boolean() }) }),
  get: (api: ApiClient, context: RequestContext, id: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}`, { context, signal, schema: snapshotSchema }),
  create: (api: ApiClient, context: RequestContext, invoiceId: number, revision: number, idempotencyKey: string) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/proforma-drafts`, { context, method: "POST", idempotencyKey, body: { expected_content_revision: revision }, schema: proformaSchema }),
  issue: (api: ApiClient, context: RequestContext, id: number, reference: string, pdf: Blob) => {
    const body = new FormData();
    body.append("reference", reference);
    body.append("file", pdf, "proforma.pdf");
    return api.request(`${orgPath(context)}/proforma-drafts/${id}/issue`, { context, method: "POST", body, schema: z.object({ id: z.number().int(), issued: z.boolean() }) });
  },
  convert: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}/convert`, { context, method: "POST", schema: z.object({ invoice_id: z.number().int().positive() }) }),
  emailHistory: (api: ApiClient, context: RequestContext, id: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}/email`, { context, signal, schema: z.object({ data: z.array(z.object({ id: z.number(), recipient_email: z.string(), subject: z.string(), status: z.string(), created_at: z.string() })) }) }),
  sendEmail: (api: ApiClient, context: RequestContext, id: number, idempotencyKey: string, body: { recipient_email: string; subject: string; message: string; acknowledge_uncertain: boolean }) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}/email`, { context, method: "POST", idempotencyKey, body, schema: z.object({ sent: z.boolean() }) }),
  pdf: (api: ApiClient, context: RequestContext, id: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}/pdf`, { context, signal, response: "blob" }),
  archive: (api: ApiClient, context: RequestContext, id: number, archived: boolean) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}/${archived ? "archive" : "restore"}`, { context, method: "POST", response: "void" }),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/proforma-drafts/${id}`, { context, method: "DELETE", response: "void" }),
};
