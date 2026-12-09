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
    filters: Omit<TimesheetFilters, "status"> = {},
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
};
