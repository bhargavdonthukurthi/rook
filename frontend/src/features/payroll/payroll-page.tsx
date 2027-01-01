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
  FormField,
  InlineAlert,
  Input,
  ListHeader,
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
import { ModuleReportPage } from "../../layouts/module-report";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useWriteRecovery } from "../../api/write-recovery";
import { safeMessage } from "../../api/errors";
import { payrollApi, type PayrollSummaryData } from "../../api/payroll";
import { useReportGeneration } from "../../api/use-report-generation";
import { localCalendarDate } from "../../domain/dates";
import { usePayrollRuns } from "./hooks";
import { RunDialog } from "./run-dialogs";
import { PayRateRulesDialog } from "./pay-rate-rules-dialog";
import type { PayrollRun } from "./model";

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
  const [params] = useSearchParams();
  if (params.get("section") === "report") {
    return <PayrollReportView />;
  }
  return <PayrollOperationalList />;
}

function PayrollOperationalList() {
  const [params, setParams] = useSearchParams();
  const { context, role } = useWorkspace(),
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

function PayrollReportView() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const currentYear = Number(localCalendarDate(new Date()).slice(0, 4));
  const initialYear = Number(params.get("year"));
  const [draftYear, setDraftYear] = useState(
    String(
      Number.isInteger(initialYear) && initialYear >= 2000 && initialYear <= 2100
        ? initialYear
        : currentYear,
    ),
  );

  const report = useReportGeneration<PayrollSummaryData, { year: number }>({
    context,
    reportId: "payroll-summary",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (scope, signal) =>
      payrollApi.summary(store.api, context, scope.year, signal),
  });

  const parsedDraft = Number(draftYear);
  const draftValid =
    Number.isInteger(parsedDraft) && parsedDraft >= 2000 && parsedDraft <= 2100;
  const scopeDirty = draftValid && report.isScopeDirty({ year: parsedDraft });

  const runGenerate = (year: number) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("section", "report");
        next.set("year", String(year));
        return next;
      },
      { replace: true },
    );
    void report.generate({ year });
  };

  return (
    <ModuleReportPage title="Payroll report">
      <DetailPanel title="Report parameters">
        <div className="flex flex-wrap items-end gap-3">
          <FormField label="Disbursement year" hint="Calendar year (2000–2100)">
            <Input
              type="number"
              min={2000}
              max={2100}
              value={draftYear}
              onChange={(event) => setDraftYear(event.target.value)}
            />
          </FormField>
          <Button
            type="button"
            pending={report.generating}
            disabled={!draftValid}
            onClick={() => runGenerate(parsedDraft)}
          >
            Generate report
          </Button>
          {report.result && (
            <Button
              type="button"
              variant="secondary"
              disabled={report.generating}
              onClick={() => runGenerate(report.result!.scope.year)}
            >
              Refresh {report.result.scope.year}
            </Button>
          )}
          {report.generating && (
            <Button type="button" variant="secondary" onClick={report.cancel}>
              Cancel
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground pt-2">
          Current-state view of runs whose status is PAID (including archived paid
          runs). Reversed and cancelled runs are excluded; a later reversal can
          change an earlier year’s total. Uses paid date, falling back to scheduled
          pay date only when paid date is empty.
        </p>
      </DetailPanel>

      {report.error && (
        <ErrorState
          description={
            report.result
              ? `${report.error} Showing previous results for ${report.result.scope.year}.`
              : report.error
          }
          onRetry={
            report.failedScope
              ? () => runGenerate(report.failedScope!.year)
              : undefined
          }
        />
      )}

      {report.dataStale && report.result && (
        <InlineAlert
          tone="warning"
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={report.generating}
              onClick={() => runGenerate(report.result!.scope.year)}
            >
              Refresh {report.result.scope.year}
            </Button>
          }
        >
          Underlying payroll data changed since this report was generated.
        </InlineAlert>
      )}

      {scopeDirty && report.result && (
        <InlineAlert
          tone="warning"
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!draftValid || report.generating}
              onClick={() => runGenerate(parsedDraft)}
            >
              Generate {parsedDraft}
            </Button>
          }
        >
          Filters changed — showing results for {report.result.scope.year}.
        </InlineAlert>
      )}

      {report.result ? (
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Generated <DateText value={report.result.generatedAt} kind="timestamp" />{" "}
            · Selected year: {report.result.scope.year}
            {report.result.data.year_totals.archived_paid_count > 0 &&
              ` · ${report.result.data.year_totals.archived_paid_count} archived paid run(s) in ${report.result.scope.year}`}
            {report.result.data.year_totals.fallback_date_count > 0 &&
              ` · ${report.result.data.year_totals.fallback_date_count} run(s) using scheduled pay date fallback`}
            {report.result.data.year_totals.invalid_currency_count > 0 &&
              ` · ${report.result.data.year_totals.invalid_currency_count} run(s) excluded for unrecognized currency`}
          </p>
          {report.result.data.year_totals.completeness === "partial" && (
            <InlineAlert tone="warning">
              Partial total for {report.result.scope.year}:{" "}
              {report.result.data.year_totals.usable_run_count} of{" "}
              {report.result.data.year_totals.paid_run_count} paid run(s)
              contributed usable currency amounts. Excluded or overflowing runs
              are not included in the totals below.
            </InlineAlert>
          )}
          {report.result.data.year_totals.completeness === "unavailable" && (
            <InlineAlert tone="warning">
              Total unavailable for {report.result.scope.year}: all{" "}
              {report.result.data.year_totals.paid_run_count} matching paid
              run(s) were excluded due to unrecognized currencies or safe-integer
              overflow.
            </InlineAlert>
          )}
          {report.result.data.data_quality.invalid_date_paid_runs_all_time > 0 && (
            <InlineAlert tone="warning">
              Data quality (all time):{" "}
              {report.result.data.data_quality.invalid_date_paid_runs_all_time}{" "}
              PAID run(s) have malformed dates and cannot be assigned to a
              calendar year. They are excluded from all year-scoped totals.
            </InlineAlert>
          )}
          <PayrollSummary
            summary={report.result.data}
            fallbackCurrency={organization.currency}
          />
        </div>
      ) : (
        !report.generating &&
        !report.error && (
          <EmptyState
            title="Select a year and generate"
            description="No payroll totals are queried until you click Generate report."
          />
        )
      )}
    </ModuleReportPage>
  );
}

function PayrollSummary({
  summary,
  fallbackCurrency,
}: {
  summary: PayrollSummaryData;
  fallbackCurrency: string;
}) {
  const { all_time: allTime, year_totals: yearTotals } = summary;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">
          Selected year ({summary.year}) — current-state PAID runs
          {yearTotals.completeness === "partial" && " (Partial)"}
        </h3>
        <div className="metric-grid">
          <StatCard
            label={
              yearTotals.completeness === "partial"
                ? `Paid net pay (${summary.year}, partial)`
                : `Paid net pay (${summary.year})`
            }
            scope={`${yearTotals.usable_run_count} of ${yearTotals.paid_run_count} paid run(s) with usable totals · includes ${yearTotals.archived_paid_count} archived`}
            value={
              yearTotals.completeness === "empty" ? (
                <MoneyText currency={fallbackCurrency} minor={0} />
              ) : yearTotals.completeness === "unavailable" ? (
                <span className="text-muted">Total unavailable</span>
              ) : (
                <div>
                  {yearTotals.by_currency.map(({ currency, net_minor, overflow }) =>
                    overflow || net_minor === null ? (
                      <p key={currency} className="text-muted">
                        {currency}: total unavailable (exceeds safe integer limit).
                      </p>
                    ) : (
                      <div key={currency} className="tabular-nums">
                        <MoneyText currency={currency} minor={net_minor} />
                      </div>
                    ),
                  )}
                </div>
              )
            }
          />
          <StatCard
            label={`Paid runs (${summary.year})`}
            value={yearTotals.paid_run_count}
            scope={
              yearTotals.fallback_date_count > 0
                ? `${yearTotals.fallback_date_count} used scheduled pay date fallback`
                : "Matched by paid date"
            }
          />
        </div>
      </div>

      {(yearTotals.statutory_by_currency?.length ?? 0) > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">
            Statutory deductions &amp; provisions ({summary.year})
          </h3>
          <div className="metric-grid">
            <StatCard
              label="Employee statutory deductions"
              scope="EPF / ESI / PT / GPSSA"
              value={
                <div>
                  {yearTotals.statutory_by_currency.map((s) => (
                    <div key={s.currency} className="tabular-nums">
                      <MoneyText currency={s.currency} minor={s.employee_statutory_minor} />
                    </div>
                  ))}
                </div>
              }
            />
            <StatCard
              label="Employer contributions"
              scope="EPF / ESI / GPSSA employer share"
              value={
                <div>
                  {yearTotals.statutory_by_currency.map((s) => (
                    <div key={s.currency} className="tabular-nums">
                      <MoneyText currency={s.currency} minor={s.employer_contribution_minor} />
                    </div>
                  ))}
                </div>
              }
            />
            <StatCard
              label="Gratuity / EOSB provisions"
              scope="Accrued end-of-service provision"
              value={
                <div>
                  {yearTotals.statutory_by_currency.map((s) => (
                    <div key={s.currency} className="tabular-nums">
                      <MoneyText currency={s.currency} minor={s.gratuity_provision_minor} />
                    </div>
                  ))}
                </div>
              }
            />
          </div>
        </div>
      )}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">
          Current queue across all periods (all time)
        </h3>
        <div className="metric-grid">
          <StatCard
            label="Total pay runs (all time)"
            value={allTime.total_runs}
            scope={`${allTime.paid_runs_count} currently PAID · ${allTime.archived_runs} archived`}
          />
          <StatCard
            label="In review (all time)"
            value={allTime.in_review_count}
            scope="Non-archived draft or calculated runs"
          />
          <StatCard
            label="Ready to record (all time)"
            value={allTime.ready_to_pay_count}
            scope="Non-archived approved runs awaiting payment"
          />
        </div>
      </div>
    </div>
  );
}
