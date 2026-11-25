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
export const employeesApi = {
  list: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(path(c), { context: c, signal, schema: z.array(employeeSchema) }),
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
  activeCompensation: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    date?: string,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/compensations/active`, {
      context: c,
      signal,
      query: { date },
      schema: z.union([compensationSchema, z.object({}).strict()]),
    }),
  saveCompensation: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    body: CompensationPayload,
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
};
