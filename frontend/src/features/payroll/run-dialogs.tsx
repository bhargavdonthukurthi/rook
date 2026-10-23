import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFTextarea,
  RHFSelect,
  InlineAlert,
  MoneyText,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useEmployees } from "../employees/hooks";
import { ApiError } from "../../api/errors";
import { payrollApi } from "../../api/payroll";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { usePayrollCapabilities, usePayrollCommand } from "./hooks";
import {
  runDefaults,
  runFormSchema,
  type RunForm,
  type PayrollRun,
} from "./model";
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
  const form = useForm<RunForm>({
    resolver: zodResolver(runFormSchema),
    defaultValues: current
      ? { ...current, employee_ids: current.employee_ids }
      : runDefaults(organization.currency, undefined, initial),
  });
  const employeeIds = form.watch("employee_ids");
  const selectionCandidate = initial?.employeeIds ?? current?.employee_ids ?? null;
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
  return (
    <Dialog
      open
      title={current ? "Edit payroll" : "New payroll run"}
      description="Define a payroll period and save a draft. Calculation is a separate step."
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
    >
      <FormPage
        noValidate
        title="Payroll period"
        unsaved={form.formState.isDirty && !cmd.pending}
        onSubmit={form.handleSubmit(async (v) => {
          if (v.employee_ids !== null && !supported) return;
          if (
            await cmd.execute("save", () =>
              payrollApi.save(
                store.api,
                context,
                { ...v, meta_json: current?.meta_json ?? {} },
                current?.id,
              ),
            )
          )
            close();
        })}
        saveActions={
          <>
            <Button
              type="submit"
              pending={cmd.pending}
              disabled={cmd.state.required || (selected && !supported)}
            >
              Save payroll
            </Button>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
          </>
        }
      >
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
              label={
                {
                  period_start: "Period start",
                  period_end: "Period end",
                  pay_date: "Pay date",
                }[name]
              }
              inputProps={{ type: "date" }}
              required
            />
          ))}
          <RHFSelect
            control={form.control}
            name="currency"
            label="Currency"
            options={[
              ...new Set([
                organization.currency,
                form.getValues("currency"),
                "INR",
                "USD",
                "EUR",
                "GBP",
                "AED",
                "SAR",
                "KWD",
                "JPY",
              ]),
            ].map((value) => ({ value, label: value }))}
          />
        </div>
        <RHFTextarea control={form.control} name="notes" label="Notes" />
        <fieldset className="space-y-2 border-t border-border pt-4">
          <legend className="font-medium text-sm">Employee scope</legend>
          {selectionCandidate && selectionCandidate.length > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="employee-scope"
                checked={selected}
                onChange={() =>
                  form.setValue("employee_ids", selectionCandidate, {
                    shouldDirty: true,
                  })
                }
              />
              Selected employees ({selectionCandidate.length})
            </label>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="employee-scope"
              checked={!selected}
              onChange={() =>
                form.setValue("employee_ids", null, { shouldDirty: true })
              }
            />
            All eligible employees
          </label>
          {selected && (
            <p className="text-sm text-text-secondary">
              {selectionNames.join(", ")}
            </p>
          )}
        </fieldset>
        {selected && filteredSource && (
          <InlineAlert tone="warning">
            Payroll covers all selected employees’ time for the full period,
            including projects and statuses hidden by Timesheets filters.
          </InlineAlert>
        )}
        {selected && (capability.isPending || capability.isFetching) && (
          <p className="text-sm">Checking payroll selection support…</p>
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
        {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}
        {cmd.state.required && (
          <InlineAlert tone="warning">
            The save outcome is uncertain. Close and review persisted payroll
            runs before creating another record.
          </InlineAlert>
        )}
      </FormPage>
    </Dialog>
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
        payment_reference: `NEFT-BATCH-${today.replaceAll("-", "")}`,
        paid_date: today,
        notes: "",
      },
    });
  return (
    <Dialog
      open
      title="Disburse payroll"
      description="Records advance repayments, loan deductions, paid reimbursements and employee ledger entries atomically."
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
    >
      <FormPage
        noValidate
        title="Confirm disbursement"
        onSubmit={form.handleSubmit(async (v) => {
          await cmd.execute(
            "pay",
            () => payrollApi.pay(store.api, context, run.id, v),
            () => {
              onPaid();
              close();
            },
          );
        })}
        saveActions={
          <Button
            type="submit"
            pending={cmd.pending}
            disabled={cmd.state.required}
          >
            Confirm payout
          </Button>
        }
      >
        <MoneyText minor={run.total_net_minor} currency={run.currency} />
        <p>
          {run.employees_count} employees in {run.title}
        </p>
        <RHFField
          control={form.control}
          name="payment_reference"
          label="Payment / bank reference"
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
        {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}
        {cmd.state.required && (
          <InlineAlert tone="warning">
            The payout outcome is uncertain. Do not submit another payout. Close
            and review server state.
          </InlineAlert>
        )}
      </FormPage>
    </Dialog>
  );
}
