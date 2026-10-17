import { useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  DataTable,
  StatusBadge,
  MoneyText,
  DateText,
  InlineAlert,
  LoadingState,
  ErrorState,
  ConfirmDialog,
  Dialog,
  RHFTextarea,
  FormField,
  Input,
  DetailPanel,
} from "../../design-system";
import { DetailPage, FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { payrollApi } from "../../api/payroll";
import { safeMessage } from "../../api/errors";
import { usePayrollRun, usePayslips, usePayrollCommand } from "./hooks";
import {
  payrollActions,
  overridePayload,
  type PayrollRun,
  type Payslip,
} from "./model";
import { RunDialog, PayDialog } from "./run-dialogs";
export default function RunPage() {
  const { runId } = useParams(),
    { context } = useWorkspace();
  return (
    <RunOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}:${runId}`}
      id={Number(runId)}
    />
  );
}
function RunOwner({ id }: { id: number }) {
  const { context, role } = useWorkspace(),
    { store } = useAuth(),
    nav = useNavigate(),
    q = usePayrollRun(id),
    slips = usePayslips(id),
    cmd = usePayrollCommand(`run:${id}`);
  const [dialog, setDialog] = useState(""),
    [review, setReview] = useState("");
  if (q.isLoading) return <LoadingState />;
  if (!q.data || q.isError)
    return <ErrorState onRetry={() => void q.refetch()} />;
  const run = q.data,
    actions = payrollActions(run.status, role),
    blocked = cmd.state.required;
  const perform = async (
    kind: "calculate" | "approve" | "cancel" | "delete",
  ) => {
    await cmd.execute<unknown>(
      kind,
      () =>
        kind === "delete"
          ? payrollApi.remove(store.api, context, id)
          : payrollApi[kind](store.api, context, id),
      () => {
        if (kind === "delete") void nav(`/org/${context.orgId}/payroll`);
      },
    );
  };
  const reload = async () => {
    const version = cmd.recovery.snapshot().version;
    if (cmd.state.pending) return;
    try {
      const fresh = await payrollApi.get(store.api, context, id);
      if (
        !cmd.current() ||
        cmd.recovery.snapshot().pending ||
        version !== cmd.recovery.snapshot().version
      )
        return;
      await cmd.invalidate();
      if (
        cmd.recovery
          .snapshot()
          .receipts.some((r) => r.operation.label === "pay") &&
        fresh.status !== "PAID"
      ) {
        setReview(
          "Payout remains blocked until the server confirms payment. Ask an administrator to reconcile the banking and ledger outcome.",
        );
        return;
      }
      cmd.recovery.accept(version);
      setReview("Persisted payroll reviewed.");
    } catch (e) {
      if (cmd.current()) setReview(safeMessage(e));
    }
  };
  return (
    <DetailPage
      title={run.title}
      description={run.run_number}
      breadcrumbs={<Link to={`/org/${context.orgId}/payroll`}>Payroll</Link>}
      actions={
        <>
          <Button variant="secondary" onClick={() => void q.refetch()}>
            Refresh payroll
          </Button>
          {!blocked && actions.includes("edit") && (
            <Button variant="secondary" onClick={() => setDialog("edit")}>
              Edit payroll
            </Button>
          )}
          {!blocked && actions.includes("calculate") && (
            <Button
              pending={cmd.pending}
              onClick={() => void perform("calculate")}
            >
              Calculate payroll
            </Button>
          )}
          {!blocked && actions.includes("pay") && (
            <Button onClick={() => setDialog("pay")}>Disburse payroll</Button>
          )}
          {!blocked &&
            (["approve", "cancel", "delete"] as const)
              .filter((a) => actions.includes(a))
              .map((kind) => (
                <ConfirmDialog
                  key={kind}
                  trigger={
                    <Button
                      variant={kind === "approve" ? "primary" : "destructive"}
                      disabled={cmd.pending}
                    >
                      {kind === "approve"
                        ? "Approve payroll"
                        : kind === "cancel"
                          ? "Cancel payroll"
                          : "Delete payroll"}
                    </Button>
                  }
                  title={`${kind} payroll?`}
                  description={
                    kind === "approve"
                      ? "Locks calculated earnings, deductions and payslips for payout."
                      : kind === "cancel"
                        ? "Cancels the run and every associated payslip."
                        : "Permanently deletes this run and its payslips."
                  }
                  confirmLabel={`Confirm ${kind}`}
                  destructive={kind !== "approve"}
                  onConfirm={() => perform(kind)}
                />
              ))}
        </>
      }
    >
      <p>
        <DateText value={run.period_start} /> –{" "}
        <DateText value={run.period_end} /> · Pay date{" "}
        <DateText value={run.pay_date} />
      </p>
      <StatusBadge domain="payroll" value={run.status} />
      <div className="metric-grid">
        {[
          ["Gross pay", run.total_gross_minor],
          ["Deductions", run.total_deductions_minor],
          ["Reimbursements", run.total_reimbursements_minor],
          ["Net pay", run.total_net_minor],
        ].map(([label, minor]) => (
          <DetailPanel key={label} title={String(label)}>
            <MoneyText minor={Number(minor)} currency={run.currency} />
          </DetailPanel>
        ))}
      </div>
      {run.notes && <p>{run.notes}</p>}
      {run.payment_reference && (
        <p>
          Payment reference: {run.payment_reference} ·{" "}
          <DateText value={run.paid_date} />
        </p>
      )}
      {blocked && (
        <InlineAlert tone="warning">
          The command outcome is uncertain. Writes are blocked until persisted
          state is reviewed.
          <Button
            disabled={cmd.state.pending}
            variant="secondary"
            onClick={() => void reload()}
          >
            Review server state
          </Button>
        </InlineAlert>
      )}
      {review && <InlineAlert>{review}</InlineAlert>}
      {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}
      {(run.exceptions.length > 0 || run.overrides.length > 0) && (
        <DetailPanel title="Exceptions and overrides">
          {run.exceptions.map((e, i) => (
            <p key={i}>
              {e.type}: {e.message}{" "}
              {e.entry_ids.length > 0 && `Entries: ${e.entry_ids.join(", ")}`}
            </p>
          ))}
          {run.overrides.map((o, i) => (
            <p key={i}>
              Override by user {o.user_id}: {o.reason} · Entries{" "}
              {o.entry_ids.join(", ")} ·{" "}
              <DateText value={o.timestamp} kind="timestamp" />
            </p>
          ))}
          {canManage(role) &&
            actions.includes("calculate") &&
            !blocked &&
            run.exceptions.some((e) => e.type === "UNAPPROVED_HOURS") && (
              <Button variant="secondary" onClick={() => setDialog("override")}>
                Override unapproved hours
              </Button>
            )}
        </DetailPanel>
      )}
      <DataTable<Payslip>
        mode="client"
        label="Payslips"
        data={slips.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={slips.isLoading}
        error={slips.isError ? "Unable to load payslips." : undefined}
        onRetry={() => void slips.refetch()}
        columns={[
          {
            accessorKey: "employee_name",
            header: "Employee",
            cell: ({ row }) => (
              <Link
                to={`/org/${context.orgId}/payroll/${id}/payslips/${row.original.id}`}
              >
                {row.original.employee_name ||
                  `Employee ${row.original.employee_id}`}
              </Link>
            ),
          },
          { accessorKey: "employee_code", header: "Code" },
          { accessorKey: "payslip_number", header: "Payslip" },
          {
            accessorKey: "status",
            header: "Status",
            cell: ({ row }) => (
              <StatusBadge domain="payroll" value={row.original.status} />
            ),
          },
          {
            accessorKey: "net_pay_minor",
            header: "Net pay",
            meta: { align: "right" },
            cell: ({ row }) => (
              <MoneyText
                minor={row.original.net_pay_minor}
                currency={row.original.currency}
              />
            ),
          },
        ]}
      />
      {dialog === "edit" && (
        <RunDialog current={run} close={() => setDialog("")} />
      )}{" "}
      {dialog === "pay" && (
        <PayDialog
          run={run}
          close={() => setDialog("")}
          onPaid={() => void q.refetch()}
        />
      )}{" "}
      {dialog === "override" && (
        <OverrideDialog run={run} close={() => setDialog("")} />
      )}
    </DetailPage>
  );
}
const overrideForm = z.object({
  reason: z.string().trim().min(1, "An override reason is required."),
  ids: z.array(z.number()).min(1, "Select at least one entry."),
});
function OverrideDialog({
  run,
  close,
}: {
  run: PayrollRun;
  close: () => void;
}) {
  const { store } = useAuth(),
    { context } = useWorkspace(),
    cmd = usePayrollCommand(`run:${run.id}`),
    ids = [
      ...new Set(
        run.exceptions
          .filter((e) => e.type === "UNAPPROVED_HOURS")
          .flatMap((e) => e.entry_ids),
      ),
    ];
  const form = useForm<z.infer<typeof overrideForm>>({
      resolver: zodResolver(overrideForm),
      defaultValues: { reason: "", ids },
    }),
    selected = form.watch("ids");
  return (
    <Dialog
      open
      title="Override unapproved hours"
      description="Includes only selected unapproved timesheet entries in recalculation. Other exceptions remain visible."
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
    >
      <FormPage
        noValidate
        title="Admin override"
        onSubmit={form.handleSubmit(async (v) => {
          await cmd.execute(
            "calculate",
            () =>
              payrollApi.calculate(
                store.api,
                context,
                run.id,
                overridePayload(run.exceptions, v.ids, v.reason),
              ),
            close,
          );
        })}
        saveActions={
          <Button
            type="submit"
            pending={cmd.pending}
            disabled={cmd.state.required}
          >
            Recalculate with override
          </Button>
        }
      >
        {ids.map((id) => (
          <FormField key={id} label={`Include entry ${id}`}>
            <Input
              type="checkbox"
              checked={selected.includes(id)}
              onChange={(e) =>
                form.setValue(
                  "ids",
                  e.target.checked
                    ? [...selected, id]
                    : selected.filter((i) => i !== id),
                  { shouldValidate: true },
                )
              }
            />
          </FormField>
        ))}
        {form.formState.errors.ids?.message && (
          <InlineAlert tone="error">
            {form.formState.errors.ids.message}
          </InlineAlert>
        )}
        <RHFTextarea
          control={form.control}
          name="reason"
          label="Override reason"
          required
        />
        {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
