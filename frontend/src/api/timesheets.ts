import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import type { TimesheetPayload, TimesheetStatusPayload } from "./generated";
import {
  timesheetSchema,
  timesheetSummarySchema,
  timesheetWeekResultSchema,
  type TimesheetWeekPayload,
} from "../features/timesheets/model";
export type TimesheetFilters = {
  employee_id?: number;
  project_id?: number;
  start_date?: string;
  end_date?: string;
  status?: string;
  history?: "processed_and_active" | "active_only" | "all";
};
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/timesheets${id === undefined ? "" : `/${id}`}`;
/** The worker's own copy of the week routes: the server fixes the worker, so there is no employee in the request. */
const mine = (c: RequestContext) => `${orgPath(c)}/me/timesheets`;
export const myTimesheetsApi = {
  list: (
    a: ApiClient,
    c: RequestContext,
    filters: TimesheetFilters = {},
    signal?: AbortSignal,
  ) =>
    a.request(mine(c), {
      context: c,
      query: { start_date: filters.start_date, end_date: filters.end_date },
      signal,
      schema: z.array(timesheetSchema),
    }),
  saveWeek: (a: ApiClient, c: RequestContext, body: TimesheetWeekPayload) =>
    a.request(`${mine(c)}/week`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: timesheetWeekResultSchema,
      refresh: false,
    }),
};
/** Week reads and saves go to the worker's own routes for the `employee` role, and to the manager routes otherwise. */
export const weekApiFor = (role: string) =>
  role === "employee" ? myTimesheetsApi : timesheetsApi;
export const timesheetsApi = {
  archived: (a: ApiClient, c: RequestContext, params?: { q?: string; limit?: number; offset?: number }, signal?: AbortSignal) =>
    a.request(`${path(c)}/archived`, { context: c, signal, query: params, schema: z.array(z.object({ id: z.number().int(), work_date: z.string(), employee_name: z.string(), total_hours: z.number(), status: z.string(), invoice_id: z.number().nullish() })) }),
  archive: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/archive`, { context: c, method: "POST", schema: timesheetSchema, refresh: false }),
  restore: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/restore`, { context: c, method: "POST", schema: timesheetSchema, refresh: false }),
  list: (
    a: ApiClient,
    c: RequestContext,
    filters: TimesheetFilters = {},
    signal?: AbortSignal,
  ) =>
    a.request(path(c), {
      context: c,
      query: filters,
      signal,
      schema: z.array(timesheetSchema),
    }),
  summary: (
    a: ApiClient,
    c: RequestContext,
    filters: TimesheetFilters = {},
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c)}/summary`, {
      context: c,
      query: filters,
      signal,
      schema: timesheetSummarySchema,
    }),
  save: (
    a: ApiClient,
    c: RequestContext,
    body: TimesheetPayload,
    id?: number,
  ) =>
    a.request(path(c, id), {
      context: c,
      method: id === undefined ? "POST" : "PUT",
      idempotencyKey: id === undefined ? crypto.randomUUID() : undefined,
      body,
      schema: timesheetSchema,
      refresh: false,
    }),
  saveWeek: (
    a: ApiClient,
    c: RequestContext,
    body: TimesheetWeekPayload,
  ) =>
    a.request(`${path(c)}/week`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: timesheetWeekResultSchema,
      refresh: false,
    }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(path(c, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
  status: (a: ApiClient, c: RequestContext, body: TimesheetStatusPayload) =>
    a.request(`${path(c)}/status`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        updated: z.number().int().nonnegative(),
        status: z.string(),
      }),
      refresh: false,
    }),
  clientSign: (
    a: ApiClient,
    c: RequestContext,
    body: {
      timesheet_ids: number[];
      client_signed_by: string;
      attachment_id?: number | null;
      notes?: string;
    },
  ) =>
    a.request(`${path(c)}/client-sign`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        updated: z.number().int().nonnegative(),
        status: z.string(),
        attachment_id: z.number().int().nullish(),
      }),
      refresh: false,
    }),
  waiveSignature: (
    a: ApiClient,
    c: RequestContext,
    body: { timesheet_ids: number[]; reason: string },
  ) =>
    a.request(`${path(c)}/waive-signature`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: z.object({
        updated: z.number().int().nonnegative(),
        waived: z.boolean(),
      }),
      refresh: false,
    }),
  bulkApprove: (
    a: ApiClient,
    c: RequestContext,
    timesheetIds: number[],
  ) =>
    a.request(`${path(c)}/bulk-approve`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: { timesheet_ids: timesheetIds, status: "APPROVED" },
      schema: z.object({
        approved_count: z.number().int().nonnegative(),
        approved_ids: z.array(z.number().int()).default([]),
        skipped: z
          .array(z.object({ id: z.number().int(), reason: z.string() }))
          .default([]),
      }),
      refresh: false,
    }),
  bulkLog: (
    a: ApiClient,
    c: RequestContext,
    entries: Array<{
      employee_id: number;
      work_date: string;
      hours: number;
      project_id?: number;
      task_description?: string;
      status?: "APPROVED" | "DRAFT" | "SUBMITTED";
    }>,
  ) =>
    a.request(`${path(c)}/bulk-log`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: { entries },
      schema: z.object({
        created_count: z.number().int().nonnegative(),
        skipped_count: z.number().int().nonnegative(),
        skipped: z
          .array(
            z.object({
              employee_id: z.number().int(),
              work_date: z.string(),
              reason: z.string(),
            }),
          )
          .default([]),
      }),
      refresh: false,
    }),
};
