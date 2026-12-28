import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  DetailGrid,
  FormDialog,
  FormErrorSummary,
  FormField,
  InlineAlert,
  MoneyText,
  RHFField,
  RHFSelect,
  RHFTextarea,
  Select,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { useEmployees } from "../employees/public";
import { employeesApi } from "../../api/employees";
import { ApiError } from "../../api/errors";
import { payrollApi } from "../../api/payroll";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { currencyExponents } from "../../domain/money";
import { usePayrollCapabilities, usePayrollCommand } from "./hooks";
import {
  runDefaults,
  runFormSchema,
  type RunForm,
  type PayrollRun,
} from "./model";

const RUN_FIELD_LABELS: Record<string, string> = {
  title: "Payroll title",
  period_start: "Period start",
  period_end: "Period end",
  pay_date: "Pay date",
  currency: "Currency",
  employee_ids: "Employee scope",
  notes: "Notes",
};

export function RunDialog({
  current,
  initial,
  employeeNames,
  filteredSource = false,
  close,
}: {
  current?: PayrollRun;
  initial?: { periodStart: string; periodEnd: string; employeeIds: number[] };
  employeeNames?: readonly string[];
  filteredSource?: boolean;
  close: () => void;
}) {
  const { store } = useAuth(),
    { context, organization } = useWorkspace(),
    cmd = usePayrollCommand(current ? `run:${current.id}` : "create");
  const [payGroupId, setPayGroupId] = useState<string>(
    current?.pay_group_id ? String(current.pay_group_id) : "",
  );
  const payGroupsQuery = useQuery({
    queryKey: queryKey(context, "pay-groups"),
    queryFn: ({ signal }) => employeesApi.payGroups(store.api, context, signal),
    retry: false,
  });
  const form = useForm<RunForm>({
    resolver: zodResolver(runFormSchema),
    defaultValues: current
      ? { ...current, employee_ids: current.employee_ids }
      : runDefaults(organization.currency, undefined, initial),
  });
  const employeeIds = form.watch("employee_ids");
  const selectionCandidate =
    initial?.employeeIds ?? current?.employee_ids ?? null;
  const selected = employeeIds !== null;
  const capability = usePayrollCapabilities(selected);
  const employees = useEmployees(selected && !employeeNames);
  const supported =
    capability.isSuccess &&
    !capability.isFetching &&
    capability.data.employee_scope === true;
  const selectionNames =
    employeeNames ??
    (employeeIds ?? []).map(
      (id) =>
        employees.data?.find((employee) => employee.id === id)?.name ??
        `Employee #${id}`,
    );
  const currencies = [
    ...new Set([
      organization.currency,
      form.getValues("currency"),
      ...Object.keys(currencyExponents),
    ]),
  ];
  return (
    <FormDialog
      open
      title={current ? "Edit pay run" : "New pay run"}
      description="Define the pay period and save a draft. Calculation is a separate step."
      submitLabel="Save payroll"
      pending={cmd.pending}
      submitDisabled={cmd.state.required || (selected && !supported)}
      dirty={
        (form.formState.isDirty ||
          payGroupId !== (current?.pay_group_id ? String(current.pay_group_id) : "")) &&
        !cmd.pending &&
        !cmd.state.required
      }
      error={cmd.error || undefined}
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
      onSubmit={(event) =>
        form.handleSubmit(async (v) => {
          if (v.employee_ids !== null && !supported) return;
          if (
            await cmd.execute("save", () =>
              payrollApi.save(
                store.api,
                context,
                {
                  ...v,
                  pay_group_id: payGroupId ? Number(payGroupId) : null,
                  ...(current?.updated_at
                    ? { expected_updated_at: current.updated_at }
                    : {}),
                  meta_json: current?.meta_json ?? {},
                },
                current?.id,
              ),
            )
          )
            close();
        })(event)
      }
    >
      <FormErrorSummary
        errors={form.formState.errors}
        getLabel={(path) => RUN_FIELD_LABELS[path] ?? path}
      />
      <RHFField
        control={form.control}
        name="title"
        label="Payroll title"
        required
      />
      <div className="form-grid">
        {(["period_start", "period_end", "pay_date"] as const).map((name) => (
          <RHFField
            key={name}
            control={form.control}
            name={name}
            label={RUN_FIELD_LABELS[name]!}
            inputProps={{ type: "date" }}
            required
          />
        ))}
        <RHFSelect
          control={form.control}
          name="currency"
          label="Currency"
          options={currencies.map((value) => ({ value, label: value }))}
        />
      </div>
      <RHFTextarea control={form.control} name="notes" label="Notes" />
      {(payGroupsQuery.data?.length ?? 0) > 0 && (
        <FormField
          label="Pay cycle"
          hint="Optionally filter this payroll run to workers in a specific pay cycle and scale salaried pay by its frequency."
        >
          <Select
            value={payGroupId}
            onChange={(e) => setPayGroupId(e.target.value)}
          >
            <option value="">All cycles (Monthly default)</option>
            {(payGroupsQuery.data ?? []).map((g) => (
              <option key={g.id} value={String(g.id)}>
                {g.name} ({g.frequency})
              </option>
            ))}
          </Select>
        </FormField>
      )}
      <FormField
        label="Employee scope"
        hint={selected ? selectionNames.join(", ") : undefined}
      >
        <Select
          value={selected ? "selected" : "all"}
          onChange={(event) =>
            form.setValue(
              "employee_ids",
              event.target.value === "selected" && selectionCandidate
                ? (selectionCandidate as [number, ...number[]])
                : null,
              { shouldDirty: true },
            )
          }
        >
          {selectionCandidate && selectionCandidate.length > 0 && (
            <option value="selected">
              Selected employees ({selectionCandidate.length})
            </option>
          )}
          <option value="all">All eligible employees</option>
        </Select>
      </FormField>
      {current?.employee_ids_invalid && (
        <InlineAlert tone="warning">
          The saved employee selection is invalid. Saving with All eligible
          employees will reset this run to all eligible employees.
        </InlineAlert>
      )}
      {selected && filteredSource && (
        <InlineAlert tone="warning">
          Payroll covers all selected employees’ time for the full period,
          including projects and statuses hidden by Timesheets filters.
        </InlineAlert>
      )}
      {selected && (capability.isPending || capability.isFetching) && (
        <p role="status" className="text-secondary">
          Checking whether this payroll can be limited to selected employees…
        </p>
      )}
      {selected && capability.isError && (
        <InlineAlert tone="warning">
          {capability.error instanceof ApiError &&
          capability.error.status === 404
            ? "Selected payroll requires a backend update before this draft can be saved."
            : "Unable to confirm payroll selection support. Retry before saving."}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void capability.refetch()}
          >
            Retry capability check
          </Button>
        </InlineAlert>
      )}
      {cmd.state.required && (
        <InlineAlert tone="warning">
          We could not confirm whether this pay run was saved. Close this
          dialog and check the pay run list before creating another.
        </InlineAlert>
      )}
    </FormDialog>
  );
}
const payForm = z.object({
  payment_reference: z.string().max(120),
  paid_date: dateOnlySchema,
  notes: z.string(),
});
export function PayDialog({
  run,
  close,
  onPaid,
}: {
  run: PayrollRun;
  close: () => void;
  onPaid: () => void;
}) {
  const { store } = useAuth(),
    { context } = useWorkspace(),
    cmd = usePayrollCommand(`run:${run.id}`),
    today = localCalendarDate(new Date()),
    form = useForm<z.input<typeof payForm>>({
      resolver: zodResolver(payForm),
      defaultValues: {
        payment_reference: "",
        paid_date: today,
        notes: "",
      },
    });
  return (
    <FormDialog
      open
      title="Record payment"
      description="Record a payment you have sent outside Rook. This also records advance repayments, loan deductions, reimbursements and employee ledger entries."
      submitLabel="Confirm payment"
      pending={cmd.pending}
      submitDisabled={cmd.state.required}
      error={cmd.error || undefined}
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
      onSubmit={(event) =>
        form.handleSubmit(async (v) => {
          await cmd.execute(
            "pay",
            () => payrollApi.pay(store.api, context, run.id, v),
            () => {
              onPaid();
              close();
            },
          );
        })(event)
      }
    >
      <DetailGrid
        columns={1}
        aria-label="Payment summary"
        items={[
          { label: "Pay run", value: run.title },
          {
            label: "Workers",
            value: run.employees_count,
          },
          {
            label: "Net pay recorded",
            value: <MoneyText minor={run.total_net_minor} currency={run.currency} />,
          },
        ]}
      />
      <RHFField
        control={form.control}
        name="payment_reference"
        label="Payment / bank reference"
        hint="Optional. For example, your bank's batch or transfer reference."
      />
      <RHFField
        control={form.control}
        name="paid_date"
        label="Disbursal date"
        inputProps={{ type: "date" }}
      />
      <RHFTextarea
        control={form.control}
        name="notes"
        label="Disbursal notes"
      />
      {cmd.state.required && (
        <InlineAlert tone="warning">
          We could not confirm whether the payout went through. Do not submit
          it again. Close this dialog and check the pay run&apos;s status.
        </InlineAlert>
      )}
    </FormDialog>
  );
}
