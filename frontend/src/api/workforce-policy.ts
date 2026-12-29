import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const policyWarningSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export const resolvedWorkforcePolicySchema = z.object({
  org_id: z.number(),
  employee_id: z.number().nullish(),
  as_of_date: z.string(),
  org_today: z.string(),
  timezone: z.string(),
  timezone_valid: z.boolean(),
  policy_initialized: z.boolean().optional().default(true),
  policy_token: z.string(),
  org_policy_version_id: z.number().nullish(),
  org_policy_version_number: z.number().nullish(),
  compensation_id: z.number().nullish(),
  effective_window: z.object({
    from: z.string(),
    to: z.string().nullish(),
  }),
  workweek: z.object({
    schedule: z.string(),
    week_start_day: z.number(),
    work_days_of_week: z.array(z.number()),
    source: z.string(),
  }),
  safety_limits: z.object({
    max_daily: z.number(),
    max_weekly: z.number(),
    max_enforcement: z.string(),
    allow_rest_day_logging: z.boolean(),
    source: z.string(),
  }),
  approvals: z.object({
    team_lead_approval: z.boolean(),
    require_timesheet_approval_for_payroll: z.boolean(),
  }),
  working_hours: z.object({
    standard_hours_per_day: z.number(),
    standard_hours_per_week: z.number(),
    overtime_calculation_mode: z.string(),
    half_day_hours_threshold: z.number(),
    source: z.string(),
    source_label: z.string().nullish(),
    effective_from: z.string(),
    effective_to: z.string().nullish(),
    policy_reason: z.string().nullish(),
  }),
  overtime_rates: z
    .object({
      overtime_multiplier: z.number(),
      weekend_overtime_multiplier: z.number(),
      overtime_rate_minor: z.number(),
      sunday_multiplier: z.number().nullish(),
      source: z.string(),
      effective_from: z.string(),
      effective_to: z.string().nullish(),
    })
    .nullish(),
  warnings: z.array(policyWarningSchema).default([]),
  mixed_versions: z.boolean().optional().default(false),
  range_policy_varies: z.boolean().optional().default(false),
  proration_strategy: z.string().optional().default("NONE"),
});
export type ResolvedWorkforcePolicy = z.infer<
  typeof resolvedWorkforcePolicySchema
>;

export const orgPolicyVersionSchema = z.object({
  id: z.number(),
  version_number: z.number(),
  status: z.string(),
  lifecycle: z.string(),
  effective_from: z.string(),
  effective_to: z.string().nullish(),
  work_week_schedule: z.string(),
  week_start_day: z.number(),
  work_days_of_week: z.array(z.number()),
  standard_hours_per_day: z.number(),
  standard_hours_per_week: z.number(),
  overtime_calculation_mode: z.string(),
  half_day_hours_threshold: z.number(),
  overtime_multiplier: z.number(),
  weekend_overtime_multiplier: z.number(),
  max_hours_per_day: z.number(),
  max_hours_per_week: z.number(),
  max_hours_enforcement: z.string(),
  allow_rest_day_logging: z.boolean(),
  team_lead_approval: z.boolean(),
  require_timesheet_approval_for_payroll: z.boolean(),
  proration_strategy: z.string().optional().default("NONE"),
  source: z.string(),
  notes: z.string(),
  updated_at: z.string().optional().default(""),
  warnings: z.array(policyWarningSchema).optional().default([]),
});
export type OrgPolicyVersion = z.infer<typeof orgPolicyVersionSchema>;

export const openPayrollPeriodSchema = z.object({
  id: z.number(),
  run_number: z.string(),
  status: z.string(),
  period_start: z.string(),
  period_end: z.string(),
});
export type OpenPayrollPeriod = z.infer<typeof openPayrollPeriodSchema>;

export const unresolvedConflictsSchema = z.object({
  overlapping_compensation_windows: z
    .array(
      z.object({
        employee_id: z.number(),
        comp_ids: z.array(z.number()),
      }),
    )
    .default([]),
  invalid_date_strings_comp_ids: z.array(z.number()).default([]),
  has_unresolved_conflicts: z.boolean().default(false),
});

export const workforcePoliciesListSchema = z.object({
  org_today: z.string(),
  timezone: z.string(),
  timezone_valid: z.boolean(),
  initialized: z.boolean().optional().default(true),
  effective: resolvedWorkforcePolicySchema,
  versions: z.array(orgPolicyVersionSchema),
  open_payroll_periods: z.array(openPayrollPeriodSchema).optional().default([]),
  open_payroll_periods_truncated: z.boolean().optional().default(false),
  unresolved_conflicts: unresolvedConflictsSchema
    .optional()
    .default({
      overlapping_compensation_windows: [],
      invalid_date_strings_comp_ids: [],
      has_unresolved_conflicts: false,
    }),
});

export const backfillDryRunSchema = z.object({
  org_id: z.number(),
  org_missing_policy: z.boolean(),
  compensations_to_mark_legacy_pinned: z.number(),
  compensations_40h_in_non_40h_org_ids: z.array(z.number()),
  overlapping_compensation_windows: z.array(
    z.object({
      employee_id: z.number(),
      comp_ids: z.array(z.number()),
    }),
  ),
  same_effective_from_duplicate_ids: z.array(z.number()),
  invalid_date_strings_comp_ids: z.array(z.number()),
  std_hours_exceeding_org_max_ids: z.array(z.number()),
  unimplemented_pay_type_counts_by_type: z.record(z.string(), z.number()),
  malformed_payroll_employee_ids_json_run_ids: z.array(z.number()),
});
export type BackfillDryRunReport = z.infer<typeof backfillDryRunSchema>;

export const backfillExecuteResultSchema = z.object({
  org_id: z.number(),
  initialized: z.boolean(),
  org_seeded: z.boolean(),
  compensations_marked_legacy_pinned: z.number(),
  overlapping_count: z.number(),
  invalid_date_count: z.number(),
  warning_40h_in_non_40h_org_count: z.number().optional().default(0),
  malformed_payroll_scope_count: z.number().optional().default(0),
});

export type SaveOrgPolicyVersionPayload = {
  effective_from: string;
  work_week_schedule: string;
  week_start_day: number;
  work_days_of_week: number[];
  standard_hours_per_day: number;
  standard_hours_per_week: number;
  overtime_calculation_mode: string;
  half_day_hours_threshold: number;
  overtime_multiplier: number;
  weekend_overtime_multiplier: number;
  max_hours_per_day: number;
  max_hours_per_week: number;
  max_hours_enforcement: string;
  allow_rest_day_logging: boolean;
  team_lead_approval: boolean;
  require_timesheet_approval_for_payroll: boolean;
  notes?: string;
  proration_strategy?: string;
};

export const workforcePolicyApi = {
  list: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/workforce-policies`, {
      context,
      signal,
      schema: workforcePoliciesListSchema,
    }),
  createVersion: (
    api: ApiClient,
    context: RequestContext,
    body: SaveOrgPolicyVersionPayload,
  ) =>
    api.request(`${orgPath(context)}/workforce-policies`, {
      context,
      method: "POST",
      body,
      schema: orgPolicyVersionSchema,
    }),
  cancelVersion: (
    api: ApiClient,
    context: RequestContext,
    versionId: number,
  ) =>
    api.request(`${orgPath(context)}/workforce-policies/${versionId}/cancel`, {
      context,
      method: "POST",
      schema: orgPolicyVersionSchema,
    }),
  effective: (
    api: ApiClient,
    context: RequestContext,
    params: { employeeId?: number; date?: string; endDate?: string },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/workforce-policies/effective`, {
      context,
      signal,
      query: {
        employee_id: params.employeeId || undefined,
        date: params.date || undefined,
        end_date: params.endDate || undefined,
      },
      schema: resolvedWorkforcePolicySchema,
    }),
  backfillDryRun: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/workforce-policies/backfill-dry-run`, {
      context,
      signal,
      schema: backfillDryRunSchema,
    }),
  executeBackfill: (api: ApiClient, context: RequestContext) =>
    api.request(`${orgPath(context)}/workforce-policies/backfill`, {
      context,
      method: "POST",
      body: {},
      schema: backfillExecuteResultSchema,
    }),
  mine: (
    api: ApiClient,
    context: RequestContext,
    params: { date?: string; endDate?: string },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/me/workforce-policy`, {
      context,
      signal,
      query: {
        date: params.date || undefined,
        end_date: params.endDate || undefined,
      },
      schema: resolvedWorkforcePolicySchema,
    }),
  listSchedules: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/org-schedules`, {
      context,
      signal,
      schema: z.array(orgScheduleSchema),
    }),
  createSchedule: (
    api: ApiClient,
    context: RequestContext,
    body: SaveOrgSchedulePayload,
  ) =>
    api.request(`${orgPath(context)}/org-schedules`, {
      context,
      method: "POST",
      body,
      schema: orgScheduleSchema,
    }),
  updateSchedule: (
    api: ApiClient,
    context: RequestContext,
    scheduleId: number,
    body: SaveOrgSchedulePayload,
  ) =>
    api.request(`${orgPath(context)}/org-schedules/${scheduleId}`, {
      context,
      method: "PUT",
      body,
      schema: orgScheduleSchema,
    }),
  deleteSchedule: (
    api: ApiClient,
    context: RequestContext,
    scheduleId: number,
  ) =>
    api.request(`${orgPath(context)}/org-schedules/${scheduleId}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
};

export const orgScheduleSchema = z.object({
  id: z.number(),
  org_id: z.number().optional(),
  name: z.string(),
  work_week_schedule: z.string().default("mon_fri"),
  week_start_day: z.number().default(0),
  work_days_of_week: z.array(z.number()).default([0, 1, 2, 3, 4]),
  standard_hours_per_day: z.number().default(8),
  standard_hours_per_week: z.number().default(40),
  overtime_calculation_mode: z.string().default("daily"),
  half_day_hours_threshold: z.number().default(4),
  overtime_multiplier: z.number().default(1.5),
  weekend_overtime_multiplier: z.number().default(1.5),
  allow_rest_day_logging: z.boolean().default(true),
  is_default: z.boolean().default(false),
  archived_at: z.string().nullish(),
});
export type OrgSchedule = z.infer<typeof orgScheduleSchema>;

export type SaveOrgSchedulePayload = {
  name: string;
  effective_from?: string;
  work_week_schedule: string;
  week_start_day: number;
  work_days_of_week: number[];
  standard_hours_per_day: number;
  standard_hours_per_week: number;
  overtime_calculation_mode: string;
  half_day_hours_threshold: number;
  overtime_multiplier: number;
  weekend_overtime_multiplier: number;
  allow_rest_day_logging: boolean;
  is_default?: boolean;
};
