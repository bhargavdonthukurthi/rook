import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";

const text = z
  .string()
  .nullish()
  .transform((v) => v ?? "");

export const recurringLineSchema = z.object({
  description: z.string(),
  quantity: z.number(),
  unit_price_minor: z.number().int(),
});

export const recurringScheduleSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  client_id: z.number().int(),
  client_name: text,
  project_id: z.number().int().nullish(),
  title: text,
  currency: text,
  frequency: z.enum(["weekly", "monthly", "quarterly"]),
  next_run_date: text,
  revision: z.number().int().positive().safe().default(1),
  // Keep damaged legacy values visible to owners for repair; do not invent
  // payment terms or a zero tax rate when the saved value is unreadable.
  due_days: z.unknown().transform((value): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) ? value : null),
  tax_rate: z.unknown().transform((value): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null),
  lines_json: z.array(recurringLineSchema).default([]),
  note: text,
  active: z
    .union([z.boolean(), z.number()])
    .transform((v) => v === true || v === 1),
  last_run_at: z.string().nullish(),
  last_invoice_id: z.number().int().positive().nullish(),
  last_invoice_reference: text,
  archived_at: z.string().nullish(),
});
export type RecurringSchedule = z.infer<typeof recurringScheduleSchema>;

export const recurringListSchema = z.object({
  data: z.array(recurringScheduleSchema),
});

export const generatedInvoiceSchema = z.object({
  document_id: z.number().int(),
  reference_no: z.string(),
});

export type CreateRecurringPayload = {
  client_id: number;
  project_id?: number;
  title: string;
  frequency: "weekly" | "monthly" | "quarterly";
  next_run_date: string;
  expected_run_date?: string;
  expected_revision?: number;
  due_days?: number;
  tax_rate?: number;
  lines: { description: string; quantity: number; unit_price_minor: number }[];
  note?: string;
};

export const recurringApi = {
  list(api: ApiClient, context: RequestContext) {
    return api.request(`${orgPath(context)}/recurring-invoices`, {
      context,
      schema: recurringListSchema,
    });
  },
  create(
    api: ApiClient,
    context: RequestContext,
    body: CreateRecurringPayload,
    idempotencyKey?: string,
  ) {
    return api.request(`${orgPath(context)}/recurring-invoices`, {
      method: "POST",
      idempotencyKey,
      body,
      context,
      schema: recurringListSchema,
    });
  },
  archive(api: ApiClient, context: RequestContext, id: number) {
    return api.request(`${orgPath(context)}/recurring-invoices/${id}/archive`, {
      method: "POST",
      context,
      response: "void",
    });
  },
  restore(api: ApiClient, context: RequestContext, id: number) {
    return api.request(`${orgPath(context)}/recurring-invoices/${id}/restore`, {
      method: "POST",
      context,
      response: "void",
    });
  },
  update(
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: CreateRecurringPayload,
  ) {
    return api.request(`${orgPath(context)}/recurring-invoices/${id}`, {
      method: "PUT",
      body,
      context,
      schema: recurringListSchema,
    });
  },
  toggle(
    api: ApiClient,
    context: RequestContext,
    id: number,
    active: boolean,
    expectedRevision: number,
  ) {
    return api.request(`${orgPath(context)}/recurring-invoices/${id}`, {
      method: "PATCH",
      body: { active, expected_revision: expectedRevision },
      context,
      schema: recurringListSchema,
    });
  },
  remove(api: ApiClient, context: RequestContext, id: number) {
    return api.request(`${orgPath(context)}/recurring-invoices/${id}`, {
      method: "DELETE",
      context,
      response: "void",
    });
  },
  generateNow(api: ApiClient, context: RequestContext, id: number, expectedRunDate: string, expectedRevision: number) {
    return api.request(
      `${orgPath(context)}/recurring-invoices/${id}/generate`,
      {
        method: "POST",
        body: { expected_run_date: expectedRunDate, expected_revision: expectedRevision },
        context,
        schema: generatedInvoiceSchema,
      },
    );
  },
};

export function useRecurringSchedules() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "recurring-invoices"),
    queryFn: () => recurringApi.list(store.api, context),
  });
}
