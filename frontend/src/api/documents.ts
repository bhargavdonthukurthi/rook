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
  items?: Array<LineItemPayload & { taxCategory?: string; taxRate?: number; discountPercent?: number }>;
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
    filters?: {
      q?: string;
      po_number?: string;
      currency?: string;
      total_min_minor?: number;
      total_max_minor?: number;
      balance_min_minor?: number;
      balance_max_minor?: number;
      due_from?: string;
      due_to?: string;
      overdue_min_days?: number;
      retention_status?: string;
      archived?: boolean;
      status?: string;
      issue_from?: string;
      issue_to?: string;
      sort?: string;
      desc?: boolean;
    },
  ) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind, summary: true, ...filters },
      signal,
      schema: z.array(anyDocumentRowSchema),
    }),

  financialSummary: (api: ApiClient, context: RequestContext, kind: "quote" | "invoice" | "credit_note", signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind, financial_summary: true },
      signal,
      schema: z.object({
        has_currency_conflict: z.boolean(),
        groups: z.array(z.object({
          currency: z.string(), total: z.number().int().safe(), approved: z.number().int().safe(),
          pending: z.number().int().safe(), outstanding: z.number().int().safe(),
          overdue: z.number().int().safe(), dueToday: z.number().int().safe(), due30: z.number().int().safe(),
          paidDays: z.number().int().safe(), paidCount: z.number().int().nonnegative(),
        })),
      }),
    }),

  allocationInvoices: (api: ApiClient, context: RequestContext, clientId: number, search: string, offset: number, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind: "invoice", allocation_client_id: clientId, q: search, offset },
      signal,
      schema: z.object({ data: z.array(documentRowSchema), has_more: z.boolean() }),
    }),

  customerOptions: (
    api: ApiClient,
    context: RequestContext,
    kind: "quote" | "invoice" | "credit_note",
    archived: boolean,
    q: string,
    signal?: AbortSignal,
  ) => api.request(`${orgPath(context)}/documents`, {
    context,
    query: { kind, customer_options: true, archived, q },
    signal,
    schema: z.object({ customers: z.array(z.string()), has_retention_history: z.boolean() }),
  }),

  page: (
    api: ApiClient,
    context: RequestContext,
    kind: "quote" | "invoice" | "credit_note",
    filters: {
      status: string;
      client_name?: string;
      date_from?: string;
      date_to?: string;
      archived: boolean;
      q?: string;
      sort?: string;
      descending?: boolean;
      today: string;
      limit: number;
      offset: number;
    },
    signal?: AbortSignal,
  ) => api.request(`${orgPath(context)}/documents`, {
    context,
    query: { kind, page_v1: true, ...filters },
    signal,
    schema: z.object({
      data: z.array(anyDocumentRowSchema),
      total: z.number().int().nonnegative(),
      counts: z.record(z.string(), z.number().int().nonnegative()),
      clients: z.array(z.string()),
      has_retention_history: z.boolean(),
    }),
  }),

  listAnyPaged: (
    api: ApiClient,
    context: RequestContext,
    kind: "quote" | "invoice" | "credit_note",
    signal?: AbortSignal,
    filters?: {
      q?: string;
      po_number?: string;
      currency?: string;
      total_min_minor?: number;
      total_max_minor?: number;
      balance_min_minor?: number;
      balance_max_minor?: number;
      due_from?: string;
      due_to?: string;
      overdue_min_days?: number;
      retention_status?: string;
      archived?: boolean;
      status?: string;
      client_name?: string;
      issue_from?: string;
      issue_to?: string;
      sort?: string;
      desc?: boolean;
      limit?: number;
      offset?: number;
    },
  ) =>
    api.request(`${orgPath(context)}/documents`, {
      context,
      query: { kind, summary: true, paged: true, ...filters },
      signal,
      schema: z.object({
        data: z.array(anyDocumentRowSchema),
        total: z.number().int(),
        counts: z.record(z.string(), z.number().int().nonnegative()),
        limit: z.number().int(),
        offset: z.number().int(),
      }),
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
    idempotencyKey?: string,
  ) =>
    api.request(
      `${orgPath(context)}/documents${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? idempotencyKey ?? crypto.randomUUID() : undefined,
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
  statusAny: (api: ApiClient, context: RequestContext, id: number, status: string) =>
    api.request(`${orgPath(context)}/documents/${id}/status`, {
      context, method: "PATCH", body: { status }, schema: anyDocumentRowSchema, refresh: false,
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
    expectedUpdatedAt?: string | null,
    expectedContentRevision?: number,
  ) => {
    const body = new FormData();
    body.append("reference", reference);
    if (expectedUpdatedAt) body.append("expected_updated_at", expectedUpdatedAt);
    if (expectedContentRevision !== undefined) body.append("expected_content_revision", String(expectedContentRevision));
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
  invoiceCreditNotes: (api: ApiClient, context: RequestContext, invoiceId: number, beforeId: number | null, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/credit-notes`, {
      context, signal, query: { before_id: beforeId ?? undefined },
      schema: z.object({ data: z.array(z.object({ id: z.number().int().positive(), reference: z.string().nullish(), status: z.string(), archived_at: z.string().nullish() })), next_before: z.number().int().positive().nullable() }),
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
      surplus_client_id?: number;
      surplus_client_confirmed?: boolean;
    },
    idempotencyKey?: string,
  ) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/credit-notes`, {
      context,
      method: "POST",
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      body,
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
  createRevision: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    reason?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/revisions`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: reason ? { reason } : {},
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
  issueQuote: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    expiresAt?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/issue`, {
      context,
      method: "POST",
      body: expiresAt ? { expires_at: expiresAt } : {},
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
  reopenQuote: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    reason?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/reopen`, {
      context,
      method: "POST",
      body: reason ? { reason } : {},
      schema: anyDocumentRowSchema,
      refresh: false,
    }),
  listRevisions: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/revisions`, {
      context,
      signal,
      schema: z.object({
        quote_family_id: z.number().int(),
        revisions: z.array(anyDocumentRowSchema).default([]),
        responses: z
          .array(
            z.object({
              id: z.number().int().optional(),
              document_id: z.number().int().optional(),
              revision_number: z.number().int().default(1),
              approval_round: z.number().int().default(1),
              decision: z.string(),
              responder_name: z.string(),
              responder_email: z.string().default(""),
              reason: z.string().default(""),
              receipt_number: z.string().nullish(),
              otp_verified: z
                .union([z.boolean(), z.number()])
                .optional()
                .transform((v) => v === true || v === 1),
              decision_source: z.string().default("portal"),
              recorded_by_user_id: z.number().int().nullish(),
              recorded_by_name: z.string().nullish(),
              evidence_attachment_id: z.number().int().nullish(),
              responded_at: z.string(),
            }),
          )
          .default([]),
        transitions: z
          .array(
            z.object({
              id: z.number().int(),
              document_id: z.number().int(),
              from_status: z.string(),
              to_status: z.string(),
              transition_kind: z.string().default("lifecycle"),
              actor_user_id: z.number().int().nullish(),
              actor_name: z.string().default(""),
              reason: z.string().default(""),
              created_at: z.string(),
            }),
          )
          .default([]),
        internal_approvals: z
          .array(
            z.object({
              id: z.number().int(),
              document_id: z.number().int(),
              revision_number: z.number().int().default(1),
              decision: z.string(),
              approver_user_id: z.number().int(),
              approver_name: z.string().nullish(),
              required_role: z.string().default("admin"),
              note: z.string().default(""),
              created_at: z.string(),
              invalidated_at: z.string().nullish(),
              invalidated_by_user_id: z.number().int().nullish(),
            }),
          )
          .default([]),
      }),
    }),
  compareRevisions: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    from: number,
    to: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/revisions/compare`, {
      context,
      query: { from, to },
      signal,
      schema: z.object({
        from_revision: z.number().int(),
        to_revision: z.number().int(),
        from_document: anyDocumentRowSchema,
        to_document: anyDocumentRowSchema,
        currency: z.string().nullable(),
        financial_delta_reason: z.enum(["rates_only", "currency", "missing_financials"]).nullable(),
        subtotal_delta_minor: z.number().int().safe().nullable(),
        tax_delta_minor: z.number().int().safe().nullable(),
        total_delta_minor: z.number().int().safe().nullable(),
        items: z
          .array(
            z.object({
              index: z.number().int(),
              change: z.enum(["added", "removed", "modified", "unchanged"]),
              from: z.record(z.string(), z.unknown()).nullish(),
              to: z.record(z.string(), z.unknown()).nullish(),
            }),
          )
          .default([]),
      }),
    }),
  quoteAnalytics: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/quotes/analytics`, {
      context,
      signal,
      schema: z.object({
        total_quotations: z.number().int().default(0),
        draft_count: z.number().int().default(0),
        awaiting_response_count: z.number().int().default(0),
        changes_requested_count: z.number().int().default(0),
        approved_count: z.number().int().default(0),
        declined_count: z.number().int().default(0),
        expired_count: z.number().int().default(0),
        withdrawn_count: z.number().int().default(0),
        under_negotiation_count: z.number().int().default(0),
        on_hold_count: z.number().int().default(0),
        closed_lost_count: z.number().int().default(0),
        overdue_follow_ups_count: z.number().int().default(0),
        expiring_soon_count: z.number().int().default(0),
        converted_count: z.number().int().default(0),
        win_rate_percent: z.number().default(0),
        avg_revisions: z.number().default(1),
        avg_approval_rounds: z.number().default(0),
        total_customer_responses: z.number().int().default(0),
        by_currency: z
          .array(
            z.object({
              currency: z.string(),
              approved_minor: z.number().int().default(0),
              pipeline_minor: z.number().int().default(0),
            }),
          )
          .default([]),
        by_decision_source: z
          .array(
            z.object({
              source: z.string(),
              count: z.number().int().default(0),
            }),
          )
          .default([]),
      }),
    }),
  getApprovalPolicy: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/quotes/approval-policy`, {
      context,
      signal,
      schema: z.object({
        enabled: z.boolean().default(false),
        threshold_minor: z.number().int().default(0),
        required_role: z.string().default("admin"),
      }),
    }),
  updateApprovalPolicy: (
    api: ApiClient,
    context: RequestContext,
    body: { enabled: boolean; threshold_minor: number; required_role: string },
  ) =>
    api.request(`${orgPath(context)}/quotes/approval-policy`, {
      context,
      method: "PUT",
      body,
      schema: z.object({
        enabled: z.boolean().default(false),
        threshold_minor: z.number().int().default(0),
        required_role: z.string().default("admin"),
      }),
    }),
  internalApprove: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    note?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/internal-approve`, {
      context,
      method: "POST",
      body: { note },
      schema: anyDocumentRowSchema,
    }),
  internalReject: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    note?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/internal-reject`, {
      context,
      method: "POST",
      body: { note },
      schema: anyDocumentRowSchema,
    }),
  withdrawQuote: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    reason?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/withdraw`, {
      context,
      method: "POST",
      body: { reason },
      schema: anyDocumentRowSchema,
    }),
  recordManualDecision: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    body: {
      decision: "accepted" | "rejected" | "changes_requested";
      decision_source:
        | "whatsapp"
        | "email"
        | "phone"
        | "signed_document"
        | "purchase_order"
        | "in_person";
      responder_name: string;
      responder_email?: string;
      reason?: string;
      evidence_attachment_id?: number;
    },
    idempotencyKey?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/manual-decision`, {
      context,
      method: "POST",
      idempotencyKey,
      body,
      schema: anyDocumentRowSchema,
    }),
  updateCommercial: (
    api: ApiClient,
    context: RequestContext,
    quoteId: number,
    body: {
      commercial_stage?:
        | "new"
        | "under_negotiation"
        | "on_hold"
        | "won"
        | "closed_lost";
      assigned_user_id?: number;
      clear_assigned_user?: boolean;
      next_follow_up_at?: string;
      internal_notes?: string;
      expected?: {
        status?: string;
        commercial_stage: string | null;
        assigned_user_id: number | null;
        next_follow_up_at: string | null;
        follow_up_revision: number;
        internal_notes: string | null;
      };
    },
  ) =>
    api.request(`${orgPath(context)}/quotes/${quoteId}/commercial`, {
      context,
      method: "PATCH",
      body,
      schema: anyDocumentRowSchema,
    }),
};
export const paymentsApi = {
  archived: (api: ApiClient, context: RequestContext) => api.request(`${orgPath(context)}/payment-archives`, { context, schema: z.array(z.object({ id: z.number().int(), invoice_ref: z.string().nullish(), payment_date: z.string(), amount_minor: z.number().int().safe(), currency: z.string(), can_reverse: z.boolean(), reverse_reason: z.string().nullish(), group_size: z.number().int().nonnegative().default(0) })) }),
  reversals: (api: ApiClient, context: RequestContext) => api.request(`${orgPath(context)}/payment-reversals`, { context, schema: z.array(z.object({ id: z.number().int(), invoice_ref: z.string().nullish(), reversed_at: z.string(), amount_minor: z.number().int().safe().nullish(), currency: z.string() })) }),
  archive: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/archive`, { context, method: "POST", response: "void" }),
  restore: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/restore`, { context, method: "POST", response: "void" }),
  reverse: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/reverse`, { context, method: "POST", response: "void" }),
  reverseGroup: (api: ApiClient, context: RequestContext, id: number) => api.request(`${orgPath(context)}/payments/${id}/reverse-group`, { context, method: "POST", response: "void" }),
  list: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
    invoiceId?: number,
    dateRange?: { date_from?: string; date_to?: string },
  ) =>
    api.request(
      `${orgPath(context)}${invoiceId === undefined ? "/payments" : `/invoices/${invoiceId}/payments`}`,
      {
        context,
        signal,
        query:
          invoiceId === undefined && dateRange
            ? {
                date_from: dateRange.date_from || undefined,
                date_to: dateRange.date_to || undefined,
              }
            : undefined,
        schema: z.array(paymentRowSchema),
      },
    ),
  save: (
    api: ApiClient,
    context: RequestContext,
    invoiceId: number,
    body: PaymentPayload,
    idempotencyKey = crypto.randomUUID(),
  ) =>
    api.request(`${orgPath(context)}/invoices/${invoiceId}/payments`, {
      context,
      method: "POST",
      idempotencyKey,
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
    idempotencyKey = crypto.randomUUID(),
  ) =>
    api.request(`${orgPath(context)}/payments/allocate`, {
      context,
      method: "POST",
      idempotencyKey,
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
