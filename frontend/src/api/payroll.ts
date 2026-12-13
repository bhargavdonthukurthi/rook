import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type {
  PayrollRunPayload,
  PayrollRunCalculatePayload,
  PayrollPayPayload,
  PayslipUpdatePayload,
} from "./generated";
import { payrollRunSchema, payslipSchema } from "../features/payroll/model";
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/payroll-runs${id === undefined ? "" : `/${id}`}`;
export const payrollCapabilitiesSchema = z.object({
  employee_scope: z.literal(true),
});
export const payrollApi = {
  capabilities: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${path(c)}/capabilities`, {
      context: c,
      signal,
      schema: payrollCapabilitiesSchema,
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
    body: PayrollRunPayload,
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
};
