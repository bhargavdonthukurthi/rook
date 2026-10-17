import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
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
export const projectsApi = {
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
};
