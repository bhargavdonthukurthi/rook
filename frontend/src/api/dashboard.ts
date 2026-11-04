import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { documentRowSchema } from "../features/documents/model";
const minor = z.number().int().safe();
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
