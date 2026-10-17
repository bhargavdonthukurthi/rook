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
import { payrollApi } from "../../api/payroll";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { usePayrollCommand } from "./hooks";
import {
  runDefaults,
  runFormSchema,
  type RunForm,
  type PayrollRun,
} from "./model";
export function RunDialog({
  current,
  close,
}: {
  current?: PayrollRun;
  close: () => void;
}) {
  const { store } = useAuth(),
    { context, organization } = useWorkspace(),
    cmd = usePayrollCommand(current ? `run:${current.id}` : "create");
  const form = useForm<RunForm>({
    resolver: zodResolver(runFormSchema),
    defaultValues: current
      ? { ...current }
      : runDefaults(organization.currency),
  });
  return (
    <Dialog
      open
      title={current ? "Edit payroll" : "New payroll run"}
      description="Define a payroll period. The server validates and calculates the run."
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
    >
      <FormPage
        noValidate
        title="Payroll period"
        unsaved={form.formState.isDirty && !cmd.pending}
        onSubmit={form.handleSubmit(async (v) => {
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
              disabled={cmd.state.required}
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
