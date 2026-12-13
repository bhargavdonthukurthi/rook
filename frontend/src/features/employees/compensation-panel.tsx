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
import { PayGroupsManager } from "./pay-groups-manager";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployeeResource, workforceResources } from "./hooks";
import {
  activeCompensation,
  currencyChoices,
  compensationWindow,
  compensationDefaults,
  compensationPayload,
  compensationFormSchema,
  overtimeBasisMinor,
  payTypeInfo,
  payTypeLabel,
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
  rows,
  close,
}: {
  employeeId: number;
  current?: Compensation;
  rows: Compensation[];
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useResourceAction();
  const formId = useId();
  const [managingGroups, setManagingGroups] = useState(false);
  const form = useForm<CompensationForm>({
    resolver: zodResolver(compensationFormSchema),
    defaultValues: compensationDefaults(current, organization.currency),
  });
  const fields = useFieldArray({ control: form.control, name: "components" });
  const values = useWatch({ control: form.control });
  const payType = values.pay_type?.toLowerCase();
  const info = payTypeInfo[payType ?? ""];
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
  return (
    <Dialog
      open
      size="lg"
      title={
        managingGroups
          ? "Manage pay groups"
          : current
            ? "Edit compensation revision"
            : "Add compensation revision"
      }
      description={
        managingGroups
          ? "Shared pay frequencies and standard hours selectable on any compensation agreement."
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
              disabled={!!window.error}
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
            if (window.error) {
              form.setError("effective_from", { message: window.error });
              return;
            }
            await action.run(async () => {
              await employeesApi.saveCompensation(
                store.api,
                context,
                employeeId,
                compensationPayload(v, current),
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
                options={[
                  ...new Set([
                    current?.pay_type ?? "monthly_salary",
                    ...Object.keys(payTypeInfo),
                  ]),
                ].map((value) => ({ value, label: payTypeLabel(value) }))}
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
            {(payType === "monthly_timesheet_hours" ||
              payType === "monthly_hourly_prorated") && (
              <div className="field-grid-wide">
                <InlineAlert tone="info" title="Paid by timesheet hours">
                  Monthly salary is divided by standard period hours (business
                  days × standard hours per day) and multiplied by approved
                  timesheet hours.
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
              <>
                <RHFSelect
                  control={form.control}
                  name="daily_method"
                  label="Daily qualification method"
                  options={options([
                    String(values.daily_method),
                    "THRESHOLD",
                    "PROPORTIONAL",
                  ])}
                />
                <RHFField
                  control={form.control}
                  name="daily_full_threshold"
                  label="Full day threshold (hours)"
                />
                <RHFField
                  control={form.control}
                  name="daily_half_threshold"
                  label="Half day threshold (hours)"
                />
              </>
            )}
            {payType === "shift" && (
              <RHFField
                control={form.control}
                name="night_shift_rate"
                label="Night shift rate"
              />
            )}
          </div>
        </FormSection>

        {info?.overtime !== false && (
          <FormSection
            title="Overtime"
            description="Pay for approved overtime hours."
          >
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
          {window.error && (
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
              label="Pay group / schedule"
              disabled={groups.isPending || groups.isError}
              options={[
                { value: "", label: "Default / none" },
                ...(groups.data ?? []).map((g) => ({
                  value: String(g.id),
                  label: `${g.name} (${g.frequency})`,
                })),
                ...(current?.pay_group_id &&
                !(groups.data ?? []).some((g) => g.id === current.pay_group_id)
                  ? [
                      {
                        value: String(current.pay_group_id),
                        label: `Current schedule ${current.pay_group_id}`,
                      },
                    ]
                  : []),
              ]}
            />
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
  const [removing, setRemoving] = useState<Compensation>();
  const [date, setDate] = useState<string>(localCalendarDate(new Date()));
  const rows = query.data ?? [];
  const current = activeCompensation(rows, date);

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
            onClick={() => setEditing(null)}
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
              <Button onClick={() => setEditing(null)}>Add revision</Button>
            }
            columns={[
              tableTokenColumn({
                accessorKey: "pay_type",
                header: "Pay type",
                cell: ({ row }) => payTypeLabel(row.original.pay_type),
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
            rows={rows}
            close={() => setEditing(undefined)}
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
