import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { localCalendarDate } from "../../domain/dates";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import { mapFormError } from "../../auth/form-errors";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { employeesApi } from "../../api/employees";
import { useResourceAction } from "../../api/resource-hooks";
import { cn } from "../../design-system/utils";
import {
  employeeLabels as labels,
  employeeDefaults,
  employeeFormSchema,
  employeePayload,
  employeeTextFields,
  employeeDates,
  employeeMetaFields,
  piiHidden,
  quickSchema,
  quickPayload,
  type Employee,
  type EmployeeForm,
  type QuickForm,
} from "./model";
import { useEmployees, usePii, workforceResources } from "./hooks";

const sensitiveFields = [
  "salary",
  "national_id",
  "passport_number",
  "date_of_birth",
] as const;

const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value.replaceAll("_", " ") }));

export function EmployeeDialog({
  current,
  close,
  onSaved,
}: {
  current?: Employee;
  close: () => void;
  onSaved?: (row: Employee) => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const pii = usePii(current?.id ?? 0);
  const [section, setSection] = useState("Personal");
  const managers = useEmployees();

  const form = useForm<EmployeeForm>({
    resolver: zodResolver(employeeFormSchema),
    defaultValues: employeeDefaults(current, organization.currency),
  });

  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<EmployeeForm>[],
    ),
  );

  const visible = pii.revealed ?? current;
  const hidden = !!visible && piiHidden(visible);

  async function reveal() {
    await pii.reveal();
  }

  useEffect(() => {
    if (!pii.revealed || piiHidden(pii.revealed)) return;
    const fresh = employeeDefaults(pii.revealed, organization.currency);
    for (const key of sensitiveFields)
      form.resetField(key, { defaultValue: fresh[key] });
  }, [pii.revealed, form, organization.currency]);

  const hide = () => {
    const masked = employeeDefaults(current, organization.currency);
    for (const key of sensitiveFields)
      form.resetField(key, { defaultValue: masked[key] });
    pii.hide();
  };

  const field = (
    name:
      | (typeof employeeTextFields)[number]
      | (typeof employeeDates)[number]
      | (typeof employeeMetaFields)[number],
  ) => (
    <RHFField
      key={name}
      control={form.control}
      name={name}
      label={labels[name]!}
      required={name === "name"}
      inputProps={{
        type: employeeDates.includes(name as (typeof employeeDates)[number])
          ? "date"
          : undefined,
        readOnly:
          hidden &&
          ["national_id", "passport_number", "date_of_birth"].includes(name),
      }}
    />
  );

  return (
    <Dialog
      open
      title={current ? "Edit employee" : "Add employee"}
      description="Workforce identity, contact channels, role assignment, and payout details."
      onOpenChange={(open) => {
        if (!open && !action.pending) {
          pii.hide();
          close();
        }
      }}
    >
      <form
        onSubmit={form.handleSubmit(async (v) => {
          if (action.pending) return;
          if (
            !form.getFieldState("name").isDirty &&
            (["first_name", "middle_name", "last_name"] as const).some(
              (key) => form.getFieldState(key).isDirty,
            )
          ) {
            v.name = [v.first_name, v.middle_name, v.last_name]
              .map((part) => part.trim())
              .filter(Boolean)
              .join(" ");
          }
          const source = pii.revealed
            ? { ...current, ...pii.revealed }
            : current;
          if (pii.revealed && !piiHidden(pii.revealed)) {
            for (const k of [
              "salary",
              "national_id",
              "passport_number",
              "date_of_birth",
            ] as const) {
              if (!form.getFieldState(k).isDirty)
                v[k] = employeeDefaults(pii.revealed, organization.currency)[k];
            }
          }
          await action.run(async () => {
            const saved = await employeesApi.save(
              store.api,
              context,
              employeePayload(v, source),
              current?.id,
            );
            if (store.isCurrent(context)) {
              flushSync(() => form.reset(v));
              pii.hide();
              onSaved?.(saved);
              close();
            }
          }, workforceResources);
        })}
        className="space-y-4 pt-1"
      >
        <UnsavedChangesGuard unsaved={form.formState.isDirty} />
        {/* Segmented Tab Bar */}
        <div className="flex items-center gap-1 p-1 bg-surface-subtle rounded-xl border border-border/60">
          {["Personal", "Employment", "Identity", "Banking"].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSection(s)}
              className={cn(
                "flex-1 py-1.5 px-3 text-xs font-medium rounded-lg transition-colors",
                s === section
                  ? "bg-surface text-text-primary shadow-xs font-semibold"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {s}
            </button>
          ))}
        </div>

        {/* Scrollable Form Body with 2-Column Grid */}
        <div className="max-h-[60vh] overflow-y-auto px-0.5 space-y-4">
          <fieldset disabled={action.pending} className="space-y-4">
            {section === "Personal" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="sm:col-span-2">{field("name")}</div>
                  {field("first_name")}
                  {field("last_name")}
                  {field("middle_name")}
                  {field("preferred_name")}
                  {field("employee_code")}
                  {field("email")}
                  {field("personal_email")}
                  {field("phone")}
                  {field("alternate_phone")}
                  <RHFSelect
                    control={form.control}
                    name="worker_type"
                    label="Worker type"
                    options={options(["employee", "contractor", "subcontractor"])}
                  />
                  <RHFSelect
                    control={form.control}
                    name="contractor_type"
                    label="Contractor classification"
                    options={options([
                      "",
                      "subcontractor",
                      "freelancer",
                      "consultant",
                      "agency_temp",
                    ])}
                  />
                  <div className="sm:col-span-2">{field("address")}</div>
                </div>
              </div>
            )}

            {section === "Employment" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {field("role")}
                {field("department")}
                <RHFSelect
                  control={form.control}
                  name="employment_type"
                  label="Employment type"
                  options={options([
                    ...new Set([
                      form.getValues("employment_type"),
                      "FULL_TIME",
                      "PART_TIME",
                      "CONTRACT",
                      "TEMPORARY",
                      "HOURLY",
                    ]),
                  ])}
                />
                {field("work_location")}
                <div className="sm:col-span-2">
                  <RHFSelect
                    control={form.control}
                    name="manager_id"
                    label="Reporting manager"
                    disabled={managers.isPending || managers.isError}
                    options={[
                      { value: "", label: "None (top level)" },
                      ...(managers.data ?? [])
                        .filter(
                          (r) =>
                            r.id !== current?.id &&
                            !["Terminated", "Archived"].includes(r.status),
                        )
                        .map((r) => ({ value: String(r.id), label: r.name })),
                      ...(current?.manager_id &&
                      !(managers.data ?? []).some(
                        (r) => r.id === current.manager_id,
                      )
                        ? [
                            {
                              value: String(current.manager_id),
                              label:
                                current.manager_name ||
                                `Manager ${current.manager_id}`,
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
                {managers.isError && (
                  <div className="sm:col-span-2">
                    <InlineAlert tone="error">
                      Managers could not be loaded. Current assignment is preserved.
                    </InlineAlert>
                  </div>
                )}
                <RHFSelect
                  control={form.control}
                  name="status"
                  label="Status"
                  options={options([
                    ...new Set([
                      form.getValues("status"),
                      "Active",
                      "On leave",
                      "Notice Period",
                      "Terminated",
                    ]),
                  ])}
                />
                {employeeDates
                  .filter(
                    (k) => !["date_of_birth", "passport_expiry"].includes(k),
                  )
                  .map(field)}
                <RHFField
                  control={form.control}
                  name="salary"
                  label="Salary / base rate"
                  inputProps={{ readOnly: hidden, inputMode: "decimal" }}
                />
                <RHFField
                  control={form.control}
                  name="currency"
                  label="Salary currency"
                />
                <div className="sm:col-span-2">
                  {field("termination_reason")}
                </div>
              </div>
            )}

            {section === "Identity" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {field("date_of_birth")}
                {field("nationality")}
                {field("national_id")}
                {field("passport_number")}
                {field("passport_expiry")}
              </div>
            )}

            {section === "Banking" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {employeeMetaFields.map(field)}
                </div>
                {!current && (
                  <p className="text-xs text-text-tertiary">
                    Save this worker before attaching document files.
                  </p>
                )}
              </div>
            )}

            {/* PII Guard / Reveal Section */}
            {current && piiHidden(current) && (
              <div className="rounded-xl border border-border/80 bg-surface-subtle/50 p-4 space-y-3 mt-4">
                <p className="text-xs text-text-secondary">
                  {current.pii_unavailable
                    ? "Personal identity details are unavailable. Hidden fields will be omitted from this save."
                    : "Sensitive personal credentials (National ID, Passport, Salary) are masked for privacy."}
                </p>
                {canManage(role) &&
                  !current.pii_unavailable &&
                  (pii.revealed ? (
                    <div className="space-y-3 pt-2 border-t border-border/60">
                      <p className="text-xs font-medium text-warning">
                        Personal details revealed. Changes to these fields will be saved.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(
                          [
                            "salary",
                            "national_id",
                            "passport_number",
                            "date_of_birth",
                          ] as const
                        ).map((k) => (
                          <RHFField
                            key={k}
                            control={form.control}
                            name={k}
                            label={
                              k === "salary"
                                ? "Revealed salary"
                                : `Revealed ${labels[k]}`
                            }
                            hint={String(pii.revealed?.[k] ?? "Not set")}
                            inputProps={{
                              type: k === "date_of_birth" ? "date" : undefined,
                            }}
                          />
                        ))}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={hide}
                      >
                        Hide personal details
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      pending={pii.pending}
                      onClick={() => void reveal()}
                    >
                      Reveal sensitive details
                    </Button>
                  ))}
              </div>
            )}
          </fieldset>

          {pii.error && <InlineAlert tone="error">{pii.error}</InlineAlert>}
          {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        </div>

        {/* Dialog Action Buttons */}
        <div className="flex items-center justify-end gap-2 pt-3 border-t border-border/60">
          <Button
            type="button"
            variant="secondary"
            disabled={action.pending}
            onClick={() => {
              pii.hide();
              close();
            }}
          >
            Cancel
          </Button>
          <Button type="submit" pending={action.pending}>
            Save employee
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function QuickAddEmployeeDialog({
  close,
  full,
  onSaved,
}: {
  close: () => void;
  full: () => void;
  onSaved: (row: Employee) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<QuickForm>({
    resolver: zodResolver(quickSchema),
    defaultValues: {
      name: "",
      email: "",
      role: "",
      department: "",
      salary: "",
      currency: organization.currency,
      worker_type: "employee",
      joining_date: localCalendarDate(new Date()),
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<QuickForm>[],
    ),
  );

  return (
    <Dialog
      open
      title="Quick add staff"
      description="Add essential staff details; you can complete the full profile later."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <form
        onSubmit={form.handleSubmit(async (v) => {
          await action.run(async () => {
            const saved = await employeesApi.save(
              store.api,
              context,
              quickPayload(v),
            );
            if (store.isCurrent(context)) {
              flushSync(() => form.reset(v));
              onSaved(saved);
            }
          }, workforceResources);
        })}
        className="space-y-4 pt-1"
      >
        <fieldset disabled={action.pending} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <RHFField
                control={form.control}
                name="name"
                label="Full name"
                required
                inputProps={{ placeholder: "e.g. Tariq Mansoor" }}
              />
            </div>
            <RHFField
              control={form.control}
              name="email"
              label="Work email"
              inputProps={{ placeholder: "tariq@company.com" }}
            />
            <RHFField
              control={form.control}
              name="role"
              label="Designation / Role"
              inputProps={{ placeholder: "Site Supervisor" }}
            />
            <RHFField
              control={form.control}
              name="department"
              label="Department"
              inputProps={{ placeholder: "Operations" }}
            />
            <RHFSelect
              control={form.control}
              name="worker_type"
              label="Staff category"
              options={options(["employee", "contractor", "subcontractor"])}
            />
            <RHFField
              control={form.control}
              name="joining_date"
              label="Joining date"
              inputProps={{ type: "date" }}
            />
            <RHFField
              control={form.control}
              name="salary"
              label="Base salary / rate"
              inputProps={{ inputMode: "decimal", placeholder: "4500" }}
            />
            <RHFField
              control={form.control}
              name="currency"
              label="Currency"
              inputProps={{ placeholder: organization.currency }}
            />
          </div>
        </fieldset>

        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        <div className="flex items-center justify-between pt-3 border-t border-border/60">
          <Button
            type="button"
            variant="ghost"
            disabled={action.pending}
            onClick={full}
            className="text-xs"
          >
            Open detailed form
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={action.pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" pending={action.pending}>
              Add staff
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
