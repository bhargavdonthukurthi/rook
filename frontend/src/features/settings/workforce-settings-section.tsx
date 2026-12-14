import { useMemo, useState } from "react";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Badge,
  Button,
  ButtonGroup,
  FormErrorSummary,
  InlineAlert,
  RHFField,
  RHFSelect,
  RHFCheckbox,
} from "../../design-system";
import { SettingsCard, SettingsFormActions } from "../../layouts";
import { PayRateRulesDialog } from "../payroll/public";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { mapFormError } from "../../auth/form-errors";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import {
  WORK_WEEK_PRESETS,
  organizationPayload,
  workforceDefaults,
  workforcePatch,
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

export function WorkforceSettingsSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const [rulesOpen, setRulesOpen] = useState(false);
  const defaults = useMemo(
    () => workforceDefaults(organization),
    [organization],
  );
  const form = useForm<WorkforceForm>({
    resolver: zodResolver(workforceSchema),
    defaultValues: defaults,
  });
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
        if (
          await action.run(
            () =>
              settingsApi.saveOrganization(
                store.api,
                context,
                organizationPayload(organization, workforcePatch(v)),
              ),
            ["organization"],
          )
        ) {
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

      <InlineAlert tone="info" title="Active timesheet & payroll policy">
        <div className="flex flex-wrap items-center gap-2 text-xs">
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
      </InlineAlert>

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
          </div>
        </SettingsCard>
      </fieldset>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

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
              disabled={action.pending}
            >
              {action.pending ? "Saving…" : "Save changes"}
            </Button>
            {dirty && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => form.reset(defaults)}
              >
                Discard
              </Button>
            )}
          </>
        )}
      </SettingsFormActions>
    </form>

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
    </>
  );
}
