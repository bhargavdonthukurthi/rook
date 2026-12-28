import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { localCalendarDate } from "../../domain/dates";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useForm, type FieldErrors, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  InlineAlert,
  RHFAddressFields,
  RHFField,
  RHFSelect,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  collectFormErrors,
} from "../../design-system";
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
  currencyChoices,
  piiHidden,
  quickSchema,
  quickPayload,
  type Employee,
  type EmployeeForm,
  type QuickForm,
} from "./model";
import { useEmployees, usePii, workforceResources } from "./hooks";
import "./employees.css";

const sensitiveFields = [
  "salary",
  "national_id",
  "passport_number",
  "date_of_birth",
] as const;

const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value.replaceAll("_", " ") }));

const SECTIONS = ["Personal", "Employment", "Identity", "Banking"] as const;
type Section = (typeof SECTIONS)[number];
const sectionFields: Record<Section, readonly string[]> = {
  Personal: [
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
    "worker_type",
    "contractor_type",
    "address",
    "address_line1",
    "address_line2",
    "city",
    "state",
    "state_code",
    "postal_code",
    "country",
  ],
  Employment: [
    "role",
    "department",
    "employment_type",
    "work_location",
    "manager_id",
    "status",
    "joining_date",
    "probation_end_date",
    "notice_start_date",
    "leaving_date",
    "salary",
    "currency",
    "termination_reason",
  ],
  Identity: [
    "date_of_birth",
    "nationality",
    "national_id",
    "passport_number",
    "passport_expiry",
  ],
  Banking: employeeMetaFields,
};
const sectionOf = (path: string): Section | undefined =>
  SECTIONS.find((section) => sectionFields[section].includes(path));
const fieldLabel = (path: string) =>
  ({
    salary: "Salary / base rate",
    currency: "Salary currency",
    worker_type: "Worker type",
    employment_type: "Employment type",
    manager_id: "Reporting manager",
    status: "Status",
  })[path] ??
  labels[path] ??
  path;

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
  const [section, setSection] = useState<Section>("Personal");
  const managers = useEmployees();

  const orgCountry =
    typeof organization.meta_json?.country === "string"
      ? organization.meta_json.country
      : "";
  const form = useForm<EmployeeForm>({
    resolver: zodResolver(employeeFormSchema),
    defaultValues: employeeDefaults(
      current,
      organization.currency,
      undefined,
      orgCountry,
    ),
  });
  const values = form.watch();

  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<EmployeeForm>[],
    ),
  );

  const visible = pii.revealed ?? current;
  const hidden = !!visible && piiHidden(visible);
  // Revealed values are edited in the "Personal details" block below, so the masked
  // read-only copies in the sections are not rendered twice while it is open.
  const revealed = !!pii.revealed;
  const currencies = currencyChoices(
    employeeDefaults(current, organization.currency).currency,
  );
  const errorCounts = Object.fromEntries(
    SECTIONS.map((s) => [
      s,
      collectFormErrors(form.formState.errors).filter(
        (entry) => sectionOf(entry.path) === s,
      ).length,
    ]),
  ) as Record<Section, number>;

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

  // A failed submit jumps to the first section that holds an error; the summary links do too.
  const showFirstError = (errors: FieldErrors<EmployeeForm>) => {
    const first = collectFormErrors(errors)
      .map((entry) => sectionOf(entry.path))
      .find(Boolean);
    if (first) setSection(first);
  };

  const sectionPanel = (name: Section, children: React.ReactNode) => (
    <TabsContent value={name} forceMount hidden={section !== name}>
      {children}
    </TabsContent>
  );

  return (
    <FormDialog
      open
      size="lg"
      title={current ? "Edit employee" : "Add employee"}
      description="Workforce identity, contact channels, role assignment, and payout details."
      dirty={form.formState.isDirty}
      submitLabel="Save employee"
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) {
          pii.hide();
          close();
        }
      }}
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
          for (const k of sensitiveFields) {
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
      }, showFirstError)}
    >
      <UnsavedChangesGuard unsaved={form.formState.isDirty} />
      <div
        onClickCapture={(event) => {
          // Summary links must reveal the section before the link focuses its field.
          const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>(
            "a[href^='#']",
          );
          const target = anchor
            ? sectionOf(anchor.getAttribute("href")!.slice(1))
            : undefined;
          if (target && target !== section)
            flushSync(() => setSection(target));
        }}
      >
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={fieldLabel}
        />
      </div>
      <Tabs value={section} onValueChange={(next) => setSection(next as Section)}>
        <TabsList label="Employee form sections">
          {SECTIONS.map((s) => (
            <TabsTrigger
              key={s}
              value={s}
              count={errorCounts[s] > 0 ? errorCounts[s] : undefined}
            >
              {s}
            </TabsTrigger>
          ))}
        </TabsList>

        {sectionPanel(
          "Personal",
          <div className="field-grid">
            <div className="field-grid-wide">{field("name")}</div>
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
            <div className="field-grid-wide">
              <RHFAddressFields
                control={form.control}
                values={values}
                setValue={form.setValue}
                defaultCountry={orgCountry}
              />
            </div>
          </div>,
        )}

        {sectionPanel(
          "Employment",
          <div className="field-grid">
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
            <div className="field-grid-wide">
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
              <div className="field-grid-wide">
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
              .filter((k) => !["date_of_birth", "passport_expiry"].includes(k))
              .map(field)}
            {!revealed && (
              <RHFField
                control={form.control}
                name="salary"
                label="Salary / base rate"
                hint="Base amount per month, day, or hour matching the worker's compensation schedule."
                inputProps={{ readOnly: hidden, inputMode: "decimal" }}
              />
            )}
            <RHFSelect
              control={form.control}
              name="currency"
              label="Salary currency"
              options={currencies}
            />
            <div className="field-grid-wide">{field("termination_reason")}</div>
          </div>,
        )}

        {sectionPanel(
          "Identity",
          <div className="field-grid">
            {!revealed && field("date_of_birth")}
            {field("nationality")}
            {!revealed && field("national_id")}
            {!revealed && field("passport_number")}
            {field("passport_expiry")}
            {revealed && (
              <p className="field-grid-wide text-secondary">
                Date of birth, national ID and passport number are edited under
                Personal details while they are revealed.
              </p>
            )}
          </div>,
        )}

        {sectionPanel(
          "Banking",
          <div className="field-grid">
            {employeeMetaFields.map(field)}
            {!current && (
              <p className="field-grid-wide text-secondary">
                Save this worker before attaching document files.
              </p>
            )}
          </div>,
        )}
      </Tabs>

      {/* PII Guard / Reveal Section */}
      {current && piiHidden(current) && (
        <InlineAlert
          tone={pii.revealed ? "warning" : "info"}
          action={
            canManage(role) && !current.pii_unavailable ? (
              pii.revealed ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={hide}
                >
                  Hide personal details
                </Button>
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
              )
            ) : undefined
          }
        >
          {current.pii_unavailable
            ? "Personal identity details are unavailable. Hidden fields will be omitted from this save."
            : pii.revealed
              ? "Personal details revealed. Changes to these fields will be saved."
              : "Sensitive personal credentials (National ID, Passport, Salary) are masked for privacy."}
        </InlineAlert>
      )}
      {current &&
        piiHidden(current) &&
        canManage(role) &&
        !current.pii_unavailable &&
        pii.revealed && (
          <div className="field-grid">
            {sensitiveFields.map((k) => (
              <RHFField
                key={k}
                control={form.control}
                name={k}
                label={
                  k === "salary" ? "Revealed salary" : `Revealed ${labels[k]}`
                }
                hint={String(pii.revealed?.[k] ?? "Not set")}
                inputProps={{
                  type: k === "date_of_birth" ? "date" : undefined,
                }}
              />
            ))}
          </div>
        )}
      {pii.error && <InlineAlert tone="error">{pii.error}</InlineAlert>}
    </FormDialog>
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
    <FormDialog
      open
      title="Quick add staff"
      description="Add essential staff details; you can complete the full profile later."
      dirty={form.formState.isDirty}
      submitLabel="Add staff"
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
    >
      <div className="field-grid">
        <div className="field-grid-wide">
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
          inputProps={{ type: "email", placeholder: "tariq@company.com" }}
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
          label="Monthly base salary"
          inputProps={{ inputMode: "decimal", placeholder: "4500" }}
        />
        <RHFSelect
          control={form.control}
          name="currency"
          label="Currency"
          options={currencyChoices(organization.currency)}
        />
        <div className="field-grid-wide">
          <Button
            type="button"
            variant="ghost"
            disabled={action.pending}
            onClick={full}
          >
            Open detailed form
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
