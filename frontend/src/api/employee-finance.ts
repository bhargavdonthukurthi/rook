import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type {
  AdvancePayload,
  LoanPayload,
  ReimbursementPayload,
  AdvanceDisbursePayload,
  AdvanceRepayPayload,
  LoanDisbursePayload,
  LoanRepayPayload,
  ReimbursementPayPayload,
  ReimbursementRejectPayload,
} from "./generated";
import {
  advanceSchema,
  loanSchema,
  reimbursementSchema,
  ledgerSchema,
  financeSummarySchema,
  type FinanceKind,
  type FinanceRecord,
} from "../features/employee-finance/model";
const schemas: Record<FinanceKind, z.ZodType<FinanceRecord>> = {
  advances: advanceSchema,
  loans: loanSchema,
  reimbursements: reimbursementSchema,
};
const path = (c: RequestContext, kind: FinanceKind, id?: number) =>
  `${orgPath(c)}/${kind}${id === undefined ? "" : `/${id}`}`;
export type FinanceActionBody =
  | AdvanceDisbursePayload
  | AdvanceRepayPayload
  | LoanDisbursePayload
  | LoanRepayPayload
  | ReimbursementPayPayload
  | ReimbursementRejectPayload;
export const financeApi = {
  archived: (a: ApiClient, c: RequestContext, kind: FinanceKind, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/employee-financial-archives/${kind}`, { context: c, signal, schema: z.array(z.object({ id: z.number().int(), reference: z.string(), employee_name: z.string(), status: z.string() })) }),
  archive: (a: ApiClient, c: RequestContext, kind: FinanceKind, id: number) =>
    a.request(`${orgPath(c)}/employee-financial-archives/${kind}/${id}/archive`, { context: c, method: "POST", schema: schemas[kind], refresh: false }),
  restore: (a: ApiClient, c: RequestContext, kind: FinanceKind, id: number) =>
    a.request(`${orgPath(c)}/employee-financial-archives/${kind}/${id}/restore`, { context: c, method: "POST", schema: schemas[kind], refresh: false }),
  list: (
    a: ApiClient,
    c: RequestContext,
    kind: FinanceKind,
    employeeId: number | undefined,
    signal?: AbortSignal,
  ) =>
    a.request(path(c, kind), {
      context: c,
      query: { employee_id: employeeId },
      signal,
      schema: z.array(schemas[kind]),
    }),
  get: (
    a: ApiClient,
    c: RequestContext,
    kind: FinanceKind,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(path(c, kind, id), { context: c, signal, schema: schemas[kind] }),
  save: (
    a: ApiClient,
    c: RequestContext,
    kind: FinanceKind,
    employeeId: number,
    body: AdvancePayload | LoanPayload | ReimbursementPayload,
    id?: number,
  ) =>
    a.request(
      id === undefined
        ? `${orgPath(c)}/employees/${employeeId}/${kind}`
        : path(c, kind, id),
      {
        context: c,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: schemas[kind],
        refresh: false,
      },
    ),
  action: (
    a: ApiClient,
    c: RequestContext,
    kind: FinanceKind,
    id: number,
    action: "disburse" | "repay" | "submit" | "approve" | "reject" | "pay",
    body: FinanceActionBody = {},
  ) =>
    a.request(`${path(c, kind, id)}/${action}`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: schemas[kind],
      refresh: false,
    }),
  remove: (a: ApiClient, c: RequestContext, kind: FinanceKind, id: number) =>
    a.request(path(c, kind, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  ledger: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/employees/${id}/ledger`, {
      context: c,
      signal,
      schema: z.array(ledgerSchema),
    }),
  summary: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/employees/${id}/financial-summary`, {
      context: c,
      signal,
      schema: financeSummarySchema,
    }),
};
