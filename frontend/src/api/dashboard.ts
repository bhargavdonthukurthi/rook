import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { idSchema } from "./contracts";
import { minorSchema, rowText } from "./resource-schemas";
import { orgPath } from "./organizations";
import { documentRowSchema } from "../features/documents/model";
const minor = z.number().int().safe();
export const dashboardInvoiceSummarySchema = z.object({
  id: idSchema,
  status: z.string(),
  issue_date: rowText,
  total_minor: minorSchema,
  retention_status: z.string().default("held"),
  retention_amount_minor: minorSchema,
  currency: rowText,
});
export type DashboardInvoiceSummary = z.infer<
  typeof dashboardInvoiceSummarySchema
>;
const currencyAmountSchema = z.object({
  currency: z.string(),
  total_minor: minor,
  count: minor.optional(),
});

const attentionGroupSchema = z.object({
  count: minor.default(0),
  capped: z.boolean().optional(),
  by_currency: z.array(currencyAmountSchema).default([]),
});

export const dashboardUpcomingItemSchema = z.object({
  item_type: z.enum(["invoice_due", "quote_expiring", "milestone_due"]),
  id: idSchema,
  reference: rowText,
  title: rowText,
  due_date: rowText,
  currency: rowText,
  amount_minor: minor.default(0),
  status: rowText,
  milestone_id: idSchema.optional(),
});

export const dashboardActiveProjectSchema = z.object({
  id: idSchema,
  name: z.string(),
  status: z.string(),
  contract_value_minor: minor,
  currency: z.string(),
  end_date: rowText.nullable().optional(),
  next_milestone_title: rowText.nullable().optional(),
  next_milestone_status: rowText.nullable().optional(),
  next_milestone_due: rowText.nullable().optional(),
});

export const dashboardActivityEventSchema = z.object({
  id: idSchema,
  event_type: z.string(),
  entity_type: rowText,
  entity_id: minor.default(0),
  actor_name: rowText,
  created_at: rowText,
  summary: rowText,
  document_kind: z.string().nullable().optional(),
});

export const dashboardSchema = z.object({
  stats: z.object({
    employees: minor,
    quotes: minor,
    invoices: minor,
    clients: minor.optional().default(0),
    projects: minor.optional().default(0),
    payments: minor.optional().default(0),
    timesheets: minor.optional().default(0),
    payroll_runs: minor.optional().default(0),
    milestones: minor.optional().default(0),
    contracts: minor.optional().default(0),
  }),
  total_expenses_minor: minor,
  by_currency: z.array(
    z.object({
      currency: z.string(),
      total_invoiced_minor: minor,
      total_outstanding_minor: minor,
    }),
  ),
  projects_profitability: z.array(
    z.object({
      id: minor,
      name: z.string(),
      status: z.string(),
      currency: z.string(),
      contract_value_minor: minor,
      revenue_minor: minor,
      cost_minor: minor,
      profit_minor: minor,
    }),
  ),
  upcoming_retentions: z.array(documentRowSchema),
  recent_documents: z.array(documentRowSchema),
  invoice_summaries: z.array(dashboardInvoiceSummarySchema).default([]),
  needs_attention: z
    .object({
      overdue_invoices: attentionGroupSchema.default({ count: 0, by_currency: [] }),
      pending_approval_invoices: attentionGroupSchema.default({ count: 0, by_currency: [] }),
      expiring_quotes_7d: attentionGroupSchema.default({ count: 0, by_currency: [] }),
      upcoming_milestones_7d: z
        .object({ count: minor.default(0), capped: z.boolean().optional() })
        .default({ count: 0 }),
      pending_timesheets: z
        .object({ count: minor.default(0), capped: z.boolean().optional() })
        .default({ count: 0 }),
    })
    .optional(),
  upcoming_7d: z.array(dashboardUpcomingItemSchema).default([]),
  cash_summary: z
    .object({
      collected_month_by_currency: z.array(currencyAmountSchema).default([]),
      overdue_by_currency: z.array(currencyAmountSchema).default([]),
      due_soon_7d_by_currency: z.array(currencyAmountSchema).default([]),
      due_soon_count: minor.default(0),
      expected_receipts_by_currency: z.array(currencyAmountSchema).default([]),
    })
    .optional(),
  active_projects_summary: z.array(dashboardActiveProjectSchema).default([]),
  recent_activity_feed: z.array(dashboardActivityEventSchema).default([]),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
export const dashboardOperationalSchema = z.object({
  scope: z.literal("operational"),
  currency: z.string(),
  stats: dashboardSchema.shape.stats,
  upcoming_retentions: z.array(documentRowSchema),
  recent_documents: z.array(documentRowSchema),
  needs_attention: dashboardSchema.shape.needs_attention,
  upcoming_7d: z.array(dashboardUpcomingItemSchema).default([]),
  recent_activity_feed: z.array(dashboardActivityEventSchema).default([]),
});
export type DashboardOperational = z.infer<typeof dashboardOperationalSchema>;

/** Legacy ungrouped major totals deliberately do not enter the presentation contract. */
export const dashboardApi = {
  get: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/dashboard`, {
      context,
      signal,
      query: { scope: "report" },
      schema: dashboardSchema,
    }),
  getOperational: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/dashboard`, {
      context,
      signal,
      query: { scope: "operational" },
      schema: dashboardOperationalSchema,
    }),
  getReport: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/dashboard`, {
      context,
      signal,
      query: { scope: "report" },
      schema: dashboardSchema,
    }),
};
