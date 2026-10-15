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
import { FormPage, FormSection } from "../../layouts";
import { mapFormError } from "../../auth/form-errors";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { employeesApi } from "../../api/employees";
import { useResourceAction } from "../../api/resource-hooks";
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
  // Each audited snapshot establishes a fresh local baseline after its fields mount.
  // Resetting individual fields preserves unrelated edits and clears sensitive validation state.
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
      onValueChange={
        ["first_name", "middle_name", "last_name"].includes(name)
          ? () =>
              form.setValue(
                "name",
                [
                  form.getValues("first_name"),
                  form.getValues("middle_name"),
                  form.getValues("last_name"),
                ]
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .join(" "),
                { shouldDirty: true },
              )
          : undefined
      }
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
      description="Workforce, contact, identity and payout details."
      onOpenChange={(open) => {
        if (!open && !action.pending) {
          pii.hide();
          close();
        }
      }}
    >
      <FormPage
        title="Employee details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (action.pending) return;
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
        saveActions={
          <>
            <Button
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
          </>
        }
      >
        <div
          className="page-actions"
          role="group"
          aria-label="Employee sections"
        >
          {["Personal", "Employment", "Identity", "Banking"].map((s) => (
            <Button
              key={s}
              variant={s === section ? "primary" : "secondary"}
              onClick={() => setSection(s)}
            >
              {s}
            </Button>
          ))}
        </div>
        <fieldset disabled={action.pending} className="field-stack">
          {section === "Personal" && (
            <FormSection title="Personal and contact">
              {[
                "name",
                "first_name",
                "last_name",
                "middle_name",
                "preferred_name",
                "employee_code",
                "email",
                "personal_email",
                "phone",
                "alternate_phone",
                "address",
              ].map((k) => field(k as (typeof employeeTextFields)[number]))}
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
            </FormSection>
          )}
          {section === "Employment" && (
            <FormSection title="Employment and assignment">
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
              {managers.isError && (
                <InlineAlert tone="error">
                  Managers could not be loaded. The current assignment is
                  preserved.
                </InlineAlert>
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
              {field("termination_reason")}
              <RHFField
                control={form.control}
                name="currency"
                label="Currency"
              />
            </FormSection>
          )}
          {section === "Identity" && (
            <FormSection title="Identity and compliance">
              {field("date_of_birth")}
              {field("nationality")}
              {field("national_id")}
              {field("passport_number")}
              {field("passport_expiry")}
            </FormSection>
          )}
          {section === "Banking" && (
            <FormSection title="Emergency contacts and payout">
              {employeeMetaFields.map(field)}
              {!current && <p>Save this employee before adding files.</p>}
            </FormSection>
          )}
          {current && piiHidden(current) && (
            <div className="detail-panel">
              <p>
                {current.pii_unavailable
                  ? "Personal details are unavailable. Hidden fields will be omitted from this save."
                  : "Hidden personal fields will be omitted from this save."}
              </p>
              {canManage(role) &&
                !current.pii_unavailable &&
                (pii.revealed ? (
                  <>
                    <p>
                      Personal details revealed for this dialog. Revealed fields
                      are included when you save.
                    </p>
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
                    <Button onClick={hide}>Hide personal details</Button>
                  </>
                ) : (
                  <Button pending={pii.pending} onClick={() => void reveal()}>
                    Reveal personal details
                  </Button>
                ))}
            </div>
          )}
        </fieldset>
        {pii.error && <InlineAlert tone="error">{pii.error}</InlineAlert>}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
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
      description="Add essential details; complete the profile later."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="New worker"
        unsaved={form.formState.isDirty}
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
        saveActions={
          <>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={full}
            >
              Open detailed form
            </Button>
            <Button type="submit" pending={action.pending}>
              Add staff
            </Button>
          </>
        }
      >
        <fieldset disabled={action.pending} className="field-stack">
          {(
            [
              "name",
              "email",
              "role",
              "department",
              "joining_date",
              "salary",
              "currency",
            ] as const
          ).map((k) => (
            <RHFField
              key={k}
              control={form.control}
              name={k}
              label={
                k === "salary"
                  ? "Base salary / rate"
                  : k === "currency"
                    ? "Currency"
                    : labels[k]!
              }
              required={k === "name"}
              inputProps={{
                type: k === "joining_date" ? "date" : undefined,
                inputMode: k === "salary" ? "decimal" : undefined,
              }}
            />
          ))}
          <RHFSelect
            control={form.control}
            name="worker_type"
            label="Staff category"
            options={options(["employee", "contractor", "subcontractor"])}
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
