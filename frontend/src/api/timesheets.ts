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
