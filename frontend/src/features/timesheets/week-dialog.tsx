import {
  useWriteRecovery,
  type RecoveryReceipt,
} from "../../api/write-recovery";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { Check, Copy } from "lucide-react";
import {
  Badge,
  ConfirmDialog,
  Dialog,
  DialogClose,
  Button,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  ErrorState,
  Select,
  Textarea,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { safeMessage } from "../../api/errors";
import { weekApiFor } from "../../api/timesheets";
import { workforcePolicyApi } from "../../api/workforce-policy";
import type { Employee } from "../employees/public";
import type { Project } from "../../api/resource-schemas";
import { useOwnedAction } from "../../api/owned-action";
import { useTimesheets, timesheetResources, weekRecoveryKey } from "./hooks";
import {
  buildRows,
  buildWeekFormSchema,
  dayNamesFor,
  emptyRow,
  isRestDay,
  planCopyWeek,
  scheduleSummaryLabel,
  shiftDate,
  weekDates,
  standards,
  workingDays,
  previewWeek,
  weekOperations,
  weekFormSchema,
  formatShortDate,
  type Timesheet,
  type WeekRow,
} from "./model";
import { executeWeekAtomic, type WeekReceipt } from "./workflow";
import { WeekGrid } from "./week-grid";
import { formatHours } from "../../domain/number-format";

function formatWeekRange(week: string) {
  const dates = weekDates(week);
  return `${formatShortDate(dates[0]!)} – ${formatShortDate(dates[6]!)} ${dates[6]!.slice(0, 4)}`;
}

export function Receipts({
  receipts,
}: {
  receipts: readonly (WeekReceipt | RecoveryReceipt)[];
}) {
  if (!receipts.length) return null;
  return (
    <div role="status" className="week-receipts">
      <p className="week-receipts-title">
        {receipts.some((r) => !r.ok)
          ? "Some entries failed. Persisted rows are reloaded; re-enter only missing changes."
          : "Every entry saved successfully."}
      </p>
      <ul>
        {receipts.map((r, i) => (
          <li key={i}>
            {r.operation.label}:{" "}
            {r.ok
              ? `${r.operation.kind === "delete" ? "Archived" : "Saved"}${r.id ? ` #${r.id}` : ""}`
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
  const [dirty, setDirty] = useState(false);
  const [pendingWorker, setPendingWorker] = useState<number>();
  const { context } = useWorkspace();

  return (
    <>
      <Dialog
        open
        size="lg"
        dirty={dirty}
        title="Weekly Timesheet"
        description={formatWeekRange(week)}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {employees.length === 0 ? (
          <InlineAlert>
            No selectable workers. Enable Employees to load the roster, or use a
            worker already present in this week.
          </InlineAlert>
        ) : (
          <div className="week-dialog-body">
            <FormField label="Worker" required>
              <Select
                value={employeeId || ""}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  // Unsaved hours belong to the current worker; ask before replacing them.
                  if (dirty) setPendingWorker(next);
                  else setEmployeeId(next);
                }}
              >
                <option value="">Select worker...</option>
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {employee.name}
                  </option>
                ))}
              </Select>
            </FormField>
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
              onDirtyChange={setDirty}
            />
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={pendingWorker !== undefined}
        onOpenChange={(open) => {
          if (!open) setPendingWorker(undefined);
        }}
        title="Switch worker?"
        description="Hours you have not saved for this worker will be discarded."
        confirmLabel="Discard and switch"
        cancelLabel="Keep editing"
        onConfirm={() => {
          if (pendingWorker !== undefined) setEmployeeId(pendingWorker);
          setPendingWorker(undefined);
        }}
      />
    </>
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
  onDirtyChange: (dirty: boolean) => void;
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
      <div className="week-dialog-body">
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

  if (query.isPending) {
    const workerName = props.employee?.name;
    return (
      <LoadingState
        label={
          workerName
            ? `Loading ${workerName}'s week`
            : "Loading worker week"
        }
      />
    );
  }
  if (!query.data)
    return (
      <ErrorState
        title="Could not load worker week"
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
  onDirtyChange,
}: {
  week: string;
  employeeId: number;
  employee?: Pick<Employee, "id" | "name" | "active_compensation">;
  projects: Pick<Project, "id" | "name">[];
  initialProjectId?: number;
  close: () => void;
  entries: Timesheet[];
  reload: () => Promise<Timesheet[]>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useOwnedAction(`${employeeId}:${week}`, timesheetResources);
  const recovery = useWriteRecovery(weekRecoveryKey(employeeId, week));
  const [persisted, setPersisted] = useState(entries);
  const [removed, setRemoved] = useState<number[]>([]);
  const [receipts, setReceipts] = useState<WeekReceipt[]>([]);
  const [needsReload, setNeedsReload] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyNote, setCopyNote] = useState<{
    tone: "success" | "info" | "error";
    text: string;
  }>();
  const [policyChangedNote, setPolicyChangedNote] = useState("");
  const [pinnedPolicyToken, setPinnedPolicyToken] = useState<string>();

  const orgFallback = standards(
    organization.meta_json,
    employee?.active_compensation,
  );
  const weekEndDate = weekDates(week, orgFallback)[6];
  const policyQuery = useQuery({
    queryKey: queryKey(
      context,
      "workforce-policy",
      role === "employee" ? "me" : employeeId,
      week,
      weekEndDate,
    ),
    queryFn: ({ signal }) =>
      role === "employee"
        ? workforcePolicyApi.mine(
            store.api,
            context,
            { date: week, endDate: weekEndDate },
            signal,
          )
        : workforcePolicyApi.effective(
            store.api,
            context,
            { employeeId, date: week, endDate: weekEndDate },
            signal,
          ),
    retry: false,
  });
  const s = policyQuery.data
    ? {
        daily: policyQuery.data.working_hours.standard_hours_per_day,
        weekly: policyQuery.data.working_hours.standard_hours_per_week,
        workWeekSchedule: policyQuery.data.workweek
          .schedule as typeof orgFallback.workWeekSchedule,
        weekStartDay: (policyQuery.data.workweek.week_start_day === 6
          ? 6
          : 0) as 0 | 6,
        workDays: policyQuery.data.workweek.work_days_of_week,
        maxDaily: policyQuery.data.safety_limits.max_daily,
        maxWeekly: policyQuery.data.safety_limits.max_weekly,
        maxEnforcement: (policyQuery.data.safety_limits.max_enforcement ===
        "admin_override"
          ? "admin_override"
          : "hard_block") as "hard_block" | "admin_override",
        allowRestDayLogging: policyQuery.data.safety_limits.allow_rest_day_logging,
        overtimeMode: (policyQuery.data.working_hours
          .overtime_calculation_mode === "weekly" ||
        policyQuery.data.working_hours.overtime_calculation_mode === "both"
          ? policyQuery.data.working_hours.overtime_calculation_mode
          : "daily") as "daily" | "weekly" | "both",
      }
    : orgFallback;
  const expectedPolicyToken =
    pinnedPolicyToken ?? policyQuery.data?.policy_token;
  useEffect(() => {
    if (policyQuery.data?.policy_token && pinnedPolicyToken === undefined) {
      setPinnedPolicyToken(policyQuery.data.policy_token);
    }
  }, [pinnedPolicyToken, policyQuery.data?.policy_token]);
  const policyUpdatedWhileOpen = Boolean(
    pinnedPolicyToken &&
      policyQuery.data?.policy_token &&
      policyQuery.data.policy_token !== pinnedPolicyToken,
  );
  const weekSchema = buildWeekFormSchema(
    s.maxEnforcement === "admin_override" && ["owner", "admin"].includes(role)
      ? 24
      : (s.maxDaily ?? 24),
  );
  const initial = buildRows(persisted, week, initialProjectId ?? null, s);
  const existingOverride = persisted
    .map((e) => {
      const ov =
        e.meta_json && typeof e.meta_json === "object"
          ? (e.meta_json as Record<string, unknown>).cap_override
          : undefined;
      return ov && typeof ov === "object"
        ? String((ov as Record<string, unknown>).reason ?? "")
        : "";
    })
    .find(Boolean) ?? "";
  const form = useForm<z.infer<typeof weekFormSchema>>({
    resolver: zodResolver(weekSchema),
    defaultValues: {
      notes: persisted[0]?.notes ?? "",
      overrideReason: existingOverride,
      rows: initial,
    },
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

  const sundayMultiplier = Number(employee?.active_compensation?.meta_json?.sunday_multiplier) || 0;
  const days = weekDates(week, s);
  const weekDayNames = dayNamesFor(s);
  const count = workingDays(s);
  const preview = previewWeek(rows, s);
  const maxDaily = Math.min(24, s.maxDaily ?? 24);
  const maxWeekly = s.maxWeekly ?? 0;
  const isAdminUser = ["owner", "admin"].includes(role);
  const overDailyCap =
    maxDaily < 24 && preview.days.some((d) => d > maxDaily + 1e-9);
  const overWeeklyCap = maxWeekly > 0 && preview.total > maxWeekly + 1e-9;
  const requiresOverrideReason =
    s.maxEnforcement === "admin_override" &&
    isAdminUser &&
    (overDailyCap || overWeeklyCap);

  const invalidStandards = s.daily < 0 || s.weekly < 0;
  const immutable = role === "viewer";
  const structureLocked = action.pending || immutable || needsReload;
  const inputsLocked = structureLocked || invalidStandards;

  // After a write the typed hours are already persisted (or retained in receipts), so only
  // genuinely unsaved edits make the dialog ask before closing.
  const isDirty = form.formState.isDirty;
  useEffect(() => {
    onDirtyChange(isDirty && !needsReload);
    return () => onDirtyChange(false);
  }, [isDirty, needsReload, onDirtyChange]);

  const restrictedIds = new Set(
    persisted
      .filter(
        (e) =>
          e.status === "LOCKED" ||
          Boolean(e.invoice_id) ||
          (!["owner", "admin"].includes(role) &&
            (e.status === "APPROVED" || e.status === "CLIENT_SIGNED")),
      )
      .map((e) => e.id),
  );
  const adminResetWarning =
    ["owner", "admin"].includes(role) &&
    persisted.some(
      (e) =>
        (e.status === "APPROVED" || e.status === "CLIENT_SIGNED") &&
        !e.invoice_id,
    );

  const restrictedCell = (r: number, d: number) => {
    const existing = rows[r]?.existing[d];
    return existing !== undefined && restrictedIds.has(existing.id);
  };

  const restrictedRow = (r: number) =>
    Object.values(rows[r]?.existing ?? {}).some((e) => restrictedIds.has(e.id));

  const copyLastWeek = async () => {
    const from = shiftDate(week, -7);
    setCopying(true);
    setCopyNote(undefined);
    try {
      const previous = await weekApiFor(role).list(store.api, context, {
        employee_id: employeeId,
        start_date: from,
        end_date: weekDates(from, s)[6],
      });
      if (!action.current()) return;
      const plan = planCopyWeek(rows, buildRows(previous, from, null, s), restrictedCell);
      for (const { row, projectId } of plan.retarget)
        form.setValue(`rows.${row}.projectId`, projectId, { shouldDirty: true });
      for (const { row, day, text } of plan.fills)
        form.setValue(`rows.${row}.hours.${day}`, text, { shouldDirty: true });
      if (plan.append.length) append(plan.append);
      const range = formatWeekRange(from);
      setCopyNote(
        plan.copied > 0
          ? {
              tone: "success",
              text: `Copied ${plan.copied} ${plan.copied === 1 ? "day" : "days"} from ${range}. Review the hours, then save.`,
            }
          : previous.some((e) => e.total_hours > 0)
            ? {
                tone: "info",
                text: `Nothing copied: the days worked in ${range} are already filled or locked.`,
              }
            : { tone: "info", text: `No hours were logged in ${range}.` },
      );
    } catch (e) {
      if (action.current())
        setCopyNote({
          tone: "error",
          text: `Last week could not be loaded: ${safeMessage(e)}`,
        });
    } finally {
      if (action.current()) setCopying(false);
    }
  };

  const load = async () => {
    try {
      const data = await reload();
      if (!action.current()) return false;
      setPersisted(data);
      setRemoved([]);
      form.reset({
        notes: data[0]?.notes ?? "",
        overrideReason: existingOverride,
        rows: buildRows(data, week, initialProjectId ?? null, s),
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
          if (!ops.length) {
            close();
            return;
          }
          setNeedsReload(true);
          recovery.recovery.begin();
          const overrideReason = v.overrideReason?.trim() || undefined;
          const {
            receipts: result,
            rejected,
            structuredDetail,
          } = await executeWeekAtomic(ops, (entries, deleteIds) =>
            weekApiFor(role).saveWeek(store.api, context, {
              employee_id: employeeId,
              week_start: week,
              entries,
              delete_ids: deleteIds,
              ...(overrideReason ? { override_reason: overrideReason } : {}),
              ...(expectedPolicyToken
                ? { expected_policy_token: expectedPolicyToken }
                : {}),
            }),
          );
          if (rejected) {
            // The server refused the whole week and wrote nothing: keep what was typed.
            recovery.recovery.clear();
            if (!action.current()) return;
            setNeedsReload(false);
            if (structuredDetail?.code === "POLICY_CHANGED") {
              setPolicyChangedNote(
                structuredDetail.message ||
                  "The working-hours policy changed while this dialog was open. Review the updated schedule before saving again.",
              );
              const refreshedPolicy = await policyQuery.refetch();
              if (refreshedPolicy.data?.policy_token) {
                setPinnedPolicyToken(refreshedPolicy.data.policy_token);
              }
            }
            if (structuredDetail?.date) {
              const dayIdx = days.indexOf(structuredDetail.date);
              const rowIdx =
                typeof structuredDetail.row_index === "number" &&
                structuredDetail.row_index >= 0 &&
                structuredDetail.row_index < rows.length
                  ? structuredDetail.row_index
                  : rows.findIndex((r) => Number(r.hours[dayIdx]) > 0);
              if (dayIdx >= 0 && rowIdx >= 0) {
                const cellName = `rows.${rowIdx}.hours.${dayIdx}` as const;
                form.setError(cellName, {
                  type: "server",
                  message: structuredDetail.message,
                });
                form.setFocus(cellName);
              }
            }
            action.setError(result[0]?.error ?? "The week could not be saved.");
            return;
          }
          recovery.recovery.settled(result);
          if (!action.current()) return;
          setReceipts(result);
          const refreshed = await load();
          if (refreshed && action.current() && !result.some((r) => !r.ok))
            close();
        });
      })}
      className="week-dialog-body"
    >
      <div className="week-toolbar">
        <Button
          variant="secondary"
          size="sm"
          disabled={inputsLocked || copying}
          onClick={() => void copyLastWeek()}
        >
          <Copy aria-hidden="true" />
          Copy last week
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={inputsLocked}
          onClick={() => {
            // Fill the first row with standard daily hours on every active working day, keeping rest days blank.
            for (let d = 0; d < 7; d++) {
              if (!restrictedCell(0, d)) {
                form.setValue(
                  `rows.0.hours.${d}`,
                  !isRestDay(d, s) ? String(s.daily) : "",
                  { shouldDirty: true, shouldValidate: true },
                );
              }
            }
          }}
        >
          Fill first row: {formatHours(s.daily)}{" "}
          {count === 1
            ? weekDayNames.find((_, i) => !isRestDay(i, s)) ?? weekDayNames[0]
            : `${weekDayNames[0]}–${weekDayNames.filter((_, i) => !isRestDay(i, s)).at(-1) ?? weekDayNames[count - 1]}`}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={inputsLocked}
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
          Clear all hours
        </Button>
      </div>

      {copyNote && <InlineAlert tone={copyNote.tone}>{copyNote.text}</InlineAlert>}

      {policyQuery.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge tone="neutral">
            {policyQuery.data.working_hours.source_label ||
              policyQuery.data.working_hours.source}
          </Badge>
          <span className="text-secondary">
            {policyQuery.data.working_hours.standard_hours_per_day}h/day ·{" "}
            {policyQuery.data.working_hours.standard_hours_per_week}h/wk (
            {policyQuery.data.working_hours.overtime_calculation_mode} overtime)
          </span>
        </div>
      )}
      {policyQuery.data?.mixed_versions && (
        <InlineAlert tone="warning">
          This week spans multiple business default policy versions. Saving is
          blocked until transition-week rules are defined.
        </InlineAlert>
      )}
      {policyQuery.isError && (
        <InlineAlert tone="error">
          Effective working-hours policy could not load. Your entered hours are
          preserved; retry before saving.
          {policyQuery.error instanceof Error && policyQuery.error.message
            ? ` (${policyQuery.error.message})`
            : null}{" "}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void policyQuery.refetch()}
          >
            Retry policy
          </Button>
        </InlineAlert>
      )}
      {policyUpdatedWhileOpen && !policyChangedNote && (
        <InlineAlert tone="warning" title="Policy updated">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              The effective working-hours policy changed while this dialog was
              open. Your entered hours are preserved; review before saving.
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                if (policyQuery.data?.policy_token) {
                  setPinnedPolicyToken(policyQuery.data.policy_token);
                }
              }}
            >
              Review updated policy
            </Button>
          </div>
        </InlineAlert>
      )}
      {policyChangedNote && (
        <InlineAlert tone="warning" title="Policy changed">
          {policyChangedNote}
        </InlineAlert>
      )}

      {sundayMultiplier > 0 && (
        <InlineAlert tone="info">
          Sunday hours for this worker are paid at {sundayMultiplier}× instead of
          regular or overtime pay.
        </InlineAlert>
      )}

      {restrictedIds.size > 0 && (
        <InlineAlert>
          Locked, billed, and approved or client-signed entries restricted to
          administrators remain unchanged. Other hours can be edited.
        </InlineAlert>
      )}
      {adminResetWarning && (
        <InlineAlert tone="warning">
          Editing unbilled approved or client-signed entries resets them to
          Draft and clears approval and client signature on save.
        </InlineAlert>
      )}

      {invalidStandards && (
        <InlineAlert tone="error">
          Workweek settings must be nonnegative. Correct organization settings
          before saving.
        </InlineAlert>
      )}

      <WeekGrid
        form={form}
        fields={fields}
        rows={rows}
        days={days}
        standards={s}
        projects={projects}
        preview={preview}
        locked={structureLocked}
        inputsLocked={inputsLocked}
        restrictedCell={restrictedCell}
        restrictedRow={restrictedRow}
        onAddRow={() => append(emptyRow())}
        onAppendRows={(newRows) => append(newRows)}
        onRemoveRow={(r) => {
          setRemoved((ids) => [
            ...ids,
            ...Object.values(rows[r]!.existing).map((e) => e.id),
          ]);
          remove(r);
        }}
      />

      <div className="form-field">
        <label htmlFor="week-notes" className="field-label">
          Work Description / Notes (Optional)
        </label>
        <Textarea
          id="week-notes"
          {...form.register("notes")}
          rows={2}
          aria-describedby="week-notes-hint"
        />
        <p id="week-notes-hint" className="field-hint">
          Saved on every day entered in this week for this worker.
        </p>
      </div>

      <Receipts receipts={receipts} />
      {needsReload && (
        <Button disabled={action.pending} onClick={() => void load()}>
          Reload persisted rows
        </Button>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      {requiresOverrideReason && (
        <div className="form-field">
          <label htmlFor="week-override-reason" className="field-label">
            Cap Override Reason (Required above{" "}
            {overDailyCap ? `${maxDaily}h/day` : `${maxWeekly}h/week`})
          </label>
          <Input
            id="week-override-reason"
            placeholder="e.g. Emergency concrete pour or approved client deadline"
            {...form.register("overrideReason")}
          />
          <p className="field-hint">
            Logged to the compliance audit trail and flagged in Payroll exports.
          </p>
        </div>
      )}

      <div className="week-footer">
        <div className="week-footer-meta">
          <p className="week-footer-total">
            Total <strong>{formatHours(preview.total)}</strong>
            {preview.overtime > 0 && (
              <span className="field-hint">
                {" "}
                ({formatHours(preview.regular)} regular +{" "}
                {formatHours(preview.overtime)} overtime)
              </span>
            )}
          </p>
          <div className="week-footer-caps">
            <Badge tone="neutral">
              {policyQuery.isError
                ? "Policy unavailable"
                : scheduleSummaryLabel(s)}
            </Badge>
            {(overDailyCap || overWeeklyCap) && (
              <Badge tone="warning">
                {s.maxEnforcement === "admin_override" && isAdminUser
                  ? "Requires cap override reason"
                  : "Exceeds configured hour cap"}
              </Badge>
            )}
          </div>
        </div>
        <div className="week-footer-actions">
          <DialogClose>
            <Button variant="secondary" disabled={action.pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            pending={action.pending}
            disabled={
              immutable ||
              needsReload ||
              invalidStandards ||
              policyQuery.isPending ||
              policyQuery.isError ||
              Boolean(policyQuery.data?.mixed_versions)
            }
          >
            <Check aria-hidden="true" />
            Save Timesheet
          </Button>
        </div>
      </div>
    </form>
  );
}
