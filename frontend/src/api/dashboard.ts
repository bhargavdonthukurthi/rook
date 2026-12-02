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
export const dashboardSchema = z.object({
  stats: z.object({ employees: minor, quotes: minor, invoices: minor }),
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
});
export type Dashboard = z.infer<typeof dashboardSchema>;
/** Legacy ungrouped major totals deliberately do not enter the presentation contract. */
export const dashboardApi = {
  get: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/dashboard`, {
      context,
      signal,
      schema: dashboardSchema,
    }),
};
