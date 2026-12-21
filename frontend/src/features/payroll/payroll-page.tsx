import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banknote, Plus, RefreshCw, SlidersHorizontal } from "lucide-react";
import {
  Button,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  EmptyState,
  ErrorState,
  FilterField,
  InlineAlert,
  ListHeader,
  LoadingState,
  MoneyText,
  RowActions,
  Select,
  StatCard,
  StatusBadge,
  statusLabel,
  readTableState,
  writeTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { useWorkspace } from "../../app/workspace-context";
import { useWriteRecovery } from "../../api/write-recovery";
import { safeMessage } from "../../api/errors";
import { localCalendarDate } from "../../domain/dates";
import { usePayrollRuns } from "./hooks";
import { RunDialog } from "./run-dialogs";
import { PayRateRulesDialog } from "./pay-rate-rules-dialog";
import { disbursedNetForYear, type PayrollRun } from "./model";

const STATUS_FILTERS = [
  "ALL",
  "DRAFT",
  "CALCULATED",
  "APPROVED",
  "PAID",
  "CANCELLED",
  "REVERSED",
  "ARCHIVED",
] as const;
const statusOptionLabel = (value: string) =>
  value === "ALL" ? "All active statuses" : value === "ARCHIVED" ? "Archived" : statusLabel("payroll", value);

export default function PayrollPage() {
  const [params, setParams] = useSearchParams();
  const { context, role, organization } = useWorkspace(),
    q = usePayrollRuns(),
    creation = useWriteRecovery("payroll:create");
  const [create, setCreate] = useState(false),
    [rulesOpen, setRulesOpen] = useState(false);
  const status = STATUS_FILTERS.find((value) => value === params.get("status")) ?? "ALL";
  const setStatus = (value: string) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value === "ALL") next.delete("status");
    else next.set("status", value);
    next.delete("table.page");
    return next;
  }, { replace: true });

  const runs = q.data ?? [];
  const shown = runs.filter((r) => status === "ARCHIVED" ? !!r.archived_at : !r.archived_at && (status === "ALL" || r.status === status));
  const activeRun = runs.find((r) =>
    !r.archived_at && ["DRAFT", "CALCULATED", "APPROVED"].includes(r.status),
  );
  const runPath = (id: number) => `/org/${context.orgId}/payroll/${id}`;
  const year = Number(localCalendarDate(new Date()).slice(0, 4));
  const canCreate = role !== "viewer";
  const chips: FilterChip[] =
    status === "ALL"
      ? []
      : [
          {
            id: "status",
            label: `Status: ${statusOptionLabel(status)}`,
            onRemove: () => setStatus("ALL"),
          },
        ];
  const newRun = canCreate ? (
    <Button
      disabled={creation.state.required}
      onClick={() => setCreate(true)}
    >
      <Plus aria-hidden="true" />
      New pay run
    </Button>
  ) : undefined;

  if (params.get("section") === "report")
    return (
      <ModuleReportPage title="Payroll report">
        <p className="text-secondary">Across all pay runs, regardless of list filters. Recorded net pay is grouped by currency.</p>
        {q.isPending ? (
          <LoadingState label="Loading payroll report" />
        ) : q.isError ? (
          <ErrorState description={safeMessage(q.error)} onRetry={() => void q.refetch()} />
        ) : runs.length > 0 ? (
          <PayrollSummary rows={runs} year={year} fallbackCurrency={organization.currency} />
        ) : (
          <EmptyState title="No pay runs yet" description="Payroll totals appear after the first pay run." />
        )}
      </ModuleReportPage>
    );
  return (
    <ListPage
      operational
      title="Payroll & Payslips"
      description="Create pay runs, review calculated pay, approve and disburse it, and open payslips."
      filters={
        <ListHeader
          icon={<Banknote />}
          objectLabel="Payroll"
          title="Pay runs"
          primaryAction={newRun}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <ModuleReportLink />
              <Button
                variant="secondary"
                onClick={() => setRulesOpen(true)}
              >
                <SlidersHorizontal aria-hidden="true" />
                Pay rate rules
              </Button>
              <Button
                variant="secondary"
                disabled={creation.state.pending || q.isFetching}
                onClick={() => void q.refetch()}
              >
                <RefreshCw aria-hidden="true" />
                Refresh
              </Button>
            </div>
          }
          resultCount={
            q.isLoading || q.isError
              ? undefined
              : `${shown.length} of ${runs.length} pay ${runs.length === 1 ? "run" : "runs"}`
          }
          chips={chips}
          onClearChips={() => setStatus("ALL")}
        />
      }
    >
      {creation.state.required && (
        <InlineAlert tone="warning">
          We could not confirm that your last pay run was saved. Refresh the
          list and check it before creating another.
        </InlineAlert>
      )}

      {activeRun && (
        <DetailPanel
          title="Active pay run in progress"
          actions={
            <Link
              to={runPath(activeRun.id)}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              Continue pay run
            </Link>
          }
        >
          <DetailGrid
            aria-label="Active pay run"
            items={[
              {
                label: "Pay run",
                value: `${activeRun.title} (${activeRun.run_number})`,
              },
              {
                label: "Status",
                value: (
                  <StatusBadge domain="payroll" value={activeRun.status} />
                ),
              },
              {
                label: "Pay period",
                value: (
                  <>
                    <DateText value={activeRun.period_start} /> –{" "}
                    <DateText value={activeRun.period_end} />
                  </>
                ),
              },
              {
                label: "Pay date",
                value: <DateText value={activeRun.pay_date} />,
              },
              {
                label: `Net pay (${activeRun.employees_count} ${activeRun.employees_count === 1 ? "worker" : "workers"})`,
                value: (
                  <MoneyText
                    minor={activeRun.total_net_minor}
                    currency={activeRun.currency}
                  />
                ),
              },
            ]}
          />
        </DetailPanel>
      )}

      <DataTable<PayrollRun>
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "payroll.list" }}
        state={readTableState(params)}
        onStateChange={(next) => setParams((current) => writeTableState(current, next), { replace: true })}
        mode="client"
        label="Payroll runs"
        data={shown}
        getRowId={(r) => String(r.id)}
        loading={q.isLoading}
        error={q.isError ? safeMessage(q.error) : undefined}
        onRetry={() => void q.refetch()}
        isFiltered={status !== "ALL"}
        onClearAllFilters={(state) => {
          const next = writeTableState(params, state);
          next.delete("status");
          setParams(next, { replace: true });
        }}
        emptyTitle="No pay runs yet"
        emptyDescription="Create a pay run to calculate pay for a period and generate payslips."
        emptyAction={newRun}
        filters={
          <FilterField label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUS_FILTERS.map((s) => (
                <option key={s} value={s}>
                  {statusOptionLabel(s)}
                </option>
              ))}
            </Select>
          </FilterField>
        }
        columns={[
          tableTextColumn({
            accessorKey: "title",
            enableHiding: false,
            header: "Pay run",
            cell: ({ row }) => (
              <div>
                <Link to={runPath(row.original.id)}>{row.original.title}</Link>
                <p className="text-muted">{row.original.run_number}</p>
              </div>
            ),
          }),
          tableTokenColumn({
            accessorKey: "period_start",
            header: "Pay period",
            cell: ({ row }) => (
              <span>
                <DateText value={row.original.period_start} /> –{" "}
                <DateText value={row.original.period_end} />
              </span>
            ),
          }),
          tableTokenColumn({
            accessorKey: "pay_date",
            header: "Pay date",
            cell: ({ row }) => <DateText value={row.original.pay_date} />,
          }),
          tableTokenColumn({
            accessorKey: "status",
            header: "Status",
            cell: ({ row }) => (
              <StatusBadge domain="payroll" value={row.original.status} />
            ),
          }),
          tableAmountColumn({
            accessorKey: "employees_count",
            header: "Workers",
            cell: ({ row }) => (
              <span className="tabular-nums">
                {row.original.employees_count}
              </span>
            ),
          }),
          tableAmountColumn({
            accessorKey: "total_gross_minor",
            header: "Gross pay",
            cell: ({ row }) => (
              <CurrencyAmount
                minor={row.original.total_gross_minor}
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
                  sign={row.original.total_deductions_minor > 0 ? "-" : undefined}
                />
              </span>
            ),
          }),
          tableAmountColumn({
            accessorKey: "total_net_minor",
            header: "Net pay",
            cell: ({ row }) => (
              <CurrencyAmount
                bold
                minor={row.original.total_net_minor}
                currency={row.original.currency}
              />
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
                  subject={row.original.title}
                  items={[{ label: "Open pay run", href: runPath(row.original.id) }]}
                />
              ),
            },
            "actions",
          ),
        ]}
      />

      {create && <RunDialog key="new" close={() => setCreate(false)} />}
      <PayRateRulesDialog open={rulesOpen} onOpenChange={setRulesOpen} />
    </ListPage>
  );
}

function PayrollSummary({
  rows,
  year,
  fallbackCurrency,
}: {
  rows: PayrollRun[];
  year: number;
  fallbackCurrency: string;
}) {
  const disbursed = disbursedNetForYear(rows, year);
  const paidCount = rows.filter((r) => r.status === "PAID").length;
  const inReview = rows.filter((r) =>
    ["DRAFT", "CALCULATED"].includes(r.status),
  ).length;
  const approved = rows.filter((r) => r.status === "APPROVED").length;

  return (
    <div className="metric-grid">
      <StatCard
        label="Total pay runs"
        value={rows.length}
        scope={`${paidCount} recorded paid to date`}
      />
      <StatCard
        label="In review"
        value={inReview}
        scope={`${inReview} draft or calculated, not yet approved`}
      />
      <StatCard
        label="Ready to record"
        value={approved}
        scope={`${approved} approved, awaiting payment`}
      />
      <StatCard
        label="Recorded net pay (YTD)"
        scope={`Payments recorded in ${year}`}
        value={
          disbursed.length ? (
            <div>
              {disbursed.map(({ currency, minor }) =>
                minor === null ? (
                  <p key={currency} className="text-muted">
                    {currency}: total exceeds the supported limit.
                  </p>
                ) : (
                  <div key={currency} className="tabular-nums">
                    <MoneyText currency={currency} minor={minor} />
                  </div>
                ),
              )}
            </div>
          ) : (
            <MoneyText currency={fallbackCurrency} minor={0} />
          )
        }
      />
    </div>
  );
}
