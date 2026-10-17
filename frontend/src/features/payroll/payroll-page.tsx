import { useState } from "react";
import { Link } from "react-router-dom";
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
  return (
    <ListPage
      title="Payroll & payslips"
      description="Server-calculated workforce earnings, deductions and disbursements."
      actions={
        <>
          <Button
            variant="secondary"
            disabled={creation.state.pending || q.isFetching}
            onClick={() => void q.refetch()}
          >
            Refresh payroll runs
          </Button>
          {role !== "viewer" && (
            <Button
              disabled={creation.state.required}
              onClick={() => setCreate(true)}
            >
              New payroll run
            </Button>
          )}
        </>
      }
    >
      {creation.state.required && (
        <InlineAlert tone="warning">
          The create outcome is uncertain. Refresh payroll runs to review
          persisted records before starting another run.
        </InlineAlert>
      )}
      {q.data && <PayrollSummary rows={q.data} />}
      <DataTable<PayrollRun>
        mode="client"
        label="Payroll runs"
        data={(q.data ?? []).filter(
          (r) => status === "ALL" || r.status === status,
        )}
        getRowId={(r) => String(r.id)}
        loading={q.isLoading}
        error={q.isError ? "Unable to load payroll." : undefined}
        onRetry={() => void q.refetch()}
        filters={
          <FormField label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {[
                "ALL",
                "DRAFT",
                "CALCULATED",
                "APPROVED",
                "PAID",
                "CANCELLED",
              ].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          </FormField>
        }
        columns={[
          {
            accessorKey: "title",
            header: "Payroll",
            cell: ({ row }) => (
              <Link to={`/org/${context.orgId}/payroll/${row.original.id}`}>
                {row.original.title}
              </Link>
            ),
          },
          { accessorKey: "run_number", header: "Reference" },
          {
            accessorKey: "period_start",
            header: "Period",
            cell: ({ row }) => (
              <>
                <DateText value={row.original.period_start} /> –{" "}
                <DateText value={row.original.period_end} />
              </>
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
            header: "Employees",
            meta: { align: "right" },
          },
          {
            accessorKey: "total_net_minor",
            header: "Net pay",
            meta: { align: "right" },
            cell: ({ row }) => (
              <MoneyText
                minor={row.original.total_net_minor}
                currency={row.original.currency}
              />
            ),
          },
        ]}
      />
      {create && <RunDialog key="new" close={() => setCreate(false)} />}
      <InlineAlert>
        Totals retain each run’s currency. Financial calculations and
        permissions are enforced by the server.
      </InlineAlert>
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
  return (
    <section aria-label="Payroll summary" className="metric-grid">
      <StatCard
        label="Total payroll runs"
        value={rows.length}
        scope="All loaded runs"
      />
      <StatCard
        label="Pending review"
        value={
          rows.filter((r) => ["DRAFT", "CALCULATED"].includes(r.status)).length
        }
        scope="Draft and calculated runs"
      />
      <StatCard
        label="Approved for payout"
        value={rows.filter((r) => r.status === "APPROVED").length}
        scope="Approved runs"
      />
      <StatCard
        label="Disbursed net pay"
        scope="Paid runs, grouped by currency"
        value={
          paid.size
            ? [...paid].map(([currency, values]) => {
                try {
                  return (
                    <p key={currency}>
                      <MoneyText currency={currency} minor={sumMinor(values)} />
                    </p>
                  );
                } catch {
                  return (
                    <p key={currency}>
                      {currency}: total exceeds supported precision.
                    </p>
                  );
                }
              })
            : "No paid runs"
        }
      />
    </section>
  );
}
