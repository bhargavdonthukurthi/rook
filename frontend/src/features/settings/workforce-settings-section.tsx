import { useEffect, useMemo, useState } from "react";
import { useForm, type Path } from "react-hook-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Badge,
  Button,
  ButtonGroup,
  Checkbox,
  ConfirmDialog,
  DataTable,
  DateField,
  DateText,
  FormDialog,
  FormErrorSummary,
  InlineAlert,
  Input,
  MoneyText,
  RHFField,
  RHFSelect,
  RHFCheckbox,
  Select,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { SettingsCard, SettingsFormActions } from "../../layouts";
import { PayRateRulesDialog } from "../payroll/public";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { mapFormError } from "../../auth/form-errors";
import { employeesApi } from "../../api/employees";
import { settingsApi } from "../../api/settings";
import { useResourceAction } from "../../api/resource-hooks";
import {
  workforcePolicyApi,
  type BackfillDryRunReport,
  type OrgPolicyVersion,
} from "../../api/workforce-policy";
import { localCalendarDate } from "../../domain/dates";
import {
  organizationPayload,
  WORK_WEEK_PRESETS,
  workforceDefaults,
  workforceSchema,
  type WorkforceForm,
} from "./schemas";

const WEEKDAY_META: ReadonlyArray<{
  index: number;
  short: string;
  name: string;
}> = [
  { index: 0, short: "Mon", name: "Monday" },
  { index: 1, short: "Tue", name: "Tuesday" },
  { index: 2, short: "Wed", name: "Wednesday" },
  { index: 3, short: "Thu", name: "Thursday" },
  { index: 4, short: "Fri", name: "Friday" },
  { index: 5, short: "Sat", name: "Saturday" },
  { index: 6, short: "Sun", name: "Sunday" },
];

const workforceLabels: Record<string, string> = {
  work_week_schedule: "Workweek preset",
  week_start_day: "First day of business week",
  work_days_of_week: "Working days",
  standard_hours_per_day: "Standard hours per day",
  standard_hours_per_week: "Standard hours per week",
  half_day_hours_threshold: "Half-day threshold (hours)",
  max_hours_per_day: "Maximum hours per day",
  max_hours_per_week: "Maximum hours per week",
  max_hours_enforcement: "Cap enforcement",
  overtime_calculation_mode: "Overtime trigger",
  overtime_multiplier: "Overtime multiplier",
  weekend_overtime_multiplier: "Rest-day / weekend multiplier",
};

function nextWeekBoundary(dateStr: string, weekStartDay: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
  const dow = (dt.getUTCDay() + 6) % 7;
  const target = weekStartDay === 6 ? 6 : 0;
  const diff = (target - dow + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

export function WorkforceSettingsSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const queryClient = useQueryClient();
  const [rulesOpen, setRulesOpen] = useState(false);
  const defaults = useMemo(
    () => workforceDefaults(organization),
    [organization],
  );
  const [effectiveFrom, setEffectiveFrom] = useState<string>(() =>
    nextWeekBoundary(
      localCalendarDate(new Date()),
      Number(defaults.week_start_day),
    ),
  );
  const [policyNotes, setPolicyNotes] = useState("");
  const [versionWarnings, setVersionWarnings] = useState<string[]>([]);
  const [acknowledgeSplitRisk, setAcknowledgeSplitRisk] = useState(false);
  const [splitError, setSplitError] = useState("");
  const [dryRunReport, setDryRunReport] = useState<BackfillDryRunReport | null>(
    null,
  );
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunError, setDryRunError] = useState("");
  const [confirmBackfill, setConfirmBackfill] = useState(false);
  const [backfillNotice, setBackfillNotice] = useState("");
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<
    "CLOSE_OLDER" | "ADJUST_NEWER" | "ARCHIVE_OLDER" | "ARCHIVE_NEWER"
  >("CLOSE_OLDER");
  const [conflictReason, setConflictReason] = useState("");
  const [conflictError, setConflictError] = useState("");
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<number | null>(null);
  const [schedName, setSchedName] = useState("");
  const [schedPreset, setSchedPreset] = useState<WorkforceForm["work_week_schedule"]>("mon_fri");
  const [schedStdDay, setSchedStdDay] = useState("8");
  const [schedOtMult, setSchedOtMult] = useState("1.5");
  const [schedEffFrom, setSchedEffFrom] = useState("");
  const schedulesQuery = useQuery({
    queryKey: queryKey(context, "org-schedules"),
    queryFn: ({ signal }) => workforcePolicyApi.listSchedules(store.api, context, signal),
    retry: false,
  });
  const policyList = useQuery({
    queryKey: queryKey(context, "workforce-policies"),
    queryFn: ({ signal }) =>
      workforcePolicyApi.list(store.api, context, signal),
    retry: false,
  });
  const conflictsQuery = useQuery({
    queryKey: queryKey(context, "compensation-conflicts"),
    queryFn: ({ signal }) =>
      employeesApi.compensationConflicts(store.api, context, signal),
    enabled: conflictsOpen && canManage(role),
    retry: false,
  });
  const validEffDate = /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom);
  const knownSplitPeriods = useMemo(
    () =>
      validEffDate
        ? (policyList.data?.open_payroll_periods ?? []).filter(
            (p) => effectiveFrom > p.period_start && effectiveFrom <= p.period_end,
          )
        : [],
    [effectiveFrom, policyList.data?.open_payroll_periods, validEffDate],
  );
  const hasSplitRisk = knownSplitPeriods.length > 0;
  const splitAssessmentLimited =
    modules.includes("payroll") &&
    (policyList.isError ||
      Boolean(policyList.data?.open_payroll_periods_truncated));
  const dryRunConflictCount = dryRunReport
    ? dryRunReport.overlapping_compensation_windows.length +
      dryRunReport.invalid_date_strings_comp_ids.length
    : 0;
  const unresolvedConflictCount = policyList.data?.unresolved_conflicts
    ? policyList.data.unresolved_conflicts.overlapping_compensation_windows
        .length +
      policyList.data.unresolved_conflicts.invalid_date_strings_comp_ids.length
    : 0;
  const runDryRun = async () => {
    setDryRunLoading(true);
    setDryRunError("");
    try {
      const report = await workforcePolicyApi.backfillDryRun(
        store.api,
        context,
      );
      setDryRunReport(report);
    } catch (e) {
      setDryRunError(
        e instanceof Error
          ? e.message
          : "Could not preview policy initialization.",
      );
    } finally {
      setDryRunLoading(false);
    }
  };
  const [scheduleFuture, setScheduleFuture] = useState(false);
  const effectiveDefaults = useMemo<WorkforceForm>(() => {
    const eff = policyList.data?.effective;
    if (!eff) return defaults;
    return {
      work_week_schedule:
        (eff.workweek.schedule as WorkforceForm["work_week_schedule"]) ||
        defaults.work_week_schedule,
      week_start_day: String(eff.workweek.week_start_day) as "0" | "6",
      work_days_of_week: eff.workweek.work_days_of_week.length
        ? [...eff.workweek.work_days_of_week]
        : defaults.work_days_of_week,
      standard_hours_per_day: String(eff.working_hours.standard_hours_per_day),
      standard_hours_per_week: String(eff.working_hours.standard_hours_per_week),
      overtime_calculation_mode:
        (eff.working_hours
          .overtime_calculation_mode as WorkforceForm["overtime_calculation_mode"]) ||
        defaults.overtime_calculation_mode,
      half_day_hours_threshold: String(
        eff.working_hours.half_day_hours_threshold,
      ),
      overtime_multiplier: String(eff.overtime_rates?.overtime_multiplier ?? 1.5),
      weekend_overtime_multiplier: String(
        eff.overtime_rates?.weekend_overtime_multiplier ?? 1.5,
      ),
      max_hours_per_day: String(eff.safety_limits.max_daily),
      max_hours_per_week: String(eff.safety_limits.max_weekly),
      max_hours_enforcement:
        (eff.safety_limits
          .max_enforcement as WorkforceForm["max_hours_enforcement"]) ||
        defaults.max_hours_enforcement,
      allow_rest_day_logging: eff.safety_limits.allow_rest_day_logging,
      team_lead_approval: eff.approvals.team_lead_approval,
      require_timesheet_approval_for_payroll:
        eff.approvals.require_timesheet_approval_for_payroll,
      proration_strategy:
        (eff.proration_strategy as WorkforceForm["proration_strategy"]) ||
        defaults.proration_strategy,
      enable_advanced_pay_models: defaults.enable_advanced_pay_models,
      enable_statutory_payroll: defaults.enable_statutory_payroll,
    };
  }, [defaults, policyList.data?.effective]);
  const form = useForm<WorkforceForm>({
    resolver: zodResolver(workforceSchema),
    defaultValues: effectiveDefaults,
  });
  useEffect(() => {
    if (!form.formState.isDirty) {
      form.reset(effectiveDefaults);
    }
  }, [effectiveDefaults, form]);
  const values = form.watch();
  const dirty = form.formState.isDirty;

  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<WorkforceForm>[],
    ),
  );

  const orderedWeekdays = useMemo(() => {
    if (values.week_start_day === "6") {
      return [
        WEEKDAY_META[6]!,
        ...WEEKDAY_META.slice(0, 6),
      ];
    }
    return WEEKDAY_META;
  }, [values.week_start_day]);

  const activeDaysSet = new Set(values.work_days_of_week ?? []);
  const restDayNames = orderedWeekdays
    .filter((d) => !activeDaysSet.has(d.index))
    .map((d) => d.short)
    .join(", ");

  const applyPreset = (schedule: WorkforceForm["work_week_schedule"]) => {
    form.setValue("work_week_schedule", schedule, { shouldDirty: true });
    if (schedule === "custom") return;
    const preset = WORK_WEEK_PRESETS[schedule];
    form.setValue("week_start_day", preset.weekStartDay, { shouldDirty: true });
    form.setValue("work_days_of_week", [...preset.days], {
      shouldDirty: true,
      shouldValidate: true,
    });
    const stdDay = Number(form.getValues("standard_hours_per_day"));
    if (Number.isFinite(stdDay) && stdDay > 0) {
      form.setValue(
        "standard_hours_per_week",
        String(Math.round(preset.days.length * stdDay * 100) / 100),
        { shouldDirty: true, shouldValidate: true },
      );
    }
  };

  const toggleWorkday = (dayIndex: number) => {
    const current = new Set(form.getValues("work_days_of_week") ?? []);
    if (current.has(dayIndex)) {
      if (current.size <= 1) return;
      current.delete(dayIndex);
    } else {
      current.add(dayIndex);
    }
    const next = [...current].sort((a, b) => a - b);
    form.setValue("work_days_of_week", next, {
      shouldDirty: true,
      shouldValidate: true,
    });
    form.setValue("work_week_schedule", "custom", { shouldDirty: true });
    const stdDay = Number(form.getValues("standard_hours_per_day"));
    if (Number.isFinite(stdDay) && stdDay > 0) {
      form.setValue(
        "standard_hours_per_week",
        String(Math.round(next.length * stdDay * 100) / 100),
        { shouldDirty: true, shouldValidate: true },
      );
    }
  };

  const syncWeeklyFromDaily = () => {
    const stdDay = Number(form.getValues("standard_hours_per_day"));
    const daysCount = form.getValues("work_days_of_week").length;
    if (Number.isFinite(stdDay) && stdDay > 0 && daysCount > 0) {
      form.setValue(
        "standard_hours_per_week",
        String(Math.round(stdDay * daysCount * 100) / 100),
        { shouldDirty: true, shouldValidate: true },
      );
      form.setValue(
        "half_day_hours_threshold",
        String(Math.round((stdDay / 2) * 100) / 100),
        { shouldDirty: true, shouldValidate: true },
      );
    }
  };

  const maxWeekVal = Number(values.max_hours_per_week);
  const summaryWeekCap =
    Number.isFinite(maxWeekVal) && maxWeekVal > 0
      ? `${maxWeekVal}h/wk max`
      : "No extra weekly cap";

  return (
    <>
    <form
      onSubmit={form.handleSubmit(async (v) => {
        if (hasSplitRisk && !acknowledgeSplitRisk) {
          setSplitError(
            "Acknowledge the split-period payroll warning before saving this effective date.",
          );
          return;
        }
        setSplitError("");
        let savedWarnings: string[] = [];
        const ok = await action.run(async () => {
          const created = await workforcePolicyApi.createVersion(
            store.api,
            context,
            {
              effective_from: effectiveFrom || localCalendarDate(new Date()),
              work_week_schedule: v.work_week_schedule,
              week_start_day: Number(v.week_start_day),
              work_days_of_week: [...v.work_days_of_week].sort((a, b) => a - b),
              standard_hours_per_day: Number(v.standard_hours_per_day),
              standard_hours_per_week: Number(v.standard_hours_per_week),
              overtime_calculation_mode: v.overtime_calculation_mode,
              half_day_hours_threshold: Number(v.half_day_hours_threshold),
              overtime_multiplier: Number(v.overtime_multiplier),
              weekend_overtime_multiplier: Number(
                v.weekend_overtime_multiplier,
              ),
              max_hours_per_day: Number(v.max_hours_per_day),
              max_hours_per_week: Number(v.max_hours_per_week),
              max_hours_enforcement: v.max_hours_enforcement,
              allow_rest_day_logging: v.allow_rest_day_logging,
              team_lead_approval: v.team_lead_approval,
              require_timesheet_approval_for_payroll:
                v.require_timesheet_approval_for_payroll,
              proration_strategy: v.proration_strategy,
              notes: policyNotes.trim(),
            },
          );
          if (
            v.enable_advanced_pay_models !==
              defaults.enable_advanced_pay_models ||
            v.enable_statutory_payroll !== defaults.enable_statutory_payroll
          ) {
            await settingsApi.saveOrganization(
              store.api,
              context,
              organizationPayload(organization, {
                meta_json: {
                  ...(organization.meta_json ?? {}),
                  enable_advanced_pay_models: v.enable_advanced_pay_models,
                  enable_statutory_payroll: v.enable_statutory_payroll,
                },
              }),
            );
          }
          savedWarnings = (created.warnings ?? []).map((w) => w.message);
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "workforce-policies"),
          });
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "workforce-policy"),
          });
        }, ["organization"], "Business default policy version saved.");
        if (ok) {
          setVersionWarnings(savedWarnings);
          setPolicyNotes("");
          setAcknowledgeSplitRisk(false);
          form.reset(v);
        }
      })}
      className="settings-section-stack"
    >
      <UnsavedChangesGuard unsaved={dirty} />
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => workforceLabels[path] ?? path}
        />
      )}

      <InlineAlert tone="info" title="Business defaults">
        <div className="space-y-2 text-xs">
          <p>
            Business defaults apply to all workers using Business defaults.
            Workers with explicit overrides or legacy pinned agreements keep
            their own hours until updated.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {policyList.data?.effective.org_policy_version_number && (
              <Badge tone="brand">
                Version {policyList.data.effective.org_policy_version_number}
              </Badge>
            )}
            <Badge tone="neutral">
              {activeDaysSet.size} working days (Starts{" "}
              {values.week_start_day === "6" ? "Sunday" : "Monday"})
            </Badge>
            <Badge tone="neutral">
              Standard {values.standard_hours_per_day || "8"}h/day ·{" "}
              {values.standard_hours_per_week || "40"}h/wk
            </Badge>
            <Badge tone="neutral">
              Caps: {values.max_hours_per_day || "24"}h/day · {summaryWeekCap}
            </Badge>
            <Badge tone="neutral">
              {values.overtime_multiplier || "1.5"}x OT
            </Badge>
          </div>
          {policyList.data && !policyList.data.timezone_valid && (
            <p className="text-secondary">
              Organization timezone is missing or invalid; UTC is used for
              effective-date checks.
            </p>
          )}
        </div>
      </InlineAlert>
      {policyList.data && !policyList.data.initialized && (
        <InlineAlert tone="warning" title="Policy history not initialized">
          <div className="space-y-2 text-xs">
            <p>
              Versioned business defaults are not active for this organization
              yet. Existing workspace settings are used as fallback, and no
              legacy agreements have been changed.
            </p>
            {canManage(role) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  pending={dryRunLoading}
                  disabled={dryRunLoading || action.pending}
                  onClick={() => void runDryRun()}
                >
                  Preview initialization
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={action.pending || dryRunConflictCount > 0}
                  onClick={() => setConfirmBackfill(true)}
                >
                  Initialize policy history
                </Button>
              </div>
            )}
            {dryRunError && <p className="text-destructive">{dryRunError}</p>}
            {dryRunReport && (
              <div className="space-y-1">
                <p>
                  Dry-run summary (read-only, no changes written):{" "}
                  {dryRunReport.compensations_to_mark_legacy_pinned} agreement(s)
                  would be marked legacy-pinned ·{" "}
                  {dryRunReport.compensations_40h_in_non_40h_org_ids.length}{" "}
                  40h agreement(s) in a non-40h org ·{" "}
                  {dryRunReport.overlapping_compensation_windows.length}{" "}
                  overlapping window(s) ·{" "}
                  {dryRunReport.invalid_date_strings_comp_ids.length} invalid
                  date(s) ·{" "}
                  {dryRunReport.malformed_payroll_employee_ids_json_run_ids.length}{" "}
                  malformed payroll scope(s).
                </p>
                {dryRunConflictCount > 0 && (
                  <p className="text-destructive">
                    Initialization is blocked until overlapping or invalid-date
                    compensation records are resolved in Employees →
                    Compensation &amp; Pay. No records will be modified.
                  </p>
                )}
              </div>
            )}
          </div>
        </InlineAlert>
      )}
      {policyList.data?.initialized &&
        policyList.data.unresolved_conflicts?.has_unresolved_conflicts && (
          <InlineAlert
            tone="warning"
            title="Policy history initialized — unresolved agreement conflicts"
          >
            <div className="space-y-2 text-xs">
              <p>
                Baseline policy history exists, but {unresolvedConflictCount}{" "}
                unresolved overlapping or invalid-date agreement conflict(s) still
                require owner review.
              </p>
              {canManage(role) && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setConflictError("");
                    setConflictsOpen(true);
                  }}
                >
                  Review conflicts ({unresolvedConflictCount})
                </Button>
              )}
            </div>
          </InlineAlert>
        )}
      {backfillNotice && <InlineAlert tone="success">{backfillNotice}</InlineAlert>}
      {versionWarnings.map((msg, i) => (
        <InlineAlert key={i} tone="warning">
          {msg}
        </InlineAlert>
      ))}

      <fieldset disabled={!canManage(role)} className="settings-section-stack">
        <SettingsCard
          settingId="workforce-workweek"
          title="Workweek Calendar & Rest Days"
          description="Set the business week boundary, working days, and rest-day behavior across Timesheets, Leave counting, and Payroll workdays."
        >
          <div className="space-y-4">
            <div className="settings-field-grid">
              <RHFSelect
                control={form.control}
                name="work_week_schedule"
                label="Workweek preset"
                hint="Choosing a regional preset sets working days and week start automatically."
                options={[
                  { value: "mon_fri", label: WORK_WEEK_PRESETS.mon_fri.label },
                  { value: "sun_thu", label: WORK_WEEK_PRESETS.sun_thu.label },
                  { value: "mon_sat", label: WORK_WEEK_PRESETS.mon_sat.label },
                  { value: "sun_fri", label: WORK_WEEK_PRESETS.sun_fri.label },
                  { value: "custom", label: "Custom working days" },
                ]}
                onValueChange={(val) =>
                  applyPreset(val as WorkforceForm["work_week_schedule"])
                }
              />
              <RHFSelect
                control={form.control}
                name="week_start_day"
                label="First day of business week"
                hint="Anchors weekly grids, weekly overtime, and weekly hour caps (Sunday for Gulf Sun–Thu weeks)."
                options={[
                  { value: "0", label: "Monday (ISO standard)" },
                  { value: "6", label: "Sunday (Gulf / Sun–Thu week)" },
                ]}
              />
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium text-foreground">
                Working days ({activeDaysSet.size} active
                {restDayNames ? ` · Rest: ${restDayNames}` : " · 7-day rotation"})
              </div>
              <ButtonGroup label="Working days of week">
                {orderedWeekdays.map((day) => {
                  const active = activeDaysSet.has(day.index);
                  return (
                    <Button
                      key={day.index}
                      type="button"
                      size="sm"
                      variant={active ? "primary" : "secondary"}
                      aria-pressed={active}
                      aria-label={`${day.name} (${active ? "working day" : "rest day"})`}
                      onClick={() => toggleWorkday(day.index)}
                    >
                      {day.short}
                    </Button>
                  );
                })}
              </ButtonGroup>
              {form.formState.errors.work_days_of_week?.message && (
                <p className="text-xs text-destructive">
                  {form.formState.errors.work_days_of_week.message}
                </p>
              )}
            </div>

            <RHFCheckbox
              control={form.control}
              name="allow_rest_day_logging"
              label="Allow workers to log hours on rest days"
              hint="When turned off, workers receive a validation block on rest days while administrators can still record approved exceptions."
            />
          </div>
        </SettingsCard>

        <SettingsCard
          settingId="workforce-hours-caps"
          title="Standard Hours & Maximum Caps"
          description="Define regular daily/weekly thresholds for overtime split and hard or overridable upper bounds for timesheet entry."
        >
          <div className="space-y-4">
            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="standard_hours_per_day"
                label="Standard hours per day"
                hint="Hours above this trigger daily overtime unless overridden by a worker agreement."
                inputProps={{ placeholder: "8" }}
              />
              <RHFField
                control={form.control}
                name="standard_hours_per_week"
                label="Standard hours per week"
                hint="Baseline weekly hours for full-time salary conversion and weekly overtime."
                inputProps={{ placeholder: "40" }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={syncWeeklyFromDaily}
              >
                Sync weekly &amp; half-day from {activeDaysSet.size} active days
              </Button>
            </div>

            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="max_hours_per_day"
                label="Maximum hours per day"
                hint="Combined hours across all projects on one date (1–24h)."
                inputProps={{ placeholder: "12" }}
              />
              <RHFField
                control={form.control}
                name="max_hours_per_week"
                label="Maximum hours per week"
                hint="Optional weekly ceiling across all projects (0 = no extra weekly cap)."
                inputProps={{ placeholder: "60" }}
              />
            </div>

            <div className="settings-field-grid">
              <RHFSelect
                control={form.control}
                name="max_hours_enforcement"
                label="Cap enforcement policy"
                hint="Workers are always blocked above configured caps; overrides require a reason and audit event."
                options={[
                  {
                    value: "hard_block",
                    label: "Strict block for everyone above cap",
                  },
                  {
                    value: "admin_override",
                    label:
                      "Block workers; allow owner/admin override with reason",
                  },
                ]}
              />
              <RHFField
                control={form.control}
                name="half_day_hours_threshold"
                label="Half-day threshold (hours)"
                hint="Minimum hours for a 0.5 day credit in daily-wage payroll."
                inputProps={{ placeholder: "4" }}
              />
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          settingId="workforce-overtime"
          title="Overtime Multipliers & Approval Policies"
          description="Default multipliers and team-lead sign-off rules snapshotted onto submitted and approved timesheets."
        >
          <div className="space-y-4">
            <div className="settings-field-grid">
              <RHFSelect
                control={form.control}
                name="overtime_calculation_mode"
                label="Overtime trigger mode"
                hint="Controls how new timesheets split regular and overtime hours."
                options={[
                  {
                    value: "daily",
                    label: "Daily threshold (hours above standard day)",
                  },
                  {
                    value: "weekly",
                    label: "Weekly threshold (hours above standard week)",
                  },
                  {
                    value: "both",
                    label: "Daily and weekly (stricter limit applies)",
                  },
                ]}
              />
              <RHFSelect
                control={form.control}
                name="proration_strategy"
                label="Mid-period salary proration"
                hint="Controls how salaried wages prorate across mid-period hires, exits, or schedule transitions."
                options={[
                  {
                    value: "NONE",
                    label: "No automatic proration (full period unless split)",
                  },
                  {
                    value: "SCHEDULED_WORKING_DAYS",
                    label: "Scheduled working days",
                  },
                  {
                    value: "CALENDAR_DAYS",
                    label: "Calendar days",
                  },
                  {
                    value: "FIXED_DIVISOR",
                    label: "Fixed 30-day divisor",
                  },
                  {
                    value: "SCHEDULED_WORKING_HOURS",
                    label: "Scheduled working hours",
                  },
                ]}
              />
              <RHFField
                control={form.control}
                name="overtime_multiplier"
                label="Overtime multiplier"
                hint="Applied to hourly cost and overtime pay (e.g. 1.25, 1.5, 2.0)."
                inputProps={{ placeholder: "1.5" }}
              />
            </div>

            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="weekend_overtime_multiplier"
                label="Rest-day / weekend multiplier"
                hint="Applied when logging approved hours on organization rest days."
                inputProps={{ placeholder: "2.0" }}
              />
            </div>

            <RHFCheckbox
              control={form.control}
              name="team_lead_approval"
              label="Let team leads approve their team's timesheets"
              hint="A worker who has people reporting to them can approve or reject those people's submitted hours from My timesheet."
            />
            <RHFCheckbox
              control={form.control}
              name="require_timesheet_approval_for_payroll"
              label="Flag unapproved timesheets during payroll calculation"
              hint="Surface exception warnings on payroll runs when submitted entries await approval."
            />

            <details className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Advanced pay models &amp; statutory compliance
              </summary>
              <div className="mt-3 space-y-3">
                <RHFCheckbox
                  control={form.control}
                  name="enable_advanced_pay_models"
                  label="Enable advanced pay models"
                  hint="Unlocks Piece rate, Project fixed, Commission, Hybrid, Per shift, and Monthly hourly-prorated in Employee Compensation."
                />
                <RHFCheckbox
                  control={form.control}
                  name="enable_statutory_payroll"
                  label="Enable statutory payroll rules"
                  hint="Automatically calculates India (EPF, ESI, PT) or UAE (Gratuity provision, GPSSA) based on organization jurisdiction and reports them in Payroll Reports."
                />
              </div>
            </details>
          </div>
        </SettingsCard>

        <SettingsCard
          settingId="workforce-effective-date"
          title="Policy Effective Timing"
          description="Routine changes apply immediately from the current workweek boundary. Schedule a future date only when planning ahead."
        >
          <div className="space-y-4">
            <Checkbox
              checked={scheduleFuture}
              onCheckedChange={setScheduleFuture}
              label="Schedule this change for a future date"
            />
            {scheduleFuture && (
              <div className="settings-field-grid">
                <div className="space-y-1">
                  <label
                    htmlFor="workforce-policy-effective-from"
                    className="text-sm font-medium text-foreground"
                  >
                    Effective from
                  </label>
                  <DateField
                    id="workforce-policy-effective-from"
                    value={effectiveFrom}
                    onValueChange={(next) => {
                      setEffectiveFrom(next);
                      setAcknowledgeSplitRisk(false);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="workforce-policy-notes"
                    className="text-sm font-medium text-foreground"
                  >
                    Change note
                  </label>
                  <Input
                    id="workforce-policy-notes"
                    type="text"
                    value={policyNotes}
                    onChange={(e) => setPolicyNotes(e.target.value)}
                    placeholder="Optional note explaining this change"
                  />
                </div>
              </div>
            )}
          </div>
          {(hasSplitRisk || splitAssessmentLimited) && (
            <div className="pt-3 space-y-2">
              <InlineAlert
                tone={knownSplitPeriods.length > 0 ? "warning" : "info"}
                title={
                  knownSplitPeriods.length > 0
                    ? "Known payroll period conflict"
                    : "Payroll period check limited"
                }
              >
                <div className="space-y-1 text-xs">
                  {knownSplitPeriods.length > 0 && (
                    <>
                      <p>
                        This change may prevent payroll calculation for a period
                        that includes both policy versions until split-period
                        calculation is supported.
                      </p>
                      <p>
                        Known overlapping payroll run(s) split by{" "}
                        <strong>{effectiveFrom}</strong>:{" "}
                        {knownSplitPeriods
                          .map(
                            (p) =>
                              `${p.run_number} (${p.status}, ${p.period_start} to ${p.period_end})`,
                          )
                          .join("; ")}
                        .
                      </p>
                    </>
                  )}
                  {splitAssessmentLimited && (
                    <p className="text-secondary">
                      {policyList.data?.open_payroll_periods_truncated
                        ? "Only the first 50 open/recent payroll runs were checked; additional runs may also be affected."
                        : "Payroll period assessment is unavailable right now; verify existing payroll runs manually."}
                    </p>
                  )}
                </div>
              </InlineAlert>
              {hasSplitRisk && canManage(role) && (
                <Checkbox
                  checked={acknowledgeSplitRisk}
                  onCheckedChange={setAcknowledgeSplitRisk}
                  label="I understand this effective date may block payroll calculation for a split period"
                />
              )}
            </div>
          )}
        </SettingsCard>
      </fieldset>

      {(splitError || action.error) && (
        <InlineAlert tone="error">{splitError || action.error}</InlineAlert>
      )}

      <SettingsFormActions
        dirty={dirty}
        status={
          action.pending
            ? "Saving…"
            : action.error
              ? "Save failed"
              : dirty
                ? "Unsaved changes"
                : action.notice || "No unsaved changes"
        }
      >
        {canManage(role) && (
          <>
            <Button
              type="submit"
              pending={action.pending}
              disabled={
                action.pending || (hasSplitRisk && !acknowledgeSplitRisk)
              }
            >
              {action.pending ? "Saving…" : "Save changes"}
            </Button>
            {dirty && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => form.reset(effectiveDefaults)}
              >
                Discard
              </Button>
            )}
          </>
        )}
      </SettingsFormActions>
    </form>

    {policyList.data && policyList.data.versions.length > 0 && (
      <div className="pt-4">
        <SettingsCard
          settingId="workforce-policy-versions"
          title="Policy Version History"
          description="Active, scheduled, superseded, and cancelled business default versions."
        >
          <DataTable<OrgPolicyVersion>
            mode="client"
            variant="embedded"
            label="Workforce policy versions"
            data={policyList.data.versions}
            getRowId={(r) => String(r.id)}
            columns={[
              tableTokenColumn({
                id: "version",
                header: "Version",
                cell: ({ row }) => `v${row.original.version_number}`,
              }),
              tableTokenColumn({
                id: "lifecycle",
                header: "Status",
                cell: ({ row }) => (
                  <Badge
                    tone={
                      row.original.lifecycle === "ACTIVE"
                        ? "success"
                        : row.original.lifecycle === "SCHEDULED"
                          ? "info"
                          : "neutral"
                    }
                  >
                    {row.original.lifecycle}
                  </Badge>
                ),
              }),
              tableTokenColumn({
                id: "window",
                header: "Effective window",
                cell: ({ row }) => (
                  <span>
                    <DateText value={row.original.effective_from} />
                    {" → "}
                    {row.original.effective_to ? (
                      <DateText value={row.original.effective_to} />
                    ) : (
                      "Ongoing"
                    )}
                  </span>
                ),
              }),
              tableTextColumn({
                id: "hours",
                header: "Hours",
                cell: ({ row }) =>
                  `${row.original.standard_hours_per_day}h/day · ${row.original.standard_hours_per_week}h/wk (${row.original.overtime_calculation_mode})`,
              }),
              tableTokenColumn({
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) =>
                  canManage(role) && row.original.lifecycle === "SCHEDULED" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={action.pending}
                      onClick={() => {
                        void action.run(async () => {
                          await workforcePolicyApi.cancelVersion(
                            store.api,
                            context,
                            row.original.id,
                          );
                          await queryClient.invalidateQueries({
                            queryKey: queryKey(context, "workforce-policies"),
                          });
                        }, ["organization"], "Scheduled policy version cancelled.");
                      }}
                    >
                      Cancel
                    </Button>
                  ) : null,
              }),
            ]}
          />
        </SettingsCard>
      </div>
    )}

    <ConfirmDialog
      open={confirmBackfill}
      onOpenChange={setConfirmBackfill}
      title="Initialize policy history"
      description="Seed v1 from current workspace settings and mark unclassified worker agreements as legacy-pinned? Existing 40-hour values and historical payroll records are never converted or recalculated."
      confirmLabel="Initialize policy history"
      destructive={false}
      onConfirm={async () => {
        setBackfillNotice("");
        const ok = await action.run(async () => {
          const res = await workforcePolicyApi.executeBackfill(
            store.api,
            context,
          );
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "workforce-policies"),
          });
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "workforce-policy"),
          });
          const warningsNote =
            res.warning_40h_in_non_40h_org_count || res.malformed_payroll_scope_count
              ? ` Review notices: ${res.warning_40h_in_non_40h_org_count ?? 0} 40h agreement(s) in non-40h org, ${res.malformed_payroll_scope_count ?? 0} malformed payroll scope(s).`
              : "";
          setBackfillNotice(
            `Policy history initialized (${res.org_seeded ? "baseline v1 seeded" : "baseline already existed"}, ${res.compensations_marked_legacy_pinned} agreement(s) marked legacy-pinned).${warningsNote}`,
          );
        }, ["organization"]);
        if (ok) {
          setConfirmBackfill(false);
          setDryRunReport(null);
        }
      }}
    />

    <div className="pt-4">
      <SettingsCard
        settingId="workforce-schedules"
        title="Work Schedule Templates"
        description="Define reusable 5-day, 6-day, or custom schedules for different worker teams while keeping organization defaults as the baseline."
      >
        <div className="space-y-3">
          {(schedulesQuery.data?.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">
              No custom schedule templates yet. All workers inherit your Business defaults above.
            </p>
          ) : (
            <div className="divide-y rounded-md border">
              {(schedulesQuery.data ?? []).map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                >
                  <div>
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {s.work_days_of_week.length} days/wk · {s.standard_hours_per_day}h/day ·{" "}
                      {s.standard_hours_per_week}h/wk · {s.overtime_multiplier}x OT
                    </div>
                  </div>
                  {canManage(role) && (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setEditingScheduleId(s.id);
                          setSchedName(s.name);
                          setSchedPreset(
                            (s.work_week_schedule as WorkforceForm["work_week_schedule"]) ||
                              "mon_fri",
                          );
                          setSchedStdDay(String(s.standard_hours_per_day));
                          setSchedOtMult(String(s.overtime_multiplier));
                          setSchedEffFrom("");
                          setScheduleDialogOpen(true);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          void action.run(async () => {
                            await workforcePolicyApi.deleteSchedule(store.api, context, s.id);
                            await queryClient.invalidateQueries({
                              queryKey: queryKey(context, "org-schedules"),
                            });
                          }, ["organization"]);
                        }}
                      >
                        Archive
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {canManage(role) && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditingScheduleId(null);
                setSchedName("");
                setSchedPreset("mon_sat");
                setSchedStdDay("8");
                setSchedOtMult("1.5");
                setSchedEffFrom("");
                setScheduleDialogOpen(true);
              }}
            >
              Add schedule template
            </Button>
          )}
        </div>
      </SettingsCard>
    </div>

    <FormDialog
      open={scheduleDialogOpen}
      onOpenChange={setScheduleDialogOpen}
      title={editingScheduleId ? "Edit schedule template" : "New schedule template"}
      description="Changes create a new effective-dated revision so historical payroll runs stay unchanged."
      submitLabel={editingScheduleId ? "Save revision" : "Create schedule"}
      pending={action.pending}
      submitDisabled={action.pending || !schedName.trim()}
      onSubmit={async (e) => {
        e.preventDefault();
        const preset =
          schedPreset === "custom"
            ? WORK_WEEK_PRESETS.mon_fri
            : WORK_WEEK_PRESETS[schedPreset];
        const stdDay = Math.max(1, Number(schedStdDay) || 8);
        const otMult = Math.max(1, Number(schedOtMult) || 1.5);
        const body = {
          name: schedName.trim(),
          ...(schedEffFrom ? { effective_from: schedEffFrom } : {}),
          work_week_schedule: schedPreset,
          week_start_day: Number(preset.weekStartDay),
          work_days_of_week: [...preset.days],
          standard_hours_per_day: stdDay,
          standard_hours_per_week: Math.round(stdDay * preset.days.length * 100) / 100,
          overtime_calculation_mode: "daily",
          half_day_hours_threshold: Math.round((stdDay / 2) * 100) / 100,
          overtime_multiplier: otMult,
          weekend_overtime_multiplier: otMult,
          allow_rest_day_logging: true,
        };
        const ok = await action.run(async () => {
          if (editingScheduleId) {
            await workforcePolicyApi.updateSchedule(
              store.api,
              context,
              editingScheduleId,
              body,
            );
          } else {
            await workforcePolicyApi.createSchedule(store.api, context, body);
          }
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "org-schedules"),
          });
        }, ["organization"]);
        if (ok) {
          setScheduleDialogOpen(false);
        }
      }}
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <label className="text-xs font-medium">Schedule name</label>
          <Input
            value={schedName}
            onChange={(e) => setSchedName(e.target.value)}
            placeholder="e.g. Site 6-Day Crew"
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium">Workweek preset</label>
            <Select
              value={schedPreset}
              onChange={(e) =>
                setSchedPreset(
                  e.target.value as WorkforceForm["work_week_schedule"],
                )
              }
            >
              <option value="mon_fri">{WORK_WEEK_PRESETS.mon_fri.label}</option>
              <option value="sun_thu">{WORK_WEEK_PRESETS.sun_thu.label}</option>
              <option value="mon_sat">{WORK_WEEK_PRESETS.mon_sat.label}</option>
              <option value="sun_fri">{WORK_WEEK_PRESETS.sun_fri.label}</option>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Standard hours / day</label>
            <Input
              type="number"
              step="0.5"
              value={schedStdDay}
              onChange={(e) => setSchedStdDay(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Overtime multiplier</label>
            <Input
              type="number"
              step="0.1"
              value={schedOtMult}
              onChange={(e) => setSchedOtMult(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Effective from (optional)</label>
            <DateField value={schedEffFrom} onValueChange={setSchedEffFrom} />
          </div>
        </div>
      </div>
    </FormDialog>

    {modules.includes("payroll") && (
      <div className="pt-4">
        <SettingsCard
          settingId="workforce-pay-rate-rules"
          title="Hierarchical Pay Rate Rules"
          description="Set hourly and overtime overrides by worker, project, trade role, or job site."
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">
              Applies automatically when calculating timesheet costing and payroll runs.
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setRulesOpen(true)}
            >
              Manage pay rate rules
            </Button>
          </div>
        </SettingsCard>
        <PayRateRulesDialog open={rulesOpen} onOpenChange={setRulesOpen} />
      </div>
    )}
    <FormDialog
      open={conflictsOpen}
      onOpenChange={setConflictsOpen}
      title="Resolve overlapping compensation agreements"
      description="Compare overlapping agreements side-by-side, review affected payroll runs, and choose an explicit boundary correction."
      submitLabel="Apply resolution"
      pending={action.pending}
      submitDisabled={
        action.pending ||
        !conflictsQuery.data?.length ||
        !conflictReason.trim()
      }
      error={conflictError || undefined}
      onSubmit={async (e) => {
        e.preventDefault();
        const first = conflictsQuery.data?.[0];
        if (!first) return;
        if (!conflictReason.trim()) {
          setConflictError("Please enter an audit reason.");
          return;
        }
        setConflictError("");
        const ok = await action.run(async () => {
          await employeesApi.resolveCompensationConflict(store.api, context, {
            older_id: first.older.id,
            newer_id: first.newer.id,
            strategy: conflictStrategy,
            reason: conflictReason.trim(),
          });
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "compensation-conflicts"),
          });
          await queryClient.invalidateQueries({
            queryKey: queryKey(context, "workforce-policies"),
          });
        }, ["employees"]);
        if (ok) {
          setConflictReason("");
          if ((conflictsQuery.data?.length ?? 0) <= 1) {
            setConflictsOpen(false);
          }
        }
      }}
    >
      {conflictsQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading conflicts…</p>
      ) : !conflictsQuery.data?.length ? (
        <p className="text-sm text-muted-foreground">
          All overlapping compensation agreement conflicts have been resolved.
        </p>
      ) : (
        (() => {
          const item = conflictsQuery.data[0]!;
          return (
            <div className="space-y-4 text-sm">
              <div className="font-medium">
                {item.employee_name} — Overlap from{" "}
                <DateText value={item.overlap_start} />
                {item.overlap_end ? (
                  <>
                    {" "}
                    to <DateText value={item.overlap_end} />
                  </>
                ) : (
                  " (ongoing)"
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-md border p-3 space-y-1">
                  <div className="text-xs font-semibold text-muted-foreground">
                    Older agreement #{item.older.id}
                  </div>
                  <div>{item.older.pay_type.replaceAll("_", " ")}</div>
                  <div>
                    <MoneyText
                      minor={item.older.rate_minor}
                      currency={item.older.currency}
                    />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {item.older.effective_from} →{" "}
                    {item.older.effective_to || "ongoing"}
                  </div>
                </div>
                <div className="rounded-md border p-3 space-y-1">
                  <div className="text-xs font-semibold text-muted-foreground">
                    Newer agreement #{item.newer.id}
                  </div>
                  <div>{item.newer.pay_type.replaceAll("_", " ")}</div>
                  <div>
                    <MoneyText
                      minor={item.newer.rate_minor}
                      currency={item.newer.currency}
                    />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {item.newer.effective_from} →{" "}
                    {item.newer.effective_to || "ongoing"}
                  </div>
                </div>
              </div>
              {item.affected_locked_runs.length > 0 && (
                <InlineAlert tone="warning" title="Locked payroll runs in overlap">
                  <p className="text-xs">
                    {item.affected_locked_runs
                      .map((r) => `${r.run_number} (${r.status})`)
                      .join(", ")}
                    . Boundary changes affecting locked runs are blocked.
                  </p>
                </InlineAlert>
              )}
              {item.affected_draft_runs.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Draft/calculated runs in overlap:{" "}
                  {item.affected_draft_runs
                    .map((r) => `${r.run_number} (${r.status})`)
                    .join(", ")}
                  .
                </p>
              )}
              <div className="space-y-1">
                <label className="text-xs font-medium">Resolution option</label>
                <Select
                  value={conflictStrategy}
                  onChange={(e) =>
                    setConflictStrategy(
                      e.target.value as
                        | "CLOSE_OLDER"
                        | "ADJUST_NEWER"
                        | "ARCHIVE_OLDER"
                        | "ARCHIVE_NEWER",
                    )
                  }
                >
                  <option value="CLOSE_OLDER">
                    {item.proposed_close_older_effective_to
                      ? `Close older agreement on ${item.proposed_close_older_effective_to}`
                      : "Close older agreement before newer starts"}
                  </option>
                  <option value="ADJUST_NEWER">
                    {item.proposed_adjust_newer_effective_from
                      ? `Start newer agreement on ${item.proposed_adjust_newer_effective_from}`
                      : "Adjust newer agreement start date"}
                  </option>
                  <option value="ARCHIVE_OLDER">
                    {`Archive older agreement #${item.older.id} as duplicate`}
                  </option>
                  <option value="ARCHIVE_NEWER">
                    {`Archive newer agreement #${item.newer.id} as duplicate`}
                  </option>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Audit reason</label>
                <Input
                  value={conflictReason}
                  onChange={(e) => setConflictReason(e.target.value)}
                  placeholder="Why is this boundary correction accurate?"
                />
              </div>
            </div>
          );
        })()
      )}
    </FormDialog>
    </>
  );
}
