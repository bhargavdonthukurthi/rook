import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import { orgPath } from "./organizations";
import {
  projectSchema,
  milestoneSchema,
  expenseSchema,
} from "./resource-schemas";
import type {
  ProjectPayload,
  MilestonePayload,
  ExpensePayload,
} from "./generated";
export const projectDocumentSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  project_id: z.number().int(),
  contract_id: z.number().int().nullish(),
  doc_type: z.string(),
  title: z.string(),
  reference: z.string().nullish(),
  attachment_id: z.number().int().nullish(),
  attachment_filename: z.string().nullish(),
  attachment_mime_type: z.string().nullish(),
  attachment_size_bytes: z.number().int().nullish(),
  notes: z.string().nullish(),
  created_at: z.string(),
});
export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export const projectBudgetLineSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  budget_id: z.number().int(),
  project_id: z.number().int(),
  line_type: z.enum(["LABOUR", "SITE_COST"]),
  trade: z.string().default(""),
  description: z.string().default(""),
  headcount: z.number().int().default(1),
  planned_hours_milli: z.number().int().default(0),
  total_hours_milli: z.number().int().default(0),
  cost_rate_minor: z.number().int().default(0),
  original_amount_minor: z.number().int().default(0),
  revised_amount_minor: z.number().int().default(0),
  provided_by: z.enum(["OUR_COMPANY", "CLIENT"]).default("OUR_COMPANY"),
  sort_order: z.number().int().default(0),
});
export type ProjectBudgetLine = z.infer<typeof projectBudgetLineSchema>;
export const projectBudgetBundleSchema = z.object({
  budget: z.object({
    id: z.number().int().nullable(),
    org_id: z.number().int(),
    project_id: z.number().int(),
    currency: z.string(),
    original_cost_minor: z.number().int(),
    revised_cost_minor: z.number().int(),
    notes: z.string().default(""),
  }),
  lines: z.array(projectBudgetLineSchema),
  summary: z.object({
    currency: z.string(),
    labour_cost_minor: z.number().int(),
    site_cost_minor: z.number().int(),
    client_supplied_count: z.number().int(),
    approved_variation_delta_minor: z.number().int(),
    original_cost_minor: z.number().int(),
    revised_cost_minor: z.number().int(),
    has_budget: z.boolean(),
  }),
});
export type ProjectBudgetBundle = z.infer<typeof projectBudgetBundleSchema>;
export type ProjectBudgetLineInput = {
  line_type: "LABOUR" | "SITE_COST";
  trade: string;
  description: string;
  headcount: number;
  planned_hours_milli: number;
  cost_rate_minor: number;
  provided_by: "OUR_COMPANY" | "CLIENT";
  sort_order?: number;
};
export const expiryWarningSchema = z.object({
  document_id: z.number().int(),
  document_type: z.string(),
  title: z.string(),
  document_number_masked: z.string().default(""),
  expiry_date: z.string().nullish(),
  temporal_status: z.string(),
  is_expiring_soon: z.boolean(),
  is_expired: z.boolean(),
  days_remaining: z.number().int().nullish(),
});
export type ExpiryWarning = z.infer<typeof expiryWarningSchema>;
export const projectAssignmentSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  project_id: z.number().int(),
  employee_id: z.number().int(),
  employee_name: z.string().default(""),
  employee_code: z.string().default(""),
  employee_role: z.string().default(""),
  employee_status: z.string().default("Active"),
  trade: z.string().default(""),
  start_date: z.string(),
  end_date: z.string().nullish(),
  contract_trade_rate_id: z.number().int().nullish(),
  cost_rate_override_minor: z.number().int().nullish(),
  billing_rate_override_minor: z.number().int().nullish(),
  rate_trade: z.string().default(""),
  rate_billing_unit: z.string().default(""),
  rate_normal_minor: z.number().int().nullish(),
  status: z.string().default("ACTIVE"),
  notes: z.string().default(""),
  expiry_warnings: z.array(expiryWarningSchema).default([]),
  has_expired_docs: z.boolean().default(false),
  has_expiring_docs: z.boolean().default(false),
});
export type ProjectAssignment = z.infer<typeof projectAssignmentSchema>;
export type ProjectAssignmentInput = {
  employee_id: number;
  trade: string;
  start_date: string;
  end_date?: string | null;
  contract_trade_rate_id?: number | null;
  cost_rate_override_minor?: number | null;
  billing_rate_override_minor?: number | null;
  status?: "ACTIVE" | "PAUSED" | "COMPLETED";
  notes?: string;
};
export const repairCandidateSchema = z.object({
  project_id: z.number().int(),
  project_name: z.string(),
  project_status: z.string(),
  quote_id: z.number().int(),
  quote_reference: z.string(),
  pricing_mode: z.string(),
  currency: z.string(),
  current_contract_value_minor: z.number().int(),
  expected_contract_value_minor: z.number().int(),
  has_budget: z.boolean(),
  has_invoiced_records: z.boolean(),
  requires_overwrite_confirmation: z.boolean(),
  blocked_reason: z.string().nullish(),
  needs_repair: z.boolean(),
  actions: z.array(z.string()),
});
export const affectedContractInvoiceSchema = z.object({
  invoice_id: z.number().int(),
  reference: z.string().nullish(),
  status: z.string(),
  project_id: z.number().int().nullish(),
  project_name: z.string().nullish(),
  contract_number: z.string().nullish(),
  currency: z.string(),
  net_minor: z.number().int(),
  stored_tax_amount_minor: z.number().int(),
  expected_tax_percent: z.number(),
  expected_tax_amount_minor: z.number().int(),
  stored_total_minor: z.number().int(),
  retention_percent: z.number(),
  stored_retention_amount_minor: z.number().int(),
  expected_pre_vat_retention_minor: z.number().int(),
  retention_difference_minor: z.number().int(),
  issues: z.array(z.string()),
});
export const projectsApi = {
  search: (api: ApiClient, context: RequestContext, query: { q?: string; match_words?: boolean; id?: number; ids?: string; limit?: number; offset?: number; client_id?: number; include_unassigned_projects?: boolean; archived?: boolean; include_archived?: boolean; status?: string; sort?: string; desc?: boolean; customFilters?: Readonly<Record<string, readonly string[]>>; customRanges?: Readonly<Record<string, string>> }, signal?: AbortSignal) => {
    const { customFilters, customRanges, ...rest } = query;
    const wireQuery: Record<string, string | number | boolean | readonly string[] | undefined> = { ...rest };
    if (customFilters) {
      for (const [key, values] of Object.entries(customFilters)) {
        if (values.length > 0) wireQuery[`cf.${key}`] = values;
      }
    }
    if (customRanges) {
      for (const [paramKey, value] of Object.entries(customRanges)) {
        if (value !== "") wireQuery[paramKey] = value;
      }
    }
    return api.request(`${orgPath(context)}/projects/search`, { context, signal, query: wireQuery, schema: z.object({ data: z.array(projectSchema), total: z.number().int(), limit: z.number().int(), offset: z.number().int() }) });
  },
  archivedRecords: (api: ApiClient, context: RequestContext, kind: "milestones" | "expenses", query?: { q?: string; limit?: number; offset?: number }) => api.request(`${orgPath(context)}/project-record-archives/${kind}`, { context, query, schema: z.array(z.object({ id: z.number().int(), project_id: z.number().int(), name: z.string(), project_name: z.string(), can_delete: z.boolean() })) }),
  archiveRecord: (api: ApiClient, context: RequestContext, kind: "milestones" | "expenses", id: number) => api.request(`${orgPath(context)}/project-record-archives/${kind}/${id}/archive`, { context, method: "POST", response: "void" }),
  restoreRecord: (api: ApiClient, context: RequestContext, kind: "milestones" | "expenses", id: number) => api.request(`${orgPath(context)}/project-record-archives/${kind}/${id}/restore`, { context, method: "POST", response: "void" }),
  removeArchivedRecord: (api: ApiClient, context: RequestContext, kind: "milestones" | "expenses", id: number) => api.request(`${orgPath(context)}/${kind}/${id}`, { context, method: "DELETE", response: "void" }),
  list: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
    clientId?: number,
  ) =>
    api.request(`${orgPath(context)}/projects`, {
      context,
      signal,
      query: { client_id: clientId },
      schema: z.array(projectSchema),
    }),
  get: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${id}`, {
      context,
      signal,
      schema: projectSchema,
    }),
  save: (
    api: ApiClient,
    context: RequestContext,
    body: ProjectPayload,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/projects${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: projectSchema,
      },
    ),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/projects/${id}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  archive: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/projects/${id}/archive`, {
      context, method: "POST", schema: projectSchema,
    }),
  restore: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${orgPath(context)}/projects/${id}/restore`, {
      context, method: "POST", schema: projectSchema,
    }),
  milestones: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/milestones`, {
      context,
      signal,
      schema: z.array(milestoneSchema),
    }),
  saveMilestone: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: MilestonePayload,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/projects/${projectId}/milestones${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: milestoneSchema,
      },
    ),
  removeMilestone: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    id: number,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/milestones/${id}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  expenses: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/expenses`, {
      context,
      signal,
      schema: z.array(expenseSchema),
    }),
  saveExpense: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: ExpensePayload,
    id?: number,
  ) =>
    api.request(
      `${orgPath(context)}/projects/${projectId}/expenses${id === undefined ? "" : `/${id}`}`,
      {
        context,
        method: id === undefined ? "POST" : "PUT",
        idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: expenseSchema,
      },
    ),
  removeExpense: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    id: number,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/expenses/${id}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  authorize: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: {
      method: "CONTRACT_SIGNED" | "LPO" | "LOA";
      reference: string;
      title?: string;
      attachment_id?: number | null;
      contract_id?: number | null;
      notes?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/authorize`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        project: projectSchema,
        contract: z.record(z.string(), z.unknown()).nullish(),
        document: projectDocumentSchema,
      }),
    }),
  documents: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/documents`, {
      context,
      signal,
      schema: z.array(projectDocumentSchema),
    }),
  createDocument: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: {
      doc_type: "LPO" | "LOA" | "SIGNED_CONTRACT" | "SIGNED_TIMESHEET" | "OTHER";
      title: string;
      reference?: string;
      contract_id?: number | null;
      attachment_id?: number | null;
      notes?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/documents`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: projectDocumentSchema,
    }),
  deleteDocument: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    docId: number,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/documents/${docId}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  uploadAttachment: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    file: File,
  ) => {
    if (file.size > 5 * 1024 * 1024)
      throw new ApiError(413, "Attachments are limited to 5 MB.");
    const body = new FormData();
    body.append("file", file);
    return api.request(`${orgPath(context)}/projects/${projectId}/attachments`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        id: z.number().int(),
        owner_type: z.string(),
        owner_id: z.number().int(),
        filename: z.string(),
        mime_type: z.string(),
        size_bytes: z.number().int(),
      }),
      refresh: false,
    });
  },
  attachmentContent: (
    api: ApiClient,
    context: RequestContext,
    attachmentId: number,
  ) =>
    api.request(`${orgPath(context)}/attachments/${attachmentId}/content`, {
      context,
      response: "blob",
    }),
  previewRepairConverted: (api: ApiClient, context: RequestContext) =>
    api.request(`${orgPath(context)}/projects/repair-converted`, {
      context,
      schema: z.object({
        dry_run: z.boolean(),
        candidates: z.array(repairCandidateSchema),
        total_converted_projects: z.number().int(),
        repairable_count: z.number().int(),
        overwrite_confirmation_required_count: z.number().int(),
      }),
    }),
  applyRepairConverted: (
    api: ApiClient,
    context: RequestContext,
    body: { project_ids?: number[]; confirm_overwrite_ids?: number[] },
  ) =>
    api.request(`${orgPath(context)}/projects/repair-converted`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        dry_run: z.boolean(),
        applied_count: z.number().int(),
        applied: z.array(z.record(z.string(), z.unknown())),
        skipped: z.array(z.record(z.string(), z.unknown())),
      }),
    }),
  affectedContractInvoices: (api: ApiClient, context: RequestContext) =>
    api.request(`${orgPath(context)}/projects/affected-contract-invoices`, {
      context,
      schema: z.object({
        read_only: z.boolean(),
        total_contract_invoices: z.number().int(),
        affected_count: z.number().int(),
        affected_invoices: z.array(affectedContractInvoiceSchema),
      }),
    }),
  budget: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/budget`, {
      context,
      signal,
      schema: projectBudgetBundleSchema,
    }),
  saveBudgetHeader: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: { notes?: string; currency?: string },
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/budget`, {
      context,
      method: "PUT",
      body,
      schema: projectBudgetBundleSchema,
    }),
  saveBudgetLine: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: ProjectBudgetLineInput,
    lineId?: number,
  ) =>
    api.request(
      `${orgPath(context)}/projects/${projectId}/budget/lines${lineId === undefined ? "" : `/${lineId}`}`,
      {
        context,
        method: lineId === undefined ? "POST" : "PUT",
        idempotencyKey: lineId === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: projectBudgetBundleSchema,
      },
    ),
  deleteBudgetLine: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    lineId: number,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/budget/lines/${lineId}`, {
      context,
      method: "DELETE",
      schema: projectBudgetBundleSchema,
    }),
  assignments: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/assignments`, {
      context,
      signal,
      schema: z.array(projectAssignmentSchema),
    }),
  saveAssignment: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    body: ProjectAssignmentInput,
    assignmentId?: number,
  ) =>
    api.request(
      `${orgPath(context)}/projects/${projectId}/assignments${assignmentId === undefined ? "" : `/${assignmentId}`}`,
      {
        context,
        method: assignmentId === undefined ? "POST" : "PUT",
        idempotencyKey: assignmentId === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: projectAssignmentSchema,
      },
    ),
  removeAssignment: (
    api: ApiClient,
    context: RequestContext,
    projectId: number,
    assignmentId: number,
  ) =>
    api.request(`${orgPath(context)}/projects/${projectId}/assignments/${assignmentId}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
};
