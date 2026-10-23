import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  MoneyText,
  StatusBadge,
  DataTable,
  FilterBar,
  FormField,
  Select,
  Input,
  InlineAlert,
  Dialog,
  RHFTextarea,
  StatCard,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../../design-system";
import {
  MoreVertical,
  Pencil,
  Plus,
  Trash2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Send,
  CheckCheck,
  RotateCcw,
  Briefcase,
} from "lucide-react";
import { ListPage, FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { normalizeCurrency, sumMinor } from "../../domain/money";
import { useEmployees } from "../employees/hooks";
import type { Employee } from "../employees/model";
import type { Project } from "../../api/resource-schemas";
import { useProjects } from "../../api/resource-hooks";
import { timesheetsApi } from "../../api/timesheets";
import { safeMessage } from "../../api/errors";
import { useOwnedAction } from "../employee-finance/hooks";
import {
  useTimesheets,
  useTimesheetSummary,
  timesheetResources,
} from "./hooks";
import {
  weekDates,
  shiftDate,
  weeklyStatus,
  dayNames,
  type Timesheet,
} from "./model";
import { WeekDialog, Receipts } from "./week-dialog";
import { executeWeek, type WeekReceipt } from "./workflow";
import { MonthlyTimesheets } from "./monthly-page";
import "../../design-system/timesheets.css";

type WeeklyRow = {
  key: string;
  employee_id: number;
  employee_name: string;
  project_id: number | null;
  project_name: string;
  entries: Timesheet[];
};

function formatWeekBanner(week: string) {
  const dates = weekDates(week);
  const start = new Date(`${dates[0]}T00:00:00Z`);
  const end = new Date(`${dates[6]}T00:00:00Z`);
  const sStr = start.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const eStr = end.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${sStr} – ${eStr}`;
}

function WorkerBadge({ name }: { name: string }) {
  const initials =
    name
      .split(/\s+/)
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "W";

  return (
    <div className="flex items-center gap-2.5">
      <div className="h-7 w-7 rounded-full bg-primary/10 text-primary font-semibold text-xs flex items-center justify-center shrink-0 border border-primary/20">
        {initials}
      </div>
      <span className="font-medium text-text-primary text-xs">{name}</span>
    </div>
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

export type WeeklyNavigation = { week: string; employee?: number; project?: number };
function TimesheetsWorkspace() {
  const { role, modules } = useWorkspace();
  const [search] = useSearchParams();
  const linkedEmployee = Number(search.get("employee_id"));
  const linkedProject = Number(search.get("project_id"));
  const hasWeeklyLink = [linkedEmployee, linkedProject].some((id) => Number.isSafeInteger(id) && id > 0);
  const [view, setView] = useState<"monthly" | "weekly">(canManage(role) && modules.includes("employees") && !hasWeeklyLink ? "monthly" : "weekly");
  const [navigation, setNavigation] = useState<WeeklyNavigation>();
  const switchView = (next: "monthly" | "weekly") => {
    setView(next);
  };
  const viewSwitch = (
      <div className="timesheets-view-switch" aria-label="Timesheet view">
        <Button variant={view === "monthly" ? "primary" : "secondary"} aria-pressed={view === "monthly"} onClick={() => switchView("monthly")}>Monthly review</Button>
        <Button variant={view === "weekly" ? "primary" : "secondary"} aria-pressed={view === "weekly"} onClick={() => switchView("weekly")}>Weekly entry</Button>
      </div>
  );
  return (
    <>
      {view === "monthly" && <MonthlyTimesheets viewSwitch={viewSwitch} onEditWeek={(request) => { setNavigation(request); setView("weekly"); }} />}
      <div hidden={view !== "weekly"}>
        <Timesheets viewSwitch={viewSwitch} active={view === "weekly"} navigation={navigation} onNavigationConsumed={() => setNavigation(undefined)} />
      </div>
    </>
  );
}

function Timesheets({ viewSwitch, active, navigation, onNavigationConsumed }: { viewSwitch: ReactNode; active: boolean; navigation?: WeeklyNavigation; onNavigationConsumed: () => void }) {
  const [search] = useSearchParams();
  const initialId = (key: string) => {
    const id = Number(search.get(key));
    return Number.isSafeInteger(id) && id > 0 ? String(id) : "";
  };
  const { context, modules, role, organization } = useWorkspace();
  const [deleteReceipts, setDeleteReceipts] = useState<WeekReceipt[]>([]);
  const [week, setWeek] = useState(
      weekDates(localCalendarDate(new Date()))[0]!,
    ),
    [employee, setEmployee] = useState(initialId("employee_id")),
    [project, setProject] = useState(initialId("project_id")),
    [status, setStatus] = useState(""),
    [notice, setNotice] = useState(""),
    [editor, setEditor] = useState<{ employee?: number; project?: number }>(),
    [selected, setSelected] = useState<{
      entries: Timesheet[];
      kind: "delete" | "SUBMITTED" | "APPROVED" | "REJECTED" | "LOCKED";
    }>();

  useEffect(() => {
    if (!navigation) return;
    setWeek(navigation.week);
    setEmployee(navigation.employee ? String(navigation.employee) : "");
    setEditor({ employee: navigation.employee, project: navigation.project });
    onNavigationConsumed();
  }, [navigation, onNavigationConsumed]);

  const filter = {
    start_date: week,
    end_date: weekDates(week)[6],
    employee_id: employee ? Number(employee) : undefined,
    project_id: project ? Number(project) : undefined,
  };

  const query = useTimesheets({ ...filter, status: status || undefined }, active),
    summary = useTimesheetSummary(filter, active),
    employees = useEmployees(modules.includes("employees")),
    projects = useProjects(modules.includes("projects"));

  const deleted = new Set(deleteReceipts.filter((r) => r.ok).map((r) => r.id));
  const entries = (query.data ?? []).filter((r) => !deleted.has(r.id)),
    groups = new Map<string, WeeklyRow>();

  for (const e of entries) {
    const key = `${e.employee_id}_${e.project_id ?? -1}`;
    const row = groups.get(key) ?? {
      key,
      employee_id: e.employee_id,
      employee_name:
        e.employee_name ||
        employees.data?.find((r) => r.id === e.employee_id)?.name ||
        `Worker #${e.employee_id}`,
      project_id: e.project_id ?? null,
      project_name:
        e.project_name ||
        (e.project_id ? `Project #${e.project_id}` : "General / Overhead"),
      entries: [],
    };
    row.entries.push(e);
    groups.set(key, row);
  }

  const rows = [...groups.values()].sort(
    (a, b) =>
      a.employee_name
        .toLowerCase()
        .localeCompare(b.employee_name.toLowerCase()) ||
      a.project_name.toLowerCase().localeCompare(b.project_name.toLowerCase()),
  );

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

  const openStatus = (
    kind: "SUBMITTED" | "APPROVED" | "REJECTED" | "LOCKED",
    items = entries,
  ) => setSelected({ kind, entries: items });

  const draftEntries = entries.filter((e) =>
    ["DRAFT", "REJECTED"].includes(e.status),
  );
  const submittedEntries = entries.filter((e) => e.status === "SUBMITTED");

  return (
    <ListPage
      title="Workforce timesheets"
      description="Weekly work hours, overtime and server-calculated billable values."
      actions={
        <div className="flex items-center gap-2">
          {role !== "viewer" && (
            <Button
              className="gap-1.5 shadow-xs"
              onClick={() =>
                setEditor({
                  employee: employee ? Number(employee) : undefined,
                  project: project ? Number(project) : undefined,
                })
              }
            >
              <Plus className="h-4 w-4" />
              Log Week Timesheet
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              void query.refetch();
              void summary.refetch();
            }}
            className="gap-1.5"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      }
    >
      {viewSwitch}
      {/* Executive Timesheet KPI Strip */}
      {metrics && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <StatCard
            label="Total Logged Hours"
            value={`${metrics.total_hours}h`}
            scope={`${metrics.entries_count} recorded shifts`}
          />
          <StatCard
            label="Regular / Overtime"
            value={`${metrics.regular_hours}h / ${metrics.overtime_hours}h`}
            scope={`${metrics.overtime_hours > 0 ? "Overtime logged" : "No overtime"}`}
          />
          <StatCard
            label="Billable Value"
            value={
              <TimesheetMoney
                minor={metrics.billable_amount_minor}
                currency={currency}
              />
            }
            scope={`${metrics.billable_hours}h billable time`}
          />
          {canManage(role) && metrics.cost_amount_minor != null ? (
            <StatCard
              label="Direct Labor Cost"
              value={
                <TimesheetMoney
                  minor={metrics.cost_amount_minor}
                  currency={currency}
                />
              }
              scope="Compensation base cost"
            />
          ) : (
            <StatCard
              label="Active Workers"
              value={new Set(entries.map((entry) => entry.employee_id)).size}
              scope="Workers with hours this week"
            />
          )}
        </div>
      )}

      {/* Week Navigator & Filter Toolbar */}
      <div className="p-4 rounded-2xl bg-surface border border-border shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Week Pager */}
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setWeek(shiftDate(week, -7))}
              className="gap-1 text-xs"
              aria-label="Previous week"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </Button>
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-subtle border border-border/80">
              <CalendarDays className="h-4 w-4 text-primary shrink-0" />
              <span className="text-xs font-semibold text-text-primary tabular-nums">
                {formatWeekBanner(week)}
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setWeek(shiftDate(week, 7))}
              className="gap-1 text-xs"
              aria-label="Next week"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setWeek(weekDates(localCalendarDate(new Date()))[0]!)
              }
              className="text-xs ml-1"
            >
              Current Week
            </Button>
          </div>

          {/* Quick Bulk Submissions / Approvals */}
          <div className="flex items-center gap-2">
            {role !== "viewer" && draftEntries.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openStatus("SUBMITTED", draftEntries)}
                className="gap-1.5 text-xs font-medium"
              >
                <Send className="h-3.5 w-3.5" />
                Submit Drafts ({draftEntries.length})
              </Button>
            )}
            {canManage(role) && submittedEntries.length > 0 && (
              <Button
                size="sm"
                onClick={() => openStatus("APPROVED", submittedEntries)}
                className="gap-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Approve All ({submittedEntries.length})
              </Button>
            )}
          </div>
        </div>

        {/* Filters */}
        <div className="pt-2 border-t border-border/60">
          <FilterBar>
            <FormField label="Jump to date">
              <Input
                type="date"
                value={week}
                onChange={(e) => {
                  if (e.target.value.length === 10)
                    setWeek(weekDates(e.target.value)[0]!);
                }}
                className="h-8 text-xs"
              />
            </FormField>
            <FormField label="Worker">
              <Select
                value={employee}
                onChange={(e) => setEmployee(e.target.value)}
                className="h-8 text-xs"
              >
                <option value="">All workers ({workerOptions.size})</option>
                {[...workerOptions.values()].map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Project">
              <Select
                value={project}
                onChange={(e) => setProject(e.target.value)}
                className="h-8 text-xs"
              >
                <option value="">All projects ({projectOptions.size})</option>
                {[...projectOptions.values()].map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Status">
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="h-8 text-xs"
              >
                <option value="">All statuses</option>
                {["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "LOCKED"].map(
                  (s) => (
                    <option key={s}>{s}</option>
                  ),
                )}
              </Select>
            </FormField>
          </FilterBar>
        </div>
      </div>

      {!currency && (
        <InlineAlert tone="error">
          Timesheet currency is unavailable. Set a valid organization currency
          to display monetary values.
        </InlineAlert>
      )}
      {notice && <InlineAlert>{notice}</InlineAlert>}
      {summary.isError && (
        <InlineAlert tone="error">{safeMessage(summary.error)}</InlineAlert>
      )}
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

      {/* High-Density Weekly Grid */}
      <DataTable
        mode="client"
        label="Weekly timesheets"
        data={rows}
        getRowId={(r) => r.key}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        columns={[
          {
            accessorKey: "employee_name",
            header: "Worker",
            cell: ({ row }) => (
              <WorkerBadge name={row.original.employee_name} />
            ),
          },
          {
            accessorKey: "project_name",
            header: "Project",
            cell: ({ row }) => (
              <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                <Briefcase className="h-3.5 w-3.5 text-text-tertiary shrink-0" />
                <span className="truncate max-w-[140px]">
                  {row.original.project_name}
                </span>
              </div>
            ),
          },
          ...weekDates(week).map((date, i) => {
            const isWeekend = i === 5 || i === 6;
            return {
              id: date,
              header: `${dayNames[i]} ${date.slice(8)}`,
              accessorFn: (r: WeeklyRow) =>
                r.entries.find((e) => e.work_date === date)?.total_hours ?? 0,
              meta: { align: "right" as const },
              cell: ({ row }: { row: { original: WeeklyRow } }) => {
                const e = row.original.entries.find((e) => e.work_date === date);
                if (!e || e.total_hours === 0) {
                  return (
                    <span
                      className={`text-xs ${isWeekend ? "text-text-tertiary/40" : "text-text-tertiary"}`}
                    >
                      —
                    </span>
                  );
                }
                const hasOt = e.overtime_hours > 0;
                return (
                  <span
                    className={`inline-block font-mono text-xs tabular-nums font-medium px-1.5 py-0.5 rounded ${
                      hasOt
                        ? "bg-amber-500/10 text-amber-700 dark:text-amber-400 font-semibold"
                        : "text-text-primary"
                    }`}
                    title={`${e.regular_hours}h regular + ${e.overtime_hours}h overtime`}
                  >
                    {e.total_hours}h
                  </span>
                );
              },
            };
          }),
          {
            id: "total",
            header: "Total",
            accessorFn: (r) => r.entries.reduce((n, e) => n + e.total_hours, 0),
            meta: { align: "right" },
            cell: ({ row }) => {
              const total = row.original.entries.reduce(
                (n, e) => n + e.total_hours,
                0,
              );
              return (
                <span className="font-mono text-xs font-semibold tabular-nums text-text-primary">
                  {total}h
                </span>
              );
            },
          },
          {
            id: "billable",
            header: "Billable Value",
            cell: ({ row }) => {
              const minor = sumMinor(
                row.original.entries.map((e) => e.billable_amount_minor),
              );
              const billableHours = row.original.entries
                .filter((e) => e.is_billable)
                .reduce((n, e) => n + e.total_hours, 0);

              return (
                <div className="flex items-center gap-1.5 text-xs tabular-nums">
                  <TimesheetMoney minor={minor} currency={currency} />
                  <span className="text-[11px] text-text-tertiary">
                    ({billableHours}h)
                  </span>
                </div>
              );
            },
          },
          {
            id: "status",
            header: "Status",
            cell: ({ row }) => (
              <StatusBadge
                domain="timesheet"
                value={weeklyStatus(row.original.entries)}
              />
            ),
          },
          {
            id: "actions",
            header: "Actions",
            cell: ({ row }) => {
              const r = row.original,
                st = weeklyStatus(r.entries),
                locked = r.entries.some((e) => e.status === "LOCKED");
              const canEdit =
                role !== "viewer" &&
                r.entries.some(
                  (e) =>
                    e.status !== "LOCKED" &&
                    (canManage(role) ||
                      ["DRAFT", "REJECTED"].includes(e.status)),
                );

              return (
                <div className="flex items-center justify-end gap-1">
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-text-secondary hover:text-text-primary"
                      onClick={() =>
                        setEditor({
                          employee: r.employee_id,
                          project: r.project_id ?? undefined,
                        })
                      }
                      title="Edit worker week"
                      aria-label={`Edit ${r.employee_name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0 text-text-secondary hover:text-text-primary"
                        aria-label={`More actions for ${r.employee_name}`}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {role !== "viewer" &&
                        ["DRAFT", "REJECTED"].includes(st) && (
                          <DropdownMenuItem
                            onClick={() => openStatus("SUBMITTED", r.entries)}
                          >
                            Submit week
                          </DropdownMenuItem>
                        )}
                      {canManage(role) && st === "SUBMITTED" && (
                        <>
                          <DropdownMenuItem
                            onClick={() => openStatus("APPROVED", r.entries)}
                          >
                            Approve week
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => openStatus("REJECTED", r.entries)}
                          >
                            Reject week
                          </DropdownMenuItem>
                        </>
                      )}
                      {canManage(role) && st === "APPROVED" && (
                        <DropdownMenuItem
                          onClick={() => openStatus("LOCKED", r.entries)}
                        >
                          Lock week
                        </DropdownMenuItem>
                      )}
                      {role !== "viewer" &&
                        !locked &&
                        (canManage(role) ||
                          !r.entries.some((e) => e.status === "APPROVED")) && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() =>
                                setSelected({
                                  kind: "delete",
                                  entries: r.entries,
                                })
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                              Delete week
                            </DropdownMenuItem>
                          </>
                        )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            },
          },
        ]}
      />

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

      {deleteReceipts.length > 0 && (
        <section aria-label="Weekly deletion receipts" className="space-y-2">
          <Receipts receipts={deleteReceipts} />
          <p className="text-xs text-text-tertiary">
            Confirmed deletions remain visible while this page is open. Reload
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
          onUpdated={(count, status) =>
            setNotice(`${count} entries updated to ${status}.`)
          }
          close={() => setSelected(undefined)}
        />
      )}
    </ListPage>
  );
}

const reasonSchema = z.object({ reason: z.string() });

function WeekAction({
  selected,
  close,
  reload,
  onUpdated,
  onReceipts,
}: {
  selected: {
    entries: Timesheet[];
    kind: "delete" | "SUBMITTED" | "APPROVED" | "REJECTED" | "LOCKED";
  };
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

  const verb =
    selected.kind === "delete"
      ? "delete"
      : selected.kind === "REJECTED"
        ? "reject"
        : selected.kind === "LOCKED"
          ? "lock"
          : selected.kind === "APPROVED"
            ? "approve"
            : "submit";

  return (
    <Dialog
      open
      title={`${verb[0]!.toUpperCase() + verb.slice(1)} weekly entries`}
      description={`${selected.entries.length} entries will be processed. Locked records and permissions are enforced by the server.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Confirm action"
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
                  (op) => timesheetsApi.remove(store.api, context, op.id!),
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
                        `Deletion receipts are retained. Persisted rows could not reload: ${safeMessage(e)}`,
                      );
                  }
                }
              } else {
                const result = await timesheetsApi.status(store.api, context, {
                  timesheet_ids: selected.entries.map((e) => e.id),
                  status: selected.kind,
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
        saveActions={
          <>
            <Button type="submit" pending={action.pending} disabled={done}>
              Confirm {verb}
            </Button>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={close}
            >
              Close
            </Button>
          </>
        }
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
          <p className="text-xs text-text-secondary">
            {refreshed
              ? "Persisted timesheets have been refreshed. Close and review remaining entries before another delete."
              : "Review the saved deletion receipts and reload persisted rows before another delete."}
          </p>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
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
