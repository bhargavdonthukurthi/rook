import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Banknote, Calculator, CreditCard, ShieldCheck } from "lucide-react";
import type { OnChangeFn, RowSelectionState } from "@tanstack/react-table";
import {
  Badge,
  Breadcrumbs,
  Button,
  Checkbox,
  buttonVariants,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  ErrorState,
  FormDialog,
  HighlightsPanel,
  InlineAlert,
  Input,
  LoadingState,
  MoneyInput,
  MoneyText,
  Path,
  RHFTextarea,
  RowActions,
  Select,
  StatusBadge,
  Textarea,
  selectionColumn,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { payrollApi } from "../../api/payroll";
import { ApiError, safeMessage } from "../../api/errors";
import { localCalendarDate } from "../../domain/dates";
import { formatHours } from "../../domain/number-format";
import { useMonthlyTimesheets } from "../timesheets/public";
import { usePayrollRun, usePayslips, usePayrollCommand } from "./hooks";
import {
  exceptionLabel,
  formatDateOnly,
  payrollActions,
  overridePayload,
  resolveEntries,
  type EntryRef,
  type PayrollRun,
  type Payslip,
} from "./model";
import { RunDialog, PayDialog } from "./run-dialogs";
import { ApproveDialog } from "./approve-dialog";

/** Presentation only: which action is available still comes from the server-driven `payrollActions`. */
const PATH_STEPS = [
  { id: "DRAFT", label: "Draft" },
  { id: "CALCULATED", label: "Calculated" },
  { id: "APPROVED", label: "Approved" },
  { id: "PAID", label: "Recorded paid" },
];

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

function RunStateShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const { context } = useWorkspace();
  return (
    <DetailPage
      title={title}
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Payroll", href: `/org/${context.orgId}/payroll` },
            { label: "Pay run" },
          ]}
        />
      }
    >
      {children}
    </DetailPage>
  );
}

function EntryList({
  entries,
  showEmployee = false,
  orgId,
  periodStart,
}: {
  entries: readonly EntryRef[];
  showEmployee?: boolean;
  orgId: number | null;
  periodStart?: string;
}) {
  if (entries.length === 0) return <span className="text-muted">None</span>;
  return (
    <ul>
      {entries.map((entry) => {
        const targetDate = entry.date || periodStart;
        const timesheetParams = new URLSearchParams({ view: "weekly" });
        if (targetDate) timesheetParams.set("week", targetDate);
        if (entry.employeeId) timesheetParams.set("employee_id", String(entry.employeeId));
        const timesheetHref =
          orgId !== null
            ? `/org/${orgId}/timesheets?${timesheetParams.toString()}`
            : null;
        return (
          <li key={entry.id}>
            {showEmployee && entry.employee ? `${entry.employee}, ` : ""}
            {entry.date ? (
              <DateText value={entry.date} />
            ) : (
              <span className="text-muted">Date unavailable</span>
            )}
            {entry.hours !== null && <> · {formatHours(entry.hours)}</>}{" "}
            {timesheetHref ? (
              <Link to={timesheetHref} className="underline">
                (entry #{entry.id})
              </Link>
            ) : (
              <span className="text-muted">(entry #{entry.id})</span>
            )}
          </li>
        );
      })}
    </ul>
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
  const [adjEmployeeId, setAdjEmployeeId] = useState<string>("");
  const [adjReason, setAdjReason] = useState("");
  const [adjType, setAdjType] = useState("RETRO_PAY");
  const [adjName, setAdjName] = useState("");
  const [adjAmountMinor, setAdjAmountMinor] = useState<number | null>(null);
  const run = q.data;
  const readiness = useQuery({
    queryKey: queryKey(context, "payroll-run-readiness", id),
    queryFn: ({ signal }) => payrollApi.readiness(store.api, context, id, signal),
    enabled: !!run && ["DRAFT", "CALCULATED"].includes(run.status) && !run.archived_at,
    retry: false,
  });
  const hasEntries = !!run?.exceptions.some((e) => e.entry_ids.length > 0);
  const timesheets = useMonthlyTimesheets(
    { start_date: run?.period_start, end_date: run?.period_end },
    hasEntries || !!run?.overrides.some((o) => o.entry_ids.length > 0),
  );

  if (q.isLoading)
    return (
      <RunStateShell title="Pay run">
        <LoadingState label="Loading pay run" />
      </RunStateShell>
    );
  if (!run || q.isError)
    return (
      <RunStateShell title="Pay run">
        <ErrorState
          title={
            q.error instanceof ApiError && q.error.status === 404
              ? "Pay run not found"
              : "Could not load this pay run"
          }
          description={safeMessage(q.error)}
          onRetry={() => void q.refetch()}
          action={
            <Link
              to={`/org/${context.orgId}/payroll`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to payroll
            </Link>
          }
        />
      </RunStateShell>
    );

  const actions = run.archived_at ? [] : payrollActions(run.status, role).filter((action) => action !== "delete"),
    blocked = cmd.state.required,
    isCancelled = run.status === "CANCELLED" || run.status === "REVERSED",
    canApprove = actions.includes("approve");

  const perform = (kind: "calculate" | "approve" | "cancel" | "delete") =>
    cmd.execute<unknown>(
      kind,
      () =>
        kind === "delete"
          ? payrollApi.remove(store.api, context, id)
          : payrollApi[kind](store.api, context, id),
      () => {
        if (kind === "delete") void nav(`/org/${context.orgId}/payroll`);
      },
    );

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
          "The payout is still blocked because the server has not confirmed payment. Ask an administrator to check the bank and ledger records.",
        );
        return;
      }
      cmd.recovery.accept(version);
      setReview("The saved pay run has been checked. You can continue.");
    } catch (e) {
      if (cmd.current()) setReview(safeMessage(e));
    }
  };

  const scope = run.employee_ids_invalid
    ? "Invalid saved selection"
    : run.employee_ids === null
      ? "All eligible employees"
      : `Selected employees (${run.employee_ids.length})`;
  const policyProv =
    run.meta_json &&
    typeof run.meta_json === "object" &&
    "policy_provenance" in run.meta_json &&
    run.meta_json.policy_provenance &&
    typeof run.meta_json.policy_provenance === "object"
      ? (run.meta_json.policy_provenance as Record<string, unknown>)
      : null;
  const policyLabel = policyProv
    ? typeof policyProv.org_policy_version_number === "number"
      ? `Business default · v${policyProv.org_policy_version_number} (as of ${String(policyProv.as_of_date ?? run.period_start)})`
      : `Workspace settings fallback (as of ${String(policyProv.as_of_date ?? run.period_start)})`
    : "Not recorded (legacy run)";
  const runsPath = `/org/${context.orgId}/payroll`;

  const exceptionRows = run.exceptions.map((e, key) => ({
    key,
    label: exceptionLabel(e.type),
    employee: e.employee_name,
    message: e.message,
    entries: resolveEntries(e.entry_ids, e.employee_name, timesheets.data),
  }));
  const overrideRows = run.overrides.map((o, key) => ({
    key,
    reason: o.reason,
    timestamp: o.timestamp,
    entries: resolveEntries(o.entry_ids, "", timesheets.data),
  }));
  const canOverride =
    canManage(role) &&
    actions.includes("calculate") &&
    !blocked &&
    run.exceptions.some((e) => e.type === "UNAPPROVED_HOURS");

  // Cancel and delete are destructive: they live in the overflow menu, like every other record page.
  const destructiveItems = blocked
    ? []
    : (["cancel"] as const)
        .filter((a) => actions.includes(a))
        .map((kind) => ({
          label: kind === "cancel" ? "Cancel payroll" : "Delete payroll",
          destructive: true,
          disabled: cmd.pending,
          onSelect: () => setDialog(kind),
        })).concat(canManage(role) && run.archived_at && ["DRAFT", "CALCULATED", "CANCELLED"].includes(run.status) ? [{
          label: "Delete payroll", destructive: true, disabled: cmd.pending, onSelect: () => setDialog("delete"),
        }] : []).concat(canManage(role) && (run.archived_at || run.status !== "APPROVED") ? [{
          label: run.archived_at ? "Restore payroll" : "Archive payroll", destructive: false, disabled: cmd.pending, onSelect: () => setDialog(run.archived_at ? "restore" : "archive"),
        }] : []).concat(role === "owner" && run.status === "PAID" && !run.archived_at ? [{
          label: "Reverse payment record",
          destructive: true,
          disabled: cmd.pending,
          onSelect: () => setDialog("reverse"),
        }] : []);
  const headerActions = (
    <>
      {!blocked && actions.includes("edit") && (
        <Button size="sm" variant="secondary" onClick={() => setDialog("edit")}>
          Edit
        </Button>
      )}
      {!blocked && actions.includes("calculate") && (
        <Button
          size="sm"
          variant={canApprove ? "secondary" : "primary"}
          pending={cmd.pending}
          onClick={() => void perform("calculate")}
        >
          <Calculator aria-hidden="true" />
          Calculate
        </Button>
      )}
      {!blocked && canApprove && (
        <Button size="sm" disabled={cmd.pending} onClick={() => setDialog("approve")}>
          <ShieldCheck aria-hidden="true" />
          Approve
        </Button>
      )}
      {!blocked && actions.includes("pay") && (
        <Button size="sm" disabled={cmd.pending} onClick={() => setDialog("pay")}>
          <CreditCard aria-hidden="true" />
          Record payment
        </Button>
      )}
      {!blocked &&
        canManage(role) &&
        run.status === "PAID" &&
        !run.archived_at &&
        run.run_type !== "ADJUSTMENT" && (
          <Button
            size="sm"
            variant="secondary"
            disabled={cmd.pending}
            onClick={() => {
              const firstSlip = slips.data?.[0];
              setAdjEmployeeId(firstSlip ? String(firstSlip.employee_id) : "");
              setAdjReason("");
              setAdjName("");
              setAdjAmountMinor(null);
              setDialog("adjust");
            }}
          >
            Create adjustment run
          </Button>
        )}
    </>
  );

  return (
    <RecordPage
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[{ label: "Payroll", href: runsPath }, { label: run.title }]}
        />
      }
      highlights={
        <HighlightsPanel
          icon={<Banknote />}
          objectLabel={`Pay run ${run.run_number}`}
          title={run.title}
          status={
            <StatusBadge domain="payroll" value={run.status} />
          }
          actions={headerActions}
          overflow={
            <RowActions subject={run.title} items={[
              { label: "Refresh payroll", disabled: cmd.pending, onSelect: () => void q.refetch() },
              ...destructiveItems,
            ]} />
          }
          fields={[
            { label: "Net pay", kind: "financial" as const, value: <MoneyText minor={run.total_net_minor} currency={run.currency} /> },
            {
              label: "Pay period",
              value: (
                <>
                  <DateText value={run.period_start} /> –{" "}
                  <DateText value={run.period_end} />
                </>
              ),
            },
            { label: "Pay date", value: <DateText value={run.pay_date} /> },
            { label: "Workers", value: run.employees_count },
            {
              label: "Gross pay", kind: "financial" as const,
              value: (
                <MoneyText
                  minor={run.total_gross_minor}
                  currency={run.currency}
                />
              ),
            },
            {
              label: "Deductions", kind: "financial" as const,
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
              label: "Reimbursements", kind: "financial" as const,
              value: (
                <MoneyText
                  minor={run.total_reimbursements_minor}
                  currency={run.currency}
                />
              ),
            },
          ]}
        />
      }
      path={
        isCancelled ? undefined : (
          <Path
            steps={PATH_STEPS}
            currentId={run.status}
            label="Pay run progress"
          />
        )
      }
    >
      {run.archived_at && <InlineAlert tone="warning">This pay run is archived. Its history remains available.</InlineAlert>}
      {run.run_type === "ADJUSTMENT" && run.parent_run_id && (
        <InlineAlert tone="info" title="Adjustment payroll run">
          <p className="text-xs">
            Delta correction for{" "}
            <Link to={`/org/${context.orgId}/payroll/${run.parent_run_id}`} className="underline">
              parent pay run #{run.parent_run_id}
            </Link>
            {run.adjustment_reason ? ` · Reason: ${run.adjustment_reason}` : ""}
          </p>
        </InlineAlert>
      )}
      {isCancelled && (
        <InlineAlert tone="warning">
          {run.status === "REVERSED"
            ? "This payment record was reversed. Create a new pay run to correct it."
            : "This pay run was cancelled, and so were its payslips."}
        </InlineAlert>
      )}
      {blocked && (
        <InlineAlert tone="warning">
          We could not confirm the result of your last action, so changes are
          paused. Check the saved pay run to continue.
          <Button
            disabled={cmd.state.pending}
            variant="secondary"
            size="sm"
            onClick={() => void reload()}
          >
            Check saved pay run
          </Button>
        </InlineAlert>
      )}
      {review && <InlineAlert>{review}</InlineAlert>}
      {cmd.error && <InlineAlert tone="error">{cmd.error}</InlineAlert>}
      {readiness.data && (readiness.data.blockers.length > 0 || readiness.data.warnings.length > 0) && (
        <InlineAlert
          tone={readiness.data.blockers.length > 0 ? "error" : "warning"}
          title={
            readiness.data.blockers.length > 0
              ? `Payroll readiness: ${readiness.data.blockers.length} blocker(s) for ${readiness.data.eligible_workers_count} worker(s)`
              : `Payroll readiness: ${readiness.data.warnings.length} warning(s) for ${readiness.data.eligible_workers_count} worker(s)`
          }
        >
          <div className="space-y-1 text-xs">
            {readiness.data.blockers.map((msg, idx) => (
              <p key={`b-${idx}`}>{msg}</p>
            ))}
            {readiness.data.warnings.map((msg, idx) => (
              <p key={`w-${idx}`}>{msg}</p>
            ))}
            {readiness.data.missing_agreements.length > 0 && (
              <p>
                Missing agreements:{" "}
                {readiness.data.missing_agreements.map((m, idx) => (
                  <span key={m.employee_id}>
                    {idx > 0 ? ", " : ""}
                    <Link
                      to={`/org/${context.orgId}/employees/${m.employee_id}`}
                      className="underline"
                    >
                      {m.employee_name}
                    </Link>
                  </span>
                ))}
              </p>
            )}
            {readiness.data.conflicting_agreements.length > 0 && (
              <p>
                Overlapping agreements:{" "}
                {readiness.data.conflicting_agreements.map((m, idx) => (
                  <span key={m.employee_id}>
                    {idx > 0 ? ", " : ""}
                    <Link
                      to={`/org/${context.orgId}/employees/${m.employee_id}`}
                      className="underline"
                    >
                      {m.employee_name}
                    </Link>
                  </span>
                ))}
              </p>
            )}
            {readiness.data.unsupported_pay_types.length > 0 && (
              <p>
                Unsupported pay types:{" "}
                {readiness.data.unsupported_pay_types.map((m, idx) => (
                  <span key={m.employee_id}>
                    {idx > 0 ? ", " : ""}
                    <Link
                      to={`/org/${context.orgId}/employees/${m.employee_id}`}
                      className="underline"
                    >
                      {m.employee_name} ({m.pay_type})
                    </Link>
                  </span>
                ))}
              </p>
            )}
          </div>
        </InlineAlert>
      )}
      {run.employee_ids_invalid && (
        <InlineAlert tone="warning">
          This pay run has an invalid saved employee selection and cannot be
          calculated or approved. Open Edit to select valid employees or reset
          the selection to all eligible employees.
        </InlineAlert>
      )}

      {exceptionRows.length > 0 && (
        <DetailPanel
          title="Exceptions"
          count={exceptionRows.length}
          actions={
            canOverride ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDialog("override")}
              >
                Override unapproved hours
              </Button>
            ) : undefined
          }
        >
          <p className="text-secondary">
            Review these before approving the pay run.
          </p>
          <DataTable
            variant="embedded"
            mode="client"
            label="Pay run exceptions"
            data={exceptionRows}
            getRowId={(r) => String(r.key)}
            columns={[
              {
                id: "issue",
                header: "Issue",
                cell: ({ row }) => (
                  <Badge tone="warning">{row.original.label}</Badge>
                ),
              },
              {
                id: "employee",
                header: "Employee",
                cell: ({ row }) =>
                  row.original.employee || (
                    <span className="text-muted">—</span>
                  ),
              },
              {
                id: "message",
                header: "Details",
                cell: ({ row }) => row.original.message,
              },
              {
                id: "entries",
                header: "Time entries",
                cell: ({ row }) => (
                  <EntryList
                    entries={row.original.entries}
                    orgId={context.orgId}
                    periodStart={run.period_start}
                  />
                ),
              },
            ]}
          />
        </DetailPanel>
      )}

      {overrideRows.length > 0 && (
        <DetailPanel title="Admin overrides" count={overrideRows.length}>
          <DataTable
            variant="embedded"
            mode="client"
            label="Admin overrides"
            data={overrideRows}
            getRowId={(r) => String(r.key)}
            columns={[
              {
                id: "reason",
                header: "Reason",
                cell: ({ row }) => row.original.reason,
              },
              {
                id: "entries",
                header: "Included entries",
                cell: ({ row }) => (
                  <EntryList
                    entries={row.original.entries}
                    showEmployee
                    orgId={context.orgId}
                    periodStart={run.period_start}
                  />
                ),
              },
              {
                id: "when",
                header: "Recorded",
                cell: ({ row }) => (
                  <DateText value={row.original.timestamp} kind="timestamp" />
                ),
              },
            ]}
          />
        </DetailPanel>
      )}

      <DetailPanel
        title="Payslips"
        count={slips.data?.length ?? 0}
      >
        <p className="text-secondary">
          Hours-based earnings, overtime and deductions for each worker.
        </p>
        <DataTable<Payslip>
          mode="client"
          label="Payslips"
          data={slips.data ?? []}
          getRowId={(r) => String(r.id)}
          loading={slips.isLoading}
          error={slips.isError ? safeMessage(slips.error) : undefined}
          onRetry={() => void slips.refetch()}
          emptyTitle="No payslips yet"
          emptyDescription="Payslips appear here after the pay run is calculated."
          columns={[
            tableTextColumn({
              accessorKey: "employee_name",
              header: "Employee",
              cell: ({ row }) => (
                <div>
                  <Link to={`${runsPath}/${id}/payslips/${row.original.id}`}>
                    {row.original.employee_name ||
                      `Employee #${row.original.employee_id}`}
                  </Link>
                  <p className="text-muted">
                    {[row.original.department, row.original.employee_role]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              ),
            }),
            tableTokenColumn({
              accessorKey: "employee_code",
              header: "Code",
              cell: ({ row }) => row.original.employee_code || "—",
            }),
            tableAmountColumn({
              accessorKey: "regular_hours",
              header: "Logged hours",
              cell: ({ row }) => (
                <span className="tabular-nums">
                  {formatHours(row.original.regular_hours)}
                  {row.original.overtime_hours > 0 && (
                    <>
                      {" "}
                      <span className="text-muted">
                        + {formatHours(row.original.overtime_hours)} overtime
                      </span>
                    </>
                  )}
                </span>
              ),
            }),
            tableAmountColumn({
              accessorKey: "basic_salary_minor",
              header: "Basic pay",
              cell: ({ row }) => (
                <CurrencyAmount
                  minor={row.original.basic_salary_minor}
                  currency={row.original.currency}
                />
              ),
            }),
            tableAmountColumn({
              accessorKey: "gross_pay_minor",
              header: "Gross pay",
              cell: ({ row }) => (
                <CurrencyAmount
                  minor={row.original.gross_pay_minor}
                  currency={row.original.currency}
                />
              ),
            }),
            tableAmountColumn({
              accessorKey: "total_deductions_minor",
              header: "Deductions",
              cell: ({ row }) => (
                <span className="text-destructive">
                  <CurrencyAmount
                    minor={row.original.total_deductions_minor}
                    currency={row.original.currency}
                    sign={
                      row.original.total_deductions_minor > 0 ? "-" : undefined
                    }
                  />
                </span>
              ),
            }),
            tableAmountColumn({
              accessorKey: "net_pay_minor",
              header: "Net pay",
              cell: ({ row }) => (
                <CurrencyAmount
                  bold
                  minor={row.original.net_pay_minor}
                  currency={row.original.currency}
                />
              ),
            }),
            tableTokenColumn({
              accessorKey: "status",
              header: "Status",
              cell: ({ row }) => (
                <StatusBadge domain="payroll" value={row.original.status} />
              ),
            }),
            tableTokenColumn(
              {
                id: "actions",
                // Visually hidden text: an empty header cell fails the empty-table-header axe rule.
                header: () => <span className="sr-only">Actions</span>,
                meta: { mobileLabel: "Actions" },
                cell: ({ row }) => (
                  <RowActions
                    subject={
                      row.original.employee_name || `payslip ${row.original.id}`
                    }
                    primary={{
                      label: "View payslip",
                      href: `${runsPath}/${id}/payslips/${row.original.id}`,
                    }}
                  />
                ),
              },
              "actions",
            ),
          ]}
        />
      </DetailPanel>

      <DetailPanel title="Pay run details">
        <DetailGrid
          aria-label="Pay run details"
          items={[
            { label: "Run number", value: run.run_number, mono: true },
            { label: "Employee scope", value: scope },
            { label: "Policy version", value: policyLabel },
            {
              label: "Payment reference",
              value: run.payment_reference,
              mono: true,
            },
            {
              label: "Paid on",
              value: run.paid_date ? <DateText value={run.paid_date} /> : null,
            },
            { label: "Notes", value: run.notes },
          ]}
        />
      </DetailPanel>

      {(dialog === "archive" || dialog === "restore") && !blocked && (
        <ConfirmDialog open title={`${dialog === "archive" ? "Archive" : "Restore"} payroll?`}
          description={dialog === "archive" ? "This pay run moves to archived records. Its history and reports remain available." : "This pay run returns to the active list."}
          confirmLabel={dialog === "archive" ? "Confirm archive" : "Confirm restore"}
          onOpenChange={(open) => { if (!open) setDialog(""); }}
          onConfirm={async () => {
            const ok = await cmd.execute(dialog, () => payrollApi[dialog](store.api, context, id));
            if (!ok) throw new Error("The pay run could not be updated.");
            setDialog("");
          }} />
      )}
      {(dialog === "cancel" || dialog === "delete") && !blocked && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog("");
          }}
          title={`${dialog === "cancel" ? "Cancel" : "Delete"} payroll?`}
          description={
            dialog === "cancel"
              ? "Cancels the pay run and every payslip in it. This cannot be undone."
              : "Permanently deletes this pay run and all payslips generated from it."
          }
          confirmLabel={`Confirm ${dialog}`}
          destructive
          onConfirm={async () => {
            await perform(dialog);
          }}
        />
      )}
      {dialog === "edit" && (
        <RunDialog current={run} close={() => setDialog("")} />
      )}
      {dialog === "adjust" && !blocked && (
        <FormDialog
          open
          title={`Create adjustment for ${run.run_number}`}
          description="Create a delta-only adjustment run without mutating the paid payroll record."
          submitLabel="Create adjustment run"
          pending={cmd.pending}
          submitDisabled={
            cmd.pending ||
            !adjEmployeeId ||
            !adjReason.trim() ||
            !adjAmountMinor ||
            adjAmountMinor <= 0
          }
          error={cmd.error || undefined}
          onOpenChange={(open) => {
            if (!open && !cmd.pending) setDialog("");
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!adjEmployeeId || !adjReason.trim() || !adjAmountMinor || adjAmountMinor <= 0) {
              return;
            }
            const empId = Number(adjEmployeeId);
            const created = await payrollApi.save(store.api, context, {
              title: `Adjustment: ${run.title}`,
              period_start: run.period_start,
              period_end: run.period_end,
              pay_date: localCalendarDate(new Date()),
              currency: run.currency,
              employee_ids: [empId],
              notes: adjReason.trim(),
              run_type: "ADJUSTMENT",
              parent_run_id: run.id,
              adjustment_reason: adjReason.trim(),
              meta_json: {
                adjustment_items: [
                  {
                    employee_id: empId,
                    adjustment_key: `${run.id}:${empId}:${adjType}:${crypto.randomUUID()}`,
                    item_type: adjType,
                    name: adjName.trim() || adjType.replaceAll("_", " "),
                    amount_minor: adjAmountMinor,
                  },
                ],
              },
            });
            setDialog("");
            nav(`/org/${context.orgId}/payroll/${created.id}`);
          }}
        >
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium">Employee</label>
              <Select
                value={adjEmployeeId}
                onChange={(e) => setAdjEmployeeId(e.target.value)}
              >
                <option value="">Select employee</option>
                {(slips.data ?? []).map((s) => (
                  <option key={s.employee_id} value={String(s.employee_id)}>
                    {s.employee_name} (Paid net:{" "}
                    {s.net_pay_minor / 100} {run.currency})
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium">Adjustment type</label>
                <Select value={adjType} onChange={(e) => setAdjType(e.target.value)}>
                  <option value="RETRO_PAY">Retroactive pay</option>
                  <option value="MISSED_OVERTIME">Missed overtime</option>
                  <option value="BONUS">One-time bonus</option>
                  <option value="RECOVERY_CLAWBACK">Recovery / deduction</option>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Amount</label>
                <MoneyInput
                  currency={run.currency}
                  value={adjAmountMinor}
                  onChange={setAdjAmountMinor}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Line item description</label>
              <Input
                value={adjName}
                onChange={(e) => setAdjName(e.target.value)}
                placeholder="e.g. Missed Saturday overtime (4h)"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Audit reason (required)</label>
              <Input
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="Why is this adjustment needed?"
              />
            </div>
          </div>
        </FormDialog>
      )}
      {dialog === "approve" && !blocked && (
        <ApproveDialog
          run={run}
          pending={cmd.pending}
          error={cmd.error || undefined}
          onConfirm={() => perform("approve")}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "pay" && (
        <PayDialog
          run={run}
          close={() => setDialog("")}
          onPaid={() => void q.refetch()}
        />
      )}
      {dialog === "reverse" && !blocked && (
        <ReversePaymentDialog run={run} close={() => setDialog("")} />
      )}
      {dialog === "override" && (
        <OverrideDialog
          run={run}
          timesheets={timesheets.data}
          close={() => setDialog("")}
        />
      )}
    </RecordPage>
  );
}

const overrideForm = z.object({
  reason: z.string().trim().min(1, "An override reason is required."),
  ids: z.array(z.number()).min(1, "Select at least one entry."),
});

function ReversePaymentDialog({ run, close }: { run: PayrollRun; close: () => void }) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cmd = usePayrollCommand(`run:${run.id}`);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  return (
    <FormDialog
      open
      title="Reverse payment record"
      description="Use this only if no payment was sent. Rook will reverse the recorded deductions and reimbursements and preserve the audit history. Create a new pay run to correct it."
      submitLabel="Reverse payment record"
      pending={cmd.pending}
      submitDisabled={!confirmed || !reason.trim() || cmd.state.required}
      error={cmd.error || undefined}
      onOpenChange={(open) => { if (!open && !cmd.pending) close(); }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!confirmed || !reason.trim()) return;
        void cmd.execute("reversePayment", () => payrollApi.reversePayment(store.api, context, run.id, reason.trim()), close);
      }}
    >
      <label htmlFor="reverse-reason">Reason for reversal</label>
      <Textarea id="reverse-reason" value={reason} maxLength={500} required onChange={(event) => setReason(event.target.value)} />
      <Checkbox checked={confirmed} onCheckedChange={setConfirmed} label="I confirm that no payment was sent outside Rook." />
      {cmd.state.required && <InlineAlert tone="warning">The result could not be confirmed. Close this dialog and check the pay run before trying again.</InlineAlert>}
    </FormDialog>
  );
}

function OverrideDialog({
  run,
  timesheets,
  close,
}: {
  run: PayrollRun;
  timesheets: Parameters<typeof resolveEntries>[2];
  close: () => void;
}) {
  const { store } = useAuth(),
    { context } = useWorkspace(),
    cmd = usePayrollCommand(`run:${run.id}`),
    rows: EntryRef[] = [
      ...new Map(
        run.exceptions
          .filter((e) => e.type === "UNAPPROVED_HOURS")
          .flatMap((e) =>
            resolveEntries(e.entry_ids, e.employee_name, timesheets),
          )
          .map((entry) => [entry.id, entry] as const),
      ).values(),
    ],
    ids = rows.map((row) => row.id);

  const form = useForm<z.infer<typeof overrideForm>>({
      resolver: zodResolver(overrideForm),
      defaultValues: { reason: "", ids },
    }),
    selected = form.watch("ids");
  const rowSelection: RowSelectionState = Object.fromEntries(
    selected.map((id) => [String(id), true]),
  );
  const changeSelection: OnChangeFn<RowSelectionState> = (update) => {
    const next = typeof update === "function" ? update(rowSelection) : update;
    form.setValue(
      "ids",
      ids.filter((id) => next[String(id)]),
      { shouldValidate: true, shouldDirty: true },
    );
  };

  return (
    <FormDialog
      open
      size="lg"
      title="Override unapproved hours"
      description="Includes only the selected unapproved timesheet entries when the pay run is recalculated. Other exceptions stay visible."
      submitLabel="Recalculate with override"
      pending={cmd.pending}
      submitDisabled={cmd.state.required}
      dirty={form.formState.isDirty && !cmd.pending}
      error={cmd.error || undefined}
      onOpenChange={(v) => {
        if (!v && !cmd.pending) close();
      }}
      onSubmit={(event) =>
        form.handleSubmit(async (v) => {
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
        })(event)
      }
    >
      <p className="text-secondary">
        Select the unapproved entries to include ({selected.length} of{" "}
        {ids.length} selected).
      </p>
      <DataTable<EntryRef>
        variant="embedded"
        mode="client"
        label="Unapproved timesheet entries"
        data={rows}
        getRowId={(r) => String(r.id)}
        rowSelection={rowSelection}
        onRowSelectionChange={changeSelection}
        columns={[
          selectionColumn<EntryRef>(
            (r) =>
              `${r.employee || "employee"}${r.date ? ` ${formatDateOnly(r.date)}` : ""} (entry ${r.id})`,
          ),
          {
            id: "employee",
            header: "Employee",
            cell: ({ row }) =>
              row.original.employee || <span className="text-muted">—</span>,
          },
          {
            id: "date",
            header: "Date",
            cell: ({ row }) =>
              row.original.date ? (
                <DateText value={row.original.date} />
              ) : (
                <span className="text-muted">Unavailable</span>
              ),
          },
          {
            id: "hours",
            header: "Hours",
            meta: { align: "right" },
            cell: ({ row }) =>
              row.original.hours === null ? (
                <span className="text-muted">—</span>
              ) : (
                formatHours(row.original.hours)
              ),
          },
          {
            id: "entry",
            header: "Entry",
            cell: ({ row }) => (
              <span className="text-muted">#{row.original.id}</span>
            ),
          },
        ]}
      />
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
    </FormDialog>
  );
}
