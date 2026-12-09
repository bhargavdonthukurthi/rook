import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { leaveSchema } from "../features/timesheets/leave-model";

export type LeaveFilters = {
  employee_id?: number;
  status?: string;
  /** Leaves ending on or after this date. */
  start_date?: string;
  /** Leaves starting on or before this date. */
  end_date?: string;
};
export type LeavePayload = {
  leave_type: string;
  start_date: string;
  end_date: string;
  days_count: number;
  hours_count: number;
  reason?: string;
};
export const leavesApi = {
  list: (
    a: ApiClient,
    c: RequestContext,
    filters: LeaveFilters = {},
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/leaves`, {
      context: c,
      query: filters,
      signal,
      schema: z.array(leaveSchema),
    }),
  create: (
    a: ApiClient,
    c: RequestContext,
    employeeId: number,
    body: LeavePayload,
  ) =>
    a.request(`${orgPath(c)}/employees/${employeeId}/leaves`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: leaveSchema,
      refresh: false,
    }),
};
