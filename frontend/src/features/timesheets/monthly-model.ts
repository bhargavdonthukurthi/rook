import type { Employee } from "../employees/public";
import { countWorkdays } from "./leave-model";
import { sumHours, type Standards, type Timesheet } from "./model";
export type MonthlyEmployeeRow = {
  employeeId: number;
  name: string;
  entries: Timesheet[];
  regular: number;
  overtime: number;
  total: number;
  statusCounts: Record<string, number>;
};
/**
 * Prorated expected working hours for a worker in a month: bounds workdays to
 * `[max(monthStart, joining_date), min(monthEnd, leaving_date)]`.
 */
export function expectedHoursForWorker(
  employee: Pick<Employee, "joining_date" | "leaving_date"> | undefined,
  monthStart: string,
  monthEnd: string,
  s: Standards,
): number {
  const joined = employee?.joining_date?.slice(0, 10) ?? "";
  const left = employee?.leaving_date?.slice(0, 10) ?? "";
  const effectiveStart =
    joined && joined > monthStart ? joined : monthStart;
  const effectiveEnd = left && left < monthEnd ? left : monthEnd;
  if (effectiveStart > effectiveEnd) return 0;
  return sumHours([countWorkdays(effectiveStart, effectiveEnd, s) * s.daily]);
}
export function monthRange(month: string): { start: string; end: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new Error("Use a valid month (YYYY-MM).");
  const [year, index] = month.split("-").map(Number);
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCFullYear(year!, index!, 0);
  return { start: `${month}-01`, end: end.toISOString().slice(0, 10) };
}
export function buildMonthlyRoster(
  employees: readonly Employee[],
  entries: readonly Timesheet[],
): MonthlyEmployeeRow[] {
  const rows = new Map<number, MonthlyEmployeeRow>();
  const create = (employeeId: number, name: string): MonthlyEmployeeRow => ({
    employeeId,
    name,
    entries: [],
    regular: 0,
    overtime: 0,
    total: 0,
    statusCounts: {},
  });
  for (const employee of employees)
    if (!rows.has(employee.id))
      rows.set(employee.id, create(employee.id, employee.name));
  for (const entry of entries) {
    let row = rows.get(entry.employee_id);
    if (!row) {
      row = create(
        entry.employee_id,
        entry.employee_name || `Employee #${entry.employee_id}`,
      );
      rows.set(entry.employee_id, row);
    }
    row.entries.push(entry);
    Object.defineProperty(row.statusCounts, entry.status, {
      value:
        (Object.hasOwn(row.statusCounts, entry.status)
          ? row.statusCounts[entry.status]!
          : 0) + 1,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  // Integer-scaled sums keep float noise out of every displayed total.
  for (const row of rows.values()) {
    row.regular = sumHours(row.entries.map((entry) => entry.regular_hours));
    row.overtime = sumHours(row.entries.map((entry) => entry.overtime_hours));
    row.total = sumHours(row.entries.map((entry) => entry.total_hours));
  }
  return [...rows.values()];
}
export function submittedEntryIds(
  rows: readonly MonthlyEmployeeRow[],
  selectedIds: readonly number[],
): number[] {
  const selected = new Set(selectedIds);
  return [
    ...new Set(
      rows
        .filter((row) => selected.has(row.employeeId))
        .flatMap((row) =>
          row.entries
            .filter((entry) => entry.status === "SUBMITTED")
            .map((entry) => entry.id),
        ),
    ),
  ];
}
