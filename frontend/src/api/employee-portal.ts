import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { idSchema } from "./contracts";
import { orgPath } from "./organizations";
import { rowText } from "./resource-schemas";
import { timesheetSchema } from "../features/timesheets/model";

/** Where a worker stands on getting their own login, as a manager sees it. */
export const inviteStatusSchema = z.object({
  status: z.enum(["none", "pending", "accepted", "expired", "revoked", "linked"]),
  employee_id: idSchema,
  email: rowText,
  expires_at: rowText,
});
export type InviteStatus = z.infer<typeof inviteStatusSchema>;

/** The one-time token is only ever in this response; it is not stored in a readable form. */
export const createdInviteSchema = z.object({
  invite_id: idSchema,
  employee_id: idSchema,
  email: z.string(),
  expires_at: z.string(),
  token: z.string().min(1),
});
export type CreatedInvite = z.infer<typeof createdInviteSchema>;

export const invitePreviewSchema = z.object({
  organization: z.string(),
  employee: z.string(),
  email: z.string(),
  has_login: z.boolean(),
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const meSchema = z.object({
  employee: z.object({
    id: idSchema,
    name: z.string(),
    email: rowText,
    role: rowText,
    department: rowText,
    status: rowText,
  }),
  team: z.object({
    enabled: z.boolean(),
    reports: z.number().int().nonnegative(),
  }),
  organization: z.object({ id: idSchema, name: z.string() }),
  standards: z.object({
    daily: z.number().positive(),
    weekly: z.number().positive(),
    work_week_schedule: z.string().optional(),
    week_start_day: z.number().int().min(0).max(6).optional(),
    work_days: z.array(z.number().int().min(0).max(6)).optional(),
    max_daily: z.number().positive().optional(),
    max_weekly: z.number().nonnegative().optional(),
    max_enforcement: z.string().optional(),
    allow_rest_day_logging: z.boolean().optional(),
    overtime_mode: z.string().optional(),
    overtime_multiplier: z.number().positive().optional(),
  }),
  editable_weeks: z.array(z.string()),
});
export type Me = z.infer<typeof meSchema>;

export const myProjectSchema = z.object({ id: idSchema, name: z.string() });

const inviteLink = (token: string) => `/auth/invites/${encodeURIComponent(token)}`;

export const employeePortalApi = {
  inviteStatus: (
    a: ApiClient,
    c: RequestContext,
    employeeId: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/employees/${employeeId}/invite`, {
      context: c,
      signal,
      schema: inviteStatusSchema,
    }),
  invite: (
    a: ApiClient,
    c: RequestContext,
    employeeId: number,
    body: { email?: string },
  ) =>
    a.request(`${orgPath(c)}/employees/${employeeId}/invite`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: createdInviteSchema,
      refresh: false,
    }),
  revokeInvite: (a: ApiClient, c: RequestContext, employeeId: number) =>
    a.request(`${orgPath(c)}/employees/${employeeId}/invite`, {
      context: c,
      method: "DELETE",
      schema: z.object({ revoked: z.number() }),
      refresh: false,
    }),
  previewInvite: (a: ApiClient, token: string, signal?: AbortSignal) =>
    a.request(inviteLink(token), {
      signal,
      refresh: false,
      schema: invitePreviewSchema,
    }),
  acceptInvite: (a: ApiClient, token: string, body: { password: string }) =>
    a.request(`${inviteLink(token)}/accept`, {
      method: "POST",
      body,
      refresh: false,
      schema: z.object({ email: z.string(), organization: z.string() }),
    }),
  me: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/me`, { context: c, signal, schema: meSchema }),
  projects: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(`${orgPath(c)}/me/projects`, {
      context: c,
      signal,
      schema: z.array(myProjectSchema),
    }),
  timesheets: (
    a: ApiClient,
    c: RequestContext,
    range: { start_date?: string; end_date?: string },
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/me/timesheets`, {
      context: c,
      query: range,
      signal,
      schema: z.array(timesheetSchema),
    }),
  teamTimesheets: (
    a: ApiClient,
    c: RequestContext,
    range: { start_date: string; end_date: string; status?: string },
    signal?: AbortSignal,
  ) =>
    a.request(`${orgPath(c)}/me/team/timesheets`, {
      context: c,
      query: range,
      signal,
      schema: z.array(timesheetSchema),
    }),
  reviewTeam: (
    a: ApiClient,
    c: RequestContext,
    body: {
      status: "APPROVED" | "REJECTED";
      timesheet_ids: number[];
      rejection_reason?: string;
    },
  ) =>
    a.request(`${orgPath(c)}/me/team/timesheets/status`, {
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
  submitWeek: (a: ApiClient, c: RequestContext, weekStart: string) =>
    a.request(`${orgPath(c)}/me/timesheets/submit`, {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: { week_start: weekStart },
      schema: z.object({ submitted: z.number().int().nonnegative() }),
      refresh: false,
    }),
};
