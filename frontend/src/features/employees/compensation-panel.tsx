import { localCalendarDate } from "../../domain/dates";
import { useState } from "react";
import { useForm, useFieldArray, useWatch } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  ConfirmDialog,
  DataTable,
  DateText,
  MoneyText,
  StatusBadge,
  RHFField,
  RHFSelect,
  RHFCheckbox,
  RHFTextarea,
  InlineAlert,
  DetailPanel,
} from "../../design-system";
import { Plus, Pencil, Trash2, Calendar, Clock } from "lucide-react";
import { FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { employeesApi } from "../../api/employees";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployeeResource, workforceResources } from "./hooks";
import {
  activeCompensation,
  compensationWindow,
  compensationDefaults,
  compensationPayload,
  compensationFormSchema,
  type Compensation,
  type CompensationForm,
} from "./model";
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
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const form = useForm<CompensationForm>({
    resolver: zodResolver(compensationFormSchema),
    defaultValues: compensationDefaults(current, organization.currency),
  });
  const fields = useFieldArray({ control: form.control, name: "components" });
  const values = useWatch({ control: form.control });
  const payType = values.pay_type?.toLowerCase();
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
      title={
        current ? "Edit compensation revision" : "Add compensation revision"
      }
      description="Effective pay agreement and all components."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Compensation revision"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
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
        })}
        saveActions={
          <>
            <Button
              disabled={action.pending}
              variant="secondary"
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              pending={action.pending}
              disabled={!!window.error}
            >
              Save revision
            </Button>
          </>
        }
      >
        <fieldset disabled={action.pending} className="field-stack">
          <FormSection title="Rate and agreement">
            <RHFSelect
              control={form.control}
              name="pay_type"
              label="Pay type"
              options={options([
                current?.pay_type ?? "monthly_salary",
                "monthly_salary",
                "monthly_timesheet_hours",
                "monthly_hourly_prorated",
                "monthly_with_lop",
                "hourly",
                "daily",
                "shift",
                "annual_salary",
                "piece_rate",
                "project_fixed",
                "commission",
                "hybrid",
              ])}
            />
            {(payType === "monthly_timesheet_hours" ||
              payType === "monthly_hourly_prorated") && (
              <div className="p-3.5 rounded-xl bg-primary/5 border border-primary/20 text-xs text-text-secondary space-y-1">
                <div className="font-semibold text-text-primary flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-primary shrink-0" />
                  <span>Timesheet Hours Proration Active</span>
                </div>
                <p>
                  Monthly base salary will be divided by standard period hours
                  (business days × standard hours/day) and multiplied by
                  approved timesheet hours.
                </p>
              </div>
            )}
            {(
              [
                "rate",
                "currency",
                "overtime_rate",
                "overtime_multiplier",
                "standard_hours_per_day",
                "standard_hours_per_week",
              ] as const
            ).map((name) => (
              <RHFField
                key={name}
                control={form.control}
                name={name}
                label={
                  {
                    rate: "Base rate",
                    currency: "Currency",
                    overtime_rate: "Overtime rate",
                    overtime_multiplier: "Overtime multiplier",
                    standard_hours_per_day: "Standard hours per day",
                    standard_hours_per_week: "Standard hours per week",
                  }[name]
                }
              />
            ))}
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
              inputProps={{ type: "date" }}
            />
            {window.error && (
              <InlineAlert tone="error">{window.error}</InlineAlert>
            )}
            {window.effect && <InlineAlert>{window.effect}</InlineAlert>}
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
            {groups.isError && (
              <InlineAlert tone="error">
                Pay schedules could not load. Current schedule is preserved.
              </InlineAlert>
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
            {payType === "monthly_with_lop" && (
              <RHFSelect
                control={form.control}
                name="lop_divisor"
                label="Loss of pay divisor"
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
            <RHFTextarea
              control={form.control}
              name="notes"
              label="Revision notes"
            />
          </FormSection>
          <FormSection title="Compensation components">
            {fields.fields.map((field, i) => (
              <div key={field.id} className="detail-panel">
                <RHFField
                  control={form.control}
                  name={`components.${i}.name`}
                  label={`Component ${i + 1} name`}
                />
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
                <RHFSelect
                  control={form.control}
                  name={`components.${i}.frequency`}
                  label={`Component ${i + 1} frequency`}
                  options={options(["RECURRING", "ONE_TIME"])}
                />
                <RHFCheckbox
                  control={form.control}
                  name={`components.${i}.is_taxable`}
                  label={`Component ${i + 1} taxable`}
                />
                <Button variant="ghost" onClick={() => fields.remove(i)}>
                  Remove component {i + 1}
                </Button>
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
              Add component
            </Button>
          </FormSection>
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
export function CompensationPanel({ employeeId }: { employeeId: number }) {
  const query = useEmployeeResource("compensations", employeeId);
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const [editing, setEditing] = useState<Compensation | null | undefined>();
  const [removing, setRemoving] = useState<Compensation>();
  const [date, setDate] = useState<string>(localCalendarDate(new Date()));
  const rows = query.data ?? [];
  const current = activeCompensation(rows, date);

  return (
    <div className="space-y-6">
      <DetailPanel
        title="Compensation & pay agreements"
        actions={
          <Button
            disabled={query.isPending || query.isError}
            onClick={() => setEditing(null)}
            className="gap-1.5"
            size="sm"
          >
            <Plus className="h-4 w-4" />
            Add revision
          </Button>
        }
      >
        <div className="space-y-4">
          {/* Active Agreement Summary Card */}
          <div className="p-4 rounded-xl border border-border bg-surface-subtle/50 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                Applicable Agreement
              </span>
              {current ? (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xl font-bold tabular-nums text-text-primary">
                    <MoneyText
                      minor={current.rate_minor}
                      currency={current.currency}
                    />
                  </span>
                  <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-surface border border-border text-text-primary uppercase tracking-wide">
                    {current.pay_type.replaceAll("_", " ")}
                  </span>
                  <span className="text-xs text-text-muted flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    Effective from <DateText value={current.effective_from} />
                    {current.effective_to ? (
                      <> to <DateText value={current.effective_to} /></>
                    ) : (
                      " (Ongoing)"
                    )}
                  </span>
                </div>
              ) : (
                <p className="text-xs text-text-muted italic">
                  No compensation agreement applies on the selected date.
                </p>
              )}
            </div>

            {/* Date Inspector */}
            <div className="flex items-center gap-2 shrink-0">
              <label
                htmlFor="comp-as-of-date"
                className="text-xs font-medium text-text-secondary whitespace-nowrap flex items-center gap-1.5"
              >
                <Calendar className="h-3.5 w-3.5 text-text-muted" />
                Agreement as of:
              </label>
              <input
                id="comp-as-of-date"
                className="input h-8 text-xs px-2.5 py-1 rounded-md border border-border bg-surface"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>

          {/* Revisions DataTable */}
          <DataTable
            mode="client"
            label="Compensation revisions"
            data={rows}
            loading={query.isPending}
            error={query.isError ? safeMessage(query.error) : undefined}
            onRetry={() => void query.refetch()}
            getRowId={(r) => String(r.id)}
            columns={[
              {
                accessorKey: "pay_type",
                header: "Pay type",
                cell: ({ row }) => (
                  <span className="font-medium text-text-primary capitalize text-xs">
                    {row.original.pay_type.replaceAll("_", " ")}
                  </span>
                ),
              },
              {
                id: "rate",
                header: "Rate",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <span className="font-semibold tabular-nums text-sm text-text-primary">
                    <MoneyText
                      minor={row.original.rate_minor}
                      currency={row.original.currency}
                    />
                  </span>
                ),
              },
              {
                id: "window",
                header: "Effective Period",
                cell: ({ row }) => (
                  <span className="text-xs text-text-secondary tabular-nums flex items-center gap-1">
                    <DateText value={row.original.effective_from} />
                    <span className="text-text-muted">→</span>
                    {row.original.effective_to ? (
                      <DateText value={row.original.effective_to} />
                    ) : (
                      <span className="text-text-muted">Ongoing</span>
                    )}
                  </span>
                ),
              },
              {
                accessorKey: "status",
                header: "Status",
                cell: ({ row }) => (
                  <StatusBadge domain="compensation" value={row.original.status} />
                ),
              },
              {
                id: "components",
                header: "Components",
                cell: ({ row }) => {
                  const comps = row.original.components;
                  if (!comps.length)
                    return <span className="text-xs text-text-muted">None</span>;
                  return (
                    <div className="flex flex-wrap gap-1 max-w-xs">
                      {comps.map((c, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] bg-surface-subtle border border-border text-text-secondary"
                        >
                          <span className="font-medium text-text-primary">
                            {c.name}
                          </span>
                          <span>
                            {c.amount_minor > 0 ? (
                              <MoneyText
                                minor={c.amount_minor}
                                currency={row.original.currency}
                              />
                            ) : (
                              `${c.percentage}%`
                            )}
                          </span>
                        </span>
                      ))}
                    </div>
                  );
                },
              },
              {
                accessorKey: "notes",
                header: "Notes",
                cell: ({ row }) => (
                  <span className="text-xs text-text-muted line-clamp-1">
                    {row.original.notes || "—"}
                  </span>
                ),
              },
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => (
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1 text-text-secondary hover:text-text-primary"
                      onClick={() => setEditing(row.original)}
                    >
                      <Pencil className="h-3 w-3" />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1 text-destructive hover:text-destructive"
                      onClick={() => setRemoving(row.original)}
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </Button>
                  </div>
                ),
              },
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
            title="Delete compensation revision"
            description="Remove this agreement and all its components? Historical payroll records may still reference the original rate."
            confirmLabel="Confirm deletion"
            onOpenChange={(open) => {
              if (!open) setRemoving(undefined);
            }}
            onConfirm={async () => {
              if (
                !(await action.run(async () => {
                  await employeesApi.deleteCompensation(
                    store.api,
                    context,
                    employeeId,
                    removing.id,
                  );
                  if (store.isCurrent(context)) setRemoving(undefined);
                }, workforceResources))
              )
                throw Error("Deletion failed.");
            }}
          />
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </DetailPanel>
    </div>
  );
}
