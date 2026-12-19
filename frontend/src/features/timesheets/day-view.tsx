import { useSearchParams } from "react-router-dom";
import {
  Badge,
  Button,
  ButtonGroup,
  DataTable,
  StatusBadge,
  readTableState,
  writeTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { Pencil } from "lucide-react";
import { useWorkspace } from "../../app/workspace-context";
import { leaveLabel, leaveOn, type Leave } from "./leave-model";
import { formatHours } from "../../domain/number-format";
import {
  dayNamesFor,
  formatDayHeading,
  formatShortDate,
  hasCapOverride,
  hasSignatureWaived,
  isRestDay,
  sumHours,
  weeklyStatus,
  type Standards,
  type Timesheet,
} from "./model";

/** A worker and the week's entries; the weekly grid's rows satisfy this shape. */
export type DayWorker = {
  employee_id: number;
  employee_name: string;
  entries: Timesheet[];
};

type DayRow = DayWorker & {
  key: string;
  day: Timesheet[];
  hours: number;
  overtime: number;
  state: "logged" | "leave" | "missing" | "rest" | "none";
  leave?: Leave;
};

type Props = {
  summaryOnly?: boolean;
  dates: readonly string[];
  dayIndex: number;
  onDayIndex: (index: number) => void;
  today: string;
  workers: readonly DayWorker[];
  leaves: readonly Leave[];
  standards: Standards;
  canEditWorker: (worker: DayWorker) => boolean;
  onEdit: (employeeId: number) => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
};

/** One day for the whole team: who logged what, and who still has to. */
export function DayView({
  summaryOnly,
  dates,
  dayIndex,
  onDayIndex,
  today,
  workers,
  leaves,
  standards,
  canEditWorker,
  onEdit,
  loading,
  error,
  onRetry,
}: Props) {
  const { context } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const rawFilter = params.get("dayFilter");
  const dayFilter = rawFilter && ["missing", "logged", "leave", "submitted"].includes(rawFilter) ? rawFilter : "all";
  const setDayFilter = (value: string) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value === "all") next.delete("dayFilter");
    else next.set("dayFilter", value);
    return next;
  }, { replace: true });
  const date = dates[dayIndex]!;
  const rest = isRestDay(dayIndex, standards);
  const weekDayNames = dayNamesFor(standards);
  const rows: DayRow[] = workers.map((w) => {
    const day = w.entries.filter((e) => e.work_date === date);
    const hours = sumHours(day.map((e) => e.total_hours));
    const leave = leaveOn(leaves, w.employee_id, date);
    return {
      leave,
      ...w,
      key: String(w.employee_id),
      day,
      hours,
      overtime: sumHours(day.map((e) => e.overtime_hours)),
      state:
        hours > 0
          ? "logged"
          : leave
            ? "leave"
            : rest
              ? "rest"
              : date <= today
                ? "missing"
                : "none",
    };
  });
  // Whoever still owes hours comes first, then the rest alphabetically.
  rows.sort(
    (a, b) =>
      Number(b.state === "missing") - Number(a.state === "missing") ||
      a.employee_name.toLowerCase().localeCompare(b.employee_name.toLowerCase()),
  );
  const logged = rows.filter((r) => r.state === "logged");
  const missing = rows.filter((r) => r.state === "missing");
  const onLeave = rows.filter((r) => r.state === "leave");
  const submitted = rows.filter((r) =>
    r.day.some((e) => e.status === "SUBMITTED"),
  );
  const filteredRows =
    dayFilter === "all"
      ? rows
      : dayFilter === "missing"
        ? missing
        : dayFilter === "logged"
          ? logged
          : dayFilter === "leave"
            ? onLeave
            : submitted;

  const dayPicker = (
    <ButtonGroup label="Day of the week">
      {dates.map((d, i) => (
        <Button
          key={d}
          variant="secondary"
          size="sm"
          aria-pressed={i === dayIndex}
          aria-label={formatDayHeading(d, i, standards)}
          onClick={() => onDayIndex(i)}
        >
          {weekDayNames[i]} {Number(d.slice(8, 10))}
        </Button>
      ))}
    </ButtonGroup>
  );
  if (summaryOnly) {
    const overtime = sumHours(rows.map((r) => r.overtime));
    return (
      <section aria-label="Daily roster summary" className="timesheets-day-view">
        <h2>Daily roster summary</h2>
        {dayPicker}
        <p className="timesheets-day-summary" role="status">
          {formatDayHeading(date, dayIndex, standards)}: {logged.length}{" "}
          {logged.length === 1 ? "worker" : "workers"} logged{" "}
          {formatHours(sumHours(rows.map((r) => r.hours)))}
          {overtime > 0 && <>, including {formatHours(overtime)} of overtime</>}
          {onLeave.length > 0 && <>. {onLeave.length} on leave</>}
          {missing.length > 0 && <>. {missing.length} still to log.</>}
          {rest && logged.length === 0 && <> A rest day.</>}
        </p>
      </section>
    );
  }
  return (
    <div className="timesheets-day-view">
      <div className="timesheets-day-bar">
        {dayPicker}
        <ButtonGroup label="Filter day roster">
          {(
            [
              ["all", `All (${rows.length})`],
              ["missing", `Missing (${missing.length})`],
              ["logged", `Logged (${logged.length})`],
              ["leave", `Leave (${onLeave.length})`],
              ["submitted", `Submitted (${submitted.length})`],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              variant="secondary"
              size="sm"
              aria-pressed={dayFilter === key}
              onClick={() => setDayFilter(key)}
            >
              {label}
            </Button>
          ))}
        </ButtonGroup>
      </div>
      <DataTable<DayRow>
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "timesheets.day" }}
          state={readTableState(params, "dayTable")}
          onStateChange={(next) => setParams((current) => writeTableState(current, next, "dayTable"), { replace: true })}
          mode="client"
          label="Daily timesheets"
          data={filteredRows}
          getRowId={(r) => r.key}
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyTitle="No workers"
          emptyDescription={`No workers to show for ${formatShortDate(date)}.`}
          columns={[
            tableTextColumn({
              accessorKey: "employee_name",
              enableHiding: false,
              header: "Worker",
            }),
            tableTextColumn({
              id: "projects",
              header: "Projects",
              accessorFn: (r: DayRow) =>
                r.day
                  .map(
                    (e) =>
                      `${e.project_name || "General / Overhead"} ${formatHours(e.total_hours)}`,
                  )
                  .join(", "),
              cell: ({ row }) =>
                row.original.day.length ? (
                  <span>
                    {row.original.day
                      .map(
                        (e) =>
                          `${e.project_name || "General / Overhead"} ${formatHours(e.total_hours)}`,
                      )
                      .join(", ")}
                  </span>
                ) : (
                  <span className="timesheets-rest-empty">—</span>
                ),
            }),
            tableAmountColumn<DayRow>({
              id: "hours",
              header: "Hours",
              accessorFn: (r) => r.hours,
              cell: ({ row }) => (
                <span
                  className={
                    row.original.overtime > 0
                      ? "timesheets-num timesheets-chip is-overtime"
                      : "timesheets-num"
                  }
                >
                  {row.original.hours > 0 ? formatHours(row.original.hours) : "—"}
                  {row.original.overtime > 0 && (
                    <span className="sr-only"> (includes overtime)</span>
                  )}
                </span>
              ),
            }),
            tableTokenColumn<DayRow>({
              id: "status",
              header: "Status",
              cell: ({ row }) => {
                const r = row.original;
                const override = r.day.map((e) => hasCapOverride(e)).find(Boolean);
                const waived = r.day.map((e) => hasSignatureWaived(e)).find(Boolean);
                if (r.state === "logged")
                  return (
                    <span className="timesheets-state">
                      <StatusBadge domain="timesheet" value={weeklyStatus(r.day)} />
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
                if (r.state === "missing")
                  return <span className="timesheets-chip is-missing">Missing</span>;
                if (r.state === "leave")
                  return (
                    <span className="timesheets-chip is-leave">
                      {leaveLabel(r.leave!)}
                    </span>
                  );
                return (
                  <span className="field-hint">
                    {r.state === "rest" ? "Rest day" : "Not due yet"}
                  </span>
                );
              },
            }),
            tableTokenColumn<DayRow>(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) =>
                  canEditWorker(row.original) ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Edit ${row.original.employee_name} ${weekDayNames[dayIndex]}`}
                      onClick={() => onEdit(row.original.employee_id)}
                    >
                      <Pencil aria-hidden="true" />
                      {row.original.state === "logged" ? "Edit" : "Log"}
                    </Button>
                  ) : null,
              },
              "actions",
            ),
          ]}
        />
    </div>
  );
}
