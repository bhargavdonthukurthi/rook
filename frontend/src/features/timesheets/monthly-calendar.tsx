import { DataTable, DateText, ErrorState, LoadingState, statusLabel, tableAmountColumn, tableTokenColumn } from "../../design-system";
import { formatHours } from "../../domain/number-format";
import { isRestDate, sumHours, type Standards, type Timesheet } from "./model";
import { leaveLabel, leaveOn, type Leave } from "./leave-model";
import type { MonthlyEmployeeRow } from "./monthly-model";

/** The status that matters most for one day when several entries share it: what still needs action wins. */
const STATUS_PRIORITY = ["SUBMITTED", "REJECTED", "DRAFT", "APPROVED", "LOCKED"];
const dayStatus = (entries: readonly Timesheet[]) =>
  STATUS_PRIORITY.find((s) => entries.some((e) => e.status === s)) ?? "";

type Day = { date: string; day: number; weekday: string; rest: boolean };

function monthDays(month: string, end: string, s: Standards): Day[] {
  const last = Number(end.slice(8));
  return Array.from({ length: last }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`;
    const index = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    return {
      date,
      day: i + 1,
      weekday: ["M", "T", "W", "T", "F", "S", "S"][index]!,
      rest: isRestDate(date, s),
    };
  });
}

export function MonthlyDayTotals({ month, monthEnd, standards, rows }: {
  month: string;
  monthEnd: string;
  standards: Standards;
  rows: readonly MonthlyEmployeeRow[];
}) {
  const totals = monthDays(month, monthEnd, standards).map(({ date }) => ({
    date,
    hours: sumHours(rows.flatMap((row) =>
      row.entries.filter((entry) => entry.work_date === date).map((entry) => entry.total_hours),
    )),
  }));
  return (
    <details>
      <summary>Daily totals for all employees</summary>
      <DataTable<(typeof totals)[number]>
        label="Daily totals for all employees"
        mode="client"
        variant="embedded"
        pageSize={31}
        data={totals}
        getRowId={(row) => row.date}
        columns={[
          tableTokenColumn({ accessorKey: "date", header: "Date", cell: ({ row }) => <DateText value={row.original.date} /> }),
          tableAmountColumn({ accessorKey: "hours", header: "Recorded hours", cell: ({ row }) => formatHours(row.original.hours) }),
        ]}
      />
    </details>
  );
}

/**
 * Whole month on one screen: a row per employee, a column per day. Colour shows whether the standard
 * day was met (green), partly worked (blue) or exceeded with overtime (amber); the dot shows the status
 * that still needs action. Every cell also carries its figures as text, so colour is never the only cue.
 */
export function MonthlyCalendar({
  month,
  monthEnd,
  today,
  standards,
  rows,
  leaves = [],
  loading,
  error,
  onRetry,
  onOpen,
  onOpenDate,
}: {
  month: string;
  monthEnd: string;
  today: string;
  standards: Standards;
  rows: readonly MonthlyEmployeeRow[];
  leaves?: readonly Leave[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onOpen: (row: MonthlyEmployeeRow) => void;
  onOpenDate?: (row: MonthlyEmployeeRow, date: string) => void;
}) {
  if (loading) return <LoadingState label="Loading month" rows={5} />;
  if (error) return <ErrorState title="Month could not load" description={error} onRetry={onRetry} />;
  const days = monthDays(month, monthEnd, standards);
  return (
    <section className="month-grid-card" aria-label="Month at a glance">
      <ul className="month-legend" aria-label="How to read the month">
        <li><span className="month-swatch is-full" aria-hidden="true" /> Standard day met</li>
        <li><span className="month-swatch is-part" aria-hidden="true" /> Part day</li>
        <li><span className="month-swatch is-overtime" aria-hidden="true" /> Overtime</li>
        <li><span className="month-swatch is-leave" aria-hidden="true" /> Leave</li>
        <li><span className="month-swatch is-missing" aria-hidden="true" /> No hours on a working day</li>
        <li><span className="month-dot dot-SUBMITTED" aria-hidden="true" /> Awaiting approval</li>
        <li><span className="month-dot dot-REJECTED" aria-hidden="true" /> Rejected</li>
        <li><span className="month-dot dot-DRAFT" aria-hidden="true" /> Draft</li>
      </ul>
      <div className="month-grid-scroll">
        {/* Documented specialised region (design-standard §7), like the week-entry grid: a dense day matrix. */}
        {/* eslint-disable-next-line local/feature-policy */}
        <table className="month-grid">
          <caption className="sr-only">Hours per employee per day for the month</caption>
          <thead>
            <tr>
              <th scope="col" className="month-name">Employee</th>
              {days.map((d) => (
                <th
                  key={d.date}
                  scope="col"
                  className={`month-day${d.rest ? " is-rest" : ""}${d.date === today ? " is-today" : ""}`}
                  aria-label={d.date}
                >
                  <span className="month-weekday" aria-hidden="true">{d.weekday}</span>
                  <span>{d.day}</span>
                </th>
              ))}
              <th scope="col" className="month-total">Total</th>
              <th scope="col" className="month-total">OT</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.employeeId}>
                <th scope="row" className="month-name">
                  {/* eslint-disable-next-line local/feature-policy */}
                  <button
                    type="button"
                    className="month-name-button"
                    aria-label={`Open month for ${row.name}`}
                    onClick={() => onOpen(row)}
                  >
                    {row.name}
                  </button>
                </th>
                {days.map((d) => {
                  const entries = row.entries.filter((e) => e.work_date === d.date);
                  const hours = sumHours(entries.map((e) => e.total_hours));
                  const ot = sumHours(entries.map((e) => e.overtime_hours));
                  const status = dayStatus(entries);
                  const leave = hours <= 0 ? leaveOn(leaves, row.employeeId, d.date) : undefined;
                  const missing = hours <= 0 && !leave && !d.rest && d.date < today;
                  const level =
                    leave ? "is-leave"
                    : missing ? "is-missing"
                    : hours <= 0 ? (d.rest ? "is-rest" : "is-empty")
                    : ot > 0 ? "is-overtime"
                    : hours >= standards.daily ? "is-full"
                    : "is-part";
                  const clickable = hours > 0 || (missing && !!onOpenDate);
                  return (
                    <td
                      key={d.date}
                      className={`month-cell ${level}${d.date === today ? " is-today" : ""}`}
                      title={
                        hours > 0
                          ? `${row.name}, ${d.date}: ${formatHours(hours)}${ot > 0 ? ` (${formatHours(ot)} overtime)` : ""}, ${statusLabel("timesheet", status)}`
                          : missing
                            ? `${row.name}, ${d.date}: No hours logged (click to log week)`
                            : undefined
                      }
                      onClick={
                        clickable
                          ? () =>
                              onOpenDate && hours <= 0
                                ? onOpenDate(row, d.date)
                                : onOpen(row)
                          : undefined
                      }
                    >
                      {hours > 0 ? (
                        <>
                          <span aria-hidden="true">{formatHours(hours).replace(/\s*h$/, "")}</span>
                          <span className="sr-only">
                            {`${formatHours(hours)}${ot > 0 ? `, ${formatHours(ot)} overtime` : ""}, ${statusLabel("timesheet", status)}`}
                          </span>
                          {status && status !== "APPROVED" && status !== "LOCKED" && (
                            <span className={`month-dot dot-${status}`} aria-hidden="true" />
                          )}
                        </>
                      ) : leave ? (
                        <span className="sr-only">{leaveLabel(leave)}</span>
                      ) : (
                        <span className="sr-only">{missing ? "No hours logged" : "No hours"}</span>
                      )}
                    </td>
                  );
                })}
                <td className="month-total">{formatHours(row.total)}</td>
                <td className={`month-total${row.overtime > 0 ? " is-overtime-text" : ""}`}>
                  {row.overtime > 0 ? formatHours(row.overtime) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="field-hint">
        Select a name or a coloured day to review that employee&apos;s entries.
      </p>
    </section>
  );
}
