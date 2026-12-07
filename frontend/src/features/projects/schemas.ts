import { z } from "zod";
import type {
  ProjectPayload,
  MilestonePayload,
  ExpensePayload,
} from "../../api/generated";
import { requiredText, decimal, integer } from "../settings/schemas";
import { dateOnlySchema } from "../../domain/dates";
export const projectFormSchema = z.object({
  name: requiredText,
  tagline: requiredText,
  client_id: integer(1),
  contract_value: decimal,
  status: z.string(),
  priority: z.string(),
  po_number: z.string(),
  site_address: z.string().default(""),
  start_date: dateOnlySchema,
  end_date: z.union([z.literal(""), dateOnlySchema]),
});
export const milestoneFormSchema = z.object({
  title: requiredText,
  billing_percentage: decimal.refine(
    (v) => Number(v) > 0 && Number(v) <= 100,
    "Must be greater than 0 and at most 100",
  ),
  status: z.string(),
  owner_name: z.string().default(""),
  due_date: z.union([z.literal(""), dateOnlySchema]).default(""),
});
export const expenseFormSchema = z.object({
  type: z.string(),
  description: requiredText,
  amount: decimal,
  date_logged: dateOnlySchema,
});
export type ProjectForm = z.input<typeof projectFormSchema>;
export type MilestoneForm = z.input<typeof milestoneFormSchema>;
export type ExpenseForm = z.input<typeof expenseFormSchema>;
export function projectPayload(
  v: ProjectForm,
  current?: { meta_json: Record<string, unknown> },
): ProjectPayload {
  return {
    name: v.name.trim(),
    tagline: v.tagline.trim(),
    client_id: Number(v.client_id),
    contract_value: Number(v.contract_value),
    status: v.status,
    start_date: v.start_date,
    end_date: v.end_date || null,
    meta_json: {
      ...current?.meta_json,
      priority: v.priority,
      po_number: v.po_number.trim(),
      site_address: (v.site_address ?? "").trim(),
    },
  };
}
/** Preserve stored amount for status-only edits; creation/percentage edits mirror Flutter's contract*percent/100 formula. */
export function milestonePayload(
  v: MilestoneForm,
  contractValue: number,
  current?: {
    amount: number;
    invoice_id?: number | null;
    billing_percentage?: number;
    meta_json: Record<string, unknown>;
  },
): MilestonePayload {
  const percentage = Number(v.billing_percentage);
  return {
    title: v.title.trim(),
    billing_percentage: percentage,
    amount:
      current &&
      (current.billing_percentage === undefined ||
        current.billing_percentage === percentage)
        ? current.amount
        : Math.round(contractValue * (percentage / 100) * 100) / 100,
    status: v.status,
    invoice_id: current?.invoice_id ?? null,
    meta_json: {
      ...current?.meta_json,
      owner_name: (v.owner_name ?? "").trim(),
      due_date: (v.due_date ?? "").trim(),
    },
  };
}
export function formatProjectScope(tagline?: string | null): string {
  const trimmed = (tagline ?? "").trim();
  if (!trimmed || /^\d+(?:\.\d+)?$/.test(trimmed)) {
    return "Scope not specified";
  }
  return trimmed;
}

export function expensePayload(
  v: ExpenseForm,
  current?: { meta_json: Record<string, unknown> },
): ExpensePayload {
  return {
    ...v,
    amount: Number(v.amount),
    meta_json: { ...current?.meta_json },
  };
}
