import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  Button,
  Combobox,
  DateText,
  DetailPanel,
  EmptyState,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  MoneyText,
  Select,
  StatCard,
} from "../../design-system";
import { ModuleReportPage } from "../../layouts/module-report";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { employeesApi } from "../../api/employees";
import { useProjectSearch } from "../../api/record-search";
import { timesheetsApi } from "../../api/timesheets";
import { useReportGeneration } from "../../api/use-report-generation";
import { formatHours } from "../../domain/number-format";
import { localCalendarDate } from "../../domain/dates";
import { TIMESHEET_STATUSES } from "./labels";
import { statusLabel } from "../../design-system";
import type { TimesheetSummary } from "./model";

type HistoryPolicy = "processed_and_active" | "active_only" | "all";

type TimesheetReportScope = {
  start_date: string;
  end_date: string;
  employee_id?: number;
  project_id?: number;
  status?: string;
  history: HistoryPolicy;
};

const HISTORY_LABELS: Record<HistoryPolicy, string> = {
  processed_and_active: "Active + archived processed (approved, signed, locked, invoiced)",
  active_only: "Active only (exclude all archived)",
  all: "All entries (including archived drafts)",
};

/**
 * Isolated Timesheets report view.
 *
 * Does NOT mount `useTimesheets`, `useMonthlyTimesheets`, full `useEmployees`
 * (compensation/PII), or `useLeaves`. Uses slim `employeesApi.lookup` and
 * `useProjectSearch` on demand, and explicit manual generation via
 * `useReportGeneration` (`GET /timesheets/summary`).
 */
export function TimesheetsReportView({
  defaultStart,
  defaultEnd,
  title = "Timesheets report",
}: {
  defaultStart?: string;
  defaultEnd?: string;
  title?: string;
}) {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const today = localCalendarDate(new Date(), organization.timezone);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [startDate, setStartDate] = useState(
    params.get("start_date") ?? defaultStart ?? monthStart,
  );
  const [endDate, setEndDate] = useState(
    params.get("end_date") ?? defaultEnd ?? today,
  );
  const [employeeId, setEmployeeId] = useState(params.get("employee_id") ?? "");
  const [projectId, setProjectId] = useState(params.get("project_id") ?? "");
  const [status, setStatus] = useState(params.get("status") ?? "");
  const [history, setHistory] = useState<HistoryPolicy>(() => {
    const raw = params.get("history");
    return raw === "active_only" || raw === "all" ? raw : "processed_and_active";
  });

  // Slim worker lookup (no compensation/PII/counts), fetched only when opened or restoring URL id.
  const [workerOpen, setWorkerOpen] = useState(false);
  const [workerTerm, setWorkerTerm] = useState("");
  const parsedEmpId = Number(employeeId) || undefined;
  const workerList = useQuery({
    queryKey: queryKey(context, "employees", "lookup", workerTerm),
    queryFn: ({ signal }) =>
      employeesApi.lookup(store.api, context, { q: workerTerm || undefined }, signal),
    enabled: modules.includes("employees") && workerOpen,
    retry: false,
  });
  const selectedWorker = useQuery({
    queryKey: queryKey(context, "employees", "lookup-selected", parsedEmpId ?? 0),
    queryFn: ({ signal }) =>
      employeesApi.lookup(store.api, context, { id: parsedEmpId }, signal),
    enabled: modules.includes("employees") && Boolean(parsedEmpId),
    retry: false,
  });

  const [projectOpen, setProjectOpen] = useState(false);
  const parsedProjId = Number(projectId) || undefined;
  const projects = useProjectSearch(
    modules.includes("projects") && (projectOpen || Boolean(parsedProjId)),
    parsedProjId,
  );

  const workerOptions = (() => {
    const map = new Map<string, string>();
    for (const w of selectedWorker.data ?? []) {
      map.set(String(w.id), w.employee_code ? `${w.name} (${w.employee_code})` : w.name);
    }
    for (const w of workerList.data ?? []) {
      map.set(String(w.id), w.employee_code ? `${w.name} (${w.employee_code})` : w.name);
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  })();

  const report = useReportGeneration<TimesheetSummary, TimesheetReportScope>({
    context,
    reportId: "timesheets-summary",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (scope, signal) =>
      timesheetsApi.summary(store.api, context, scope, signal),
  });

  const draftScope: TimesheetReportScope = {
    start_date: startDate,
    end_date: endDate,
    employee_id: parsedEmpId,
    project_id: parsedProjId,
    status: status || undefined,
    history,
  };
  const dateValid =
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(endDate) &&
    startDate <= endDate;
  const scopeDirty = dateValid && report.isScopeDirty(draftScope);

  const runGenerate = (scope: TimesheetReportScope) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("section", "report");
        next.set("start_date", scope.start_date);
        next.set("end_date", scope.end_date);
        if (scope.employee_id) next.set("employee_id", String(scope.employee_id));
        else next.delete("employee_id");
        if (scope.project_id) next.set("project_id", String(scope.project_id));
        else next.delete("project_id");
        if (scope.status) next.set("status", scope.status);
        else next.delete("status");
        next.set("history", scope.history);
        return next;
      },
      { replace: true },
    );
    void report.generate(scope);
  };

  const data = report.result?.data;
  const showCost =
    canManage(role) && data !== undefined && "cost_by_currency" in data;

  const renderCurrencyGroups = (
    groups: { currency: string; minor: number | null; overflow: boolean; count: number }[] | undefined,
    overflowFlag: boolean | undefined,
    missingCount: number,
    invalidCount: number,
    emptyLabel: string,
  ) => {
    const list = groups ?? [];
    if (list.length === 0) {
      if (missingCount > 0 || invalidCount > 0) {
        return <span className="text-muted">Total unavailable (missing/invalid currency)</span>;
      }
      if (overflowFlag) {
        return <span className="text-muted">Total unavailable (overflow)</span>;
      }
      return <span className="text-muted">{emptyLabel}</span>;
    }
    return (
      <div className="flex flex-col gap-0.5">
        {list.map((g) =>
          g.overflow || g.minor === null ? (
            <span key={g.currency} className="text-muted text-sm">
              {g.currency}: Unavailable (overflow)
            </span>
          ) : (
            <MoneyText key={g.currency} currency={g.currency} minor={g.minor} />
          ),
        )}
      </div>
    );
  };

  return (
    <ModuleReportPage title={title}>
      <DetailPanel title="Report parameters">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <FormField label="Start date">
            <Input
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
          </FormField>
          <FormField label="End date">
            <Input
              type="date"
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </FormField>
          <FormField label="Status">
            <Select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">All statuses</option>
              {TIMESHEET_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {statusLabel("timesheet", st)}
                </option>
              ))}
            </Select>
          </FormField>
          {modules.includes("employees") && (
            <FormField label="Worker">
              <div onFocusCapture={() => setWorkerOpen(true)}>
                <Combobox
                  aria-label="Worker"
                  value={employeeId || null}
                  onValueChange={(v) => setEmployeeId(v ?? "")}
                  options={workerOptions}
                  placeholder="All workers"
                  clearable
                  filterOptions={false}
                  loading={workerList.isFetching || selectedWorker.isFetching}
                  onQueryChange={(q) => {
                    if (!workerOpen) setWorkerOpen(true);
                    setWorkerTerm(q);
                  }}
                  emptyText={
                    workerList.isError
                      ? "Could not load workers."
                      : "No matching workers."
                  }
                />
              </div>
            </FormField>
          )}
          {modules.includes("projects") && (
            <FormField label="Project">
              <div onFocusCapture={() => setProjectOpen(true)}>
                <Combobox
                  aria-label="Project"
                  value={projectId || null}
                  onValueChange={(v) => setProjectId(v ?? "")}
                  options={(projects.data ?? []).map((p) => ({
                    value: String(p.id),
                    label: p.name,
                  }))}
                  placeholder="All projects"
                  clearable
                  filterOptions={false}
                  loading={projects.isFetching}
                  onQueryChange={(q) => {
                    if (!projectOpen) setProjectOpen(true);
                    projects.setQuery(q);
                  }}
                  emptyText={
                    projects.isError
                      ? "Could not load projects."
                      : "No matching projects."
                  }
                />
              </div>
            </FormField>
          )}
          <FormField label="Archive / history policy">
            <Select
              value={history}
              onChange={(event) => setHistory(event.target.value as HistoryPolicy)}
            >
              {(Object.keys(HISTORY_LABELS) as HistoryPolicy[]).map((key) => (
                <option key={key} value={key}>
                  {HISTORY_LABELS[key]}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-4">
          <Button
            type="button"
            pending={report.generating}
            disabled={!dateValid}
            onClick={() => runGenerate(draftScope)}
          >
            Generate report
          </Button>
          {report.result && (
            <Button
              type="button"
              variant="secondary"
              disabled={report.generating}
              onClick={() => runGenerate(report.result!.scope)}
            >
              Refresh displayed scope
            </Button>
          )}
          {report.generating && (
            <Button type="button" variant="secondary" onClick={report.cancel}>
              Cancel
            </Button>
          )}
        </div>
        {!dateValid && (
          <p className="text-xs text-muted-foreground pt-2">
            Enter a valid YYYY-MM-DD range with start date on or before end date.
          </p>
        )}
      </DetailPanel>

      {report.error && (
        <ErrorState
          description={
            report.result
              ? `${report.error} Showing previous results for ${report.result.scope.start_date} to ${report.result.scope.end_date}.`
              : report.error
          }
          onRetry={
            report.failedScope
              ? () => runGenerate(report.failedScope!)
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
              onClick={() => runGenerate(report.result!.scope)}
            >
              Refresh
            </Button>
          }
        >
          Local timesheet data changed since this report was generated. (Changes
          by other users or devices require manual Refresh.)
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
              disabled={!dateValid || report.generating}
              onClick={() => runGenerate(draftScope)}
            >
              Generate updated scope
            </Button>
          }
        >
          Filters changed — showing results for {report.result.scope.start_date}{" "}
          to {report.result.scope.end_date} ({HISTORY_LABELS[report.result.scope.history]}).
        </InlineAlert>
      )}

      {report.result && data ? (
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Generated <DateText value={report.result.generatedAt} kind="timestamp" />{" "}
            · Scope: {report.result.scope.start_date} to {report.result.scope.end_date} ·{" "}
            {HISTORY_LABELS[report.result.scope.history]} ·{" "}
            {data.entries_count} recorded entries across{" "}
            {data.distinct_workers_count ?? 0} worker(s).
          </p>
          <div className="metric-grid">
            <StatCard
              label="Total hours"
              value={
                data.overflow?.hours || data.total_hours === null
                  ? "Unavailable (overflow)"
                  : formatHours(data.total_hours)
              }
              scope="Recorded entries only (does not measure missing days or leave)"
            />
            <StatCard
              label="Regular / Overtime"
              value={
                data.overflow?.hours ||
                data.regular_hours === null ||
                data.overtime_hours === null
                  ? "Unavailable (overflow)"
                  : `${formatHours(data.regular_hours)} / ${formatHours(data.overtime_hours)}`
              }
              scope="Authoritative integer milli-hour totals"
            />
            <StatCard
              label="Billable value"
              value={renderCurrencyGroups(
                data.billable_by_currency,
                data.overflow?.billable,
                data.billable_missing_currency_count ?? data.missing_currency_count ?? 0,
                data.billable_invalid_currency_count ?? data.invalid_currency_count ?? 0,
                (data.billable_entries_count ?? data.entries_count) === 0
                  ? "No billable entries"
                  : "—",
              )}
              scope={
                data.billable_completeness === "unavailable"
                  ? "Unavailable — billable entries lack a valid billing currency snapshot"
                  : data.billable_completeness === "partial" ||
                      (data.billable_missing_currency_count ?? 0) > 0 ||
                      (data.billable_invalid_currency_count ?? 0) > 0
                    ? `Partial: ${data.billable_missing_currency_count ?? 0} missing, ${data.billable_invalid_currency_count ?? 0} invalid billing currency`
                    : "Grouped by billing contract snapshot currency"
              }
            />
            {showCost && (
              <StatCard
                label="Direct labor cost"
                value={renderCurrencyGroups(
                  data.cost_by_currency,
                  data.overflow?.cost,
                  data.cost_missing_currency_count ?? 0,
                  data.cost_invalid_currency_count ?? 0,
                  data.entries_count === 0 ? "No entries" : "—",
                )}
                scope={
                  data.cost_completeness === "unavailable"
                    ? "Unavailable — entries lack persisted cost currency (legacy rows are not relabelled)"
                    : data.cost_completeness === "partial" ||
                        (data.cost_missing_currency_count ?? 0) > 0 ||
                        (data.cost_invalid_currency_count ?? 0) > 0
                      ? `Partial: ${data.cost_missing_currency_count ?? 0} missing, ${data.cost_invalid_currency_count ?? 0} invalid cost currency · admin/owner only`
                      : "Admin/owner only · persisted cost currency"
                }
              />
            )}
          </div>
          {(data.daily_totals?.length ?? 0) > 0 && (
            <DetailPanel title="Daily breakdown">
              <div className="space-y-2 text-sm">
                {data.daily_totals!.map((day) => (
                  <div
                    key={day.work_date}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5"
                  >
                    <DateText value={day.work_date} />
                    <span className="text-muted-foreground text-xs">
                      {day.entries_count} entries
                    </span>
                    <span className="tabular-nums font-medium">
                      {day.total_hours === null
                        ? "Unavailable"
                        : formatHours(day.total_hours)}
                    </span>
                  </div>
                ))}
              </div>
            </DetailPanel>
          )}
        </div>
      ) : (
        !report.generating &&
        !report.error && (
          <EmptyState
            title="Select scope and generate"
            description="No timesheet summary is queried until you click Generate report."
          />
        )
      )}
    </ModuleReportPage>
  );
}
