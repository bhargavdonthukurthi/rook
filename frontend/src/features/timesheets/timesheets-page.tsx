import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Badge,
  Button,
  ButtonGroup,
  ConfirmDialog,
  Combobox,
  CurrencyAmount,
  DataTable,
  DateText,
  ErrorState,
  FilterBar,
  FilterField,
  FormDialog,
  FormField,
  InlineAlert,
  Input,
  ListHeader,
  LoadingState,
  MoneyText,
  RHFTextarea,
  RowActions,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useTabParam,
  type RowActionItem,
  readTableState,
  writeTableState,
} from "../../design-system";
import {
  Banknote,
  CalendarDays,
  Clock,
  Timer,
  Users,
  Plus,
  Send,
  CheckCheck,
  RotateCcw,
  Briefcase,
  Pencil,
  Trash2,
  Lock,
  Upload,
  FileSignature,
  ShieldCheck,
} from "lucide-react";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { ExportButton } from "../exports/public";
import {
  SpreadsheetImportDialog,
  TIMESHEETS_IMPORT_CONFIG,
} from "../imports/public";
import { PeriodNav } from "./period-nav";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { formatHours } from "../../domain/number-format";
import { normalizeCurrency, sumMinor } from "../../domain/money";
import { useEmployees } from "../employees/public";
import type { Employee } from "../employees/public";
import type { Project } from "../../api/resource-schemas";
import { useProjectSearch } from "../../api/record-search";
import { timesheetsApi } from "../../api/timesheets";
import { projectsApi } from "../../api/projects";
import { safeMessage } from "../../api/errors";
import { useOwnedAction } from "../../api/owned-action";
import {
  useTimesheets,
  useTimesheetSummary,
  useLeaves,
  timesheetResources,
} from "./hooks";
import {
  weekDates,
  shiftDate,
  weeklyStatus,
  formatDayHeading,
  dayNamesFor,
  hasCapOverride,
  hasSignatureWaived,
  isRestDay,
  scheduleSummaryLabel,
  standards,
  sumHours,
  type Timesheet,
} from "./model";
import { WeekDialog, Receipts } from "./week-dialog";
import { DayView } from "./day-view";
import { LeaveDialog } from "./leave-dialog";
import { leaveLabel, leaveOn } from "./leave-model";
import { executeWeek, type WeekReceipt } from "./workflow";
import { MonthlyTimesheets } from "./monthly-page";
import {
  VIEW_PARAM,
  WEEK_PARAM,
  MONTH_PARAM,
  parseWeekParam,
  parseMonthParam,
  patchParams,
} from "./url-state";
import { TIMESHEET_STATUSES, updatedNotice, entriesText } from "./labels";
import "../../design-system/timesheets.css";

/** One worker's week: every project's entries together, so a gap in the week is visible at a glance. */
type WeeklyRow = {
  key: string;
  employee_id: number;
  employee_name: string;
  project_names: string[];
  entries: Timesheet[];
};

function WorkerName({ name }: { name: string }) {
  const initials =
    name
      .split(/\s+/)
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "W";
  return (
    <span className="timesheets-worker">
      <span className="timesheets-avatar" aria-hidden="true">
        {initials}
      </span>
      <span>{name}</span>
    </span>
  );
}

export default function TimesheetsPage() {
  const { context } = useWorkspace();
  return (
    <TimesheetsWorkspace
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}

export type WeeklyNavigation = {
  week: string;
  employee?: number;
  project?: number;
};
const VIEWS = ["monthly", "weekly"] as const;
type View = (typeof VIEWS)[number];

function TimesheetsWorkspace() {
  const { role, modules, organization } = useWorkspace();
  const orgStandards = standards(organization.meta_json);
  const [params, setParams] = useSearchParams();
  const linkedEmployee = Number(params.get("employee_id"));
  const linkedProject = Number(params.get("project_id"));
  const hasWeeklyLink = [linkedEmployee, linkedProject].some(
    (id) => Number.isSafeInteger(id) && id > 0,
  );
  const defaultView: View =
    canManage(role) && modules.includes("employees") && !hasWeeklyLink
      ? "monthly"
      : "weekly";
  const [view] = useTabParam(VIEWS, defaultView, VIEW_PARAM);
  const today = localCalendarDate(new Date());
  /** Switching keeps the period: the week's month, or a week inside the month. */
  const switchView = (next: View) => {
    if (next === view) return;
    setParams(
      (current) => {
        const patch: Record<string, string | null> = {
          [VIEW_PARAM]: next === defaultView ? null : next,
        };
        if (next === "monthly") {
          const week = parseWeekParam(current.get(WEEK_PARAM), today, orgStandards);
          // A week that straddles two months keeps the month already chosen.
          const chosen = parseMonthParam(current.get(MONTH_PARAM), today);
          const month = weekDates(week, orgStandards).some((day) => day.startsWith(chosen))
            ? chosen
            : week.slice(0, 7);
          patch[MONTH_PARAM] = month === today.slice(0, 7) ? null : month;
        } else {
          const month = parseMonthParam(current.get(MONTH_PARAM), today);
          const kept = current.get(WEEK_PARAM);
          const keptWeek = kept ? parseWeekParam(kept, today, orgStandards) : undefined;
          if (month === today.slice(0, 7)) patch[WEEK_PARAM] = keptWeek && keptWeek.slice(0, 7) === month ? keptWeek : null;
          else patch[WEEK_PARAM] = keptWeek && keptWeek.slice(0, 7) === month ? keptWeek : weekDates(`${month}-01`, orgStandards)[0]!;
        }
        return patchParams(current, patch);
      },
      { replace: true },
    );
  };
  // A monthly "open this week" request is consumed once by the weekly view when it mounts.
  const [navigation, setNavigation] = useState<WeeklyNavigation>();
  const consumeNavigation = useCallback(() => setNavigation(undefined), []);
  const openWeek = (request: WeeklyNavigation) => {
    setNavigation(request);
    // One params update: both the view and the week must change together.
    setParams(
      (current) =>
        patchParams(current, {
          [VIEW_PARAM]: "weekly",
          [WEEK_PARAM]: request.week,
          employee_id: request.employee ? String(request.employee) : null,
          weekStatus: null,
        }),
      { replace: true },
    );
  };
  const viewSwitch = (
    <TabsList label="Timesheet view">
      <TabsTrigger value="weekly">Week</TabsTrigger>
      <TabsTrigger value="monthly">Month</TabsTrigger>
    </TabsList>
  );
  // Only the active view is mounted, so there is one h1 and no hidden duplicate page.
  return (
    <Tabs value={view} onValueChange={(next) => switchView(next as View)}>
      {view === "monthly" ? (
        <MonthlyTimesheets viewSwitch={viewSwitch} onEditWeek={openWeek} />
      ) : (
        <Timesheets
          viewSwitch={viewSwitch}
          navigation={navigation}
          onNavigationConsumed={consumeNavigation}
        />
      )}
    </Tabs>
  );
}

function Timesheets({
  viewSwitch,
  navigation,
  onNavigationConsumed,
}: {
  viewSwitch: ReactNode;
  navigation?: WeeklyNavigation;
  onNavigationConsumed: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const report = params.get("section") === "report";
  const initialId = (key: string) => {
    const id = Number(params.get(key));
    return Number.isSafeInteger(id) && id > 0 ? String(id) : "";
  };
  const { context, modules, role, organization } = useWorkspace();
  const orgStandards = standards(organization.meta_json);
  const weekDayNames = dayNamesFor(orgStandards);
  const [deleteReceipts, setDeleteReceipts] = useState<WeekReceipt[]>([]);
  const today = localCalendarDate(new Date());
  const week = parseWeekParam(params.get(WEEK_PARAM), today, orgStandards);
  const currentWeek = weekDates(today, orgStandards)[0]!;
  const setWeek = (next: string) =>
    setParams(
      (current) =>
        patchParams(current, {
          [WEEK_PARAM]:
            weekDates(next, orgStandards)[0] === currentWeek
              ? null
              : weekDates(next, orgStandards)[0]!,
        }),
      { replace: true },
    );
  const employee = initialId("employee_id");
  const project = initialId("project_id");
  const status = TIMESHEET_STATUSES.find((value) => value === params.get("weekStatus")) ?? "";
  const setWeekFilter = (key: string, value: string) =>
    setParams((current) => patchParams(current, { [VIEW_PARAM]: "weekly", [key]: value || null, "table.page": null }), { replace: true });
  const [notice, setNotice] = useState(""),
    [layout, setLayout] = useState<"worker" | "day">("worker"),
    [importOpen, setImportOpen] = useState(false),
    [leaveEditor, setLeaveEditor] = useState<{ employee?: number }>(),
    [dayIndex, setDayIndex] = useState<number>(),
    [editor, setEditor] = useState<{ employee?: number; project?: number } | undefined>(
      navigation
        ? { employee: navigation.employee, project: navigation.project }
        : undefined,
    ),
    [selected, setSelected] = useState<{
      entries: Timesheet[];
      kind:
        | "delete"
        | "SUBMITTED"
        | "APPROVED"
        | "REJECTED"
        | "LOCKED"
        | "CLIENT_SIGNED"
        | "WAIVE_SIGNATURE";
    }>();

  useEffect(() => {
    if (navigation) onNavigationConsumed();
  }, [navigation, onNavigationConsumed]);

  const filter = {
    start_date: week,
    end_date: weekDates(week, orgStandards)[6],
    employee_id: employee ? Number(employee) : undefined,
    project_id: project ? Number(project) : undefined,
  };

  const query = useTimesheets({ ...filter, status: status || undefined }),
    summary = useTimesheetSummary(filter, report),
    employees = useEmployees(modules.includes("employees")),
    projects = useProjectSearch(modules.includes("projects"), Number(project) || undefined),
    leaves = useLeaves(
      { start_date: week, end_date: weekDates(week, orgStandards)[6]! },
      modules.includes("employees"),
    );
  const weekLeaves = leaves.data ?? [];

  const deleted = new Set(deleteReceipts.filter((r) => r.ok).map((r) => r.id));
  const entries = (query.data ?? []).filter((r) => !deleted.has(r.id)),
    groups = new Map<string, WeeklyRow>();

  for (const e of entries) {
    const key = String(e.employee_id);
    const row = groups.get(key) ?? {
      key,
      employee_id: e.employee_id,
      employee_name:
        e.employee_name ||
        employees.data?.find((r) => r.id === e.employee_id)?.name ||
        `Worker #${e.employee_id}`,
      project_names: [],
      entries: [],
    };
    row.entries.push(e);
    const projectName =
      e.project_name ||
      (e.project_id ? `Project #${e.project_id}` : "General / Overhead");
    if (!row.project_names.includes(projectName))
      row.project_names.push(projectName);
    groups.set(key, row);
  }

  // Active workers with no hours at all still get a row, so the whole roster is on one screen.
  const wholeWeek = !employee && !project && !status;
  const loggedWorkers = new Set(entries.map((e) => e.employee_id));
  const missingWorkers = wholeWeek
    ? (employees.data ?? []).filter(
        (w) =>
          w.status === "Active" &&
          !loggedWorkers.has(w.id) &&
          // A worker on leave for every workday so far has nothing missing.
          weekDates(week, orgStandards).some(
            (date, i) =>
              !isRestDay(i, orgStandards) &&
              date <= today &&
              !leaveOn(weekLeaves, w.id, date),
          ),
      )
    : [];
  for (const w of missingWorkers)
    groups.set(String(w.id), {
      key: String(w.id),
      employee_id: w.id,
      employee_name: w.name,
      project_names: [],
      entries: [],
    });

  const rows = [...groups.values()].sort((a, b) =>
    a.employee_name.toLowerCase().localeCompare(b.employee_name.toLowerCase()),
  );
  const rowSubject = (row: WeeklyRow) => row.employee_name;
  /** A worker's week can be opened when anything in it is editable, or when there is nothing yet to protect. */
  const canEditWorker = (r: Pick<WeeklyRow, "entries">) =>
    role !== "viewer" &&
    (r.entries.length === 0 ||
      r.entries.some(
        (e) =>
          e.status !== "LOCKED" &&
          (canManage(role) || ["DRAFT", "REJECTED"].includes(e.status)),
      ));

  const workerOptions = new Map<
    number,
    Pick<Employee, "id" | "name" | "active_compensation">
  >((employees.data ?? []).map((e) => [e.id, e]));

  for (const e of entries)
    if (!workerOptions.has(e.employee_id))
      workerOptions.set(e.employee_id, {
        id: e.employee_id,
        name: e.employee_name || `Worker #${e.employee_id}`,
        active_compensation: null,
      });

  const projectOptions = new Map<number, Pick<Project, "id" | "name">>(
    (projects.data ?? []).map((p) => [p.id, p]),
  );

  for (const e of entries)
    if (e.project_id && !projectOptions.has(e.project_id))
      projectOptions.set(e.project_id, {
        id: e.project_id,
        name: e.project_name || `Project #${e.project_id}`,
      });

  const currency = normalizeCurrency(organization.currency),
    metrics = summary.data;
  const dates = weekDates(week, orgStandards);
  const weekEnd = dates[6]!;
  // The day view opens on today when it falls in this week, otherwise on the first day.
  const activeDay = dayIndex ?? Math.max(0, dates.indexOf(today));

  const openStatus = (
    kind:
      | "SUBMITTED"
      | "APPROVED"
      | "REJECTED"
      | "LOCKED"
      | "CLIENT_SIGNED"
      | "WAIVE_SIGNATURE",
    items = entries,
  ) => setSelected({ kind, entries: items });

  const draftEntries = entries.filter((e) =>
    ["DRAFT", "REJECTED"].includes(e.status),
  );
  const submittedEntries = entries.filter((e) => e.status === "SUBMITTED");
  const approvedEntries = entries.filter((e) => e.status === "APPROVED");
  const overtimeByWorker = new Map<number, number>();
  for (const e of entries)
    if (e.overtime_hours > 0)
      overtimeByWorker.set(
        e.employee_id,
        sumHours([overtimeByWorker.get(e.employee_id) ?? 0, e.overtime_hours]),
      );
  const overtimeTotal = sumHours([...overtimeByWorker.values()]);
  const showAttention =
    role !== "viewer" &&
    (draftEntries.length > 0 ||
      (canManage(role) &&
        (submittedEntries.length > 0 ||
          approvedEntries.length > 0 ||
          missingWorkers.length > 0 ||
          overtimeByWorker.size > 0)));

  const header = (
    <>
      <ListHeader
        icon={<Clock />}
        objectLabel="Timesheets"
        title="Weekly timesheets"
        primaryAction={
          role !== "viewer" ? (
            <Button
              onClick={() =>
                setEditor({
                  employee: employee ? Number(employee) : undefined,
                  project: project ? Number(project) : undefined,
                })
              }
            >
              <Plus aria-hidden="true" />
              Log Week Timesheet
            </Button>
          ) : undefined
        }
        actions={
          <>
            <ModuleReportLink />
            {role !== "viewer" && (
              <Button variant="secondary" onClick={() => setImportOpen(true)}>
                <Upload aria-hidden="true" />
                Import
              </Button>
            )}
            <ExportButton
              spec={{
                route: "timesheets/export",
                query: {
                  employee_id: employee ? Number(employee) : undefined,
                  project_id: project ? Number(project) : undefined,
                  start_date: week,
                  end_date: weekDates(week, orgStandards)[6],
                  status: status || undefined,
                },
                name: `timesheets-${week}`,
              }}
            />
            {canManage(role) && modules.includes("employees") && (
              <Button variant="secondary" onClick={() => setLeaveEditor({})}>
                <CalendarDays aria-hidden="true" />
                Mark leave
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
                void leaves.refetch();
              }}
            >
              <RotateCcw aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />
      {viewSwitch}
    </>
  );
  const weeklySummary = report && metrics && (
    <SummaryStrip>
      <SummaryTile
        label="Total Logged Hours"
        icon={Clock}
        tone="info"
        value={formatHours(metrics.total_hours)}
        scope={`${metrics.entries_count} recorded shifts`}
      />
      <SummaryTile
        label="Regular / Overtime"
        icon={Timer}
        tone={metrics.overtime_hours > 0 ? "warning" : "success"}
        value={`${formatHours(metrics.regular_hours)} / ${formatHours(metrics.overtime_hours)}`}
        scope={`${metrics.overtime_hours > 0 ? "Overtime logged" : "No overtime"}`}
      />
      <SummaryTile
        label="Billable Value"
        icon={Banknote}
        tone="success"
        value={<TimesheetMoney minor={metrics.billable_amount_minor} currency={currency} />}
        scope={`${formatHours(metrics.billable_hours)} billable time`}
      />
      {canManage(role) && metrics.cost_amount_minor != null ? (
        <SummaryTile
          label="Direct Labor Cost"
          icon={Banknote}
          tone="neutral"
          value={<TimesheetMoney minor={metrics.cost_amount_minor} currency={currency} />}
          scope="Compensation base cost"
        />
      ) : (
        <SummaryTile
          label="Active Workers"
          icon={Users}
          tone="neutral"
          value={new Set(entries.map((entry) => entry.employee_id)).size}
          scope="Workers with hours this week"
        />
      )}
    </SummaryStrip>
  );
  const periodFilters = (
    <div className="timesheets-toolbar">
      <PeriodNav
        unit="week"
        period={
          <>
            <DateText value={week} /> – <DateText value={weekEnd} />
          </>
        }
        onPrevious={() => setWeek(shiftDate(week, -7))}
        onNext={() => setWeek(shiftDate(week, 7))}
        onCurrent={() => setWeek(today)}
        picker={
          <FilterField label="Jump to date">
            <Input
              type="date"
              value={week}
              onChange={(e) => {
                if (e.target.value.length === 10) setWeek(e.target.value);
              }}
            />
          </FilterField>
        }
      />
      <FilterBar>
        <FilterField label="Worker">
          <Select value={employee} onChange={(e) => setWeekFilter("employee_id", e.target.value)}>
            <option value="">All workers ({workerOptions.size})</option>
            {[...workerOptions.values()].map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </Select>
        </FilterField>
        <FilterField label="Project">
          <Combobox
            aria-label="Project"
            value={project || null}
            onValueChange={(value) => setWeekFilter("project_id", value ?? "")}
            options={[...projectOptions.values()].map((p) => ({ value: String(p.id), label: p.name }))}
            placeholder="All projects"
            onQueryChange={projects.setQuery}
            filterOptions={false}
            loading={projects.isFetching}
            emptyText={projects.isError ? "Projects could not be loaded." : "No matching projects."}
            clearable
          />
        </FilterField>
        <FilterField label="Status">
          <Select value={status} onChange={(e) => setWeekFilter("weekStatus", e.target.value)}>
            <option value="">All statuses</option>
            {TIMESHEET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel("timesheet", s)}
              </option>
            ))}
          </Select>
        </FilterField>
      </FilterBar>
    </div>
  );
  const dayView = (
    <DayView
      summaryOnly={report}
      dates={dates}
      dayIndex={activeDay}
      onDayIndex={setDayIndex}
      today={today}
      workers={rows}
      leaves={weekLeaves}
      standards={orgStandards}
      canEditWorker={canEditWorker}
      onEdit={(id) => setEditor({ employee: id })}
      loading={query.isPending}
      error={query.isError ? safeMessage(query.error) : undefined}
      onRetry={() => void query.refetch()}
    />
  );
  if (report)
    return (
      <ModuleReportPage title="Weekly timesheet report">
        {viewSwitch}
        <TabsContent value="weekly" className="timesheets-view">
          {periodFilters}
          <p className="text-secondary">
            Weekly summary covers the selected worker and project across all statuses. Active workers and week
            totals reflect the status filter.
          </p>
          {query.isError || summary.isError ? (
            <ErrorState
              description={safeMessage(query.error ?? summary.error)}
              onRetry={() => {
                void query.refetch();
                void summary.refetch();
              }}
            />
          ) : query.isPending || summary.isPending ? (
            <LoadingState label="Loading weekly timesheet report" />
          ) : (
            <>
              {weeklySummary}
              {rows.length > 0 && weekTotals()}
              {modules.includes("employees") && (employees.isPending || leaves.isPending) ? (
                <LoadingState label="Loading daily roster" />
              ) : modules.includes("employees") && (employees.isError || leaves.isError) ? (
                <ErrorState
                  description={safeMessage(employees.error ?? leaves.error)}
                  onRetry={() => {
                    void employees.refetch();
                    void leaves.refetch();
                  }}
                />
              ) : (
                dayView
              )}
            </>
          )}
        </TabsContent>
      </ModuleReportPage>
    );
  return (
    <ListPage
      operational
      title="Workforce timesheets"
      description="Weekly work hours, overtime and server-calculated billable values."
      filters={header}
    >
      <TabsContent value="weekly" className="timesheets-view">
        {periodFilters}
        {showAttention && (
            <div
              className="timesheets-attention"
              role="region"
              aria-label="Needs your attention"
            >
              <span className="timesheets-attention-text">
                <strong>Needs your attention</strong>
                <span>
                  {canManage(role) && submittedEntries.length > 0 && (
                    <>
                      {submittedEntries.length} submitted{" "}
                      {submittedEntries.length === 1 ? "entry" : "entries"} (
                      {formatHours(
                        sumHours(submittedEntries.map((e) => e.total_hours)),
                      )}
                      ) waiting for approval.{" "}
                    </>
                  )}
                  {draftEntries.length > 0 && (
                    <>
                      {draftEntries.length} draft{" "}
                      {draftEntries.length === 1 ? "entry is" : "entries are"}{" "}
                      not submitted yet.
                    </>
                  )}
                  {canManage(role) && missingWorkers.length > 0 && (
                    <>
                      {" "}
                      No hours yet from{" "}
                      {missingWorkers
                        .slice(0, 3)
                        .map((w) => w.name)
                        .join(", ")}
                      {missingWorkers.length > 3 &&
                        ` and ${missingWorkers.length - 3} more`}
                      .
                    </>
                  )}
                  {canManage(role) && overtimeByWorker.size > 0 && (
                    <>
                      {" "}
                      {overtimeByWorker.size}{" "}
                      {overtimeByWorker.size === 1 ? "worker has" : "workers have"}{" "}
                      {formatHours(overtimeTotal)} of overtime.
                    </>
                  )}
                </span>
              </span>
              <div className="timesheets-actions">
                {draftEntries.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openStatus("SUBMITTED", draftEntries)}
                  >
                    <Send aria-hidden="true" />
                    Submit Drafts ({draftEntries.length})
                  </Button>
                )}
                {canManage(role) && submittedEntries.length > 0 && (
                  <Button
                    size="sm"
                    onClick={() => openStatus("APPROVED", submittedEntries)}
                  >
                    <CheckCheck aria-hidden="true" />
                    Approve All ({submittedEntries.length})
                  </Button>
                )}
                {canManage(role) && missingWorkers.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setEditor({ employee: missingWorkers[0]!.id })}
                  >
                    <Plus aria-hidden="true" />
                    Log week for {missingWorkers[0]!.name}
                  </Button>
                )}
                {approvedEntries.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openStatus("CLIENT_SIGNED", approvedEntries)}
                  >
                    <FileSignature aria-hidden="true" />
                    Client Sign ({approvedEntries.length})
                  </Button>
                )}
                {canManage(role) && approvedEntries.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openStatus("LOCKED", approvedEntries)}
                  >
                    <Lock aria-hidden="true" />
                    Lock Approved ({approvedEntries.length})
                  </Button>
                )}
              </div>
            </div>
          )}

        {!currency && (
          <InlineAlert tone="error">
            Timesheet currency is unavailable. Set a valid organization
            currency to display monetary values.
          </InlineAlert>
        )}
        {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
        {employees.isError && (
          <InlineAlert tone="error">
            Worker roster: {safeMessage(employees.error)}
          </InlineAlert>
        )}
        {projects.isError && (
          <InlineAlert tone="error">
            Projects: {safeMessage(projects.error)}
          </InlineAlert>
        )}
        {!modules.includes("employees") && (
          <InlineAlert>
            The employee roster and compensation details require Employees.
            Existing timesheet workers remain available; server workweek and
            permission checks still apply.
          </InlineAlert>
        )}

        <div className="timesheets-layout-bar">
          <div className="timesheets-policy-bar">
            <Badge tone="neutral">{scheduleSummaryLabel(orgStandards)}</Badge>
            {canManage(role) && (
              <Link
                to={`/org/${context.orgId}/settings/workforce`}
                className="text-xs font-medium text-primary hover:underline"
              >
                Workweek &amp; caps
              </Link>
            )}
          </div>
          <ButtonGroup label="Week layout">
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={layout === "worker"}
              onClick={() => setLayout("worker")}
            >
              <Users aria-hidden="true" />
              By worker
            </Button>
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={layout === "day"}
              onClick={() => setLayout("day")}
            >
              <CalendarDays aria-hidden="true" />
              By day
            </Button>
          </ButtonGroup>
        </div>

        {layout === "day" ? dayView : (
        <DataTable<WeeklyRow>
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "timesheets.weekly" }}
          state={readTableState(params)}
          onStateChange={(next) => setParams((current) => writeTableState(current, next), { replace: true })}
          mode="client"
          label="Weekly timesheets"
          data={rows}
          getRowId={(r) => r.key}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          isFiltered={!!(employee || project || status)}
          onClearAllFilters={(next) => setParams(patchParams(writeTableState(params, next), {
            [VIEW_PARAM]: "weekly", employee_id: null, project_id: null, weekStatus: null,
          }), { replace: true })}
          emptyTitle="No timesheets this week"
          emptyDescription="Log hours for a worker to see them here."
          columns={[
            tableTextColumn({
              accessorKey: "employee_name",
              enableHiding: false,
              header: "Worker",
              cell: ({ row }) => <WorkerName name={row.original.employee_name} />,
            }),
            tableTextColumn({
              id: "project_names",
              accessorFn: (r: WeeklyRow) => r.project_names.join(", "),
              header: "Projects",
              cell: ({ row }) => {
                const names = row.original.project_names;
                if (!names.length)
                  return <span className="timesheets-rest-empty">—</span>;
                return (
                  <span className="timesheets-project" title={names.join(", ")}>
                    <Briefcase aria-hidden="true" />
                    <span>
                      {names.length === 1 ? names[0] : `${names.length} projects`}
                    </span>
                  </span>
                );
              },
            }),
            ...dates.map((date, i) => {
              const rest = isRestDay(i, orgStandards);
              return tableAmountColumn<WeeklyRow>({
                id: `week-day-${i}`,
                header: formatDayHeading(date, i, orgStandards),
                accessorFn: (r) =>
                  sumHours(
                    r.entries
                      .filter((e) => e.work_date === date)
                      .map((e) => e.total_hours),
                  ),
                cell: ({ row }) => {
                  const day = row.original.entries.filter(
                    (e) => e.work_date === date,
                  );
                  const total = sumHours(day.map((e) => e.total_hours));
                  const overtime = sumHours(day.map((e) => e.overtime_hours));
                  const rejection = day.find(
                    (e) => e.status === "REJECTED" && e.rejection_reason,
                  )?.rejection_reason;
                  const leave = leaveOn(weekLeaves, row.original.employee_id, date);
                  const missing = !rest && total === 0 && date <= today && !leave;
                  const open = canEditWorker(row.original)
                    ? () => setEditor({ employee: row.original.employee_id })
                    : undefined;
                  let content: ReactNode;
                  if (total === 0 && leave) {
                    content = (
                      <span className="timesheets-chip is-leave">
                        <span aria-hidden="true">Leave</span>
                        <span className="sr-only">{leaveLabel(leave)}</span>
                      </span>
                    );
                  } else if (total === 0) {
                    content = (
                      <span
                        className={
                          missing
                            ? "timesheets-chip is-missing"
                            : rest
                              ? "timesheets-rest-empty"
                              : undefined
                        }
                      >
                        <span aria-hidden="true">{missing ? "?" : "—"}</span>
                        <span className="sr-only">
                          {missing
                            ? "No hours logged"
                            : rest
                              ? "No hours, rest day"
                              : "No hours"}
                        </span>
                      </span>
                    );
                  } else {
                    const pendingDot = day.some((e) => e.status === "REJECTED")
                      ? "dot-REJECTED"
                      : day.some((e) => e.status === "SUBMITTED")
                        ? "dot-SUBMITTED"
                        : null;
                    content = (
                      <span
                        className={
                          overtime > 0
                            ? "timesheets-num timesheets-chip is-overtime"
                            : "timesheets-num timesheets-chip"
                        }
                        title={[
                          ...day.map(
                            (e) =>
                              `${e.project_name || "General / Overhead"}: ${formatHours(e.total_hours)}`,
                          ),
                          rejection ? `Rejected: ${rejection}` : null,
                        ]
                          .filter(Boolean)
                          .join("\n")}
                      >
                        {formatHours(total)}
                        {pendingDot && (
                          <span
                            className={`timesheets-cell-dot ${pendingDot}`}
                            aria-hidden="true"
                          />
                        )}
                        {overtime > 0 && (
                          <span className="sr-only"> (includes overtime)</span>
                        )}
                      </span>
                    );
                  }
                  return open ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="timesheets-cell"
                      aria-label={`Edit ${row.original.employee_name} ${weekDayNames[i]}`}
                      onClick={open}
                    >
                      {content}
                    </Button>
                  ) : (
                    content
                  );
                },
              });
            }),
            tableAmountColumn({
              id: "total",
              header: "Total",
              accessorFn: (r) =>
                sumHours(r.entries.map((e) => e.total_hours)),
              cell: ({ row }) => {
                const tot = sumHours(row.original.entries.map((e) => e.total_hours));
                const ot = sumHours(row.original.entries.map((e) => e.overtime_hours));
                return (
                  <div className="timesheets-num text-right">
                    <strong>{formatHours(tot)}</strong>
                    {ot > 0 && (
                      <span className="field-hint"> ({formatHours(ot)} OT)</span>
                    )}
                  </div>
                );
              },
            }),
            tableAmountColumn({
              id: "billable",
              header: "Billable Value",
              cell: ({ row }) => {
                const minor = sumMinor(
                  row.original.entries.map((e) => e.billable_amount_minor),
                );
                const billableHours = sumHours(
                  row.original.entries
                    .filter((e) => e.is_billable)
                    .map((e) => e.total_hours),
                );
                return (
                  <div className="timesheets-num text-right">
                    {currency ? (
                      <CurrencyAmount minor={minor} currency={currency} />
                    ) : (
                      <span>Currency unavailable</span>
                    )}
                    <span className="field-hint">
                      ({formatHours(billableHours)})
                    </span>
                  </div>
                );
              },
            }),
            tableTokenColumn({
              id: "status",
              header: "Status",
              cell: ({ row }) => {
                const override = row.original.entries
                  .map((e) => hasCapOverride(e))
                  .find(Boolean);
                const waived = row.original.entries
                  .map((e) => hasSignatureWaived(e))
                  .find(Boolean);
                return row.original.entries.length === 0 ? (
                  <span className="field-hint">No hours</span>
                ) : (
                  <span className="timesheets-state">
                    <StatusBadge
                      domain="timesheet"
                      value={weeklyStatus(row.original.entries)}
                    />
                    {waived && (
                      <Badge tone="info" title={waived.reason}>
                        Signature waived
                      </Badge>
                    )}
                    {override && (
                      <Badge tone="warning" title={override.reason}>
                        Cap Override
                      </Badge>
                    )}
                  </span>
                );
              },
            }),
            tableTokenColumn(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => {
                const r = row.original,
                  st = weeklyStatus(r.entries),
                  locked = r.entries.some((e) => e.status === "LOCKED");
                const canEdit = canEditWorker(r);
                const items: RowActionItem[] = [];
                if (role !== "viewer" && ["DRAFT", "REJECTED"].includes(st))
                  items.push({
                    label: "Submit week",
                    onSelect: () => openStatus("SUBMITTED", r.entries),
                  });
                if (canManage(role) && st === "SUBMITTED")
                  items.push(
                    {
                      label: "Approve week",
                      onSelect: () => openStatus("APPROVED", r.entries),
                    },
                    {
                      label: "Reject week",
                      destructive: true,
                      onSelect: () => openStatus("REJECTED", r.entries),
                    },
                  );
                const rowApproved = r.entries.filter((e) => e.status === "APPROVED");
                const rowUnwaivedApproved = rowApproved.filter(
                  (e) => !e.signature_waived_at,
                );
                if (role !== "viewer" && rowApproved.length > 0)
                  items.push({
                    label: "Client sign-off",
                    icon: <FileSignature />,
                    onSelect: () => openStatus("CLIENT_SIGNED", rowApproved),
                  });
                if (canManage(role) && rowUnwaivedApproved.length > 0)
                  items.push({
                    label: "Waive client signature",
                    icon: <ShieldCheck />,
                    onSelect: () =>
                      openStatus("WAIVE_SIGNATURE", rowUnwaivedApproved),
                  });
                if (
                  canManage(role) &&
                  (st === "APPROVED" || st === "CLIENT_SIGNED")
                )
                  items.push({
                    label: "Lock week",
                    onSelect: () => openStatus("LOCKED", r.entries),
                  });
                if (canManage(role) && modules.includes("employees"))
                  items.push({
                    label: "Mark leave",
                    icon: <CalendarDays />,
                    onSelect: () => setLeaveEditor({ employee: r.employee_id }),
                  });
                if (
                  role !== "viewer" &&
                  (canManage(role) || (!locked && !r.entries.some((e) => e.status === "APPROVED" || !!e.invoice_id)))
                )
                  items.push({
                    label: "Archive week",
                    destructive: true,
                    icon: <Trash2 />,
                    onSelect: () =>
                      setSelected({ kind: "delete", entries: r.entries }),
                  });
                const quick:
                  | { label: string; kind: "SUBMITTED" | "APPROVED" }
                  | undefined =
                  canManage(role) && st === "SUBMITTED"
                    ? { label: "Approve", kind: "APPROVED" }
                    : role !== "viewer" && ["DRAFT", "REJECTED"].includes(st)
                      ? { label: "Submit", kind: "SUBMITTED" }
                      : undefined;
                return (
                  <div className="timesheets-row-actions">
                    {quick && (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`${quick.label} ${rowSubject(r)}`}
                        onClick={() => openStatus(quick.kind, r.entries)}
                      >
                        {quick.kind === "APPROVED" ? (
                          <CheckCheck aria-hidden="true" />
                        ) : (
                          <Send aria-hidden="true" />
                        )}
                        {quick.label}
                      </Button>
                    )}
                  <RowActions
                    subject={rowSubject(r)}
                    primary={
                      canEdit
                        ? {
                            label: r.entries.length ? "Edit" : "Log week",
                            icon: <Pencil />,
                            onSelect: () =>
                              setEditor({ employee: r.employee_id }),
                          }
                        : undefined
                    }
                    items={items}
                  />
                  </div>
                );
              },
            },
            "actions",
            ),
          ]}
        />
        )}

        {editor && (
          <WeekDialog
            key={`${context.orgId}:${week}`}
            week={week}
            employees={[...workerOptions.values()]}
            projects={[...projectOptions.values()]}
            initialEmployeeId={editor.employee}
            initialProjectId={editor.project}
            close={() => setEditor(undefined)}
          />
        )}

        {leaveEditor && (
          <LeaveDialog
            workers={[...workerOptions.values()]}
            initialEmployeeId={leaveEditor.employee}
            initialDate={today >= week && today <= weekEnd ? today : week}
            close={() => setLeaveEditor(undefined)}
          />
        )}

        <SpreadsheetImportDialog
          config={TIMESHEETS_IMPORT_CONFIG}
          open={importOpen}
          onOpenChange={setImportOpen}
        />

        {deleteReceipts.length > 0 && (
          <section aria-label="Weekly archive receipts" className="timesheets-receipts">
            <Receipts receipts={deleteReceipts} />
            <p className="field-hint">
              Confirmed archives remain visible while this page is open. Reload
              persisted rows before reviewing unfinished entries.
            </p>
          </section>
        )}

        {selected && (
          <WeekAction
            key={`${week}:${selected.kind}:${selected.entries.map((e) => e.id).join(",")}`}
            selected={selected}
            onReceipts={(results) =>
              setDeleteReceipts((old) => {
                const latest = new Map(
                  old.map((receipt) => [receipt.operation.id, receipt]),
                );
                for (const receipt of results)
                  latest.set(receipt.operation.id, receipt);
                return [...latest.values()];
              })
            }
            reload={async () => {
              await query.refetch({ throwOnError: true });
            }}
            onUpdated={(count, nextStatus, noticeOverride) =>
              setNotice(noticeOverride ?? updatedNotice(count, nextStatus))
            }
            close={() => setSelected(undefined)}
          />
        )}
      </TabsContent>
    </ListPage>
  );

  function weekTotals() {
    const totals = [{
      key: "grand-total",
      days: dates.map((date) => sumHours(rows.flatMap((r) =>
        r.entries.filter((e) => e.work_date === date).map((e) => e.total_hours),
      ))),
      total: sumHours(rows.flatMap((r) => r.entries.map((e) => e.total_hours))),
      billableMinor: sumMinor(rows.flatMap((r) => r.entries.map((e) => e.billable_amount_minor))),
      billableHours: sumHours(rows.flatMap((r) =>
        r.entries.filter((e) => e.is_billable).map((e) => e.total_hours),
      )),
    }];
    return (
      <DataTable<(typeof totals)[number]>
        mode="client"
        variant="embedded"
        label="Week totals"
        data={totals}
        getRowId={(r) => r.key}
        columns={[
          tableTextColumn({
            id: "label",
            header: "Week totals",
            cell: () => <strong>All workers</strong>,
          }),
          ...dates.map((date, i) =>
            tableAmountColumn<(typeof totals)[number]>({
              id: date,
              header: formatDayHeading(date, i, orgStandards),
              cell: ({ row }) => (
                <span className="timesheets-num">
                  {row.original.days[i]! > 0 ? formatHours(row.original.days[i]!) : "—"}
                </span>
              ),
            }),
          ),
          tableAmountColumn({
            id: "total",
            header: "Total",
            cell: ({ row }) => <strong className="timesheets-num">{formatHours(row.original.total)}</strong>,
          }),
          tableAmountColumn({
            id: "billable",
            header: "Billable Value",
            cell: ({ row }) => (
              <div className="timesheets-num text-right">
                {currency ? <CurrencyAmount minor={row.original.billableMinor} currency={currency} /> : <span>Currency unavailable</span>}
                <span className="field-hint">({formatHours(row.original.billableHours)})</span>
              </div>
            ),
          }),
        ]}
      />
    );
  }
}

const reasonSchema = z.object({ reason: z.string() });

type SelectedWeek = {
  entries: Timesheet[];
  kind:
    | "delete"
    | "SUBMITTED"
    | "APPROVED"
    | "REJECTED"
    | "LOCKED"
    | "CLIENT_SIGNED"
    | "WAIVE_SIGNATURE";
};

const verbOf = (kind: SelectedWeek["kind"]) =>
  kind === "delete"
    ? "archive"
    : kind === "REJECTED"
      ? "reject"
      : kind === "LOCKED"
        ? "lock"
        : kind === "APPROVED"
          ? "approve"
          : kind === "CLIENT_SIGNED"
            ? "record client sign-off for"
            : kind === "WAIVE_SIGNATURE"
              ? "waive signature for"
              : "submit";
const capitalize = (text: string) => text[0]!.toUpperCase() + text.slice(1);

function WeekAction(props: {
  selected: SelectedWeek;
  close: () => void;
  reload: () => Promise<void>;
  onUpdated: (count: number, status: string, noticeOverride?: string) => void;
  onReceipts: (receipts: WeekReceipt[]) => void;
}) {
  if (props.selected.kind === "CLIENT_SIGNED") {
    return <ClientSignDialog {...props} />;
  }
  if (props.selected.kind === "WAIVE_SIGNATURE") {
    return <WaiveSignatureDialog {...props} />;
  }
  // Submit, approve and lock need no input: a plain confirmation that states the scope.
  return props.selected.kind === "delete" ||
    props.selected.kind === "REJECTED" ? (
    <WeekFormAction {...props} />
  ) : (
    <WeekConfirm {...props} />
  );
}

const clientSignSchema = z.object({
  client_signed_by: z.string().trim().min(1, "Client representative name is required."),
  notes: z.string().optional(),
});

function ClientSignDialog({
  selected,
  close,
  onUpdated,
}: {
  selected: SelectedWeek;
  close: () => void;
  onUpdated: (count: number, status: string) => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useOwnedAction(
    `CLIENT_SIGNED:${selected.entries.map((e) => e.id)}`,
    timesheetResources,
  );
  const [sheetFile, setSheetFile] = useState<File | null>(null);
  const form = useForm<z.infer<typeof clientSignSchema>>({
    resolver: zodResolver(clientSignSchema),
    defaultValues: { client_signed_by: "", notes: "" },
  });
  const hours = sumHours(selected.entries.map((e) => e.total_hours));
  const projectId = selected.entries.find((e) => e.project_id)?.project_id ?? null;

  return (
    <FormDialog
      open
      title="Record client sign-off"
      description={`Mark ${entriesText(selected.entries.length, hours)} as client signed so they can be invoiced.`}
      submitLabel="Confirm client sign-off"
      cancelLabel="Cancel"
      pending={action.pending}
      error={action.error}
      dirty={form.formState.isDirty || Boolean(sheetFile)}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        await action.run(
          async () => {
            let attachmentId: number | null = null;
            if (sheetFile && projectId) {
              const uploaded = await projectsApi.uploadAttachment(
                store.api,
                context,
                projectId,
                sheetFile,
              );
              attachmentId = uploaded.id;
            }
            return timesheetsApi.clientSign(store.api, context, {
              timesheet_ids: selected.entries.map((e) => e.id),
              client_signed_by: v.client_signed_by.trim(),
              ...(attachmentId ? { attachment_id: attachmentId } : {}),
              ...(v.notes?.trim() ? { notes: v.notes.trim() } : {}),
            });
          },
          (result) => {
            onUpdated(result.updated, result.status);
            close();
          },
        );
      })}
    >
      <FormField label="Signed by (client representative)" required>
        <Input
          placeholder="e.g. Site Engineer Ahmed"
          {...form.register("client_signed_by")}
        />
      </FormField>
      {projectId ? (
        <FormField label="Signed timesheet sheet (optional, max 5 MB)">
          <Input
            type="file"
            disabled={action.pending}
            onChange={(e) => setSheetFile(e.target.files?.[0] ?? null)}
          />
        </FormField>
      ) : (
        <p className="field-hint">
          Entries without a project cannot attach a project document; add a project or attach on the project Documents tab.
        </p>
      )}
      <RHFTextarea
        control={form.control}
        name="notes"
        label="Notes (optional)"
      />
    </FormDialog>
  );
}

function WaiveSignatureDialog({
  selected,
  close,
  onUpdated,
}: {
  selected: SelectedWeek;
  close: () => void;
  onUpdated: (count: number, status: string, noticeOverride?: string) => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useOwnedAction(
    `WAIVE_SIGNATURE:${selected.entries.map((e) => e.id)}`,
    timesheetResources,
  );
  const form = useForm({
    resolver: zodResolver(reasonSchema),
    defaultValues: { reason: "" },
  });
  const hours = sumHours(selected.entries.map((e) => e.total_hours));

  return (
    <FormDialog
      open
      title="Waive client signature"
      description={`Allow ${entriesText(selected.entries.length, hours)} to be billed without a client signature? Waived entries keep Approved status (never marked Client Signed) and leave an audit trail.`}
      submitLabel="Waive signature"
      cancelLabel="Cancel"
      pending={action.pending}
      error={action.error}
      dirty={form.formState.isDirty}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        if (!v.reason.trim()) {
          form.setError("reason", { message: "Waiver reason is required." });
          return;
        }
        await action.run(
          () =>
            timesheetsApi.waiveSignature(store.api, context, {
              timesheet_ids: selected.entries.map((e) => e.id),
              reason: v.reason.trim(),
            }),
          (result) => {
            onUpdated(
              result.updated,
              "APPROVED",
              `Signature waived on ${result.updated} ${result.updated === 1 ? "entry" : "entries"} (remains Approved and is now billable).`,
            );
            close();
          },
        );
      })}
    >
      <RHFTextarea
        control={form.control}
        name="reason"
        label="Waiver reason (required)"
      />
    </FormDialog>
  );
}

function WeekConfirm({
  selected,
  close,
  onUpdated,
}: {
  selected: SelectedWeek;
  close: () => void;
  onUpdated: (count: number, status: string) => void;
}) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  const action = useOwnedAction(
    `${selected.kind}:${selected.entries.map((e) => e.id)}`,
    timesheetResources,
  );
  const verb = verbOf(selected.kind);
  const hours = sumHours(selected.entries.map((e) => e.total_hours));
  return (
    <ConfirmDialog
      open
      destructive={false}
      title={`${capitalize(verb)} weekly entries`}
      description={selected.kind === "delete" ? `Archive ${entriesText(selected.entries.length, hours)}? Approved and invoiced entries remain part of payroll and reporting.` : `${capitalize(verb)} ${entriesText(selected.entries.length, hours)}? Locked records and permissions are enforced by the server.`}
      confirmLabel={`Confirm ${verb}`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onConfirm={async () => {
        let failure: unknown;
        await action.run(
          async () => {
            try {
              return await timesheetsApi.status(store.api, context, {
                timesheet_ids: selected.entries.map((e) => e.id),
                status: selected.kind as "SUBMITTED" | "APPROVED" | "REJECTED" | "LOCKED",
                rejection_reason: "",
              });
            } catch (error) {
              failure = error;
              throw error;
            }
          },
          (result) => onUpdated(result.updated, result.status),
        );
        // The dialog shows a thrown message under the buttons and stays open.
        if (failure !== undefined) throw new Error(safeMessage(failure));
      }}
    />
  );
}

function WeekFormAction({
  selected,
  close,
  reload,
  onUpdated,
  onReceipts,
}: {
  selected: SelectedWeek;
  close: () => void;
  reload: () => Promise<void>;
  onUpdated: (count: number, status: string) => void;
  onReceipts: (receipts: WeekReceipt[]) => void;
}) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  const action = useOwnedAction(
      `${selected.kind}:${selected.entries.map((e) => e.id)}`,
      timesheetResources,
    ),
    [receipts, setReceipts] = useState<WeekReceipt[]>([]),
    [done, setDone] = useState(false),
    [refreshed, setRefreshed] = useState(false);

  const form = useForm({
    resolver: zodResolver(reasonSchema),
    defaultValues: { reason: "" },
  });

  const verb = verbOf(selected.kind);
  const hours = sumHours(selected.entries.map((e) => e.total_hours));

  return (
    <FormDialog
      open
      title={`${capitalize(verb)} weekly entries`}
      description={`${capitalize(verb)} ${entriesText(selected.entries.length, hours)}? Locked records and permissions are enforced by the server.`}
      submitLabel={`Confirm ${verb}`}
      cancelLabel="Close"
      destructive={selected.kind === "delete"}
      submitDisabled={done}
      pending={action.pending}
      error={action.error}
      dirty={form.formState.isDirty && !done}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        if (selected.kind === "REJECTED" && !v.reason.trim()) {
          form.setError("reason", {
            message: "Rejection reason is required.",
          });
          return;
        }
        await action.run(
          async () => {
            if (selected.kind === "delete") {
              const result = await executeWeek(
                selected.entries.map((e) => ({
                  kind: "delete",
                  id: e.id,
                  label: `${e.work_date} / #${e.id}`,
                })),
                (op) => timesheetsApi.archive(store.api, context, op.id!),
              );
              if (action.current()) {
                setReceipts(result);
                onReceipts(result);
                setDone(true);
                try {
                  await reload();
                  if (action.current()) setRefreshed(true);
                } catch (e) {
                  if (action.current())
                    action.setError(
                      `Archive receipts are retained. Persisted rows could not reload: ${safeMessage(e)}`,
                    );
                }
              }
            } else {
              const result = await timesheetsApi.status(store.api, context, {
                timesheet_ids: selected.entries.map((e) => e.id),
                status: selected.kind as "SUBMITTED" | "APPROVED" | "REJECTED" | "LOCKED",
                rejection_reason: v.reason.trim(),
              });
              if (action.current()) {
                action.setError("");
                setDone(true);
                return result;
              }
            }
          },
          (result) => {
            if (selected.kind !== "delete" && result) {
              onUpdated(result.updated, result.status);
              close();
            }
          },
        );
      })}
    >
      {selected.kind === "REJECTED" && (
        <RHFTextarea
          control={form.control}
          name="reason"
          label="Rejection reason"
        />
      )}
      <Receipts receipts={receipts} />
      {done && selected.kind === "delete" && (
        <p className="field-hint">
          {refreshed
            ? "Timesheets have been refreshed. Close and review remaining entries before another archive."
            : "Review the archive receipts and reload persisted rows before another archive."}
        </p>
      )}
    </FormDialog>
  );
}

function TimesheetMoney({
  minor,
  currency,
}: {
  minor: number;
  currency: string | null;
}) {
  return currency ? (
    <MoneyText minor={minor} currency={currency} />
  ) : (
    <span>Currency unavailable</span>
  );
}
