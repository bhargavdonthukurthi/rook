import { z } from "zod";
import { idSchema } from "../../api/contracts";
import { metadataSchema, rowText, rowNumber } from "../../api/resource-schemas";
import { dateOnlySchema } from "../../domain/dates";
import type { TimesheetPayload } from "../../api/generated";
const minor = z.number().int().safe();
const flag = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .default(false)
  .transform((v) => v === true || v === 1);
export const timesheetSchema = z.object({
  id: idSchema,
  org_id: idSchema.optional(),
  employee_id: idSchema,
  project_id: idSchema.nullish(),
  contract_id: idSchema.nullish(),
  invoice_id: idSchema.nullish(),
  work_date: z.string(),
  total_hours: rowNumber,
  regular_hours: rowNumber,
  overtime_hours: rowNumber,
  is_billable: flag,
  billing_category: rowText,
  billing_rate_minor: minor.nullish(),
  billing_overtime_rate_minor: minor.nullish(),
  billable_amount_minor: minor.default(0),
  cost_amount_minor: minor.nullish(),
  cost_rate_minor: minor.nullish(),
  cost_overtime_rate_minor: minor.nullish(),
  status: z.string().default("DRAFT"),
  notes: rowText,
  location: rowText,
  rejection_reason: rowText,
  start_time: z.string().nullish(),
  end_time: z.string().nullish(),
  break_minutes: rowNumber,
  employee_name: rowText,
  employee_code: rowText,
  project_name: rowText,
  worker_type: rowText,
  currency: rowText,
  meta_json: metadataSchema,
});
export const timesheetSummarySchema = z.object({
  entries_count: minor,
  total_hours: rowNumber,
  regular_hours: rowNumber,
  overtime_hours: rowNumber,
  billable_hours: rowNumber,
  non_billable_hours: rowNumber,
  billable_amount_minor: minor,
  cost_amount_minor: minor.nullish(),
  status_breakdown: z.record(z.string(), minor),
});
export type Timesheet = z.infer<typeof timesheetSchema>;
export type Standards = { daily: number; weekly: number };
export function standards(
  meta: Record<string, unknown>,
  comp?: {
    standard_hours_per_day?: number;
    standard_hours_per_week?: number;
  } | null,
): Standards {
  const numeric = (key: string, fallback: number) =>
    typeof meta[key] === "number" && Number.isFinite(meta[key])
      ? (meta[key] as number)
      : fallback;
  return {
    daily:
      (comp?.standard_hours_per_day ?? 0) > 0
        ? comp!.standard_hours_per_day!
        : numeric("standard_hours_per_day", 8),
    weekly:
      (comp?.standard_hours_per_week ?? 0) > 0
        ? comp!.standard_hours_per_week!
        : numeric("standard_hours_per_week", 40),
  };
}
export function workingDays(s: Standards) {
  return s.daily <= 0
    ? 5
    : Math.max(1, Math.min(7, Math.floor(s.weekly / s.daily + 0.5)));
}
/** Weekdays are 0-based from Monday. Days at or after the working-day count are the organization's rest days. */
export function isRestDay(index: number, s: Standards): boolean {
  return index >= workingDays(s);
}
export function shiftDate(date: string, days: number): string {
  dateOnlySchema.parse(date);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function weekDates(date: string): string[] {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = shiftDate(date, -((day + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDate(monday, i));
}
export const dayNames = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
] as const;
const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
/** "12 Oct": locale-free so grid headings and dialog subtitles read the same everywhere. */
export function formatShortDate(date: string): string {
  dateOnlySchema.parse(date);
  return `${Number(date.slice(8, 10))} ${monthNames[Number(date.slice(5, 7)) - 1]}`;
}
/** Column heading for one weekday of a week, e.g. "Mon 12 Oct". */
export function formatDayHeading(date: string, index: number): string {
  return `${dayNames[index]} ${formatShortDate(date)}`;
}
const HOURS_SCALE = 10_000;
/**
 * Hours are summed as integers of 1/10,000 h so float noise (0.1 + 0.2) never reaches the screen
 * and quarter hours stay exact.
 */
export function sumHours(values: readonly number[]): number {
  return (
    values.reduce((n, v) => n + Math.round(v * HOURS_SCALE), 0) / HOURS_SCALE
  );
}
/**
 * Parses one grid cell. Blank is 0 hours; `7.5` and `7:30` (HH:MM) are accepted; anything else is
 * invalid (null). The 0-24 range check stays with the callers.
 */
export function parseHours(text: string | undefined): number | null {
  const value = (text ?? "").trim();
  if (value === "") return 0;
  if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return Number(value);
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(value);
  if (clock)
    return (
      Math.round((Number(clock[1]) + Number(clock[2]) / 60) * HOURS_SCALE) /
      HOURS_SCALE
    );
  return null;
}
export type WeekRow = {
  key: string;
  projectId: number | null;
  hours: string[];
  existing: Record<number, Timesheet>;
};
export function emptyRow(
  projectId: number | null = null,
  key: string = crypto.randomUUID(),
): WeekRow {
  return { key, projectId, hours: Array<string>(7).fill(""), existing: {} };
}
export function buildRows(
  entries: readonly Timesheet[],
  week: string,
  projectId: number | null = null,
): WeekRow[] {
  const groups = new Map<number | null, WeekRow>(),
    dates = weekDates(week);
  for (const e of entries) {
    const p = e.project_id ?? null;
    let row = groups.get(p);
    if (!row) {
      row = emptyRow(p, `project-${p}`);
      groups.set(p, row);
    }
    const i = dates.indexOf(e.work_date);
    if (i >= 0 && !row.existing[i]) {
      row.existing[i] = e;
      row.hours[i] = e.total_hours > 0 ? String(e.total_hours) : "";
    }
  }
  return groups.size ? [...groups.values()] : [emptyRow(projectId)];
}
export type CopyPlan = {
  /** Existing blank grid rows to point at a project before they are filled. */
  retarget: { row: number; projectId: number | null }[];
  /** Cells of existing grid rows to fill. */
  fills: { row: number; day: number; text: string }[];
  /** Rows to add for projects the grid does not have yet. */
  append: WeekRow[];
  /** Number of day entries copied. */
  copied: number;
};
/**
 * Plans "copy last week": last week's hours go to the same weekday of the same project. Only blank cells
 * are filled (typed or saved hours are never overwritten), cells the caller blocks (locked or restricted
 * entries) are skipped, and a project the grid lacks reuses a blank row or gets a new one.
 */
export function planCopyWeek(
  current: readonly WeekRow[],
  previous: readonly WeekRow[],
  blocked: (row: number, day: number) => boolean,
): CopyPlan {
  const plan: CopyPlan = { retarget: [], fills: [], append: [], copied: 0 };
  const used = new Set<number>();
  const blank = (t: string | undefined) => (t ?? "").trim() === "";
  for (const prev of previous) {
    const worked = prev.hours.map((t, d) => ({ t, d })).filter(({ t }) => hours(t) > 0);
    if (!worked.length) continue;
    let row = current.findIndex((r, i) => !used.has(i) && r.projectId === prev.projectId);
    if (row < 0) {
      row = current.findIndex(
        (r, i) =>
          !used.has(i) && r.hours.every(blank) && Object.keys(r.existing).length === 0,
      );
      if (row >= 0) plan.retarget.push({ row, projectId: prev.projectId });
    }
    if (row < 0) {
      const added = emptyRow(prev.projectId);
      for (const { t, d } of worked) added.hours[d] = t;
      plan.append.push(added);
      plan.copied += worked.length;
      continue;
    }
    used.add(row);
    for (const { t, d } of worked)
      if (blank(current[row]!.hours[d]) && !blocked(row, d)) {
        plan.fills.push({ row, day: d, text: t });
        plan.copied++;
      }
  }
  return plan;
}
/** Cell value for arithmetic: blank or invalid cells count as 0 (the form schema blocks invalid ones on save). */
export const hours = (v: string | undefined) => parseHours(v) ?? 0;
export function previewWeek(rows: readonly WeekRow[], s: Standards) {
  const days = Array.from({ length: 7 }, (_, i) =>
    sumHours(rows.map((r) => hours(r.hours[i]))),
  );
  const total = sumHours(days);
  const dailyOt = sumHours(
    days.map((v, i) => (isRestDay(i, s) ? v : Math.max(0, v - s.daily))),
  );
  const overtime = sumHours([
    dailyOt,
    s.weekly > 0 ? Math.max(0, sumHours([total, -dailyOt]) - s.weekly) : 0,
  ]);
  return { days, total, overtime, regular: sumHours([total, -overtime]) };
}
export type WeekOperation =
  | { kind: "delete"; id: number; label: string }
  | { kind: "save"; id?: number; label: string; body: TimesheetPayload };
/** Explicit zero split is intentional: Flutter toJson omits zeros, but backend only honors BOTH fields. */
export function weekOperations(
  employeeId: number,
  week: string,
  rows: readonly WeekRow[],
  removed: readonly number[],
  s: Standards,
  notes: string,
): WeekOperation[] {
  if (
    s.daily < 0 ||
    s.weekly < 0 ||
    !Number.isFinite(s.daily) ||
    !Number.isFinite(s.weekly)
  )
    throw Error("Workweek settings must be finite and nonnegative.");
  const ops: WeekOperation[] = removed.map((id) => ({
    kind: "delete",
    id,
    label: `Removed entry #${id}`,
  }));
  let remainingWeekly = s.weekly;
  for (const [i, date] of weekDates(week).entries()) {
    let remainingDaily = isRestDay(i, s) ? 0 : s.daily;
    for (const [r, row] of rows.entries()) {
      const h = hours(row.hours[i]),
        existing = row.existing[i],
        label = `${date} / row ${r + 1}${existing ? ` / #${existing.id}` : ""}`;
      if (h > 0) {
        if (!Number.isFinite(h) || h > 24)
          throw Error(`${label}: Hours must be between 0 and 24.`);
        const dailyReg = Math.min(h, remainingDaily);
        remainingDaily = Math.max(0, remainingDaily - dailyReg);
        const reg = Math.min(dailyReg, remainingWeekly);
        remainingWeekly = Math.max(0, remainingWeekly - reg);
        ops.push({
          kind: "save",
          id: existing?.id,
          label,
          body: {
            employee_id: employeeId,
            project_id: row.projectId,
            work_date: date,
            total_hours: h,
            regular_hours: reg,
            overtime_hours: h - reg,
            is_billable: row.projectId !== null,
            billing_category: "standard",
            notes: notes.trim(),
            status: existing?.status ?? "DRAFT",
            meta_json: existing?.meta_json ?? {},
          },
        });
      } else if (existing) ops.push({ kind: "delete", id: existing.id, label });
    }
  }
  return ops;
}
export function weeklyStatus(entries: readonly { status: string }[]): string {
  if (!entries.length) return "DRAFT";
  for (const st of ["REJECTED", "DRAFT", "SUBMITTED"])
    if (entries.some((e) => e.status === st)) return st;
  for (const st of ["APPROVED", "LOCKED"])
    if (entries.every((e) => e.status === st)) return st;
  return entries[0]!.status;
}
export const weekFormSchema = z.object({
  notes: z.string(),
  rows: z
    .array(
      z.object({
        key: z.string(),
        projectId: z.number().nullable(),
        hours: z
          .array(
            z
              .string()
              .refine((v) => {
                const parsed = parseHours(v);
                return parsed !== null && parsed >= 0 && parsed <= 24;
              }, "Use hours from 0 to 24."),
          )
          .length(7),
      }),
    )
    .min(1),
});
/** One worker's whole week, saved together: either every change lands or none does. */
export type TimesheetWeekPayload = {
  employee_id: number;
  week_start: string;
  entries: (TimesheetPayload)[];
  delete_ids: number[];
};
export const timesheetWeekResultSchema = z.object({
  entries: z.array(timesheetSchema),
  created: minor,
  updated: minor,
  deleted: minor,
});
