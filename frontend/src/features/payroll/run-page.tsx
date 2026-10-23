import { useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Calendar,
  CheckCircle2,
  Calculator,
  ShieldCheck,
  CreditCard,
  AlertTriangle,
} from "lucide-react";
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
  StatCard,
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

const STAGES = [
  { key: "DRAFT", label: "1. Draft Setup" },
  { key: "CALCULATED", label: "2. Calculated" },
  { key: "APPROVED", label: "3. Approved" },
  { key: "PAID", label: "4. Disbursed" },
];

function stageIndex(status: string) {
  switch (status) {
    case "DRAFT":
      return 0;
    case "CALCULATED":
      return 1;
    case "APPROVED":
      return 2;
    case "PAID":
      return 3;
    default:
      return 0;
  }
}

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

  const currentIdx = stageIndex(run.status);
  const isCancelled = run.status === "CANCELLED";

  return (
    <DetailPage
      title={run.title}
      description={`Pay Run #${run.run_number}`}
      breadcrumbs={<Link to={`/org/${context.orgId}/payroll`}>Payroll</Link>}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => void q.refetch()}
            disabled={cmd.pending}
          >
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
              className="gap-1.5 shadow-xs"
            >
              <Calculator className="h-4 w-4" />
              Calculate payroll
            </Button>
          )}
          {!blocked && actions.includes("approve") && (
            <ConfirmDialog
              trigger={
                <Button
                  disabled={cmd.pending}
                  className="gap-1.5 shadow-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Approve payroll
                </Button>
              }
              title="Approve Payroll Run?"
              description="Locks calculated earnings, deductions, hourly prorations, and payslips for payout."
              confirmLabel="Confirm approve"
              destructive={false}
              onConfirm={() => perform("approve")}
            />
          )}
          {!blocked && actions.includes("pay") && (
            <Button
              onClick={() => setDialog("pay")}
              className="gap-1.5 shadow-xs bg-primary hover:bg-primary/90 text-white"
            >
              <CreditCard className="h-4 w-4" />
              Disburse payroll
            </Button>
          )}
          {!blocked &&
            (["cancel", "delete"] as const)
              .filter((a) => actions.includes(a))
              .map((kind) => (
                <ConfirmDialog
                  key={kind}
                  trigger={
                    <Button variant="destructive" disabled={cmd.pending}>
                      {kind === "cancel" ? "Cancel payroll" : "Delete payroll"}
                    </Button>
                  }
                  title={`${kind === "cancel" ? "Cancel" : "Delete"} payroll?`}
                  description={
                    kind === "cancel"
                      ? "Cancels the run and every associated payslip. This action cannot be reversed."
                      : "Permanently deletes this pay run and all associated generated payslips."
                  }
                  confirmLabel={`Confirm ${kind}`}
                  destructive
                  onConfirm={() => perform(kind)}
                />
              ))}
        </div>
      }
    >
      <div className="space-y-6 w-full">
        {/* Payroll Progress Stepper */}
        {!isCancelled && (
          <div className="p-4 rounded-2xl bg-surface border border-border shadow-xs">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {STAGES.map((stage, idx) => {
                const isPassed = currentIdx > idx;
                const isCurrent = currentIdx === idx;
                return (
                  <div
                    key={stage.key}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border transition-colors ${
                      isCurrent
                        ? "bg-primary/5 border-primary/30 text-primary font-semibold"
                        : isPassed
                          ? "bg-surface-subtle border-border/80 text-text-secondary"
                          : "bg-surface border-transparent text-text-tertiary"
                    }`}
                  >
                    <div
                      className={`h-5 w-5 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                        isCurrent
                          ? "bg-primary text-white"
                          : isPassed
                            ? "bg-emerald-600 text-white"
                            : "bg-border text-text-tertiary"
                      }`}
                    >
                      {isPassed ? "✓" : idx + 1}
                    </div>
                    <span className="text-xs truncate">{stage.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Pay Run Overview Banner */}
        <div className="p-6 rounded-2xl bg-surface border border-border shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/80">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge domain="payroll" value={run.status} />
              <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                <Calendar className="h-3.5 w-3.5 text-text-tertiary" />
                <span>
                  Period: <DateText value={run.period_start} /> –{" "}
                  <DateText value={run.period_end} />
                </span>
              </div>
              <span className="text-xs text-text-secondary">
                {run.employee_ids === null
                  ? "All eligible employees"
                  : `Selected employees (${run.employee_ids.length})`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary">
              <span>
                Pay Date:{" "}
                <strong className="text-text-primary">
                  <DateText value={run.pay_date} />
                </strong>
              </span>
              {run.payment_reference && (
                <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Ref: {run.payment_reference}
                </span>
              )}
            </div>
          </div>

          {/* 4 Financial Stat Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard
              label="Gross Pay"
              value={
                <MoneyText
                  minor={run.total_gross_minor}
                  currency={run.currency}
                />
              }
              scope={`${run.employees_count} active workers`}
            />
            <StatCard
              label="Total Deductions"
              value={
                <span className="text-destructive">
                  {run.total_deductions_minor > 0 ? "-" : ""}
                  <MoneyText
                    minor={run.total_deductions_minor}
                    currency={run.currency}
                  />
                </span>
              }
              scope="Taxes, LOP, and missing hours"
            />
            <StatCard
              label="Reimbursements"
              value={
                <MoneyText
                  minor={run.total_reimbursements_minor}
                  currency={run.currency}
                />
              }
              scope="Approved expense claims"
            />
            <StatCard
              label="Net Payout Obligation"
              value={
                <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                  <MoneyText
                    minor={run.total_net_minor}
                    currency={run.currency}
                  />
                </span>
              }
              scope="Payable to workforce accounts"
            />
          </div>

          {run.notes && (
            <p className="pt-3 border-t border-border/60 text-xs text-text-secondary italic">
              Note: {run.notes}
            </p>
          )}
        </div>

        {blocked && (
          <InlineAlert tone="warning">
            The command outcome is uncertain. Writes are blocked until
            persisted state is reviewed.
            <Button
              disabled={cmd.state.pending}
              variant="secondary"
              size="sm"
              onClick={() => void reload()}
              className="ml-2"
            >
              Review server state
            </Button>
          </InlineAlert>
        )}
        {review && <InlineAlert>{review}</InlineAlert>}
        {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}

        {/* Exceptions & Admin Overrides Panel */}
        {(run.exceptions.length > 0 || run.overrides.length > 0) && (
          <div className="p-5 rounded-2xl bg-amber-500/5 border border-amber-500/20 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-semibold text-xs uppercase tracking-wider">
                <AlertTriangle className="h-4 w-4" />
                <span>
                  Exceptions & Audit Overrides ({run.exceptions.length}{" "}
                  exceptions)
                </span>
              </div>
              {canManage(role) &&
                actions.includes("calculate") &&
                !blocked &&
                run.exceptions.some((e) => e.type === "UNAPPROVED_HOURS") && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setDialog("override")}
                    className="text-xs"
                  >
                    Override unapproved hours
                  </Button>
                )}
            </div>

            <div className="space-y-2 text-xs text-text-secondary">
              {run.exceptions.map((e, i) => (
                <div
                  key={i}
                  className="p-2.5 rounded-xl bg-surface border border-border/60"
                >
                  <strong className="text-text-primary">{e.type}</strong>:{" "}
                  {e.message}{" "}
                  {e.entry_ids.length > 0 && (
                    <span className="text-text-tertiary">
                      (Entries: {e.entry_ids.join(", ")})
                    </span>
                  )}
                </div>
              ))}
              {run.overrides.map((o, i) => (
                <div
                  key={i}
                  className="p-2.5 rounded-xl bg-surface border border-border/60 text-xs"
                >
                  <strong className="text-text-primary">Admin Override</strong>:{" "}
                  {o.reason} · Entries: {o.entry_ids.join(", ")} ·{" "}
                  <DateText value={o.timestamp} kind="timestamp" />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Payslips Roster Table */}
        <div className="rounded-2xl bg-surface border border-border shadow-xs overflow-hidden">
          <div className="p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-text-primary">
                Workforce Payslips ({slips.data?.length ?? 0})
              </h3>
              <p className="text-xs text-text-secondary">
                Hours-prorated base earnings, overtime additions, and statutory
                deductions.
              </p>
            </div>
          </div>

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
                  <div>
                    <Link
                      to={`/org/${context.orgId}/payroll/${id}/payslips/${row.original.id}`}
                      className="font-medium text-text-primary hover:text-primary transition-colors text-xs block"
                    >
                      {row.original.employee_name ||
                        `Employee #${row.original.employee_id}`}
                    </Link>
                    <span className="text-[11px] text-text-tertiary">
                      {row.original.department} · {row.original.employee_role}
                    </span>
                  </div>
                ),
              },
              {
                accessorKey: "employee_code",
                header: "Code",
                cell: ({ row }) => (
                  <span className="text-xs font-mono text-text-secondary">
                    {row.original.employee_code || "—"}
                  </span>
                ),
              },
              {
                accessorKey: "regular_hours",
                header: "Logged Hours",
                meta: { align: "right" },
                cell: ({ row }) => {
                  const reg = row.original.regular_hours;
                  const ot = row.original.overtime_hours;
                  return (
                    <div className="text-xs font-mono tabular-nums">
                      <span>{reg}h reg</span>
                      {ot > 0 && (
                        <span className="text-amber-600 dark:text-amber-400 ml-1">
                          +{ot}h OT
                        </span>
                      )}
                    </div>
                  );
                },
              },
              {
                accessorKey: "basic_salary_minor",
                header: "Basic Pay",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <span className="text-xs font-mono tabular-nums text-text-secondary">
                    <MoneyText
                      minor={row.original.basic_salary_minor}
                      currency={row.original.currency}
                    />
                  </span>
                ),
              },
              {
                accessorKey: "gross_pay_minor",
                header: "Gross Pay",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <span className="text-xs font-mono tabular-nums text-text-secondary">
                    <MoneyText
                      minor={row.original.gross_pay_minor}
                      currency={row.original.currency}
                    />
                  </span>
                ),
              },
              {
                accessorKey: "total_deductions_minor",
                header: "Deductions",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <span className="text-xs font-mono tabular-nums text-destructive">
                    {row.original.total_deductions_minor > 0 ? "-" : ""}
                    <MoneyText
                      minor={row.original.total_deductions_minor}
                      currency={row.original.currency}
                    />
                  </span>
                ),
              },
              {
                accessorKey: "net_pay_minor",
                header: "Net Pay",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <span className="text-xs font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    <MoneyText
                      minor={row.original.net_pay_minor}
                      currency={row.original.currency}
                    />
                  </span>
                ),
              },
              {
                accessorKey: "status",
                header: "Status",
                cell: ({ row }) => (
                  <StatusBadge domain="payroll" value={row.original.status} />
                ),
              },
              {
                id: "actions",
                header: "",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <Link
                    to={`/org/${context.orgId}/payroll/${id}/payslips/${row.original.id}`}
                  >
                    <Button variant="ghost" size="sm" className="h-7 text-xs">
                      View Payslip
                    </Button>
                  </Link>
                ),
              },
            ]}
          />
        </div>
      </div>

      {dialog === "edit" && (
        <RunDialog current={run} close={() => setDialog("")} />
      )}
      {dialog === "pay" && (
        <PayDialog
          run={run}
          close={() => setDialog("")}
          onPaid={() => void q.refetch()}
        />
      )}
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
        <div className="space-y-4">
          <p className="text-xs text-text-secondary">
            Select unapproved entries to override ({ids.length} entries):
          </p>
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
        </div>
      </FormPage>
    </Dialog>
  );
}
