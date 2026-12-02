import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type { DocumentPayload, PaymentPayload } from "./generated";
import {
  documentRowSchema,
  transitionsSchema,
  paymentRowSchema,
} from "../features/documents/model";
export const documentsApi = {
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
    body: DocumentPayload,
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
  ) => {
    const body = new FormData();
    body.append("file", pdf, "document.pdf");
    return api.request(`${orgPath(context)}/documents/${id}/pdf`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: documentRowSchema,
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
};
export const paymentsApi = {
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
};
