import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type {
  PaymentApplicationRecord,
  PaymentApplicationBaseline,
  PaymentApplicationLine,
} from "../domain/payment-application";

export const paymentApplicationLineSchema = z.object({
  contract_item_id: z.number().nullable().optional(),
  item_number: z.string(),
  description: z.string(),
  quantity: z.union([z.number(), z.string()]),
  unit_of_measure: z.string(),
  unit_price_minor: z.number(),
  total_amount_minor: z.number(),
  previous_progress_percent: z.number(),
  current_progress_percent: z.number(),
  overall_progress_percent: z.number(),
  previous_amount_minor: z.number(),
  current_amount_minor: z.number(),
  cumulative_amount_minor: z.number(),
});

export const paymentApplicationSchema = z.object({
  id: z.number(),
  org_id: z.number(),
  project_id: z.number(),
  contract_id: z.number().nullable().optional(),
  application_number: z.number(),
  reference: z.string(),
  issue_date: z.string(),
  subject: z.string(),
  attention: z.string().optional(),
  client_name: z.string(),
  client_address: z.string().optional(),
  project_name: z.string(),
  retention_percent: z.number(),
  tax_percent: z.number(),
  contract_total_minor: z.number(),
  contract_total: z.number(),
  previous_work_minor: z.number(),
  previous_work: z.number(),
  current_work_minor: z.number(),
  current_work: z.number(),
  cumulative_work_minor: z.number(),
  cumulative_work: z.number(),
  retention_amount_minor: z.number(),
  retention_amount: z.number(),
  overall_current_minor: z.number(),
  overall_current: z.number(),
  tax_amount_minor: z.number(),
  tax_amount: z.number(),
  total_amount_minor: z.number(),
  total_amount: z.number(),
  currency: z.string(),
  status: z.enum(["draft", "submitted", "certified", "invoiced", "void"]),
  storage_key: z.string().nullable().optional(),
  invoice_id: z.number().nullable().optional(),
  invoice_reference: z.string().nullable().optional(),
  lines: z.array(paymentApplicationLineSchema),
  payment_terms: z.string().optional(),
  bank_details: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const paymentApplicationBaselineSchema = z.object({
  contract_id: z.number(),
  project_id: z.number(),
  project_name: z.string(),
  client_name: z.string(),
  client_address: z.string().optional(),
  application_number: z.number(),
  reference: z.string(),
  subject: z.string(),
  attention: z.string().optional(),
  retention_percent: z.number(),
  tax_percent: z.number(),
  currency: z.string(),
  lines: z.array(paymentApplicationLineSchema),
  payment_terms: z.string(),
  bank_details: z.string(),
});

export type CreatePaymentApplicationPayload = {
  project_id: number;
  contract_id?: number | null;
  application_number: number;
  reference: string;
  issue_date: string;
  subject: string;
  attention?: string;
  client_name: string;
  client_address?: string;
  project_name: string;
  retention_percent: number;
  tax_percent: number;
  currency: string;
  status?: "draft" | "submitted" | "certified" | "invoiced" | "void";
  lines: PaymentApplicationLine[];
  payment_terms?: string;
  bank_details?: string;
};

const basePath = (c: RequestContext) => `${orgPath(c)}/payment-applications`;

export const paymentApplicationsApi = {
  list: (
    a: ApiClient,
    c: RequestContext,
    params?: { project_id?: number; contract_id?: number },
    signal?: AbortSignal,
  ): Promise<PaymentApplicationRecord[]> => {
    const q = new URLSearchParams();
    if (params?.project_id) q.set("project_id", String(params.project_id));
    if (params?.contract_id) q.set("contract_id", String(params.contract_id));
    const qs = q.toString() ? `?${q.toString()}` : "";
    return a.request(`${basePath(c)}${qs}`, {
      context: c,
      signal,
      schema: z.array(paymentApplicationSchema),
    });
  },

  get: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ): Promise<PaymentApplicationRecord> =>
    a.request(`${basePath(c)}/${id}`, {
      context: c,
      signal,
      schema: paymentApplicationSchema,
    }),

  nextBaseline: (
    a: ApiClient,
    c: RequestContext,
    contractId: number,
    signal?: AbortSignal,
  ): Promise<PaymentApplicationBaseline> =>
    a.request(
      `${orgPath(c)}/contracts/${contractId}/payment-applications/next-baseline`,
      {
        context: c,
        signal,
        schema: paymentApplicationBaselineSchema,
      },
    ),

  create: (
    a: ApiClient,
    c: RequestContext,
    payload: CreatePaymentApplicationPayload,
  ): Promise<PaymentApplicationRecord> =>
    a.request(basePath(c), {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: payload,
      schema: paymentApplicationSchema,
      refresh: false,
    }),

  update: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    payload: CreatePaymentApplicationPayload,
  ): Promise<PaymentApplicationRecord> =>
    a.request(`${basePath(c)}/${id}`, {
      context: c,
      method: "PUT",
      idempotencyKey: crypto.randomUUID(),
      body: payload,
      schema: paymentApplicationSchema,
      refresh: false,
    }),

  convertToInvoice: (
    api: ApiClient,
    c: RequestContext,
    appId: number,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ invoice: Record<string, unknown>; payment_application: PaymentApplicationRecord }> =>
    api.request(`${basePath(c)}/${appId}/convert-to-invoice`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: payload,
      signal,
    }) as Promise<{ invoice: Record<string, unknown>; payment_application: PaymentApplicationRecord }>,

  convert: (
    api: ApiClient,
    c: RequestContext,
    appId: number,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ invoice: Record<string, unknown>; payment_application: PaymentApplicationRecord }> =>
    paymentApplicationsApi.convertToInvoice(api, c, appId, payload, signal),

  updateStatus: (
    api: ApiClient,
    c: RequestContext,
    appId: number,
    status: string,
    signal?: AbortSignal,
  ): Promise<PaymentApplicationRecord> =>
    api.request(`${basePath(c)}/${appId}/status`, {
      context: c,
      method: "POST",
      body: { status },
      signal,
    }) as Promise<PaymentApplicationRecord>,
};
