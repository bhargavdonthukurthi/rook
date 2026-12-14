import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { metadataSchema } from "./resource-schemas";

const text = z
  .string()
  .nullish()
  .transform((v) => v ?? "");

export const operatingExpenseSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  source: z.enum(["day_close", "project", "general"]).default("day_close"),
  category: text,
  amount_minor: z.number().int(),
  currency: text,
  expense_date: text,
  payment_method: text,
  project_id: z.number().int().nullish(),
  supplier_id: z.number().int().nullish(),
  tax_minor: z.number().int().default(0),
  vehicle: text,
  staff: text,
  note: text,
  status: z.string().default("POSTED"),
  meta_json: metadataSchema.optional(),
  created_at: text,
});

export type OperatingExpense = z.infer<typeof operatingExpenseSchema>;

export type CreateOperatingExpensePayload = {
  source?: "day_close" | "project" | "general";
  category: string;
  amount_minor: number;
  expense_date: string;
  payment_method?: string;
  project_id?: number;
  supplier_id?: number;
  tax_minor?: number;
  vehicle?: string;
  staff?: string;
  note: string;
};

export const operatingExpensesApi = {
  list(
    api: ApiClient,
    context: RequestContext,
    filters?: { source?: string; date?: string; dateFrom?: string; dateTo?: string },
  ) {
    return api.request(`${orgPath(context)}/operating-expenses`, {
      context,
      query: filters
        ? {
            source: filters.source,
            date: filters.date,
            date_from: filters.dateFrom,
            date_to: filters.dateTo,
          }
        : undefined,
      schema: z.array(operatingExpenseSchema),
    });
  },
  create(
    api: ApiClient,
    context: RequestContext,
    body: CreateOperatingExpensePayload,
  ) {
    return api.request(`${orgPath(context)}/operating-expenses`, {
      method: "POST",
      body,
      context,
      schema: operatingExpenseSchema,
    });
  },
  remove(api: ApiClient, context: RequestContext, expenseId: number) {
    return api.request(`${orgPath(context)}/operating-expenses/${expenseId}`, {
      method: "DELETE",
      context,
      response: "void",
    });
  },
};

export function useOperatingExpenses(
  filters?: { source?: string; date?: string; dateFrom?: string; dateTo?: string },
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      "operating-expenses",
      filters?.source ?? "all",
      filters?.date ?? "",
      filters?.dateFrom ?? "",
      filters?.dateTo ?? "",
    ),
    queryFn: () => operatingExpensesApi.list(store.api, context, filters),
    enabled,
    retry: false,
  });
}
