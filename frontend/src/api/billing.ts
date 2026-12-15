import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type {
  ContractPayload,
  ContractItemPayload,
  ChangeOrderPayload,
  ChangeOrderStatusPayload,
  GenerateContractInvoicePayload,
  DocumentPayload,
} from "./generated";
import { projectSchema } from "./resource-schemas";
import { documentRowSchema } from "../features/documents/model";
import {
  contractSchema,
  itemSchema,
  changeOrderSchema,
  unbilledSchema,
} from "../features/billing/model";
const money = z.number().int().safe();
export const profitabilitySchema = z.object({
  project_id: z.number().int().safe(),
  currency: z.string(),
  revenue_minor: money,
  cost_minor: money,
  profit_minor: money,
  contract_value_minor: money.optional(),
  revised_contract_value_minor: money.optional(),
  cash_collected_minor: money.optional(),
  outstanding_receivable_minor: money.optional(),
  retention_held_minor: money.optional(),
  unbilled_work_minor: money.optional(),
  subcontractor_commitments_minor: money.optional(),
  projected_profit_minor: money.optional(),
  cost_breakdown: z
    .record(z.string(), z.number().finite())
    .refine(
      (values) =>
        Object.entries(values).every(
          ([key, value]) =>
            !key.endsWith("_minor") || Number.isSafeInteger(value),
        ),
      "Cost minor amounts must be safe integers",
    )
    .optional(),
  labor_hours: z.record(z.string(), z.number().finite()).optional(),
  gross_margin_percent: z.number().finite().optional(),
  projected_margin_percent: z.number().finite().optional(),
  cost_burn_rate_percent: z.number().finite().optional(),
  invoiced_progress_percent: z.number().finite().optional(),
  cash_realization_percent: z.number().finite().optional(),
  is_over_budget: z.boolean().optional(),
  is_at_risk: z.boolean().optional(),
  invoices_count: z.number().int().safe().optional(),
  expenses_count: z.number().int().safe().optional(),
  timesheets_count: z.number().int().safe().optional(),
  reimbursements_count: z.number().int().safe().optional(),
});
export const portfolioSchema = z.object({
  currency: z.string(),
  total_projects: money,
  active_projects: money,
  at_risk_projects_count: money,
  over_budget_projects_count: money,
  portfolio_contract_value_minor: money,
  portfolio_revised_contract_value_minor: money,
  portfolio_revenue_minor: money,
  portfolio_cost_minor: money,
  portfolio_profit_minor: money,
  portfolio_cash_collected_minor: money,
  portfolio_margin_percent: z.number().finite(),
  portfolio_burn_rate_percent: z.number().finite(),
  projects: z.array(
    profitabilitySchema
      .omit({ project_id: true })
      .extend({ id: money, name: z.string(), status: z.string() }),
  ),
});
const contractPath = (c: RequestContext, id: number) =>
  `${orgPath(c)}/contracts/${id}`;
export const billingApi = {
  archivedRecords: (api: ApiClient, context: RequestContext, kind: "contracts" | "items" | "changes", query?: { q?: string; limit?: number; offset?: number }) => api.request(`${orgPath(context)}/contract-record-archives/${kind}`, { context, query, schema: z.array(z.object({ id: z.number().int(), name: z.string(), can_delete: z.boolean() })) }),
  archiveRecord: (api: ApiClient, context: RequestContext, kind: "contracts" | "items" | "changes", id: number) => api.request(`${orgPath(context)}/contract-record-archives/${kind}/${id}/archive`, { context, method: "POST", response: "void" }),
  restoreRecord: (api: ApiClient, context: RequestContext, kind: "contracts" | "items" | "changes", id: number) => api.request(`${orgPath(context)}/contract-record-archives/${kind}/${id}/restore`, { context, method: "POST", response: "void" }),
  removeArchivedRecord: (api: ApiClient, context: RequestContext, kind: "contracts" | "items" | "changes", id: number) => api.request(`${orgPath(context)}/contract-record-archives/${kind}/${id}`, { context, method: "DELETE", response: "void" }),
  contracts: (
    api: ApiClient,
    context: RequestContext,
    projectId?: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/contracts`, {
      context,
      signal,
      query: { project_id: projectId },
      schema: z.array(contractSchema),
    }),
  saveContract: (
    api: ApiClient,
    context: RequestContext,
    body: ContractPayload,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/contracts${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: contractSchema,
        refresh: false,
      },
    ),
  deleteContract: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(contractPath(context, id), {
      context,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  items: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${contractPath(context, id)}/items`, {
      context,
      signal,
      schema: z.array(itemSchema),
    }),
  saveItem: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    body: ContractItemPayload,
    id?: number,
  ) =>
    api.request(
      `${contractPath(context, contractId)}/items${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: itemSchema,
        refresh: false,
      },
    ),
  deleteItem: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    id: number,
  ) =>
    api.request(`${contractPath(context, contractId)}/items/${id}`, {
      context,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  changes: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${contractPath(context, id)}/change-orders`, {
      context,
      signal,
      schema: z.array(changeOrderSchema),
    }),
  saveChange: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    body: ChangeOrderPayload,
    id?: number,
  ) =>
    api.request(
      `${contractPath(context, contractId)}/change-orders${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: changeOrderSchema,
        refresh: false,
      },
    ),
  changeStatus: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    id: number,
    status: ChangeOrderStatusPayload["status"],
  ) =>
    api.request(
      `${contractPath(context, contractId)}/change-orders/${id}/status`,
      {
        context,
        method: "POST",
        idempotencyKey: crypto.randomUUID(),
        body: { status },
        schema: changeOrderSchema,
        refresh: false,
      },
    ),
  deleteChange: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    id: number,
  ) =>
    api.request(`${contractPath(context, contractId)}/change-orders/${id}`, {
      context,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  unbilled: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${contractPath(context, id)}/unbilled-work`, {
      context,
      signal,
      schema: unbilledSchema,
    }),
  generate: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: GenerateContractInvoicePayload,
  ) =>
    api.request(`${contractPath(context, id)}/generate-invoice`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: documentRowSchema,
      refresh: false,
    }),
  profitability: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${id}/profitability`, {
      context,
      signal,
      schema: profitabilitySchema,
    }),
  portfolio: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/projects/profitability-summary`, {
      context,
      signal,
      schema: portfolioSchema,
    }),
  convertQuote: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: DocumentPayload,
  ) =>
    api.request(`${orgPath(context)}/quotes/${id}/convert-to-invoice`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        invoice: documentRowSchema,
        quote: documentRowSchema,
      }),
      refresh: false,
    }),
  quoteProject: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/quotes/${id}/create-project`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      schema: z.object({ project: projectSchema, quote: documentRowSchema }),
      refresh: false,
    }),
};
