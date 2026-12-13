import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type { DocumentPayload, LineItemPayload, PaymentPayload } from "./generated";

export type SaveDocumentBody<
  K extends "quote" | "invoice" | "credit_note" = "quote" | "invoice",
> = Omit<DocumentPayload, "kind" | "items"> & {
  kind: K;
  prices_include_tax?: boolean;
  credited_document_id?: number | null;
  items?: Array<LineItemPayload & { taxCategory?: string; taxRate?: number }>;
};
import {
  anyDocumentRowSchema,
  documentRowSchema,
  transitionsSchema,
  paymentRowSchema,
} from "../features/documents/model";
export const documentsApi = {
  archive: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/documents/${id}/archive`, { context, method: "POST", schema: z.object({ id: z.number().int() }), refresh: false }),
  restore: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/documents/${id}/restore`, { context, method: "POST", schema: z.object({ id: z.number().int() }), refresh: false }),
  remove: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/documents/${id}`, { context, method: "DELETE", response: "void", refresh: false }),
  list: (
    api: ApiClient,
    context: RequestContext,
    kind: "quote" | "invoice",
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind, summary: true },
      signal,
      schema: z.array(documentRowSchema),
    }),
  listAny: (
    api: ApiClient,
    context: RequestContext,
    kind: "quote" | "invoice" | "credit_note",
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind, summary: true },
      signal,
      schema: z.array(anyDocumentRowSchema),
    }),
  getAny: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}`, {
      context,
      signal,
      schema: anyDocumentRowSchema,
    }),
  get: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}`, {
      context,
      signal,
      schema: documentRowSchema,
    }),
  save: (
    api: ApiClient,
    context: RequestContext,
    body: SaveDocumentBody<"quote" | "invoice" | "credit_note">,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/documents${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: documentRowSchema,
        refresh: false,
      },
    ),
  status: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    status: string,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}/status`, {
      context,
      method: "PATCH",
      body: { status },
      schema: documentRowSchema,
      refresh: false,
    }),
  prepareReference: (
    api: ApiClient,
    context: RequestContext,
    id: number,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}/reference`, {
      context,
      method: "POST",
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
  transitions: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}/transitions`, {
      context,
      signal,
      schema: transitionsSchema,
    }),
  uploadPdf: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    pdf: Blob,
    reference: string,
  ) => {
    const body = new FormData();
    body.append("reference", reference);
    body.append("file", pdf, "document.pdf");
    return api.request(`${orgPath(context)}/documents/${id}/pdf`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: anyDocumentRowSchema,
      refresh: false,
    });
  },
  downloadPdf: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents/${id}/pdf`, {
      context,
      signal,
      response: "blob",
    }),
  createCreditNote: (
    api: ApiClient,
    context: RequestContext,
    invoiceId: number,
    body: {
      notes?: string;
      issue_date?: string;
      status?: "draft" | "approved";
      items?: Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        taxCategory?: string;
        taxRate?: number;
      }>;
    },
  ) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/credit-notes`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
};
export const paymentsApi = {
  archived: (api: ApiClient, context: RequestContext) => api.request(`${orgPath(context)}/payment-archives`, { context, schema: z.array(z.object({ id: z.number().int(), invoice_ref: z.string().nullish(), payment_date: z.string(), amount_minor: z.number().int().safe(), currency: z.string(), can_reverse: z.boolean(), reverse_reason: z.string().nullish() })) }),
  reversals: (api: ApiClient, context: RequestContext) => api.request(`${orgPath(context)}/payment-reversals`, { context, schema: z.array(z.object({ id: z.number().int(), invoice_ref: z.string().nullish(), reversed_at: z.string(), amount_minor: z.number().int().safe().nullish(), currency: z.string() })) }),
  archive: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/archive`, { context, method: "POST", response: "void" }),
  restore: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/restore`, { context, method: "POST", response: "void" }),
  reverse: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/reverse`, { context, method: "POST", response: "void" }),
  list: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
    invoiceId?: number,
  ) =>
    api.request(
      `${orgPath(context)}${invoiceId === undefined ? "/payments" : `/invoices/${invoiceId}/payments`}`,
      { context, signal, schema: z.array(paymentRowSchema) },
    ),
  save: (
    api: ApiClient,
    context: RequestContext,
    invoiceId: number,
    body: PaymentPayload,
  ) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/payments`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: paymentRowSchema,
      refresh: false,
    }),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/payments/${id}`, {
      context,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  allocate: (
    api: ApiClient,
    context: RequestContext,
    body: {
      client_id?: number;
      total_amount: number;
      payment_date: string;
      method: string;
      notes?: string;
      allocations: Array<{ invoice_id: number; amount: number }>;
    },
  ) =>
    api.request(`${orgPath(context)}/payments/allocate`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.record(z.string(), z.unknown()),
      refresh: false,
    }),
  listAllocations: (
    api: ApiClient,
    context: RequestContext,
    paymentId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/payments/${paymentId}/allocations`, {
      context,
      signal,
      schema: z.record(z.string(), z.unknown()),
    }),
};
