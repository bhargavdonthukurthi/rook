import {
  useWriteRecovery,
  weekRecoveryKey,
  type RecoveryReceipt,
} from "../employee-finance/recovery";
import { useState } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import {
  CalendarDays,
  Calendar,
  Zap,
  RotateCcw,
  Folder,
  Plus,
  Calculator,
  Check,
  Trash2,
} from "lucide-react";
import {
  Dialog,
  Button,
  InlineAlert,
  LoadingState,
  ErrorState,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { safeMessage } from "../../api/errors";
import { timesheetsApi } from "../../api/timesheets";
import type { Employee } from "../employees/model";
import type { Project } from "../../api/resource-schemas";
import { useOwnedAction } from "../employee-finance/hooks";
import { useTimesheets, timesheetResources } from "./hooks";
import {
  buildRows,
  emptyRow,
  weekDates,
  standards,
  workingDays,
  previewWeek,
  weekOperations,
  weekFormSchema,
  dayNames,
  type Timesheet,
  type WeekRow,
} from "./model";
import { executeWeek, type WeekReceipt } from "./workflow";
import { localCalendarDate } from "../../domain/dates";
import { cn } from "../../design-system/utils";

function formatWeekRange(week: string) {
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
    timeZone: "UTC",
  });
  return `${sStr} – ${eStr} · 7-Day Matrix`;
}

export function Receipts({
  receipts,
}: {
  receipts: readonly (WeekReceipt | RecoveryReceipt)[];
}) {
  if (!receipts.length) return null;
  return (
    <div
      role="status"
      className="p-3 rounded-xl border border-border/70 bg-surface-subtle text-xs space-y-1.5"
    >
      <p className="font-medium text-text-primary">
        {receipts.some((r) => !r.ok)
          ? "Some entries failed. Persisted rows are reloaded; re-enter only missing changes."
          : "Every entry saved successfully."}
      </p>
      <ul className="space-y-0.5 text-text-secondary text-[11px]">
        {receipts.map((r, i) => (
          <li key={i}>
            {r.operation.label}:{" "}
            {r.ok
              ? `${r.operation.kind === "delete" ? "Deleted" : "Saved"}${r.id ? ` #${r.id}` : ""}`
              : `Failed — ${r.error}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WeekDialog({
  week,
  employees,
  projects,
  initialEmployeeId,
  initialProjectId,
  close,
}: {
  week: string;
  employees: Pick<Employee, "id" | "name" | "active_compensation">[];
  projects: Pick<Project, "id" | "name">[];
  initialEmployeeId?: number;
  initialProjectId?: number;
  close: () => void;
}) {
  const [employeeId, setEmployeeId] = useState(
    initialEmployeeId ?? employees[0]?.id ?? 0,
  );
  const { context } = useWorkspace();

  return (
    <Dialog
      open
      title="Weekly Timesheet"
      description={formatWeekRange(week)}
      icon={
        <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
          <CalendarDays className="h-5 w-5" />
        </div>
      }
      className="w-[min(940px,calc(100vw-32px))] p-6"
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <div className="space-y-4 pt-1">
        {employees.length === 0 ? (
          <InlineAlert>
            No selectable workers. Enable Employees to load the roster, or use a
            worker already present in this week.
          </InlineAlert>
        ) : (
          <>
            <label htmlFor="week-worker" className="text-xs font-semibold text-text-primary block mb-1.5">Worker *</label>
            <select id="week-worker" value={employeeId || ""} onChange={(event) => setEmployeeId(Number(event.target.value))} className="w-full h-9 px-3 text-xs font-medium rounded-xl border border-border/80 bg-surface text-text-primary">
              <option value="">Select worker...</option>
              {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
            </select>
            <LoadEditor
              key={`${context.sessionKey}:${context.generation}:${context.orgId}:${week}:${employeeId}`}
              week={week}
              employeeId={employeeId}
              setEmployeeId={setEmployeeId}
              employees={employees}
              employee={employees.find((e) => e.id === employeeId)}
              projects={projects}
              initialProjectId={initialProjectId}
              close={close}
            />
          </>
        )}
      </div>
    </Dialog>
  );
}

function LoadEditor(props: {
  week: string;
  employeeId: number;
  setEmployeeId: (id: number) => void;
  employees: Pick<Employee, "id" | "name" | "active_compensation">[];
  employee?: Pick<Employee, "id" | "name" | "active_compensation">;
  projects: Pick<Project, "id" | "name">[];
  initialProjectId?: number;
  close: () => void;
}) {
  const query = useTimesheets({
    employee_id: props.employeeId,
    start_date: props.week,
    end_date: weekDates(props.week)[6],
  });
  const recovery = useWriteRecovery(
    weekRecoveryKey(props.employeeId, props.week),
  );
  const [ready, setReady] = useState(!recovery.state.required && !query.error);

  if (!ready && !recovery.state.required && query.data && !query.error)
    setReady(true);

  if (!ready)
    return (
      <div className="space-y-3">
        <Receipts receipts={recovery.state.receipts} />
        <InlineAlert tone="error">
          Reload persisted rows before saving again. Cached rows cannot
          reconcile this week.
        </InlineAlert>
        <Button
          disabled={query.isFetching || recovery.state.pending}
          onClick={() => void query.refetch()}
        >
          Reload persisted rows
        </Button>
      </div>
    );

  if (query.isPending) return <LoadingState label="Loading worker week" />;
  if (!query.data)
    return (
      <ErrorState
        description={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );

  return (
    <WeekEditor
      {...props}
      entries={query.data}
      reload={async () => {
        const result = await query.refetch({ throwOnError: true });
        return result.data!;
      }}
    />
  );
}

function WeekEditor({
  week,
  employeeId,
  employee,
  projects,
  initialProjectId,
  close,
  entries,
  reload,
}: {
  week: string;
  employeeId: number;
  employee?: Pick<Employee, "id" | "name" | "active_compensation">;
  projects: Pick<Project, "id" | "name">[];
  initialProjectId?: number;
  close: () => void;
  entries: Timesheet[];
  reload: () => Promise<Timesheet[]>;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useOwnedAction(`${employeeId}:${week}`, timesheetResources);
  const recovery = useWriteRecovery(weekRecoveryKey(employeeId, week));
  const [persisted, setPersisted] = useState(entries);
  const [removed, setRemoved] = useState<number[]>([]);
  const [receipts, setReceipts] = useState<WeekReceipt[]>([]);
  const [needsReload, setNeedsReload] = useState(false);

  const initial = buildRows(persisted, week, initialProjectId ?? null);
  const form = useForm<z.infer<typeof weekFormSchema>>({
    resolver: zodResolver(weekFormSchema),
    defaultValues: { notes: persisted[0]?.notes ?? "", rows: initial },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "rows",
    keyName: "fieldId",
  });

  const watchedRows = form.watch("rows") ?? [];
  const rows = watchedRows.map((r) => ({
    ...r,
    existing: initial.find((old) => old.key === r.key)?.existing ?? {},
  })) as WeekRow[];

  const s = standards(organization.meta_json, employee?.active_compensation);
  const days = weekDates(week);
  const count = workingDays(s);
  const preview = previewWeek(rows, s);

  const invalidStandards = s.daily < 0 || s.weekly < 0;
  const immutable = role === "viewer";

  const restrictedIds = new Set(
    persisted
      .filter(
        (e) =>
          e.status === "LOCKED" ||
          (!["owner", "admin"].includes(role) && e.status === "APPROVED"),
      )
      .map((e) => e.id),
  );

  const restrictedCell = (r: number, d: number) => {
    const existing = rows[r]?.existing[d];
    return existing !== undefined && restrictedIds.has(existing.id);
  };

  const restrictedRow = (r: number) =>
    Object.values(rows[r]?.existing ?? {}).some((e) => restrictedIds.has(e.id));

  const load = async () => {
    try {
      const data = await reload();
      if (!action.current()) return false;
      setPersisted(data);
      setRemoved([]);
      form.reset({
        notes: data[0]?.notes ?? "",
        rows: buildRows(data, week, initialProjectId ?? null),
      });
      setNeedsReload(false);
      return true;
    } catch (e) {
      if (action.current()) {
        setNeedsReload(true);
        action.setError(
          `Saved outcomes are retained. Reload persisted rows before saving again. ${safeMessage(e)}`,
        );
      }
    }
  };

  const hoursNum = (v: string | undefined) => Number(v?.trim() || 0) || 0;

  return (
    <form
      onSubmit={form.handleSubmit(async (v) => {
        await action.run(async () => {
          const ops = weekOperations(
            employeeId,
            week,
            rows,
            removed,
            s,
            v.notes,
          ).filter((op) => op.id === undefined || !restrictedIds.has(op.id));
          setNeedsReload(true);
          recovery.recovery.begin();
          const result = await executeWeek(ops, (op) =>
            op.kind === "delete"
              ? timesheetsApi.remove(store.api, context, op.id)
              : timesheetsApi.save(store.api, context, op.body, op.id),
          );
          recovery.recovery.settled(result);
          if (!action.current()) return;
          setReceipts(result);
          const refreshed = await load();
          if (refreshed && action.current() && !result.some((r) => !r.ok))
            close();
        });
      })}
      className="space-y-4"
    >
      {/* 1. Quick Fill Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        {/* Quick Action Buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={action.pending || immutable || needsReload || invalidStandards}
            className="h-9 gap-1.5 text-xs text-text-secondary hover:text-text-primary shadow-xs"
            onClick={() => {
              for (let d = 0; d < 7; d++) {
                if (!restrictedCell(0, d)) {
                  const val = d < count ? String(s.daily) : "";
                  form.setValue(`rows.0.hours.${d}`, val, {
                    shouldDirty: true,
                  });
                }
              }
            }}
          >
            <Calendar className="h-3.5 w-3.5 text-text-tertiary" />
            {s.weekly}h/wk
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={action.pending || immutable || needsReload || invalidStandards}
            className="h-9 gap-1.5 text-xs text-text-secondary hover:text-text-primary shadow-xs"
            onClick={() => {
              for (let d = 0; d < 7; d++) {
                if (!restrictedCell(0, d)) {
                  const val = d < count ? String(s.daily) : "";
                  form.setValue(`rows.0.hours.${d}`, val, {
                    shouldDirty: true,
                  });
                }
              }
            }}
          >
            <Zap className="h-3.5 w-3.5 text-amber-500" />
            {s.daily}h {count === 1 ? "Mon" : `Mon–${dayNames[count - 1]}`}
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={action.pending || immutable || needsReload || invalidStandards}
            className="h-9 gap-1.5 text-xs text-text-secondary hover:text-text-primary shadow-xs"
            onClick={() => {
              rows.forEach((_, r) => {
                days.forEach((__, d) => {
                  if (!restrictedCell(r, d)) {
                    form.setValue(`rows.${r}.hours.${d}`, "", {
                      shouldDirty: true,
                    });
                  }
                });
              });
            }}
          >
            <RotateCcw className="h-3.5 w-3.5 text-text-tertiary" />
            Clear
          </Button>
        </div>
      </div>

      {restrictedIds.size > 0 && (
        <InlineAlert>
          Locked entries and approved entries restricted to administrators remain
          unchanged. Other hours can be edited.
        </InlineAlert>
      )}

      {invalidStandards && (
        <InlineAlert tone="error">
          Workweek settings must be nonnegative. Correct organization settings
          before saving.
        </InlineAlert>
      )}

      {/* 2. 7-Day Matrix Table */}
      <div className="rounded-xl border border-border/80 bg-surface overflow-x-auto shadow-xs">
        <table className="w-full text-xs border-collapse">
          <thead className="bg-surface-subtle/50 text-text-tertiary border-b border-border/60">
            <tr>
              <th className="py-2.5 px-3 text-left font-semibold uppercase tracking-wider text-[10px] w-48 sm:w-56">
                PROJECT
              </th>
              {days.map((date, d) => {
                const isToday = date === localCalendarDate(new Date());
                const dayNum = date.slice(8);
                return (
                  <th
                    key={date}
                    className="py-2 px-1 text-center font-medium min-w-11 w-12"
                  >
                    <div className="flex flex-col items-center">
                      <span className="uppercase text-[10px] text-text-tertiary">
                        {dayNames[d]}
                      </span>
                      <span
                        className={cn(
                          "text-xs mt-0.5",
                          isToday
                            ? "bg-primary/15 text-primary font-bold px-1.5 py-0.5 rounded-md"
                            : "text-text-secondary"
                        )}
                      >
                        {dayNum}
                      </span>
                    </div>
                  </th>
                );
              })}
              <th className="py-2.5 px-3 text-center font-semibold uppercase tracking-wider text-[10px] w-14">
                TOTAL
              </th>
              <th className="w-8 py-2.5 px-1"></th>
            </tr>
          </thead>

          <tbody className="divide-y divide-border/40">
            {fields.map((field, r) => {
              const rowTotal = days.reduce(
                (sum, _, d) => sum + hoursNum(rows[r]?.hours[d]),
                0,
              );
              const isRowRestricted = restrictedRow(r);

              return (
                <tr key={field.fieldId} className="hover:bg-surface-subtle/30">
                  {/* Project Selector Cell */}
                  <td className="py-2 px-3">
                    <div className="relative flex items-center">
                      <Folder className="absolute left-2.5 h-3.5 w-3.5 text-text-tertiary pointer-events-none" />
                      <select
                        value={rows[r]?.projectId ?? ""}
                        disabled={
                          isRowRestricted ||
                          action.pending ||
                          immutable ||
                          needsReload
                        }
                        onChange={(e) =>
                          form.setValue(
                            `rows.${r}.projectId`,
                            e.target.value ? Number(e.target.value) : null,
                            { shouldDirty: true },
                          )
                        }
                        className="w-full h-8 pl-8 pr-6 text-xs font-medium rounded-lg border border-border/80 bg-surface text-text-primary shadow-xs truncate focus:ring-2 focus:ring-primary/20 focus:border-primary cursor-pointer disabled:opacity-60"
                      >
                        <option value="">General / Overhead (None)</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </td>

                  {/* 7 Daily Hour Input Cells */}
                  {days.map((date, d) => {
                    const isRest = d >= count;
                    const isCellRestricted = restrictedCell(r, d);

                    return (
                      <td key={date} className="py-2 px-1 text-center">
                        <input
                          type="text"
                          aria-label={`Row ${r + 1} ${dayNames[d]} hours`}
                          aria-invalid={!!form.formState.errors.rows?.[r]?.hours?.[d]}
                          inputMode="decimal"
                          placeholder="—"
                          disabled={
                            isCellRestricted ||
                            action.pending ||
                            immutable ||
                            needsReload ||
                            invalidStandards
                          }
                          {...form.register(`rows.${r}.hours.${d}`)}
                          className={cn(
                            "h-8 w-11 text-center text-xs font-medium rounded-lg border border-border/80 shadow-xs transition-colors focus:ring-2 focus:ring-primary/20 focus:border-primary",
                            isRest
                              ? "bg-surface-subtle/50 text-text-secondary"
                              : "bg-surface text-text-primary",
                            isCellRestricted && "opacity-50 cursor-not-allowed",
                          )}
                        />
                      </td>
                    );
                  })}

                  {/* Row Total Cell */}
                  <td className="py-2 px-3 text-center font-semibold text-text-secondary text-xs">
                    {rowTotal > 0
                      ? `${rowTotal.toFixed(1).replace(/\.0$/, "")}h`
                      : "—"}
                  </td>

                  {/* Remove Row Button */}
                  <td className="py-2 px-1 text-center">
                    {fields.length > 1 && !isRowRestricted && (
                      <button
                        type="button"
                        disabled={action.pending || immutable || needsReload}
                        onClick={() => {
                          setRemoved((ids) => [
                            ...ids,
                            ...Object.values(rows[r]!.existing).map((e) => e.id),
                          ]);
                          remove(r);
                        }}
                        className="text-text-tertiary hover:text-destructive p-1 rounded transition-colors"
                        title="Remove project row"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}

            {/* + Add Project Row Action */}
            <tr className="border-t border-border/40">
              <td colSpan={10} className="py-2 px-3">
                <button
                  type="button"
                  disabled={action.pending || immutable || needsReload}
                  onClick={() => append(emptyRow())}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80 transition-colors cursor-pointer py-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Project Row
                </button>
              </td>
            </tr>

            {/* DAILY TOTALS Summary Row */}
            <tr className="border-t border-border/60 bg-surface-subtle/30 font-semibold">
              <td className="py-2.5 px-3">
                <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-text-secondary">
                  <Calculator className="h-3.5 w-3.5 text-text-tertiary" />
                  DAILY TOTALS
                </div>
              </td>
              {preview.days.map((dTotal, d) => (
                <td
                  key={d}
                  className="py-2.5 px-1 text-center text-xs text-text-secondary"
                >
                  {dTotal > 0
                    ? `${dTotal.toFixed(1).replace(/\.0$/, "")}h`
                    : "—"}
                </td>
              ))}
              <td className="py-2.5 px-3 text-center text-xs text-text-primary font-bold">
                {preview.total > 0
                  ? `${preview.total.toFixed(1).replace(/\.0$/, "")}h`
                  : "0h"}
              </td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>
      {Array.isArray(form.formState.errors.rows) && form.formState.errors.rows.some((row) => Array.isArray(row?.hours) && row.hours.some((cell: { message?: string }) => cell?.message === "Use hours from 0 to 24.")) && (
        <InlineAlert tone="error">Use hours from 0 to 24.</InlineAlert>
      )}

      {/* 3. Work Description / Notes */}
      <div className="space-y-1.5">
        <label htmlFor="week-notes" className="text-xs font-medium text-text-primary block">
          Work Description / Notes (Optional)
        </label>
        <textarea
          id="week-notes"
          {...form.register("notes")}
          rows={2}
          placeholder="e.g. Electrical wiring, foundation inspection, sprint tasks..."
          className="w-full text-xs rounded-xl border border-border/80 bg-surface p-3 placeholder:text-text-tertiary focus:ring-2 focus:ring-primary/20 focus:border-primary resize-none shadow-xs"
        />
      </div>

      {/* Receipts & Feedback */}
      <Receipts receipts={receipts} />
      {needsReload && (
        <Button
          type="button"
          disabled={action.pending}
          onClick={() => void load()}
        >
          Reload persisted rows
        </Button>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      {/* 4. Modal Footer */}
      <div className="flex items-center justify-between pt-3 border-t border-border/60">
        <div className="text-xs text-text-secondary font-medium">
          Total:{" "}
          <span className="text-sm font-bold text-text-primary">
            {preview.total.toFixed(1).replace(/\.0$/, "")} hrs
          </span>
          {preview.overtime > 0 && (
            <span className="text-[11px] text-text-tertiary ml-2">
              ({preview.regular.toFixed(1).replace(/\.0$/, "")}h reg +{" "}
              {preview.overtime.toFixed(1).replace(/\.0$/, "")}h OT)
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={action.pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            pending={action.pending}
            disabled={immutable || needsReload || invalidStandards}
            className="gap-1.5"
          >
            <Check className="h-4 w-4" />
            Save Timesheet
          </Button>
        </div>
      </div>
    </form>
  );
}
