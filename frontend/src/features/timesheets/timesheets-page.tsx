import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  DateText,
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
} from "../../design-system";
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
type WeeklyRow = {
  key: string;
  employee_id: number;
  employee_name: string;
  project_id: number | null;
  project_name: string;
  entries: Timesheet[];
};
export default function TimesheetsPage() {
  const { context } = useWorkspace();
  return (
    <Timesheets
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}
function Timesheets() {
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
  const filter = {
    start_date: week,
    end_date: weekDates(week)[6],
    employee_id: employee ? Number(employee) : undefined,
    project_id: project ? Number(project) : undefined,
  };
  const query = useTimesheets({ ...filter, status: status || undefined }),
    summary = useTimesheetSummary(filter),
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
  return (
    <ListPage
      title="Workforce timesheets"
      description="Weekly work hours, overtime and server-calculated billable values."
      actions={
        <>
          {role !== "viewer" && (
            <Button
              onClick={() =>
                setEditor({
                  employee: employee ? Number(employee) : undefined,
                  project: project ? Number(project) : undefined,
                })
              }
            >
              Log week timesheet
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              void query.refetch();
              void summary.refetch();
            }}
          >
            Refresh timesheets
          </Button>
        </>
      }
      filters={
        <FilterBar>
          <Button variant="ghost" onClick={() => setWeek(shiftDate(week, -7))}>
            Previous week
          </Button>
          <FormField label="Week containing">
            <Input
              type="date"
              value={week}
              onChange={(e) => {
                if (e.target.value.length === 10)
                  setWeek(weekDates(e.target.value)[0]!);
              }}
            />
          </FormField>
          <Button variant="ghost" onClick={() => setWeek(shiftDate(week, 7))}>
            Next week
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              setWeek(weekDates(localCalendarDate(new Date()))[0]!)
            }
          >
            Current week
          </Button>
          <FormField label="Worker filter">
            <Select
              value={employee}
              onChange={(e) => setEmployee(e.target.value)}
            >
              <option value="">All workers</option>
              {[...workerOptions.values()].map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Project filter">
            <Select
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">All projects</option>
              {[...projectOptions.values()].map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Status filter">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "LOCKED"].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </Select>
          </FormField>
        </FilterBar>
      }
      metrics={
        metrics && (
          <dl className="metric-grid">
            {[
              ["Total", metrics.total_hours],
              ["Regular", metrics.regular_hours],
              ["Overtime", metrics.overtime_hours],
              ["Billable", metrics.billable_hours],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label} hours</dt>
                <dd>{value}h</dd>
              </div>
            ))}
            <div>
              <dt>Billable value</dt>
              <dd>
                <TimesheetMoney
                  minor={metrics.billable_amount_minor}
                  currency={currency}
                />
              </dd>
            </div>
            {canManage(role) && metrics.cost_amount_minor != null && (
              <div>
                <dt>Labor cost</dt>
                <dd>
                  <TimesheetMoney
                    minor={metrics.cost_amount_minor}
                    currency={currency}
                  />
                </dd>
              </div>
            )}
            <div>
              <dt>Shifts</dt>
              <dd>{metrics.entries_count}</dd>
            </div>
          </dl>
        )
      }
    >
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
      <div className="page-actions">
        {role !== "viewer" &&
          entries.some((e) => ["DRAFT", "REJECTED"].includes(e.status)) && (
            <Button
              variant="secondary"
              onClick={() =>
                openStatus(
                  "SUBMITTED",
                  entries.filter((e) =>
                    ["DRAFT", "REJECTED"].includes(e.status),
                  ),
                )
              }
            >
              Submit drafts
            </Button>
          )}
        {canManage(role) && entries.some((e) => e.status === "SUBMITTED") && (
          <Button
            onClick={() =>
              openStatus(
                "APPROVED",
                entries.filter((e) => e.status === "SUBMITTED"),
              )
            }
          >
            Approve all
          </Button>
        )}
      </div>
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
            cell: ({ row }) => <span>{row.original.employee_name}</span>,
          },
          { accessorKey: "project_name", header: "Project" },
          ...weekDates(week).map((date, i) => ({
            id: date,
            header: `${dayNames[i]} ${date.slice(8)}`,
            accessorFn: (r: WeeklyRow) =>
              r.entries.find((e) => e.work_date === date)?.total_hours ?? 0,
            meta: { align: "right" as const },
            cell: ({ row }: { row: { original: WeeklyRow } }) => {
              const e = row.original.entries.find((e) => e.work_date === date);
              return e ? (
                <span
                  title={`${e.regular_hours} regular + ${e.overtime_hours} overtime`}
                >
                  {e.total_hours}h
                </span>
              ) : (
                "—"
              );
            },
          })),
          {
            id: "total",
            header: "Total hours",
            accessorFn: (r) => r.entries.reduce((n, e) => n + e.total_hours, 0),
            meta: { align: "right" },
          },
          {
            id: "billable",
            header: "Billable value",
            cell: ({ row }) => (
              <>
                <TimesheetMoney
                  minor={sumMinor(
                    row.original.entries.map((e) => e.billable_amount_minor),
                  )}
                  currency={currency}
                />
                <span>
                  {" "}
                  ·{" "}
                  {row.original.entries
                    .filter((e) => e.is_billable)
                    .reduce((n, e) => n + e.total_hours, 0)}
                  h
                </span>
              </>
            ),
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
              return (
                <div className="page-actions">
                  {role !== "viewer" &&
                    r.entries.some(
                      (e) =>
                        e.status !== "LOCKED" &&
                        (canManage(role) ||
                          ["DRAFT", "REJECTED"].includes(e.status)),
                    ) && (
                      <Button
                        variant="ghost"
                        onClick={() =>
                          setEditor({
                            employee: r.employee_id,
                            project: r.project_id ?? undefined,
                          })
                        }
                      >
                        Edit worker week
                      </Button>
                    )}
                  {role !== "viewer" && ["DRAFT", "REJECTED"].includes(st) && (
                    <Button
                      variant="ghost"
                      onClick={() => openStatus("SUBMITTED", r.entries)}
                    >
                      Submit week
                    </Button>
                  )}
                  {canManage(role) && st === "SUBMITTED" && (
                    <>
                      <Button
                        variant="ghost"
                        onClick={() => openStatus("APPROVED", r.entries)}
                      >
                        Approve week
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => openStatus("REJECTED", r.entries)}
                      >
                        Reject week
                      </Button>
                    </>
                  )}
                  {canManage(role) && st === "APPROVED" && (
                    <Button
                      variant="ghost"
                      onClick={() => openStatus("LOCKED", r.entries)}
                    >
                      Lock week
                    </Button>
                  )}
                  {role !== "viewer" &&
                    !locked &&
                    (canManage(role) ||
                      !r.entries.some((e) => e.status === "APPROVED")) && (
                      <Button
                        variant="ghost"
                        onClick={() =>
                          setSelected({ kind: "delete", entries: r.entries })
                        }
                      >
                        Delete week
                      </Button>
                    )}
                  <details>
                    <summary>Shift details</summary>
                    {r.entries.map((e) => (
                      <p key={e.id}>
                        <DateText value={e.work_date} /> · {e.regular_hours}{" "}
                        regular + {e.overtime_hours} overtime ·{" "}
                        {e.notes || "No notes"}
                        {e.rejection_reason &&
                          ` · Rejected: ${e.rejection_reason}`}
                      </p>
                    ))}
                  </details>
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
        <section aria-label="Weekly deletion receipts">
          <Receipts receipts={deleteReceipts} />
          <p>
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
          <p>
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
