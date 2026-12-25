import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  BulkActionBar,
  Button,
  ButtonGroup,
  Combobox,
  DateText,
  ErrorState,
  FilterField,
  FilterChips,
  type FilterChip,
  FormDialog,
  FormField,
  Input,
  ListHeader,
  LoadingState,
  Select,
  InlineAlert,
  RHFTextarea,
  SummaryStrip,
  SummaryTile,
  TabsContent,
  statusLabel,
  type DataTableState,
} from "../../design-system";
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Inbox,
  List,
  Timer,
} from "lucide-react";
import { ListPage } from "../../layouts";
import { ModuleReportPage } from "../../layouts/module-report";
import { PeriodNav } from "./period-nav";
import { formatHours } from "../../domain/number-format";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { markReportStale } from "../../api/report-revisions";
import { canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { useEmployees } from "../employees/public";
import { useProjectSearch } from "../../api/record-search";
import { timesheetsApi } from "../../api/timesheets";
import { workforcePolicyApi } from "../../api/workforce-policy";
import { safeMessage } from "../../api/errors";
import { useWriteRecovery } from "../../api/write-recovery";
import { useMonthlyTimesheets, timesheetResources } from "./hooks";
import { standards, sumHours, weekDates, type Timesheet } from "./model";
import {
  LAYOUT_PARAM,
  MONTH_PARAM,
  parseMonthParam,
  patchParams,
} from "./url-state";
import { TIMESHEET_STATUSES, updatedNotice, entriesText } from "./labels";
import {
  monthRange,
  buildMonthlyRoster,
  expectedHoursForWorker,
  submittedEntryIds,
  type MonthlyEmployeeRow,
} from "./monthly-model";
import { MonthlyReviewTable } from "./monthly-review";
import { MonthlyCalendar, MonthlyDayTotals } from "./monthly-calendar";
import { useLeaves } from "./hooks";
import { MonthlyDetail } from "./monthly-detail";
import { PreparePayrollDialog } from "../payroll/public";
import type { WeeklyNavigation } from "./timesheets-page";

function shiftMonth(month: string, amount: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 7);
}

export function MonthlyTimesheets({
  viewSwitch,
  onEditWeek,
}: {
  viewSwitch: ReactNode;
  onEditWeek: (request: WeeklyNavigation) => void;
}) {
  const { role, modules, context, organization } = useWorkspace();
  const { store } = useAuth();
  const [params, setParams] = useSearchParams();
  const today = localCalendarDate(new Date());
  const month = parseMonthParam(params.get(MONTH_PARAM), today);
  const setMonth = (next: string) =>
    setParams(
      (current) =>
        patchParams(current, {
          [MONTH_PARAM]: next === today.slice(0, 7) ? null : next,
        }),
      { replace: true },
    );
  const layout = params.get(LAYOUT_PARAM) === "calendar" ? "calendar" : "list";
  const setLayout = (next: "list" | "calendar") =>
    setParams(
      (current) =>
        patchParams(current, {
          [LAYOUT_PARAM]: next === "calendar" ? next : null,
        }),
      { replace: true },
    );
  const projectId = Number(params.get("monthProject"));
  const project = Number.isSafeInteger(projectId) && projectId > 0 ? String(projectId) : "";
  const status = TIMESHEET_STATUSES.find((value) => value === params.get("monthStatus")) ?? "";
  const setMonthFilter = (key: string, value: string) =>
    setParams((current) => patchParams(current, { [key]: value || null }), { replace: true });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [detail, setDetail] = useState<MonthlyEmployeeRow>();
  const [action, setAction] = useState<{
    kind: "APPROVED" | "REJECTED";
    entries: Timesheet[];
    scopeEpoch: number;
  }>();
  const [payroll, setPayroll] = useState(false);
  const [notice, setNotice] = useState("");
  const [searchFiltered, setSearchFiltered] = useState(false);
  const [tableState, setTableState] = useState<DataTableState>({
    sorting: [], globalFilter: "", pagination: { pageIndex: 0, pageSize: 20 },
  });
  const [recoveryError, setRecoveryError] = useState("");
  const scopeEpoch = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    const epoch = scopeEpoch;
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);
  const statusRecovery = useWriteRecovery(`monthly-status:${month}`);
  const range = monthRange(month);
  const filter = {
    start_date: range.start,
    end_date: range.end,
    project_id: project ? Number(project) : undefined,
    status: status || undefined,
  };
  const query = useMonthlyTimesheets(filter);
  const rosterEnabled = modules.includes("employees");
  const roster = useEmployees(rosterEnabled);
  const isReport = params.get("section") === "report";
  const leaves = useLeaves(
    { start_date: range.start, end_date: range.end },
    rosterEnabled && !isReport && layout === "calendar",
  );
  const projects = useProjectSearch(modules.includes("projects"), Number(project) || undefined);
  const ready =
    !query.isPending &&
    !query.isError &&
    !query.isFetching &&
    rosterEnabled &&
    !roster.isPending &&
    !roster.isError &&
    !roster.isFetching &&
    (!modules.includes("projects") ||
      (!projects.isPending && !projects.isError));
  const baseOrgStandards = standards(organization.meta_json);
  const effectivePolicy = useQuery({
    queryKey: queryKey(context, "workforce-policy", "org", range.start),
    queryFn: ({ signal }) =>
      workforcePolicyApi.effective(
        store.api,
        context,
        { date: range.start },
        signal,
      ),
    retry: false,
  });
  const orgStandards = effectivePolicy.data
    ? {
        ...baseOrgStandards,
        daily: effectivePolicy.data.working_hours.standard_hours_per_day,
        weekly: effectivePolicy.data.working_hours.standard_hours_per_week,
        workWeekSchedule: effectivePolicy.data.workweek
          .schedule as typeof baseOrgStandards.workWeekSchedule,
        weekStartDay: (effectivePolicy.data.workweek.week_start_day === 6
          ? 6
          : 0) as 0 | 6,
        workDays: effectivePolicy.data.workweek.work_days_of_week,
        maxDaily: effectivePolicy.data.safety_limits.max_daily,
        maxWeekly: effectivePolicy.data.safety_limits.max_weekly,
        maxEnforcement: (effectivePolicy.data.safety_limits.max_enforcement ===
        "admin_override"
          ? "admin_override"
          : "hard_block") as "hard_block" | "admin_override",
        allowRestDayLogging:
          effectivePolicy.data.safety_limits.allow_rest_day_logging,
        overtimeMode: (effectivePolicy.data.working_hours
          .overtime_calculation_mode === "weekly" ||
        effectivePolicy.data.working_hours.overtime_calculation_mode === "both"
          ? effectivePolicy.data.working_hours.overtime_calculation_mode
          : "daily") as "daily" | "weekly" | "both",
      }
    : baseOrgStandards;
  const rows = buildMonthlyRoster(roster.data ?? [], query.data ?? []);
  const submittedIds = submittedEntryIds(rows, selectedIds);
  const submitted = new Set(submittedIds);
  const selectedEntries = rows
    .filter((row) => selectedIds.includes(row.employeeId))
    .flatMap((row) => row.entries.filter((entry) => submitted.has(entry.id)));
  const employeeMap = new Map(
    (roster.data ?? []).map((employee) => [employee.id, employee]),
  );
  const expectedHours = Object.fromEntries(
    rows.map((row) => [
      row.employeeId,
      expectedHoursForWorker(
        employeeMap.get(row.employeeId),
        range.start,
        range.end,
        orgStandards,
      ),
    ]),
  );
  const eligible = selectedIds.filter((id) => {
    const employee = employeeMap.get(id);
    return (
      employee?.worker_type === "employee" &&
      employee.status === "Active" &&
      !!employee.joining_date &&
      employee.joining_date <= range.end &&
      (!employee.leaving_date || employee.leaving_date >= range.start)
    );
  });
  const ineligible = selectedIds.filter((id) => !eligible.includes(id));
  const selectedNames = rows
    .filter((row) => eligible.includes(row.employeeId))
    .map((row) => row.name);
  const resetScope = useCallback(() => {
    scopeEpoch.current++;
    setSelectedIds([]);
    setDetail(undefined);
    setAction(undefined);
    setPayroll(false);
    setNotice("");
  }, [setSelectedIds, setDetail, setAction, setPayroll, setNotice]);
  // Browser history can also change the filtered month without using a control.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useLayoutEffect(() => { resetScope(); }, [month, project, status, resetScope]);
  const startAction = (kind: "APPROVED" | "REJECTED") => {
    if (ready && !statusRecovery.state.required && selectedEntries.length)
      setAction({
        kind,
        entries: selectedEntries,
        scopeEpoch: scopeEpoch.current,
      });
  };
  const reloadPersisted = async () => {
    const epoch = scopeEpoch.current;
    const version = statusRecovery.recovery.snapshot().version;
    try {
      await timesheetsApi.list(store.api, context, {
        start_date: range.start,
        end_date: range.end,
      });
      if (
        !mounted.current ||
        scopeEpoch.current !== epoch ||
        !store.isCurrent(context)
      )
        return;
      statusRecovery.recovery.accept(version);
      setRecoveryError("");
      setSelectedIds([]);
      await query.refetch();
    } catch (error) {
      if (
        mounted.current &&
        scopeEpoch.current === epoch &&
        store.isCurrent(context)
      )
        setRecoveryError(
          `Persisted month could not reload: ${safeMessage(error)}`,
        );
      throw error;
    }
  };
  const header = (
    <>
      <ListHeader
        icon={<Clock />}
        objectLabel="Timesheets"
        title="Monthly review"
        primaryAction={
          role !== "viewer" ? (
            <Button
              onClick={() =>
                onEditWeek({
                  week: weekDates(localCalendarDate(new Date()), orgStandards)[0]!,
                })
              }
            >
              Log week timesheet
            </Button>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
                void roster.refetch();
                if (modules.includes("projects")) void projects.refetch();
              }}
            >
              Refresh timesheets
            </Button>
          </>
        }
      />
      {viewSwitch}
    </>
  );
  const monthChips: FilterChip[] = [
    ...(month !== today.slice(0, 7) ? [{ id: "month", label: `Month: ${month}`, onRemove: () => setMonth(today.slice(0, 7)) }] : []),
    ...(project ? [{ id: "monthProject", label: `Project: ${projects.data.find((item) => String(item.id) === project)?.name ?? project}`, onRemove: () => setMonthFilter("monthProject", "") }] : []),
    ...(status ? [{ id: "monthStatus", label: `Status: ${statusLabel("timesheet", status)}`, onRemove: () => setMonthFilter("monthStatus", "") }] : []),
  ];
  const periodFilters = (
    <div className="timesheets-toolbar">
      <PeriodNav
        unit="month"
        period={
          <>
            <DateText value={range.start} /> – <DateText value={range.end} />
          </>
        }
        onPrevious={() => {
          setMonth(shiftMonth(month, -1));
          resetScope();
        }}
        onNext={() => {
          setMonth(shiftMonth(month, 1));
          resetScope();
        }}
        onCurrent={() => {
          setMonth(today.slice(0, 7));
          resetScope();
        }}
        picker={
          <FormField label="Month">
            <Input
              type="month"
              value={month}
              onChange={(event) => {
                if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) {
                  setMonth(event.target.value);
                  resetScope();
                }
              }}
            />
          </FormField>
        }
      />
      <div className="timesheets-filters">
        <FilterField label="Project">
          <Combobox
            aria-label="Project"
            value={project || null}
            onValueChange={(value) => {
              setMonthFilter("monthProject", value ?? "");
              resetScope();
            }}
            options={projects.data.map((item) => ({ value: String(item.id), label: item.name }))}
            placeholder="All projects"
            clearable
            onQueryChange={projects.setQuery}
            filterOptions={false}
            loading={projects.isFetching}
            emptyText={projects.isError ? "Could not load projects." : "No matching projects."}
          />
        </FilterField>
        <FilterField label="Status">
          <Select
            value={status}
            onChange={(event) => {
              setMonthFilter("monthStatus", event.target.value);
              resetScope();
            }}
          >
            <option value="">All statuses</option>
            {TIMESHEET_STATUSES.map((value) => (
              <option key={value} value={value}>
                {statusLabel("timesheet", value)}
              </option>
            ))}
          </Select>
        </FilterField>
      </div>
    </div>
  );
  if (params.get("section") === "report") {
    const total = sumHours(rows.map((row) => row.total));
    const regular = sumHours(rows.map((row) => row.regular));
    const overtime = sumHours(rows.map((row) => row.overtime));
    const submittedCount = rows.reduce((sum, row) => sum + (row.statusCounts.SUBMITTED ?? 0), 0);
    return (
      <ModuleReportPage title="Monthly timesheet report">
        {viewSwitch}
        <TabsContent value="monthly" className="timesheets-view">
          {periodFilters}
          {query.isError || (rosterEnabled && roster.isError) ? (
            <ErrorState
              description={safeMessage(query.error ?? roster.error)}
              onRetry={() => {
                void query.refetch();
                if (rosterEnabled) void roster.refetch();
              }}
            />
          ) : query.isPending || (rosterEnabled && roster.isPending) ? (
            <LoadingState label="Loading monthly timesheet report" />
          ) : (
            <>
              <SummaryStrip label="Filtered monthly totals">
                <SummaryTile
                  label="Recorded hours"
                  icon={Clock}
                  tone="info"
                  value={formatHours(total)}
                  scope="Totals reflect the current project and status filters"
                />
                <SummaryTile
                  label="Regular hours"
                  icon={CheckCircle2}
                  tone="success"
                  value={formatHours(regular)}
                  scope="Within standard hours"
                />
                <SummaryTile
                  label="Overtime hours"
                  icon={Timer}
                  tone={overtime > 0 ? "warning" : "neutral"}
                  value={formatHours(overtime)}
                  scope={overtime > 0 ? "Overtime logged" : "No overtime"}
                />
                <SummaryTile
                  label="Submitted entries"
                  icon={Inbox}
                  tone={submittedCount > 0 ? "warning" : "neutral"}
                  value={String(submittedCount)}
                  scope="Awaiting review"
                />
              </SummaryStrip>
              <MonthlyDayTotals month={month} monthEnd={range.end} standards={orgStandards} rows={rows} />
            </>
          )}
        </TabsContent>
      </ModuleReportPage>
    );
  }
  return (
    <ListPage
      operational
      title="Workforce timesheets"
      description="Review recorded employee hours for the month."
      filters={header}
    >
      <TabsContent value="monthly" className="timesheets-view monthly-owner-review">
        {periodFilters}
        <FilterChips chips={monthChips} onClearAll={() => {
          setParams((current) => patchParams(current, { [MONTH_PARAM]: null, monthProject: null, monthStatus: null }), { replace: true });
          setTableState((current) => ({ ...current, globalFilter: "", pagination: { ...current.pagination, pageIndex: 0 } }));
          resetScope();
        }} />
        {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
        {!rosterEnabled && (
          <InlineAlert tone="error">
            The Employees module is needed to review the full roster and use
            monthly bulk actions.
          </InlineAlert>
        )}
        {roster.isError && (
          <InlineAlert tone="error">
            Employee roster could not load: {safeMessage(roster.error)}
          </InlineAlert>
        )}
        {projects.isError && (
          <InlineAlert tone="error">
            Projects could not load: {safeMessage(projects.error)}
          </InlineAlert>
        )}
        <div className="timesheets-layout-bar">
          <ButtonGroup label="Month layout">
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={layout === "list"}
              onClick={() => setLayout("list")}
            >
              <List aria-hidden="true" />
              List
            </Button>
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={layout === "calendar"}
              onClick={() => setLayout("calendar")}
            >
              <CalendarDays aria-hidden="true" />
              Month grid
            </Button>
          </ButtonGroup>
        </div>
        {layout === "calendar" ? (
          <MonthlyCalendar
            month={month}
            monthEnd={range.end}
            today={today}
            standards={orgStandards}
            rows={rows}
            leaves={leaves.data ?? []}
            loading={query.isPending || (rosterEnabled && roster.isPending) || (modules.includes("projects") && projects.isPending)}
            error={query.isError ? safeMessage(query.error) : undefined}
            onRetry={() => {
              void query.refetch();
              void roster.refetch();
            }}
            onOpen={setDetail}
            onOpenDate={(row, date) =>
              onEditWeek({
                week: weekDates(date, orgStandards)[0]!,
                employee: row.employeeId,
              })
            }
          />
        ) : (
        <MonthlyReviewTable
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "timesheets.monthly" }}
          state={tableState}
          onStateChange={setTableState}
          rows={rows}
          expectedHours={expectedHours}
          selectedEmployeeIds={selectedIds}
          onSelectedEmployeeIdsChange={setSelectedIds}
          onReview={setDetail}
          loading={query.isPending || (rosterEnabled && roster.isPending) || (modules.includes("projects") && projects.isPending)}
          error={
            query.isError
              ? safeMessage(query.error)
              : rosterEnabled && roster.isError
                ? `Employee roster: ${safeMessage(roster.error)}`
                : projects.isError
                  ? `Projects: ${safeMessage(projects.error)}`
                  : undefined
          }
          onRetry={() => {
            void query.refetch();
            void roster.refetch();
            void projects.refetch();
          }}
          selectionDisabled={!ready || role === "viewer"}
          onFilterChange={() => {
            setSearchFiltered(true);
            resetScope();
          }}
        />
        )}
        {canManage(role) &&
          (statusRecovery.state.required || recoveryError) && (
            <InlineAlert
              tone="error"
              title="Reload the month before reviewing again"
              action={
                statusRecovery.state.required ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void reloadPersisted().catch(() => {});
                    }}
                  >
                    Reload persisted month
                  </Button>
                ) : undefined
              }
            >
              {statusRecovery.state.required && (
                <>
                  The last approval or rejection may not have been saved. Reload
                  the saved month to see what changed before approving or
                  rejecting again.
                </>
              )}
              {recoveryError && <p>{recoveryError}</p>}
            </InlineAlert>
          )}
        {canManage(role) &&
          (selectedIds.length > 0 ? (
            <BulkActionBar
              count={selectedIds.length}
              label="Monthly selection"
              onClear={() => setSelectedIds([])}
            >
              <span>
                {submittedIds.length} submitted{" "}
                {submittedIds.length === 1 ? "entry" : "entries"} (
                {formatHours(
                  sumHours(selectedEntries.map((entry) => entry.total_hours)),
                )}
                ) ready to review
              </span>
              <Button
                disabled={
                  !ready ||
                  !submittedIds.length ||
                  statusRecovery.state.required
                }
                onClick={() => startAction("APPROVED")}
              >
                Approve submitted hours
              </Button>
              <Button
                variant="secondary"
                disabled={
                  !ready ||
                  !submittedIds.length ||
                  statusRecovery.state.required
                }
                onClick={() => startAction("REJECTED")}
              >
                Reject submitted hours
              </Button>
              {modules.includes("employees") && (
                <Button
                  variant="secondary"
                  disabled={!ready || !eligible.length || !!ineligible.length}
                  onClick={() => setPayroll(true)}
                >
                  Prepare payroll
                </Button>
              )}
              {ineligible.length > 0 && (
                <p role="status">
                  {ineligible.length} selected employees cannot be prepared for
                  payroll. Only active direct employees whose employment
                  overlaps this month are eligible. Deselect them before
                  preparing payroll.
                </p>
              )}
              {eligible.length === 0 && ineligible.length === 0 && (
                <p role="status">
                  Select an eligible employee to prepare payroll.
                </p>
              )}
              <p>
                Payroll preparation covers all selected employees’ time for{" "}
                <DateText value={range.start} /> through{" "}
                <DateText value={range.end} />, including projects and statuses
                hidden by table filters. It creates a draft only.
              </p>
            </BulkActionBar>
          ) : layout === "calendar" ? null : (
            <p className="timesheets-selection-hint">
              Select employees to review submitted hours or prepare payroll.
            </p>
          ))}
        {detail && (
          <MonthlyDetail
            row={detail}
            expectedHours={expectedHours[detail.employeeId]}
            close={() => setDetail(undefined)}
            onEditWeek={(entry) => {
              setDetail(undefined);
              onEditWeek({
                week: weekDates(entry.work_date, orgStandards)[0]!,
                employee: entry.employee_id,
                project: entry.project_id ?? undefined,
              });
            }}
          />
        )}
        {action && (
          <MonthlyStatusAction
            key={`${month}:${action.kind}:${action.entries.map((entry) => entry.id).join(",")}`}
            selected={action}
            recovery={statusRecovery.recovery}
            reloadPersisted={reloadPersisted}
            isScopeCurrent={() =>
              mounted.current &&
              scopeEpoch.current === action.scopeEpoch &&
              store.isCurrent(context)
            }
            onUpdated={(count, nextStatus) =>
              setNotice(updatedNotice(count, nextStatus))
            }
            close={() => setAction(undefined)}
          />
        )}
        {payroll && (
          <PreparePayrollDialog
            periodStart={range.start}
            periodEnd={range.end}
            employeeIds={eligible}
            employeeNames={selectedNames}
            filteredSource={!!project || !!status || searchFiltered}
            close={() => setPayroll(false)}
          />
        )}
      </TabsContent>
    </ListPage>
  );
}

const reasonSchema = z.object({ reason: z.string() });

function MonthlyStatusAction({
  selected,
  recovery,
  reloadPersisted,
  isScopeCurrent,
  onUpdated,
  close,
}: {
  selected: { kind: "APPROVED" | "REJECTED"; entries: Timesheet[] };
  recovery: ReturnType<typeof useWriteRecovery>["recovery"];
  reloadPersisted: () => Promise<void>;
  isScopeCurrent: () => boolean;
  onUpdated: (count: number, status: string) => void;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const form = useForm({
    resolver: zodResolver(reasonSchema),
    defaultValues: { reason: "" },
  });
  const verb = selected.kind === "APPROVED" ? "approve" : "reject";
  // handleSubmit invokes this callback on submit; the scope refs are not read during render.
  // eslint-disable-next-line react-hooks/refs
  const submit = form.handleSubmit(async ({ reason }) => {
    if (selected.kind === "REJECTED" && !reason.trim()) {
      form.setError("reason", { message: "Rejection reason is required." });
      return;
    }
    if (pending || sent || recovery.snapshot().required || !isScopeCurrent())
      return;
    setPending(true);
    setSent(true);
    setError("");
    recovery.begin();
    try {
      const result = await timesheetsApi.status(store.api, context, {
        timesheet_ids: selected.entries.map((entry) => entry.id),
        status: selected.kind,
        rejection_reason: reason.trim(),
      });
      recovery.settled();
      markReportStale(cache, context, "timesheets-summary");
      await Promise.all(
        timesheetResources.map((resource) =>
          cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
        ),
      );
      if (!mounted.current || !isScopeCurrent()) return;
      onUpdated(result.updated, result.status);
      try {
        await reloadPersisted();
        if (mounted.current && isScopeCurrent()) close();
      } catch {
        if (mounted.current && isScopeCurrent())
          setError(
            "The status response was saved, but persisted rows could not reload. Reload the full month before another review action.",
          );
      }
    } catch (cause) {
      recovery.settled();
      markReportStale(cache, context, "timesheets-summary");
      if (mounted.current && isScopeCurrent())
        setError(
          `The review outcome is uncertain: ${safeMessage(cause)}. Reload the persisted month before another approval or rejection.`,
        );
    } finally {
      if (mounted.current && isScopeCurrent()) setPending(false);
    }
  });
  const hours = sumHours(selected.entries.map((entry) => entry.total_hours));
  return (
    <FormDialog
      open
      title={`${verb[0]!.toUpperCase() + verb.slice(1)} submitted hours`}
      description={`${verb[0]!.toUpperCase() + verb.slice(1)} ${entriesText(selected.entries.length, hours)}? The server enforces current status and permissions.`}
      submitLabel={`Confirm ${verb}`}
      cancelLabel="Close"
      destructive={selected.kind === "REJECTED"}
      pending={pending}
      submitDisabled={sent}
      error={error}
      dirty={form.formState.isDirty && !sent}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      onSubmit={submit}
    >
      {selected.kind === "REJECTED" && (
        <RHFTextarea
          control={form.control}
          name="reason"
          label="Rejection reason"
        />
      )}
    </FormDialog>
  );
}
