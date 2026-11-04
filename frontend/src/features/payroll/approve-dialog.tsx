import { useForm } from "react-hook-form";
import {
  DetailGrid,
  FormDialog,
  InlineAlert,
  MoneyText,
  RHFCheckbox,
} from "../../design-system";
import { exceptionCounts, type PayrollRun } from "./model";

/**
 * Review step before approval. Shows the persisted totals and the exception count, and requires an
 * explicit acknowledgement while exceptions remain. It never changes what is sent: `onConfirm`
 * performs the same approve call as before.
 */
export function ApproveDialog({
  run,
  onConfirm,
  onClose,
  pending,
  error,
}: {
  run: PayrollRun;
  /** Resolves true when the approval succeeded and the dialog may close. */
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
  pending: boolean;
  error?: string;
}) {
  const form = useForm<{ acknowledged: boolean }>({
    defaultValues: { acknowledged: false },
  });
  const acknowledged = form.watch("acknowledged");
  const exceptionTotal = run.exceptions.length;
  const affectedWorkers = new Set(
    run.exceptions.map((e) => e.employee_name || e.employee_id || e.message),
  ).size;
  const counts = exceptionCounts(run.exceptions);
  return (
    <FormDialog
      open
      title="Approve pay run"
      description="Approving locks the calculated earnings, deductions and payslips so the pay run can be paid. Check the totals first."
      submitLabel="Confirm approve"
      pending={pending}
      submitDisabled={exceptionTotal > 0 && !acknowledged}
      error={error}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      onSubmit={async () => {
        if (await onConfirm()) onClose();
      }}
    >
      <DetailGrid
        columns={1}
        aria-label="Pay run totals"
        items={[
          { label: "Pay run", value: `${run.title} (${run.run_number})` },
          { label: "Workers", value: run.employees_count },
          {
            label: `Gross pay (${run.currency})`,
            value: (
              <MoneyText
                minor={run.total_gross_minor}
                currency={run.currency}
              />
            ),
          },
          {
            label: `Deductions (${run.currency})`,
            value: (
              <span className="text-destructive">
                {run.total_deductions_minor > 0 ? "-" : ""}
                <MoneyText
                  minor={run.total_deductions_minor}
                  currency={run.currency}
                />
              </span>
            ),
          },
          {
            label: `Reimbursements (${run.currency})`,
            value: (
              <MoneyText
                minor={run.total_reimbursements_minor}
                currency={run.currency}
              />
            ),
          },
          {
            label: `Net pay (${run.currency})`,
            value: (
              <strong>
                <MoneyText minor={run.total_net_minor} currency={run.currency} />
              </strong>
            ),
          },
        ]}
      />
      {exceptionTotal === 0 ? (
        <p className="text-secondary">No exceptions were found.</p>
      ) : (
        <>
          <InlineAlert tone="warning">
            {exceptionTotal === 1
              ? "This pay run has 1 exception"
              : `This pay run has ${exceptionTotal} exceptions`}{" "}
            affecting {affectedWorkers}{" "}
            {affectedWorkers === 1 ? "worker" : "workers"}:{" "}
            {counts.map((c) => `${c.label} (${c.count})`).join(", ")}.
          </InlineAlert>
          <RHFCheckbox
            control={form.control}
            name="acknowledged"
            label={`I have reviewed the ${exceptionTotal === 1 ? "exception" : `${exceptionTotal} exceptions`} and want to approve this pay run anyway.`}
          />
        </>
      )}
    </FormDialog>
  );
}
