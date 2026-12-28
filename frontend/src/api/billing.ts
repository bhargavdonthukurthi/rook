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
  tradeRateSchema,
} from "../features/billing/model";
export type ContractSaveInput = Omit<ContractPayload, "billing_model" | "status"> & {
  billing_model: string;
  status: string;
  lump_sum_billing_source?: string;
  tax_percent?: number;
  estimated_value_minor?: number | null;
  lpo_cap_minor?: number | null;
  bill_unworked_public_holidays?: boolean;
  bill_worked_holiday_premium?: boolean;
};
export type TradeRateInput = {
  trade: string;
  billing_unit: "HOURLY" | "DAILY" | "MONTHLY";
  normal_rate_minor: number;
  overtime_rate_minor: number;
  holiday_rate_minor: number;
  holiday_ot_rate_minor?: number;
  extra_day_rate_minor?: number;
  minimum_hours_milli?: number;
  standard_hours_per_day_milli?: number;
  part_day_rule?: "PRO_RATA_HOURS" | "HALF_OR_FULL_DAY" | "FULL_DAY_MINIMUM";
  half_day_threshold_milli?: number;
  currency?: string;
};
export type QuoteToProjectInput = {
  billing_model?: string;
  lump_sum_billing_source?: "MILESTONES" | "SOV";
  estimated_value_minor?: number | null;
  lpo_cap_minor?: number | null;
  trade_rates?: TradeRateInput[];
  contract_title?: string;
  budget_notes?: string;
};
const money = z.number().int().safe();
const optionalMoney = money.nullish();
export const profitabilitySchema = z.object({
  project_id: z.number().int().safe(),
  project_name: z.string().optional(),
  currency: z.string(),
  pricing_mode: z.enum(['RATE_ONLY', 'LUMP_SUM', 'MIXED']).nullish(),
  has_budget: z.boolean().nullish(),
  budget_cost_minor: optionalMoney,
  forecast_available: z.boolean().nullish(),
  forecast_unavailable_reason: z.string().nullish(),
  cost_visible: z.boolean().nullish(),
  revenue_minor: money,
  gross_invoiced_minor: optionalMoney,
  credit_notes_minor: optionalMoney,
  cost_minor: optionalMoney,
  profit_minor: optionalMoney,
  contract_value_minor: optionalMoney,
  revised_contract_value_minor: optionalMoney,
  estimated_value_minor: optionalMoney,
  lpo_cap_minor: optionalMoney,
  cash_collected_minor: optionalMoney,
  outstanding_receivable_minor: optionalMoney,
  unpaid_balance_minor: optionalMoney,
  retention_held_minor: optionalMoney,
  unbilled_work_minor: optionalMoney,
  subcontractor_commitments_minor: optionalMoney,
  forecast_profit_minor: optionalMoney,
  projected_profit_minor: optionalMoney,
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
    .nullish(),
  labor_hours: z.record(z.string(), z.number().finite()).nullish(),
  gross_margin_percent: z.number().finite().nullish(),
  forecast_margin_percent: z.number().finite().nullish(),
  projected_margin_percent: z.number().finite().nullish(),
  cost_burn_rate_percent: z.number().finite().nullish(),
  invoiced_progress_percent: z.number().finite().nullish(),
  cash_realization_percent: z.number().finite().nullish(),
  is_over_budget: z.boolean().nullish(),
  is_at_risk: z.boolean().nullish(),
  invoices_count: z.number().int().safe().nullish(),
  expenses_count: z.number().int().safe().nullish(),
  linked_expenses_count: z.number().int().safe().nullish(),
  timesheets_count: z.number().int().safe().nullish(),
  reimbursements_count: z.number().int().safe().nullish(),
});
export const portfolioSchema = z.object({
  currency: z.string(),
  cost_visible: z.boolean().nullish(),
  total_projects: money,
  active_projects: money,
  at_risk_projects_count: money,
  over_budget_projects_count: money,
  portfolio_contract_value_minor: money,
  portfolio_revised_contract_value_minor: money,
  portfolio_revenue_minor: money,
  portfolio_cost_minor: optionalMoney,
  portfolio_profit_minor: optionalMoney,
  portfolio_cash_collected_minor: money,
  portfolio_margin_percent: z.number().finite().nullish(),
  portfolio_burn_rate_percent: z.number().finite().nullish(),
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
    body: ContractSaveInput,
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
    body: ChangeOrderPayload & { budget_delta_minor?: number },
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
    body: GenerateContractInvoicePayload & { tax_percent?: number },
  ) =>
    api.request(`${contractPath(context, id)}/generate-invoice`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: documentRowSchema.extend({
        cap_warning: z
          .object({
            lpo_cap_minor: money,
            billed_to_date_minor: money,
            exceeded: z.boolean(),
            message: z.string(),
          })
          .nullish(),
      }),
      refresh: false,
    }),
  tradeRates: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${contractPath(context, contractId)}/trade-rates`, {
      context,
      signal,
      schema: z.array(tradeRateSchema),
    }),
  saveTradeRate: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    body: TradeRateInput,
    rateId?: number,
  ) =>
    api.request(
      `${contractPath(context, contractId)}/trade-rates${rateId === undefined ? "" : `/${rateId}`}`,
      {
        context,
        method: rateId === undefined ? "POST" : "PUT",
        idempotencyKey: rateId === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: tradeRateSchema,
        refresh: false,
      },
    ),
  deleteTradeRate: (
    api: ApiClient,
    context: RequestContext,
    contractId: number,
    rateId: number,
  ) =>
    api.request(`${contractPath(context, contractId)}/trade-rates/${rateId}`, {
      context,
      method: "DELETE",
      response: "void",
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
    idempotencyKey?: string,
  ) =>
    api.request(`${orgPath(context)}/quotes/${id}/convert-to-invoice`, {
      context,
      method: "POST",
      idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      body,
      schema: z.object({
        invoice: documentRowSchema,
        quote: documentRowSchema,
      }),
      refresh: false,
    }),
  quoteProject: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body?: QuoteToProjectInput,
  ) =>
    api.request(`${orgPath(context)}/quotes/${id}/create-project`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: body ?? {},
      schema: z
        .object({
          already_converted: z.boolean().optional(),
          project: projectSchema,
          contract: contractSchema.nullish(),
          budget: z.record(z.string(), z.unknown()).nullish(),
          trade_rates: z.array(tradeRateSchema).optional(),
          quote: documentRowSchema,
        })
        .passthrough(),
      refresh: false,
    }),
};
