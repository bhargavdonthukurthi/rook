import { localCalendarDate } from "../../domain/dates";
import { useId, useRef, useState } from "react";
import { useForm, useFieldArray, useWatch } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateField,
  DateText,
  ButtonGroup,
  Dialog,
  DialogClose,
  FilterField,
  MoneyText,
  StatusBadge,
  RHFField,
  RHFSelect,
  RHFCheckbox,
  RHFTextarea,
  Select,
  InlineAlert,
  DetailPanel,
  RowActions,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { Plus, Pencil, Trash2 } from "lucide-react";
import { FormSection } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import "./employees.css";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { employeesApi } from "../../api/employees";
import { workforcePolicyApi } from "../../api/workforce-policy";
import { PayGroupsManager } from "./pay-groups-manager";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployeeResource, workforceResources } from "./hooks";
import {
  activeCompensation,
  automaticCostingSupportIssue,
  currencyChoices,
  compensationWindow,
  compensationDefaults,
  compensationPayload,
  compensationRevisionDefaults,
  compensationFormSchema,
  isSupportedNewPayType,
  isSupportedTimesheetCostPayType,
  overtimeBasisMinor,
  payrollSupportIssue,
  payTypeInfo,
  payTypeLabel,
  ADVANCED_PAY_TYPES,
  SUPPORTED_NEW_PAY_TYPES,
  unsupportedDailyOptionReason,
  type Compensation,
  type CompensationForm,
} from "./model";
import { exponentForCurrency, fromMinor, toMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
/** A component named like the base pay is paid on top of the rate, so flag it before it is paid twice. */
const looksLikeBasePay = (name?: string, amount?: string) =>
  Number(amount) > 0 &&
  /^(basic( salary| pay)?|base( salary| pay| rate)?|salary|(monthly|hourly|daily) (rate|salary))$/i.test(
    (name ?? "").trim(),
  );
const options = (values: readonly string[]) =>
  [...new Set(values)].map((value) => ({
    value,
    label: value.replaceAll("_", " "),
  }));
export function CompensationDialog({
  employeeId,
  current,
  carryFrom,
  rows,
  close,
}: {
  employeeId: number;
  current?: Compensation;
  carryFrom?: Compensation;
  rows: Compensation[];
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useResourceAction();
  const formId = useId();
  const [managingGroups, setManagingGroups] = useState(false);
  const [scheduleId, setScheduleId] = useState<string>(
    current?.schedule_id
      ? String(current.schedule_id)
      : carryFrom?.schedule_id
        ? String(carryFrom.schedule_id)
        : "",
  );
  const schedulesQuery = useQuery({
    queryKey: queryKey(context, "org-schedules"),
    queryFn: ({ signal }) => workforcePolicyApi.listSchedules(store.api, context, signal),
    retry: false,
  });
  const form = useForm<CompensationForm>({
    resolver: zodResolver(compensationFormSchema),
    defaultValues: current
      ? compensationDefaults(current, organization.currency)
      : carryFrom
        ? compensationRevisionDefaults(carryFrom, organization.currency)
        : compensationDefaults(undefined, organization.currency),
  });
  const fields = useFieldArray({ control: form.control, name: "components" });
  const values = useWatch({ control: form.control });
  const payType = values.pay_type?.toLowerCase() ?? "";
  const info = payTypeInfo[payType];
  const isLegacyUnsupported = !isSupportedNewPayType(payType);
  const dailyIssue =
    payType === "daily"
      ? unsupportedDailyOptionReason(
          {
            daily_method: values.daily_method,
            daily_full_threshold: values.daily_full_threshold,
            daily_half_threshold: values.daily_half_threshold,
          },
          Number(values.standard_hours_per_day) || 8,
        )
      : null;
  const needsCostOverride =
    isSupportedNewPayType(payType) && !isSupportedTimesheetCostPayType(payType);
  const advancedPayEnabled = Boolean(
    organization.meta_json?.enable_advanced_pay_models,
  );
  const payTypeOptions = [
    ...(current &&
    !isSupportedNewPayType(current.pay_type) &&
    !(
      advancedPayEnabled &&
      ADVANCED_PAY_TYPES.includes(
        current.pay_type as (typeof ADVANCED_PAY_TYPES)[number],
      )
    )
      ? [
          {
            value: current.pay_type,
            label: `${payTypeLabel(current.pay_type)} (legacy — not supported)`,
          },
        ]
      : []),
    ...SUPPORTED_NEW_PAY_TYPES.map((value) => ({
      value,
      label: payTypeLabel(value),
    })),
    ...(advancedPayEnabled
      ? ADVANCED_PAY_TYPES.map((value) => ({
          value,
          label: payTypeLabel(value),
        }))
      : []),
  ];
  const exp = exponentForCurrency(values.currency || organization.currency);
  const basisMinor = overtimeBasisMinor(
    payType ?? "",
    toMinor(Number(values.rate) || 0, exp),
    Number(values.standard_hours_per_week) || 40,
  );
  const overtimeMode = values.overtime_mode ?? "multiplier";
  const setOvertimeMode = (mode: "multiplier" | "fixed") => {
    form.setValue("overtime_mode", mode, { shouldDirty: true });
    // Start the fixed rate from what the multiplier currently pays, so switching never loses the figure.
    if (mode === "fixed" && basisMinor)
      form.setValue(
        "overtime_rate",
        String(
          fromMinor(
            Math.round(basisMinor * (Number(values.overtime_multiplier) || 0)),
            exp,
          ),
        ),
        { shouldDirty: true },
      );
  };
  const window = compensationWindow(
    rows,
    values.effective_from ?? "",
    values.effective_to || null,
    current?.id,
  );
  const groups = useQuery({
    queryKey: queryKey(context, "pay-groups"),
    queryFn: ({ signal }) => employeesApi.payGroups(store.api, context, signal),
    retry: false,
  });
  const orgPolicy = useQuery({
    queryKey: queryKey(
      context,
      "workforce-policy",
      "org",
      values.effective_from || "today",
    ),
    queryFn: ({ signal }) =>
      workforcePolicyApi.effective(
        store.api,
        context,
        { date: values.effective_from || undefined },
        signal,
      ),
    retry: false,
  });
  const whBasis = values.working_hours_basis ?? "INHERIT_ORG";
  const otBasis = values.overtime_rates_basis ?? "INHERIT_ORG";
  const orgHours = orgPolicy.data?.working_hours;
  const orgWorkDaysCount =
    orgPolicy.data?.workweek.work_days_of_week.length ?? 5;
  const workerDay = Number(values.standard_hours_per_day) || 8;
  const workerWeek = Number(values.standard_hours_per_week) || 40;
  const scheduledExceedsWeekly =
    whBasis !== "INHERIT_ORG" && orgWorkDaysCount * workerDay > workerWeek + 1e-6;
  const overlappingOpenPrior =
    !current &&
    values.effective_from &&
    rows.filter(
      (r) =>
        r.status?.toUpperCase() !== "CANCELLED" &&
        !r.effective_to &&
        r.effective_from < values.effective_from!,
    ).length === 1
      ? rows.find(
          (r) =>
            r.status?.toUpperCase() !== "CANCELLED" &&
            !r.effective_to &&
            r.effective_from < values.effective_from!,
        )
      : undefined;
  return (
    <Dialog
      open
      size="lg"
      title={
        managingGroups
          ? "Manage pay groups"
          : current
            ? "Edit compensation revision"
            : carryFrom
              ? "New revision (policy carried forward)"
              : "Add compensation revision"
      }
      description={
        managingGroups
          ? "Grouping labels for reference only — they do not control working hours or overtime."
          : "Effective pay agreement and all components."
      }
      dirty={!managingGroups && form.formState.isDirty}
      onOpenChange={(open) => {
        if (open) return;
        setManagingGroups(false);
        if (!action.pending) close();
      }}
      footer={
        managingGroups ? null : (
          <>
            <DialogClose>
              <Button variant="secondary" disabled={action.pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              pending={action.pending}
              disabled={
                (!!window.error && !values.close_previous_open) ||
                (whBasis === "INHERIT_ORG" && orgPolicy.isError)
              }
            >
              Save revision
            </Button>
          </>
        )
      }
    >
      <UnsavedChangesGuard unsaved={form.formState.isDirty} />
      {/*
        The compensation form stays mounted (hidden) while the pay-group manager is
        visible so unsaved edits survive the round-trip; the manager mounts fresh on
        every entry so its inner form/confirm state never goes stale.
      */}
      <form
        id={formId}
        noValidate
        hidden={managingGroups}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.pending) return;
          void form.handleSubmit(async (v) => {
            if (window.error && !v.close_previous_open) {
              form.setError("effective_from", { message: window.error });
              return;
            }
            await action.run(async () => {
              await employeesApi.saveCompensation(
                store.api,
                context,
                employeeId,
                {
                  ...compensationPayload(v, current),
                  schedule_id: scheduleId ? Number(scheduleId) : null,
                } as Parameters<typeof employeesApi.saveCompensation>[3],
                current?.id,
              );
              if (store.isCurrent(context)) {
                form.reset(v);
                close();
              }
            }, workforceResources);
          })(event);
        }}
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <div className="field-stack">
        <FormSection title="Pay">
          <div className="field-grid">
            <div className="field-grid-wide">
              <RHFSelect
                control={form.control}
                name="pay_type"
                label="How is this person paid?"
                hint={info?.help}
                options={payTypeOptions}
              />
            </div>
            <RHFSelect
              control={form.control}
              name="currency"
              label="Currency"
              options={currencyChoices(
                current?.currency || organization.currency,
              )}
            />
            <RHFField
              control={form.control}
              name="rate"
              label={info?.rateLabel ?? "Base rate"}
              hint={info ? `Per ${info.unit}` : undefined}
            />
            {isLegacyUnsupported && (
              <div className="field-grid-wide">
                <InlineAlert
                  tone="warning"
                  title="Payroll and automatic timesheet costing not supported"
                >
                  This legacy arrangement remains readable, but payroll is
                  blocked and this agreement cannot provide an automatic
                  timesheet cost basis. Switch to a supported pay type before
                  running new payroll. Timesheets need an effective project or
                  site override for this worker, an assignment cost override, or
                  an owner/admin manual cost rate.
                </InlineAlert>
              </div>
            )}
            {needsCostOverride && (
              <div className="field-grid-wide">
                <InlineAlert
                  tone="warning"
                  title="Timesheet costing: needs an explicit rate"
                >
                  {payType === "commission"
                    ? "Payroll: supported (fixed base plus extra pay; not linked to sales). "
                    : "Payroll: supported (fixed base plus overtime and extra pay). "}
                  This agreement cannot provide an automatic timesheet cost
                  basis, so timesheets need an effective project or site rate
                  override for this worker, an assignment cost override, or an
                  owner/admin manual cost rate.
                </InlineAlert>
              </div>
            )}
            {payType === "monthly_with_lop" && (
              <RHFSelect
                control={form.control}
                name="lop_divisor"
                label="Unpaid leave: divide salary by"
                options={options([
                  String(values.lop_divisor),
                  "period_workdays",
                  "30",
                  "26",
                  "22",
                  "20",
                ])}
              />
            )}
            {payType === "daily" && (
              <div className="field-grid-wide">
                {dailyIssue ? (
                  <InlineAlert tone="warning" title="Unsupported daily option">
                    <p>{dailyIssue}</p>
                    <p>
                      Saved values: method{" "}
                      <strong>{values.daily_method || "THRESHOLD"}</strong>
                      {values.daily_full_threshold
                        ? `, full day ${values.daily_full_threshold}h`
                        : ""}
                      {values.daily_half_threshold
                        ? `, half day ${values.daily_half_threshold}h`
                        : ""}
                      . Unrelated edits preserve these values unchanged.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        form.setValue("daily_method", "THRESHOLD", {
                          shouldDirty: true,
                        });
                        form.setValue("daily_full_threshold", "", {
                          shouldDirty: true,
                        });
                        form.setValue("daily_half_threshold", "", {
                          shouldDirty: true,
                        });
                      }}
                    >
                      Switch to supported Threshold mode
                    </Button>
                  </InlineAlert>
                ) : (
                  <InlineAlert tone="info" title="Daily payroll uses Threshold mode">
                    Full day uses standard hours per day; half day uses half
                    (minimum 0.5h). Proportional and custom threshold options
                    are not available until implemented.
                  </InlineAlert>
                )}
              </div>
            )}
            {payType === "shift" && values.night_shift_rate && (
              <div className="field-grid-wide">
                <p className="text-secondary">
                  Saved legacy night shift rate:{" "}
                  <MoneyText
                    minor={toMinor(Number(values.night_shift_rate) || 0, exp)}
                    currency={values.currency ?? ""}
                  />{" "}
                  (not applied by calculations; preserved until switched to a
                  supported mode).
                </p>
              </div>
            )}
          </div>
        </FormSection>

        <FormSection
          title="Working hours & overtime policy"
          description="Choose whether this worker follows business defaults or uses an explicit effective-dated arrangement."
        >
          <ButtonGroup label="Working hours basis">
            <Button
              type="button"
              variant="secondary"
              aria-pressed={whBasis === "INHERIT_ORG"}
              onClick={() =>
                form.setValue("working_hours_basis", "INHERIT_ORG", {
                  shouldDirty: true,
                })
              }
            >
              Use business defaults
            </Button>
            <Button
              type="button"
              variant="secondary"
              aria-pressed={whBasis === "OVERRIDE"}
              onClick={() =>
                form.setValue("working_hours_basis", "OVERRIDE", {
                  shouldDirty: true,
                })
              }
            >
              Set worker-specific hours
            </Button>
          </ButtonGroup>
          {whBasis === "LEGACY_PINNED" && (
            <InlineAlert tone="warning" title="Legacy pinned working hours">
              Saved as {values.standard_hours_per_day}h/day ·{" "}
              {values.standard_hours_per_week}h/week before business-default
              tracking. Keeping this preserves past behavior. Choose Use
              business defaults only if this worker should follow{" "}
              {orgHours
                ? `${orgHours.standard_hours_per_day}h/day · ${orgHours.standard_hours_per_week}h/week`
                : "current business defaults"}{" "}
              going forward.
            </InlineAlert>
          )}
          {whBasis === "INHERIT_ORG" ? (
            orgPolicy.isError ? (
              <InlineAlert tone="error">
                Business default hours could not load. Retry before saving.
                {orgPolicy.error instanceof Error && orgPolicy.error.message
                  ? ` (${orgPolicy.error.message})`
                  : null}
              </InlineAlert>
            ) : (
              <div className="space-y-2">
                <p className="text-secondary">
                  {orgHours
                    ? orgPolicy.data?.policy_initialized === false
                      ? `Policy history is not initialized yet. Using current workspace settings as fallback: ${orgHours.standard_hours_per_day}h/day · ${orgHours.standard_hours_per_week}h/week (${orgHours.overtime_calculation_mode} overtime).`
                      : `Follows business defaults: ${orgHours.standard_hours_per_day}h/day · ${orgHours.standard_hours_per_week}h/week (${orgHours.overtime_calculation_mode} overtime${orgPolicy.data?.org_policy_version_number ? ` · v${orgPolicy.data.org_policy_version_number}` : ""}). Updates automatically when business defaults change.`
                    : "Loading business default hours…"}
                </p>
                {orgPolicy.data?.policy_initialized === false && (
                  <InlineAlert tone="warning" title="Workspace policy not initialized">
                    Versioned inheritance is not active yet. Initialize policy
                    history in Settings → Timesheets &amp; Payroll to record a
                    baseline version before relying on automatic business
                    default updates.
                  </InlineAlert>
                )}
              </div>
            )
          ) : (
            <div className="field-grid">
              <RHFField
                control={form.control}
                name="standard_hours_per_day"
                label="Standard hours per day"
              />
              <RHFField
                control={form.control}
                name="standard_hours_per_week"
                label="Standard hours per week"
              />
              <RHFSelect
                control={form.control}
                name="overtime_calculation_mode"
                label="Overtime trigger"
                options={[
                  { value: "", label: "Use org trigger" },
                  { value: "daily", label: "Daily threshold" },
                  { value: "weekly", label: "Weekly threshold" },
                  { value: "both", label: "Daily and weekly (whichever hits first)" },
                ]}
              />
              <RHFField
                control={form.control}
                name="half_day_hours_threshold"
                label="Half-day threshold (hours)"
                hint="Leave blank for half of standard hours/day."
              />
              {orgHours && (
                <div className="field-grid-wide">
                  <p className="text-secondary">
                    Business: {orgHours.standard_hours_per_day}h/day ·{" "}
                    {orgHours.standard_hours_per_week}h/week → Worker:{" "}
                    {workerDay}h/day · {workerWeek}h/week
                  </p>
                </div>
              )}
              {scheduledExceedsWeekly && (
                <div className="field-grid-wide">
                  <InlineAlert tone="warning">
                    {orgWorkDaysCount} scheduled days × {workerDay}h exceeds the{" "}
                    {workerWeek}h weekly regular threshold. Hours above{" "}
                    {workerWeek}h count as overtime under weekly or combined
                    modes; add a brief reason below if intentional.
                  </InlineAlert>
                </div>
              )}
              <div className="field-grid-wide">
                <RHFField
                  control={form.control}
                  name="policy_reason"
                  label="Reason for worker-specific hours"
                  hint="Optional note explaining why this schedule differs from business defaults."
                />
              </div>
            </div>
          )}
        </FormSection>

        {info?.overtime !== false && (
          <FormSection
            title="Overtime"
            description={
              payType === "daily"
                ? "Applies to timesheet costing only. Daily payroll does not calculate overtime hours."
                : "Pay for approved overtime hours."
            }
          >
            <ButtonGroup label="Overtime rate basis">
              <Button
                type="button"
                variant="secondary"
                aria-pressed={otBasis === "INHERIT_ORG"}
                onClick={() =>
                  form.setValue("overtime_rates_basis", "INHERIT_ORG", {
                    shouldDirty: true,
                  })
                }
              >
                Use business default rate
              </Button>
              <Button
                type="button"
                variant="secondary"
                aria-pressed={otBasis === "OVERRIDE"}
                onClick={() =>
                  form.setValue("overtime_rates_basis", "OVERRIDE", {
                    shouldDirty: true,
                  })
                }
              >
                Set worker-specific rate
              </Button>
            </ButtonGroup>
            {otBasis === "LEGACY_PINNED" && (
              <p className="text-secondary">
                Legacy pinned overtime settings are preserved until you choose
                business default or a worker-specific rate.
              </p>
            )}
            {otBasis === "INHERIT_ORG" ? (
              <p className="text-secondary">
                Uses the organization&apos;s overtime multiplier
                {orgPolicy.data?.overtime_rates
                  ? ` (${orgPolicy.data.overtime_rates.overtime_multiplier}×)`
                  : ""}
                .
              </p>
            ) : (
              <>
            <ButtonGroup label="How overtime is set">
              <Button
                variant="secondary"
                aria-pressed={overtimeMode === "multiplier"}
                onClick={() => setOvertimeMode("multiplier")}
              >
                Multiplier
              </Button>
              <Button
                variant="secondary"
                aria-pressed={overtimeMode === "fixed"}
                onClick={() => setOvertimeMode("fixed")}
              >
                Fixed hourly rate
              </Button>
            </ButtonGroup>
            {overtimeMode === "fixed" ? (
              <RHFField
                control={form.control}
                name="overtime_rate"
                label="Overtime rate per hour"
                onValueChange={(value) => {
                  if (basisMinor && Number(value) > 0)
                    form.setValue(
                      "overtime_multiplier",
                      String(
                        Math.round(
                          (toMinor(Number(value), exp) / basisMinor) * 100,
                        ) / 100,
                      ),
                      { shouldDirty: true },
                    );
                }}
              />
            ) : (
              <RHFField
                control={form.control}
                name="overtime_multiplier"
                label="Overtime multiplier"
                hint="1.5 pays time and a half."
              />
            )}
            <p className="text-secondary" aria-live="polite">
              {basisMinor === null ? (
                overtimeMode === "fixed" ? (
                  <>
                    Overtime pays{" "}
                    <MoneyText
                      minor={toMinor(Number(values.overtime_rate) || 0, exp)}
                      currency={values.currency ?? ""}
                    />{" "}
                    per hour.
                  </>
                ) : (
                  <>
                    Overtime is {values.overtime_multiplier || "1.5"}× the
                    worker&apos;s hourly pay, worked out when payroll runs.
                  </>
                )
              ) : overtimeMode === "fixed" ? (
                <>
                  That is{" "}
                  {formatNumber(Number(values.overtime_multiplier) || 0)}× the
                  base hourly pay of{" "}
                  <MoneyText
                    minor={basisMinor}
                    currency={values.currency ?? ""}
                  />
                  .
                </>
              ) : (
                <>
                  Overtime pays{" "}
                  <MoneyText
                    minor={Math.round(
                      basisMinor * (Number(values.overtime_multiplier) || 0),
                    )}
                    currency={values.currency ?? ""}
                  />{" "}
                  per hour (
                  <MoneyText
                    minor={basisMinor}
                    currency={values.currency ?? ""}
                  />{" "}
                  base hourly pay × {values.overtime_multiplier || 0}).
                </>
              )}
            </p>
              </>
            )}
          </FormSection>
        )}

        {info?.overtime !== false && (
          <FormSection
            title="Sunday pay"
            description="Special pay for approved work on a Sunday. It replaces regular and overtime pay for those hours."
          >
            <RHFField
              control={form.control}
              name="sunday_multiplier"
              label="Sunday pay multiplier"
              hint="Leave empty for normal pay. 2 pays double."
            />
            {Number(values.sunday_multiplier) > 0 && (
              <p className="text-secondary" aria-live="polite">
                {payType === "hourly" || payType === "daily" || payType === "shift" ? (
                  <>
                    Sunday work pays{" "}
                    <MoneyText
                      minor={Math.round(
                        toMinor(Number(values.rate) || 0, exp) *
                          Number(values.sunday_multiplier),
                      )}
                      currency={values.currency ?? ""}
                    />{" "}
                    per {info?.unit ?? "hour"}.
                  </>
                ) : (
                  <>
                    Sunday hours are paid at {values.sunday_multiplier}× the hourly
                    equivalent of the salary, on top of it.
                  </>
                )}
              </p>
            )}
          </FormSection>
        )}

        <FormSection title="Period">
          <div className="field-grid">
            <RHFField
              control={form.control}
              name="effective_from"
              label="Effective from"
              inputProps={{ type: "date" }}
            />
            <RHFField
              control={form.control}
              name="effective_to"
              label="Effective to"
              hint="Leave empty if ongoing."
              inputProps={{ type: "date" }}
            />
          </div>
          {payType === "project_fixed" && !values.effective_to && (
            <InlineAlert tone="warning">
              A fixed project fee is paid in the pay run that contains the end
              date. Without an end date nothing is paid.
            </InlineAlert>
          )}
          {overlappingOpenPrior && (
            <RHFCheckbox
              control={form.control}
              name="close_previous_open"
              label={`End previous open agreement (from ${overlappingOpenPrior.effective_from}) the day before this revision starts`}
            />
          )}
          {window.error && !values.close_previous_open && (
            <InlineAlert tone="error">{window.error}</InlineAlert>
          )}
          {window.effect && <InlineAlert>{window.effect}</InlineAlert>}
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Revision notes"
          />
        </FormSection>

        <FormSection
          title="Extra pay and deductions"
          description="Allowances, bonuses, commission or deductions on top of the rate above. Enter an amount, or leave it 0 and set a percentage to take that share of base pay. Do not repeat the base pay here."
        >
          {fields.fields.map((field, i) => (
            <div key={field.id} className="component-block">
              <div className="field-grid">
                <div className="field-grid-wide">
                  <RHFField
                    control={form.control}
                    name={`components.${i}.name`}
                    label={`Component ${i + 1} name`}
                  />
                </div>
                {looksLikeBasePay(
                  values.components?.[i]?.name,
                  values.components?.[i]?.amount,
                ) && (
                  <div className="field-grid-wide">
                    <InlineAlert tone="warning">
                      This looks like base pay. The rate above is already the
                      base pay, so adding it here may pay it twice.
                    </InlineAlert>
                  </div>
                )}
                <RHFSelect
                  control={form.control}
                  name={`components.${i}.component_type`}
                  label={`Component ${i + 1} type`}
                  options={options([
                    "EARNING",
                    "DEDUCTION",
                    "REIMBURSEMENT",
                    "BENEFIT",
                  ])}
                />
                <RHFSelect
                  control={form.control}
                  name={`components.${i}.frequency`}
                  label={`Component ${i + 1} frequency`}
                  options={options(["RECURRING", "ONE_TIME"])}
                />
                <RHFField
                  control={form.control}
                  name={`components.${i}.amount`}
                  label={`Component ${i + 1} amount`}
                />
                <RHFField
                  control={form.control}
                  name={`components.${i}.percentage`}
                  label={`Component ${i + 1} percentage`}
                />
              </div>
              <div className="component-block-footer">
                <RHFCheckbox
                  control={form.control}
                  name={`components.${i}.is_taxable`}
                  label={`Component ${i + 1} taxable`}
                />
                <Button variant="ghost" onClick={() => fields.remove(i)}>
                  Remove component {i + 1}
                </Button>
              </div>
            </div>
          ))}
          <Button
            variant="secondary"
            onClick={() =>
              fields.append({
                name: "",
                component_type: "EARNING",
                amount: "0",
                percentage: "0",
                frequency: "RECURRING",
                is_taxable: true,
                meta_json: {},
              })
            }
          >
            <Plus aria-hidden="true" />
            Add component
          </Button>
        </FormSection>

        <details className="form-disclosure">
          <summary>More options</summary>
          <div className="field-grid">
            <RHFSelect
              control={form.control}
              name="pay_group_id"
              label="Pay cycle"
              hint="Assigns the worker's payroll frequency (Monthly, Weekly, Biweekly, Semimonthly)."
              disabled={groups.isPending || groups.isError}
              options={[
                { value: "", label: "Default (Monthly)" },
                ...(groups.data ?? []).map((g) => ({
                  value: String(g.id),
                  label: `${g.name} (${g.frequency})`,
                })),
                ...(current?.pay_group_id &&
                !(groups.data ?? []).some((g) => g.id === current.pay_group_id)
                  ? [
                      {
                        value: String(current.pay_group_id),
                        label: `Current pay cycle ${current.pay_group_id}`,
                      },
                    ]
                  : []),
              ]}
            />
            <div className="space-y-1">
              <label className="text-sm font-medium text-foreground">
                Work schedule template
              </label>
              <Select
                value={scheduleId}
                onChange={(e) => setScheduleId(e.target.value)}
              >
                <option value="">Organization default</option>
                {(schedulesQuery.data ?? []).map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name} ({s.work_days_of_week.length}d · {s.standard_hours_per_day}h/d)
                  </option>
                ))}
              </Select>
              <p className="text-xs text-muted-foreground">
                Assign a reusable 5-day, 6-day, or custom schedule when this worker differs from organization defaults.
              </p>
            </div>
            {canManage(role) && (
              <div className="pay-group-manage">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={groups.isPending || groups.isError}
                  onClick={() => setManagingGroups(true)}
                >
                  Manage pay groups
                </Button>
              </div>
            )}
            <RHFSelect
              control={form.control}
              name="status"
              label="Agreement status"
              options={options([
                current?.status ?? "ACTIVE",
                "ACTIVE",
                "INACTIVE",
              ])}
            />
            {groups.isError && (
              <div className="field-grid-wide">
                <InlineAlert tone="error">
                  Pay schedules could not load. Current schedule is preserved.
                </InlineAlert>
              </div>
            )}
          </div>
        </details>
          </div>
        </fieldset>
        {action.error && !managingGroups && (
          <p role="alert" className="field-error">
            {action.error}
          </p>
        )}
      </form>
      {managingGroups && (
        <PayGroupsManager
          groups={groups.data ?? []}
          selectedId={Number(values.pay_group_id) || null}
          onCreated={(id) =>
            form.setValue("pay_group_id", String(id), { shouldDirty: true })
          }
          onSelectedCleared={() => {
            if (current?.pay_group_id !== Number(values.pay_group_id))
              form.setValue("pay_group_id", "", { shouldDirty: true });
          }}
          back={() => setManagingGroups(false)}
        />
      )}
    </Dialog>
  );
}
export function CompensationPanel({ employeeId }: { employeeId: number }) {
  const query = useEmployeeResource("compensations", employeeId);
  const { store } = useAuth();
  const { context } = useWorkspace();
  const failure = useRef("");
  const action = useResourceAction((e) => {
    failure.current = safeMessage(e);
  });
  const [editing, setEditing] = useState<Compensation | null | undefined>();
  const [carryFrom, setCarryFrom] = useState<Compensation>();
  const [removing, setRemoving] = useState<Compensation>();
  const [date, setDate] = useState<string>(localCalendarDate(new Date()));
  const rows = query.data ?? [];
  const current = activeCompensation(rows, date);
  const currentPayrollIssue = current ? payrollSupportIssue(current) : null;
  const currentCostingIssue = current
    ? automaticCostingSupportIssue(current)
    : null;

  return (
    <div className="page-content">
      {action.error && !removing && (
        <InlineAlert tone="error">{action.error}</InlineAlert>
      )}
      <DetailPanel
        title="Compensation & pay agreements"
        actions={
          <Button
            disabled={query.isPending || query.isError}
            onClick={() => {
              setCarryFrom(undefined);
              setEditing(null);
            }}
            size="sm"
          >
            <Plus aria-hidden="true" />
            Add revision
          </Button>
        }
      >
        <div className="page-content">
          <div className="compensation-summary">
            <div className="field-stack">
              <span className="text-secondary">Applicable agreement</span>
              {current ? (
                <div className="compensation-summary-line">
                  <span className="compensation-summary-amount">
                    <MoneyText
                      minor={current.rate_minor}
                      currency={current.currency}
                    />
                  </span>
                  <span className="text-secondary">
                    per{" "}
                    {payTypeInfo[current.pay_type.toLowerCase()]?.unit ??
                      "period"}
                  </span>
                  <Badge tone="neutral">{payTypeLabel(current.pay_type)}</Badge>
                  {currentPayrollIssue ? (
                    <Badge tone="warning">Payroll: requires review</Badge>
                  ) : currentCostingIssue ? (
                    <Badge tone="success">Payroll: supported</Badge>
                  ) : null}
                  {currentCostingIssue && (
                    <Badge tone="warning">
                      Timesheet costing: needs an explicit rate
                    </Badge>
                  )}
                  {Number(current.meta_json.sunday_multiplier) > 0 && (
                    <Badge tone="warning">
                      Sunday {String(current.meta_json.sunday_multiplier)}×
                    </Badge>
                  )}
                  <span className="text-secondary">
                    Effective from <DateText value={current.effective_from} />
                    {current.effective_to ? (
                      <>
                        {" "}
                        to <DateText value={current.effective_to} />
                      </>
                    ) : (
                      " (ongoing)"
                    )}
                  </span>
                </div>
              ) : (
                <p className="text-secondary">
                  No compensation agreement applies on the selected date.
                </p>
              )}
            </div>
            <FilterField label="Agreement as of">
              <DateField value={date} onValueChange={setDate} />
            </FilterField>
          </div>

          {current && (currentPayrollIssue || currentCostingIssue) && (
            <InlineAlert
              tone="warning"
              title={
                currentPayrollIssue && currentCostingIssue
                  ? "Payroll: requires review · Timesheet costing: needs an explicit rate"
                  : currentPayrollIssue
                    ? "Payroll: requires review"
                    : "Timesheet costing: needs an explicit rate"
              }
            >
              {currentPayrollIssue && <p>{currentPayrollIssue} Existing records stay intact, but new payroll calculations using this agreement are blocked until it is reviewed.</p>}
              {currentCostingIssue && (
                <p>
                  {!currentPayrollIssue
                    ? current.pay_type.trim().toLowerCase() === "commission"
                      ? "Payroll is supported for this agreement (not linked to sales). "
                      : "Payroll is supported for this agreement. "
                    : ""}
                  {currentCostingIssue} This badge reflects the agreement alone
                  and does not check individual project, site, or date
                  overrides.
                </p>
              )}
            </InlineAlert>
          )}
          <DataTable<(typeof rows)[number]>
            mode="client"
            variant="embedded"
            label="Compensation revisions"
            data={rows}
            loading={query.isPending}
            error={query.isError ? safeMessage(query.error) : undefined}
            onRetry={() => void query.refetch()}
            getRowId={(r) => String(r.id)}
            emptyTitle="No compensation revisions"
            emptyDescription="Add a revision to record this worker's pay agreement."
            emptyAction={
              <Button
                onClick={() => {
                  setCarryFrom(undefined);
                  setEditing(null);
                }}
              >
                Add revision
              </Button>
            }
            columns={[
              tableTokenColumn({
                accessorKey: "pay_type",
                header: "Pay type",
                cell: ({ row }) => {
                  const rowPayrollIssue = payrollSupportIssue(row.original);
                  const rowCostingIssue = automaticCostingSupportIssue(
                    row.original,
                  );
                  return (
                    <span>
                      {payTypeLabel(row.original.pay_type)}
                      {rowPayrollIssue ? (
                        <>
                          {" "}
                          <Badge tone="warning">Payroll: requires review</Badge>
                        </>
                      ) : rowCostingIssue ? (
                        <>
                          {" "}
                          <Badge tone="success">Payroll: supported</Badge>
                        </>
                      ) : null}
                      {rowCostingIssue ? (
                        <>
                          {" "}
                          <Badge tone="warning">
                            Timesheet costing: needs an explicit rate
                          </Badge>
                        </>
                      ) : null}
                    </span>
                  );
                },
              }),
              tableAmountColumn({
                id: "rate",
                header: "Rate",
                cell: ({ row }) => (
                  <CurrencyAmount
                    minor={row.original.rate_minor}
                    currency={row.original.currency}
                  />
                ),
              }),
              tableTokenColumn({
                id: "window",
                header: "Effective period",
                cell: ({ row }) => (
                  <span>
                    <DateText value={row.original.effective_from} />
                    {" → "}
                    {row.original.effective_to ? (
                      <DateText value={row.original.effective_to} />
                    ) : (
                      <span className="text-muted">Ongoing</span>
                    )}
                  </span>
                ),
              }),
              tableTokenColumn({
                accessorKey: "status",
                header: "Status",
                cell: ({ row }) => (
                  <StatusBadge
                    domain="compensation"
                    value={row.original.status}
                  />
                ),
              }),
              tableTextColumn({
                id: "components",
                header: "Components",
                cell: ({ row }) => {
                  const comps = row.original.components;
                  if (!comps.length)
                    return <span className="text-muted">None</span>;
                  return (
                    <div className="component-chips">
                      {comps.map((c, i) => (
                        <Badge key={i} tone="neutral">
                          {c.name}{" "}
                          {c.amount_minor > 0 ? (
                            <MoneyText
                              minor={c.amount_minor}
                              currency={row.original.currency}
                            />
                          ) : (
                            `${c.percentage}%`
                          )}
                        </Badge>
                      ))}
                    </div>
                  );
                },
              }),
              tableTextColumn({
                accessorKey: "notes",
                header: "Notes",
                cell: ({ row }) => row.original.notes || "—",
              }),
              tableTokenColumn(
                {
                  id: "actions",
                  header: "Actions",
                  enableSorting: false,
                  cell: ({ row }) => (
                    <RowActions
                      subject={`${row.original.pay_type.replaceAll("_", " ")} revision from ${row.original.effective_from}`}
                      primary={{
                        label: "Edit",
                        icon: <Pencil />,
                        onSelect: () => setEditing(row.original),
                      }}
                      items={[
                        {
                          label: "Revise (keep policy)",
                          icon: <Plus />,
                          onSelect: () => {
                            setCarryFrom(row.original);
                            setEditing(null);
                          },
                        },
                        {
                          label: "Archive",
                          icon: <Trash2 />,
                          destructive: true,
                          onSelect: () => setRemoving(row.original),
                        },
                      ]}
                    />
                  ),
                },
                "actions",
              ),
            ]}
          />
        </div>

        {editing !== undefined && (
          <CompensationDialog
            employeeId={employeeId}
            current={editing ?? undefined}
            carryFrom={carryFrom}
            rows={rows}
            close={() => {
              setEditing(undefined);
              setCarryFrom(undefined);
            }}
          />
        )}
        {removing && (
          <ConfirmDialog
            open
            title="Archive compensation revision"
            description="Archive this revision? It ends no later than the current UTC date, and historical payroll remains available. Restoring it will not reopen its end date."
            confirmLabel="Confirm archive"
            onOpenChange={(open) => {
              if (!open) setRemoving(undefined);
            }}
            onConfirm={async () => {
              failure.current = "";
              if (
                !(await action.run(async () => {
                  await employeesApi.archiveCompensation(store.api, context, removing.id);
                  if (store.isCurrent(context)) setRemoving(undefined);
                }, workforceResources))
              )
                throw Error(failure.current || "Archive failed.");
            }}
          />
        )}
      </DetailPanel>
    </div>
  );
}
