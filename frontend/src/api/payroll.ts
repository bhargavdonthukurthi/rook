import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import type {
  PayrollRunPayload,
  PayrollRunCalculatePayload,
  PayrollPayPayload,
  PayslipUpdatePayload,
} from "./generated";
import { payrollRunSchema, payslipSchema } from "../features/payroll/model";

const text = z
  .string()
  .nullish()
  .transform((v) => v ?? "");

export const payRateRuleSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  rule_type: text,
  employee_id: z.number().int().nullish(),
  project_id: z.number().int().nullish(),
  location: text,
  role: text,
  rate_minor: z.number().int().default(0),
  overtime_rate_minor: z.number().int().default(0),
  currency: text,
  effective_from: text,
  effective_to: z.string().nullish(),
  notes: text,
  rate_scope: z
    .enum(["COST", "PAY", "BOTH"])
    .nullish()
    .transform((v) => v ?? "BOTH"),
  is_active: z
    .union([z.boolean(), z.number()])
    .optional()
    .transform((v) => v === undefined || v === true || v === 1),
});
export type PayRateRule = z.infer<typeof payRateRuleSchema>;

export type SavePayRateRulePayload = {
  rule_type: string;
  rate_scope?: "COST" | "PAY" | "BOTH";
  employee_id?: number | null;
  project_id?: number | null;
  location?: string;
  role?: string;
  rate_minor: number;
  overtime_rate_minor?: number;
  currency?: string;
  effective_from?: string;
  effective_to?: string | null;
  notes?: string;
};
export type PayrollRunSaveExtendedPayload = PayrollRunPayload & {
  pay_group_id?: number | null;
  expected_updated_at?: string;
  run_type?: "REGULAR" | "ADJUSTMENT";
  parent_run_id?: number;
  adjustment_reason?: string;
  meta_json?: Record<string, unknown>;
};
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/payroll-runs${id === undefined ? "" : `/${id}`}`;
export const payrollCapabilitiesSchema = z.object({
  employee_scope: z.literal(true),
});
export const payrollSummarySchema = z.object({
  year: z.number().int(),
  default_year_basis: z.enum(["explicit", "org_local"]),
  all_time: z.object({
    total_runs: z.number().int(),
    archived_runs: z.number().int(),
    in_review_count: z.number().int(),
    ready_to_pay_count: z.number().int(),
    paid_runs_count: z.number().int(),
  }),
  data_quality: z.object({
    invalid_date_paid_runs_all_time: z.number().int(),
  }),
  year_totals: z.object({
    completeness: z.enum(["empty", "complete", "partial", "unavailable"]),
    paid_run_count: z.number().int(),
    usable_run_count: z.number().int(),
    archived_paid_count: z.number().int(),
    fallback_date_count: z.number().int(),
    invalid_currency_count: z.number().int(),
    by_currency: z.array(
      z.object({
        currency: z.string(),
        net_minor: z.number().int().safe().nullable(),
        overflow: z.boolean(),
        count: z.number().int(),
        archived_count: z.number().int(),
      }),
    ),
    statutory_by_currency: z
      .array(
        z.object({
          currency: z.string(),
          employee_statutory_minor: z.number().int(),
          employer_contribution_minor: z.number().int(),
          gratuity_provision_minor: z.number().int(),
        }),
      )
      .optional()
      .default([]),
  }),
});
export type PayrollSummaryData = z.infer<typeof payrollSummarySchema>;
export const payrollApi = {
  capabilities: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${path(c)}/capabilities`, {
      context: c,
      signal,
      schema: payrollCapabilitiesSchema,
    }),
  summary: (
    a: ApiClient,
    c: RequestContext,
    year?: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c)}/summary`, {
      context: c,
      signal,
      query: year !== undefined ? { year } : undefined,
      schema: payrollSummarySchema,
    }),
  list: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(path(c), {
      context: c,
      signal,
      schema: z.array(payrollRunSchema),
    }),
  get: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(path(c, id), { context: c, signal, schema: payrollRunSchema }),
  save: (
    a: ApiClient,
    c: RequestContext,
    body: PayrollRunSaveExtendedPayload,
    id?: number,
  ) =>
    a.request(path(c, id), {
      context: c,
      method: id === undefined ? "POST" : "PUT",
      idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
      body,
      schema: payrollRunSchema,
      refresh: false,
    }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(path(c, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  calculate: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: PayrollRunCalculatePayload = {},
  ) =>
    a.request(`${path(c, id)}/calculate`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: payrollRunSchema,
      refresh: false,
    }),
  readiness: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(`${path(c, id)}/readiness`, {
      context: c,
      signal,
      schema: z.object({
        run_id: z.number(),
        eligible_workers_count: z.number(),
        missing_agreements: z
          .array(z.object({ employee_id: z.number(), employee_name: z.string() }))
          .default([]),
        conflicting_agreements: z
          .array(z.object({ employee_id: z.number(), employee_name: z.string() }))
          .default([]),
        unsupported_pay_types: z
          .array(
            z.object({
              employee_id: z.number(),
              employee_name: z.string(),
              pay_type: z.string(),
              reason: z.string(),
            }),
          )
          .default([]),
        unapproved_timesheets_count: z.number().default(0),
        blockers: z.array(z.string()).default([]),
        warnings: z.array(z.string()).default([]),
        ready: z.boolean(),
      }),
    }),
  approve: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/approve`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      schema: payrollRunSchema,
      refresh: false,
    }),
  pay: (a: ApiClient, c: RequestContext, id: number, body: PayrollPayPayload) =>
    a.request(`${path(c, id)}/pay`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: payrollRunSchema,
      refresh: false,
    }),
  reversePayment: (a: ApiClient, c: RequestContext, id: number, reason: string) =>
    a.request(`${path(c, id)}/reverse-payment`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: { no_payment_sent: true, reason },
      schema: payrollRunSchema,
      refresh: false,
    }),
  archive: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/archive`, { context: c, method: "POST", schema: payrollRunSchema, refresh: false }),
  restore: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/restore`, { context: c, method: "POST", schema: payrollRunSchema, refresh: false }),
  cancel: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/cancel`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      schema: payrollRunSchema,
      refresh: false,
    }),
  slips: (
    a: ApiClient,
    c: RequestContext,
    filters: { run_id?: number; employee_id?: number } = {},
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/payslips`, {
      context: c,
      query: filters,
      signal,
      schema: z.array(payslipSchema),
    }),
  slip: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/payslips/${id}`, {
      context: c,
      signal,
      schema: payslipSchema,
    }),
  notes: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: PayslipUpdatePayload,
  ) =>
    a.request(`${orgPath(c)}/payslips/${id}`, {
      context: c,
      method: "PUT",
      body,
      schema: payslipSchema,
      refresh: false,
    }),
  listPayRateRules: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/pay-rate-rules`, {
      context: c,
      signal,
      schema: z.array(payRateRuleSchema),
    }),
  savePayRateRule: (
    a: ApiClient,
    c: RequestContext,
    body: SavePayRateRulePayload,
  ) =>
    a.request(`${orgPath(c)}/pay-rate-rules`, {
      context: c,
      method: "POST",
      body,
      schema: payRateRuleSchema,
    }),
  deletePayRateRule: (a: ApiClient, c: RequestContext, ruleId: number) =>
    a.request(`${orgPath(c)}/pay-rate-rules/${ruleId}`, {
      context: c,
      method: "DELETE",
      response: "void",
    }),
};

export function usePayRateRules(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "pay-rate-rules"),
    queryFn: ({ signal }) =>
      payrollApi.listPayRateRules(store.api, context, signal),
    enabled,
  });
}
