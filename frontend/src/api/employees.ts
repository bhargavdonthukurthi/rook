import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type {
  EmployeePayload,
  EmployeeTerminatePayload,
  EmployeeDocumentPayload,
  CompensationPayload,
  PayGroupPayload,
} from "./generated";
import {
  employeeSchema,
  compensationSchema,
  assignmentSchema,
  employeeDocumentSchema,
  attachmentSchema,
  payGroupSchema,
  type Attachment,
} from "../features/employees/model";
import { ApiError } from "./errors";
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/employees${id === undefined ? "" : `/${id}`}`;
export const employeeLookupSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  employee_code: z.string(),
  status: z.string(),
});
export type EmployeeLookupItem = z.infer<typeof employeeLookupSchema>;
export const employeesApi = {
  lookup: (
    a: ApiClient,
    c: RequestContext,
    params: { q?: string; id?: number } = {},
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c)}/lookup`, {
      context: c,
      signal,
      query: params,
      schema: z.array(employeeLookupSchema),
    }),
  archived: (a: ApiClient, c: RequestContext, q: string, offset: number) =>
    a.request(`${path(c)}/archived`, { context: c, query: { q: q.trim() || undefined, offset }, schema: z.array(z.object({ id: z.number().int(), name: z.string() })) }),
  list: (a: ApiClient, c: RequestContext, signal?: AbortSignal, q?: string) =>
    a.request(path(c), {
      context: c,
      signal,
      query: q?.trim() ? { q: q.trim() } : undefined,
      schema: z.array(employeeSchema),
    }),
  get: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(path(c, id), { context: c, signal, schema: employeeSchema }),
  /** Audited reveal is deliberately a direct request, never a Query or Mutation. */
  reveal: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(`${path(c, id)}/pii`, {
      context: c,
      signal,
      schema: employeeSchema,
      refresh: false,
    }),
  save: (a: ApiClient, c: RequestContext, body: EmployeePayload, id?: number) =>
    a.request(path(c, id), {
      context: c,
      method: id === undefined ? "POST" : "PUT",
      idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
      body,
      schema: employeeSchema,
      refresh: false,
    }),
  lifecycle: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    action: "terminate" | "archive" | "restore",
    body?: EmployeeTerminatePayload,
  ) =>
    a.request(`${path(c, id)}/${action}`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: employeeSchema,
      refresh: false,
    }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(path(c, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  assignments: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/assignments`, {
      context: c,
      signal,
      schema: z.array(assignmentSchema),
    }),
  documents: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/documents`, {
      context: c,
      signal,
      schema: z.array(employeeDocumentSchema),
    }),
  saveDocument: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: EmployeeDocumentPayload,
  ) =>
    a.request(`${path(c, id)}/documents`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: employeeDocumentSchema,
      refresh: false,
    }),
  deleteDocument: (a: ApiClient, c: RequestContext, id: number, doc: number) =>
    a.request(`${path(c, id)}/documents/${doc}`, {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  attachments: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/attachments`, {
      context: c,
      signal,
      schema: z.array(attachmentSchema),
    }),
  upload: (a: ApiClient, c: RequestContext, id: number, file: File) => {
    if (file.size > 5 * 1024 * 1024)
      throw new ApiError(413, "Attachments are limited to 5 MB.");
    const body = new FormData();
    body.append("file", file);
    return a.request(`${path(c, id)}/attachments`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: attachmentSchema,
      refresh: false,
    });
  },
  content: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    row: Attachment,
    signal?: AbortSignal,
  ) => {
    if (row.owner_id !== id || row.owner_type !== "employee")
      throw new ApiError(403);
    return a.request(`${orgPath(c)}/attachments/${row.id}/content`, {
      context: c,
      signal,
      response: "blob",
    });
  },
  deleteAttachment: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    row: Attachment,
  ) => {
    if (row.owner_id !== id || row.owner_type !== "employee")
      throw new ApiError(403);
    return a.request(`${orgPath(c)}/attachments/${row.id}`, {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    });
  },
  compensations: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/compensations`, {
      context: c,
      signal,
      schema: z.array(compensationSchema),
    }),
  saveCompensation: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: CompensationPayload & {
      working_hours_basis?: "INHERIT_ORG" | "OVERRIDE" | "LEGACY_PINNED";
      overtime_rates_basis?: "INHERIT_ORG" | "OVERRIDE" | "LEGACY_PINNED";
      policy_reason?: string | null;
      half_day_hours_threshold?: number | null;
      overtime_calculation_mode?: string | null;
      weekend_overtime_multiplier?: number | null;
      close_previous_open?: boolean;
    },
    comp?: number,
  ) =>
    a.request(
      `${path(c, id)}/compensations${comp === undefined ? "" : `/${comp}`}`,
      {
        context: c,
        method: comp === undefined ? "POST" : "PUT",
        idempotencyKey: comp === undefined ? crypto.randomUUID() : undefined,
        body,
        schema: compensationSchema,
        refresh: false,
      },
    ),
  deleteCompensation: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    comp: number,
  ) =>
    a.request(`${path(c, id)}/compensations/${comp}`, {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  payRateRules: (a: ApiClient, c: RequestContext) => a.request(`${orgPath(c)}/pay-rate-rules`, { context: c, schema: z.array(z.object({ id: z.number().int(), rule_type: z.string() })) }),
  archivedEmployeeFiles: (a: ApiClient, c: RequestContext, kind: "documents" | "attachments") => a.request(`${orgPath(c)}/employee-file-archives/${kind}`, { context: c, schema: z.array(z.object({ id: z.number().int(), name: z.string(), can_delete: z.boolean(), delete_reason: z.string().nullish(), deletion_pending: z.boolean() })) }),
  archiveEmployeeFile: (a: ApiClient, c: RequestContext, kind: "documents" | "attachments", id: number) => a.request(`${orgPath(c)}/employee-file-archives/${kind}/${id}/archive`, { context: c, method: "POST", response: "void" }),
  restoreEmployeeFile: (a: ApiClient, c: RequestContext, kind: "documents" | "attachments", id: number) => a.request(`${orgPath(c)}/employee-file-archives/${kind}/${id}/restore`, { context: c, method: "POST", response: "void" }),
  removeArchivedEmployeeFile: (a: ApiClient, c: RequestContext, kind: "documents" | "attachments", id: number) => a.request(`${orgPath(c)}/employee-file-archives/${kind}/${id}`, { context: c, method: "DELETE", response: "void" }),
  archivedCompensations: (a: ApiClient, c: RequestContext) => a.request(`${orgPath(c)}/compensation-archives`, { context: c, schema: z.array(z.object({ id: z.number().int(), employee_name: z.string(), effective_from: z.string(), effective_to: z.string().nullish() })) }),
  archiveCompensation: (a: ApiClient, c: RequestContext, id: number) => a.request(`${orgPath(c)}/compensation-archives/${id}/archive`, { context: c, method: "POST", response: "void" }),
  restoreCompensation: (a: ApiClient, c: RequestContext, id: number) => a.request(`${orgPath(c)}/compensation-archives/${id}/restore`, { context: c, method: "POST", response: "void" }),
  archivedPayrollSetup: (a: ApiClient, c: RequestContext, kind: "groups" | "rules") => a.request(`${orgPath(c)}/payroll-setup-archives/${kind}`, { context: c, schema: z.array(z.object({ id: z.number().int(), name: z.string(), can_delete: z.boolean() })) }),
  archivePayrollSetup: (a: ApiClient, c: RequestContext, kind: "groups" | "rules", id: number) => a.request(`${orgPath(c)}/payroll-setup-archives/${kind}/${id}/archive`, { context: c, method: "POST", response: "void" }),
  restorePayrollSetup: (a: ApiClient, c: RequestContext, kind: "groups" | "rules", id: number) => a.request(`${orgPath(c)}/payroll-setup-archives/${kind}/${id}/restore`, { context: c, method: "POST", response: "void" }),
  payGroups: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/pay-groups`, {
      context: c,
      signal,
      schema: z.array(payGroupSchema),
    }),
  /** The backend UPDATE replaces every column, so callers pass the existing meta_json through. */
  createPayGroup: (a: ApiClient, c: RequestContext, body: PayGroupPayload) =>
    a.request(`${orgPath(c)}/pay-groups`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: payGroupSchema,
      refresh: false,
    }),
  updatePayGroup: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: PayGroupPayload,
  ) =>
    a.request(`${orgPath(c)}/pay-groups/${id}`, {
      context: c,
      method: "PUT",
      body,
      schema: payGroupSchema,
      refresh: false,
    }),
  removePayGroup: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${orgPath(c)}/pay-groups/${id}`, {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  compensationConflicts: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/employees/compensation-conflicts`, {
      context: c,
      signal,
      schema: z.array(
        z.object({
          employee_id: z.number(),
          employee_name: z.string(),
          older: z.object({
            id: z.number(),
            pay_type: z.string(),
            rate_minor: z.number(),
            currency: z.string(),
            effective_from: z.string(),
            effective_to: z.string().nullish(),
          }),
          newer: z.object({
            id: z.number(),
            pay_type: z.string(),
            rate_minor: z.number(),
            currency: z.string(),
            effective_from: z.string(),
            effective_to: z.string().nullish(),
          }),
          overlap_start: z.string(),
          overlap_end: z.string().nullish(),
          affected_draft_runs: z
            .array(
              z.object({
                id: z.number(),
                run_number: z.string(),
                status: z.string(),
                period_start: z.string(),
                period_end: z.string(),
              }),
            )
            .default([]),
          affected_locked_runs: z
            .array(
              z.object({
                id: z.number(),
                run_number: z.string(),
                status: z.string(),
                period_start: z.string(),
                period_end: z.string(),
              }),
            )
            .default([]),
          proposed_close_older_effective_to: z.string().nullish(),
          proposed_adjust_newer_effective_from: z.string().nullish(),
        }),
      ),
    }),
  resolveCompensationConflict: (
    a: ApiClient,
    c: RequestContext,
    body: {
      older_id: number;
      newer_id: number;
      strategy: "CLOSE_OLDER" | "ADJUST_NEWER" | "ARCHIVE_OLDER" | "ARCHIVE_NEWER";
      reason: string;
    },
  ) =>
    a.request(`${orgPath(c)}/employees/compensation-conflicts/resolve`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        resolved: z.boolean(),
        strategy: z.string(),
        older_id: z.number(),
        newer_id: z.number(),
      }),
      refresh: false,
    }),
};
