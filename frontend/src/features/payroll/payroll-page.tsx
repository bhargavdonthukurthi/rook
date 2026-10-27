import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, RefreshCw, Calendar, ArrowRight } from "lucide-react";
import {
  Button,
  DataTable,
  MoneyText,
  DateText,
  StatusBadge,
  Select,
  FormField,
  InlineAlert,
  StatCard,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useWriteRecovery } from "../employee-finance/recovery";
import { usePayrollRuns } from "./hooks";
import { RunDialog } from "./run-dialogs";
import { sumMinor } from "../../domain/money";
import type { PayrollRun } from "./model";

export default function PayrollPage() {
  const { context, role } = useWorkspace(),
    q = usePayrollRuns(),
    creation = useWriteRecovery("payroll:create");
  const [create, setCreate] = useState(false),
    [status, setStatus] = useState("ALL");

  const runs = q.data ?? [];
  const activeRun = runs.find((r) =>
    ["DRAFT", "CALCULATED", "APPROVED"].includes(r.status),
  );

  return (
    <ListPage
      title="Payroll & Payslips"
      description="Workforce compensation engine, hours-prorated deductions, statutory withholding, and payslips."
      actions={
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            disabled={creation.state.pending || q.isFetching}
            onClick={() => void q.refetch()}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          {role !== "viewer" && (
            <Button
              disabled={creation.state.required}
              onClick={() => setCreate(true)}
              className="gap-2 shadow-xs"
            >
              <Plus className="h-4 w-4" />
              New Payroll Run
            </Button>
          )}
        </div>
      }
    >
      {creation.state.required && (
        <InlineAlert tone="warning">
          The create outcome is uncertain. Refresh payroll runs to review
          persisted records before starting another run.
        </InlineAlert>
      )}

      {/* Executive Payroll KPI Strip */}
      {runs.length > 0 && <PayrollSummary rows={runs} />}

      {/* Active Run Spotlight Banner (Gusto / Rippling style) */}
      {activeRun && (
        <div className="p-5 rounded-2xl bg-surface border border-primary/20 shadow-xs relative overflow-hidden">
          <div className="absolute top-0 left-0 bottom-0 w-1.5 bg-primary" />
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 pl-1">
              <div className="flex items-center gap-2">
                <span className="text-(length:--font-small) font-bold uppercase tracking-wider text-primary">
                  Active Pay Run in Progress
                </span>
                <StatusBadge domain="payroll" value={activeRun.status} />
              </div>
              <h3 className="text-base font-semibold text-text-primary">
                {activeRun.title}{" "}
                <span className="text-text-tertiary text-xs font-normal">
                  ({activeRun.run_number})
                </span>
              </h3>
              <p className="text-xs text-text-secondary flex items-center gap-2">
                <Calendar className="h-3.5 w-3.5 text-text-tertiary" />
                <span>
                  Period: <DateText value={activeRun.period_start} /> –{" "}
                  <DateText value={activeRun.period_end} /> · Pay Date:{" "}
                  <DateText value={activeRun.pay_date} />
                </span>
              </p>
            </div>

            <div className="flex items-center gap-4">
              <div className="text-right">
                <span className="text-(length:--font-small) text-text-tertiary block">
                  Net Obligation ({activeRun.employees_count} workers)
                </span>
                <div className="text-base font-bold tabular-nums text-text-primary">
                  <MoneyText
                    minor={activeRun.total_net_minor}
                    currency={activeRun.currency}
                  />
                </div>
              </div>

              <Link to={`/org/${context.orgId}/payroll/${activeRun.id}`}>
                <Button className="gap-1.5 text-xs">
                  Continue Run
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Run Directory Table */}
      <DataTable<PayrollRun>
        mode="client"
        label="Payroll runs"
        data={runs.filter((r) => status === "ALL" || r.status === status)}
        getRowId={(r) => String(r.id)}
        loading={q.isLoading}
        error={q.isError ? "Unable to load payroll." : undefined}
        onRetry={() => void q.refetch()}
        filters={
          <FormField label="Filter by Status">
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="h-8 text-xs"
            >
              {[
                "ALL",
                "DRAFT",
                "CALCULATED",
                "APPROVED",
                "PAID",
                "CANCELLED",
              ].map((s) => (
                <option key={s} value={s}>
                  {s === "ALL" ? "All statuses" : s}
                </option>
              ))}
            </Select>
          </FormField>
        }
        columns={[
          {
            accessorKey: "title",
            header: "Pay Run",
            cell: ({ row }) => (
              <div>
                <Link
                  to={`/org/${context.orgId}/payroll/${row.original.id}`}
                  className="font-medium text-text-primary hover:text-primary transition-colors block text-xs"
                >
                  {row.original.title}
                </Link>
                <span className="text-(length:--font-small) text-text-tertiary font-mono">
                  {row.original.run_number}
                </span>
              </div>
            ),
          },
          {
            accessorKey: "period_start",
            header: "Pay Period",
            cell: ({ row }) => (
              <div className="text-xs text-text-secondary whitespace-nowrap">
                <DateText value={row.original.period_start} /> –{" "}
                <DateText value={row.original.period_end} />
              </div>
            ),
          },
          {
            accessorKey: "pay_date",
            header: "Pay Date",
            cell: ({ row }) => (
              <span className="text-xs text-text-secondary">
                <DateText value={row.original.pay_date} />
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
            accessorKey: "employees_count",
            header: "Workers",
            meta: { align: "right" },
            cell: ({ row }) => (
              <span className="text-xs font-mono tabular-nums">
                {row.original.employees_count}
              </span>
            ),
          },
          {
            accessorKey: "total_gross_minor",
            header: "Gross Pay",
            meta: { align: "right" },
            cell: ({ row }) => (
              <span className="text-xs font-mono tabular-nums text-text-secondary">
                <MoneyText
                  minor={row.original.total_gross_minor}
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
            accessorKey: "total_net_minor",
            header: "Net Payout",
            meta: { align: "right" },
            cell: ({ row }) => (
              <span className="text-xs font-mono font-semibold tabular-nums text-text-primary">
                <MoneyText
                  minor={row.original.total_net_minor}
                  currency={row.original.currency}
                />
              </span>
            ),
          },
          {
            id: "actions",
            header: "",
            meta: { align: "right" },
            cell: ({ row }) => (
              <Link to={`/org/${context.orgId}/payroll/${row.original.id}`}>
                <Button variant="ghost" size="sm" className="h-7 text-xs">
                  View
                </Button>
              </Link>
            ),
          },
        ]}
      />

      {create && <RunDialog key="new" close={() => setCreate(false)} />}
    </ListPage>
  );
}

function PayrollSummary({ rows }: { rows: PayrollRun[] }) {
  const paid = new Map<string, number[]>();
  for (const row of rows.filter((r) => r.status === "PAID"))
    paid.set(row.currency, [
      ...(paid.get(row.currency) ?? []),
      row.total_net_minor,
    ]);

  const inReview = rows.filter((r) =>
    ["DRAFT", "CALCULATED"].includes(r.status),
  ).length;
  const approved = rows.filter((r) => r.status === "APPROVED").length;

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
      <StatCard
        label="Total Pay Runs"
        value={rows.length}
        scope={`${rows.filter((r) => r.status === "PAID").length} disbursed to date`}
      />
      <StatCard
        label="Pending Calculation & Review"
        value={inReview}
        scope={`${inReview} run${inReview === 1 ? "" : "s"} awaiting approval`}
      />
      <StatCard
        label="Ready for Disbursement"
        value={approved}
        scope={`${approved} approved for banking`}
      />
      <StatCard
        label="Disbursed Net Pay (YTD)"
        scope="Historical paid runs"
        value={
          paid.size ? (
            <div className="space-y-0.5">
              {[...paid].map(([currency, values]) => {
                try {
                  return (
                    <div key={currency} className="tabular-nums font-semibold">
                      <MoneyText currency={currency} minor={sumMinor(values)} />
                    </div>
                  );
                } catch {
                  return (
                    <p key={currency} className="text-xs text-text-tertiary">
                      {currency}: total exceeds limit.
                    </p>
                  );
                }
              })}
            </div>
          ) : (
            "0.00"
          )
        }
      />
    </div>
  );
}
