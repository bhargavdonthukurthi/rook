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
  Dialog,
  Button,
  RHFField,
  RHFSelect,
  RHFTextarea,
  FormField,
  Select,
  LoadingState,
  ErrorState,
  InlineAlert,
} from "../../design-system";
import { FormPage } from "../../layouts";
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
export function Receipts({
  receipts,
}: {
  receipts: readonly (WeekReceipt | RecoveryReceipt)[];
}) {
  if (!receipts.length) return null;
  return (
    <div role="status">
      <p>
        {receipts.some((r) => !r.ok)
          ? "Some entries failed. Persisted rows are reloaded; re-enter only missing changes."
          : "Every entry completed."}
      </p>
      <ul>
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
      title="Weekly timesheet"
      description="Log hours across projects. Individual entries save separately."
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <FormField label="Worker">
        <Select
          value={employeeId || ""}
          onChange={(e) => setEmployeeId(Number(e.target.value))}
        >
          <option value="">Select worker</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Select>
      </FormField>
      {employeeId ? (
        <LoadEditor
          key={`${context.sessionKey}:${context.generation}:${context.orgId}:${week}:${employeeId}`}
          week={week}
          employeeId={employeeId}
          employee={employees.find((e) => e.id === employeeId)}
          projects={projects}
          initialProjectId={initialProjectId}
          close={close}
        />
      ) : (
        <InlineAlert>
          No selectable workers. Enable Employees to load the roster, or use a
          worker already present in this week.
        </InlineAlert>
      )}
    </Dialog>
  );
}
function LoadEditor(props: {
  week: string;
  employeeId: number;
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
  // A fresh successful read admits this editor once; later saves keep it mounted for receipts.
  if (!ready && !recovery.state.required && query.data && !query.error)
    setReady(true);
  if (!ready)
    return (
      <>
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
      </>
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
  const { store } = useAuth(),
    { context, organization, role } = useWorkspace();
  const action = useOwnedAction(`${employeeId}:${week}`, timesheetResources);
  const recovery = useWriteRecovery(weekRecoveryKey(employeeId, week));
  const [persisted, setPersisted] = useState(entries),
    [removed, setRemoved] = useState<number[]>([]),
    [receipts, setReceipts] = useState<WeekReceipt[]>([]),
    [needsReload, setNeedsReload] = useState(false);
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
  const rows = form.watch("rows").map((r) => ({
    ...r,
    existing: initial.find((old) => old.key === r.key)?.existing ?? {},
  })) as WeekRow[];
  const s = standards(organization.meta_json, employee?.active_compensation),
    days = weekDates(week),
    count = workingDays(s),
    preview = previewWeek(rows, s);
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
  return (
    <FormPage
      title="Weekly hours"
      unsaved={form.formState.isDirty}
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
      saveActions={
        <>
          <Button
            type="submit"
            pending={action.pending}
            disabled={immutable || needsReload || invalidStandards}
          >
            Save timesheet
          </Button>
          <Button variant="secondary" disabled={action.pending} onClick={close}>
            Cancel
          </Button>
        </>
      }
    >
      {restrictedIds.size > 0 && (
        <InlineAlert>
          Locked entries and approved entries restricted to administrators
          remain unchanged. Other hours can be edited. Restricted hours still
          count toward quotas.
        </InlineAlert>
      )}
      {invalidStandards ? (
        <InlineAlert tone="error">
          Workweek settings must be nonnegative. Correct organization settings
          before saving.
        </InlineAlert>
      ) : null}
      <fieldset
        disabled={
          action.pending || immutable || needsReload || invalidStandards
        }
        className="field-stack"
      >
        <div className="page-actions">
          <Button
            variant="secondary"
            onClick={() => {
              for (let d = 0; d < 7; d++)
                if (!restrictedCell(0, d))
                  form.setValue(
                    `rows.0.hours.${d}`,
                    d < count ? String(s.daily) : "",
                    { shouldDirty: true },
                  );
            }}
          >
            Quick fill {s.daily}h{" "}
            {count === 1 ? "Mon" : `Mon–${dayNames[count - 1]}`}
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              rows.forEach((_, r) =>
                days.forEach(
                  (__, d) =>
                    !restrictedCell(r, d) &&
                    form.setValue(`rows.${r}.hours.${d}`, "", {
                      shouldDirty: true,
                    }),
                ),
              )
            }
          >
            Clear hours
          </Button>
          <span>
            {s.daily}h/day · {s.weekly}h/week · {count} working days
          </span>
        </div>
        {fields.map((field, r) => (
          <section className="detail-panel" key={field.fieldId}>
            <RHFSelect
              control={form.control}
              name={`rows.${r}.projectId`}
              label={`Row ${r + 1} project`}
              disabled={restrictedRow(r)}
              hint={
                restrictedRow(r)
                  ? "Project is retained because this row contains restricted entries."
                  : undefined
              }
              options={[
                { value: "", label: "General / Overhead" },
                ...projects.map((p) => ({
                  value: String(p.id),
                  label: p.name,
                })),
              ]}
              onValueChange={(v) =>
                form.setValue(`rows.${r}.projectId`, v ? Number(v) : null, {
                  shouldDirty: true,
                })
              }
            />
            <div className="metric-grid">
              {days.map((date, d) => (
                <RHFField
                  key={date}
                  control={form.control}
                  name={`rows.${r}.hours.${d}`}
                  label={`Row ${r + 1} ${dayNames[d]} hours`}
                  hint={`${date}${d >= count ? " · Rest day" : ""}`}
                  inputProps={{
                    inputMode: "decimal",
                    disabled: restrictedCell(r, d),
                  }}
                />
              ))}
            </div>
            <p>
              Project total:{" "}
              {rows[r]?.hours.reduce((n, h) => n + (Number(h) || 0), 0)}h
            </p>
            <Button
              variant="ghost"
              disabled={restrictedRow(r)}
              onClick={() => {
                if (rows.length === 1) {
                  days.forEach((_, d) =>
                    form.setValue(`rows.${r}.hours.${d}`, "", {
                      shouldDirty: true,
                    }),
                  );
                  return;
                }
                setRemoved((ids) => [
                  ...ids,
                  ...Object.values(rows[r]!.existing).map((e) => e.id),
                ]);
                remove(r);
              }}
            >
              Remove project row {r + 1}
            </Button>
          </section>
        ))}
        <Button variant="secondary" onClick={() => append(emptyRow())}>
          Add project row
        </Button>
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Work description / notes"
        />
      </fieldset>
      {!invalidStandards && (
        <p aria-live="polite">
          Preview: Total {preview.total}h · Regular {preview.regular}h ·
          Overtime {preview.overtime}h
        </p>
      )}
      <p className="text-secondary">
        Daily totals:{" "}
        {preview.days.map((h, i) => `${dayNames[i]} ${h}h`).join(" · ")}
      </p>
      {s.weekly === 0 && (
        <InlineAlert>
          With a zero weekly threshold, preview can show regular hours while
          saving allocates all hours to overtime.
        </InlineAlert>
      )}
      <Receipts receipts={receipts} />
      {needsReload && (
        <Button disabled={action.pending} onClick={() => void load()}>
          Reload persisted rows
        </Button>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
    </FormPage>
  );
}
