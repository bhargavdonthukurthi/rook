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
  trade: rowText,
  assignment_id: z.number().int().nullish(),
  is_holiday: flag.optional(),
  day_status: z.string().nullish(),
  client_signed_at: rowText.nullish(),
  client_signed_by: rowText.nullish(),
  client_signature_attachment_id: z.number().int().nullish(),
  signature_waived_at: rowText.nullish(),
  signature_waived_by_user_id: z.number().int().nullish(),
  signature_waiver_reason: rowText.nullish(),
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
export const timesheetCurrencyGroupSchema = z.object({
  currency: z.string(),
  minor: minor.nullable(),
  overflow: z.boolean(),
  count: minor,
});
export const timesheetSummarySchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const r = raw as Record<string, unknown>;
      if (!("entries_count" in r) && "total_entries" in r) {
        return {
          ...r,
          entries_count: r.total_entries,
          status_breakdown: r.status_breakdown ?? r.by_status ?? {},
        };
      }
    }
    return raw;
  },
  z.object({
    history_policy: z
      .enum(["processed_and_active", "active_only", "all"])
      .optional(),
    entries_count: minor,
    distinct_workers_count: minor.optional(),
    total_hours: rowNumber.nullable(),
    regular_hours: rowNumber.nullable(),
    overtime_hours: rowNumber.nullable(),
    billable_hours: rowNumber.nullable(),
    non_billable_hours: rowNumber.nullable(),
    total_hours_milli: minor.nullish(),
    regular_hours_milli: minor.nullish(),
    overtime_hours_milli: minor.nullish(),
    billable_hours_milli: minor.nullish(),
    non_billable_hours_milli: minor.nullish(),
    billable_amount_minor: minor.nullable(),
    billable_by_currency: z.array(timesheetCurrencyGroupSchema).default([]),
    billable_entries_count: minor.optional(),
    billable_completeness: z
      .enum(["empty", "complete", "partial", "unavailable"])
      .optional(),
    billable_missing_currency_count: minor.default(0),
    billable_invalid_currency_count: minor.default(0),
    missing_currency_count: minor.default(0),
    invalid_currency_count: minor.default(0),
    cost_amount_minor: minor.nullish(),
    cost_by_currency: z.array(timesheetCurrencyGroupSchema).optional(),
    cost_completeness: z
      .enum(["empty", "complete", "partial", "unavailable"])
      .optional(),
    cost_missing_currency_count: minor.optional(),
    cost_invalid_currency_count: minor.optional(),
    status_breakdown: z.record(z.string(), minor),
    daily_totals: z
      .array(
        z.object({
          work_date: z.string(),
          entries_count: minor,
          total_hours_milli: minor.nullish(),
          regular_hours_milli: minor.nullish(),
          overtime_hours_milli: minor.nullish(),
          total_hours: rowNumber.nullable(),
          regular_hours: rowNumber.nullable(),
          overtime_hours: rowNumber.nullable(),
        }),
      )
      .optional(),
    overflow: z
      .object({
        hours: z.boolean(),
        billable: z.boolean(),
        cost: z.boolean(),
      })
      .optional(),
  }),
);
export type TimesheetSummary = z.infer<typeof timesheetSummarySchema>;
export type Timesheet = z.infer<typeof timesheetSchema>;
export type Standards = {
  daily: number;
  weekly: number;
  workWeekSchedule?: "mon_fri" | "sun_thu" | "mon_sat" | "sun_fri" | "custom";
  weekStartDay?: 0 | 6;
  workDays?: readonly number[];
  maxDaily?: number;
  maxWeekly?: number;
  maxEnforcement?: "hard_block" | "admin_override";
  allowRestDayLogging?: boolean;
  overtimeMode?: "daily" | "weekly" | "both";
  overtimeMultiplier?: number;
};

function presetWorkDays(
  schedule: string,
): { days: number[]; startDay: 0 | 6 } {
  switch (schedule) {
    case "sun_thu":
      return { days: [0, 1, 2, 3, 6], startDay: 6 };
    case "sun_fri":
      return { days: [0, 1, 2, 3, 4, 6], startDay: 6 };
    case "mon_sat":
      return { days: [0, 1, 2, 3, 4, 5], startDay: 0 };
    default:
      return { days: [0, 1, 2, 3, 4], startDay: 0 };
  }
}

const FINITE_DECIMAL_STRING =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Matches backend `meta_f64`: finite JSON numbers or trimmed decimal/scientific strings (rejects 0x/0b/0o, junk, NaN/Inf). */
function parseMetaNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return undefined;
    return raw === 0 ? 0 : raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || !FINITE_DECIMAL_STRING.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return undefined;
    return parsed === 0 ? 0 : parsed;
  }
  return undefined;
}

export function standards(
  meta: Record<string, unknown>,
  comp?: {
    standard_hours_per_day?: number;
    standard_hours_per_week?: number;
  } | null,
): Standards {
  const numericOrString = (key: string, fallback: number) =>
    parseMetaNumber(meta[key]) ?? fallback;
  const countryRaw =
    typeof meta.country === "string" ? meta.country.trim().toUpperCase() : "";
  const defaultSched =
    countryRaw === "AE" || countryRaw === "UAE" || countryRaw === "SA"
      ? "sun_thu"
      : countryRaw === "IN" || countryRaw === "INDIA"
        ? "mon_sat"
        : undefined;
  const rawSchedule =
    typeof meta.work_week_schedule === "string" &&
    ["mon_fri", "sun_thu", "mon_sat", "sun_fri", "custom"].includes(
      meta.work_week_schedule,
    )
      ? (meta.work_week_schedule as Standards["workWeekSchedule"])
      : defaultSched;
  const preset = rawSchedule ? presetWorkDays(rawSchedule) : undefined;
  const rawWorkDays = Array.isArray(meta.work_days_of_week)
    ? meta.work_days_of_week.filter(
        (d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6,
      )
    : undefined;
  const workDays =
    rawWorkDays && rawWorkDays.length > 0 ? rawWorkDays : preset?.days;
  const weekStartDay: 0 | 6 | undefined =
    meta.week_start_day === 6 || meta.week_start_day === "6"
      ? 6
      : meta.week_start_day === 0 || meta.week_start_day === "0"
        ? 0
        : preset?.startDay;

  const daily =
    (comp?.standard_hours_per_day ?? 0) > 0
      ? comp!.standard_hours_per_day!
      : numericOrString("standard_hours_per_day", 8);
  const weekly =
    (comp?.standard_hours_per_week ?? 0) > 0
      ? comp!.standard_hours_per_week!
      : numericOrString(
          "standard_hours_per_week",
          workDays ? workDays.length * daily : 40,
        );

  const out: Standards = { daily, weekly };
  if (rawSchedule) out.workWeekSchedule = rawSchedule;
  if (weekStartDay !== undefined) out.weekStartDay = weekStartDay;
  if (workDays) out.workDays = workDays;
  if (meta.max_hours_per_day !== undefined) {
    out.maxDaily = Math.min(24, Math.max(0.5, numericOrString("max_hours_per_day", 24)));
  }
  if (meta.max_hours_per_week !== undefined) {
    out.maxWeekly = Math.min(168, Math.max(0, numericOrString("max_hours_per_week", 0)));
  }
  if (meta.max_hours_enforcement === "admin_override") {
    out.maxEnforcement = "admin_override";
  } else if (meta.max_hours_enforcement === "hard_block") {
    out.maxEnforcement = "hard_block";
  }
  if (typeof meta.allow_rest_day_logging === "boolean") {
    out.allowRestDayLogging = meta.allow_rest_day_logging;
  }
  if (
    meta.overtime_calculation_mode === "weekly" ||
    meta.overtime_calculation_mode === "both" ||
    meta.overtime_calculation_mode === "daily"
  ) {
    out.overtimeMode = meta.overtime_calculation_mode;
  }
  if (meta.overtime_multiplier !== undefined) {
    out.overtimeMultiplier = Math.min(
      5,
      Math.max(1, numericOrString("overtime_multiplier", 1.5)),
    );
  }
  return out;
}
export function workingDays(s: Standards) {
  if (s.workDays && s.workDays.length > 0) return s.workDays.length;
  return s.daily <= 0
    ? 5
    : Math.max(1, Math.min(7, Math.floor(s.weekly / s.daily + 0.5)));
}
export function weekStartDayOf(s?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6): 0 | 6 {
  if (s === 0 || s === 6) return s;
  if (s?.weekStartDay === 6 || s?.workWeekSchedule === "sun_thu" || s?.workWeekSchedule === "sun_fri")
    return 6;
  return 0;
}
export function workDaysOf(s: Standards): readonly number[] {
  if (s.workDays && s.workDays.length > 0) return s.workDays;
  if (s.workWeekSchedule && s.workWeekSchedule !== "custom")
    return presetWorkDays(s.workWeekSchedule).days;
  const count = s.daily <= 0
    ? 5
    : Math.max(1, Math.min(7, Math.floor(s.weekly / s.daily + 0.5)));
  return Array.from({ length: count }, (_, i) => i);
}
/** `index` is the 0-based column inside the org's local week (`0` = weekStartDay). */
export function isRestDay(index: number, s: Standards): boolean {
  const start = weekStartDayOf(s);
  const isoWeekday = (index + start) % 7;
  return !workDaysOf(s).includes(isoWeekday);
}
/** Checks whether a calendar `YYYY-MM-DD` date falls on an organization rest day. */
export function isRestDate(date: string, s: Standards): boolean {
  const isoWeekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return !workDaysOf(s).includes(isoWeekday);
}
export function scheduleSummaryLabel(s: Standards): string {
  const start = weekStartDayOf(s);
  const daysCount = workingDays(s);
  const sched =
    s.workWeekSchedule === "sun_thu"
      ? "Sun–Thu (5d)"
      : s.workWeekSchedule === "mon_sat"
        ? "Mon–Sat (6d)"
        : s.workWeekSchedule === "sun_fri"
          ? "Sun–Fri (6d)"
          : s.workWeekSchedule === "custom"
            ? `${daysCount}d/wk (starts ${start === 6 ? "Sun" : "Mon"})`
            : "Mon–Fri (5d)";
  const caps = [
    s.maxDaily && s.maxDaily < 24 ? `Max ${s.maxDaily}h/d` : null,
    s.maxWeekly && s.maxWeekly > 0 ? `Max ${s.maxWeekly}h/wk` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const ot = s.overtimeMultiplier ? `${s.overtimeMultiplier}x OT` : "1.5x OT";
  return [sched, `${s.daily}h/d std (${s.weekly}h/wk)`, caps, ot]
    .filter(Boolean)
    .join(" · ");
}
export function hasSignatureWaived(
  entry: Pick<Timesheet, "signature_waived_at" | "signature_waiver_reason">,
): { reason: string; waived_at?: string } | null {
  const at = entry.signature_waived_at?.trim();
  if (!at) return null;
  return {
    reason: entry.signature_waiver_reason?.trim() || "Signature waived by admin",
    waived_at: at,
  };
}
export function hasCapOverride(
  entry: Pick<Timesheet, "meta_json">,
): { reason: string; overridden_at?: string } | null {
  const meta = entry.meta_json;
  if (!meta || typeof meta !== "object") return null;
  const ov = (meta as Record<string, unknown>).cap_override;
  if (!ov || typeof ov !== "object") return null;
  const reason = (ov as Record<string, unknown>).reason;
  if (typeof reason !== "string" || !reason.trim()) return null;
  const at = (ov as Record<string, unknown>).overridden_at;
  return {
    reason: reason.trim(),
    overridden_at: typeof at === "string" ? at : undefined,
  };
}
export function shiftDate(date: string, days: number): string {
  dateOnlySchema.parse(date);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function weekDates(
  date: string,
  sOrStartDay?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6,
): string[] {
  const startDay = weekStartDayOf(sOrStartDay);
  const isoDay = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const start = shiftDate(date, -((isoDay - startDay + 7) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDate(start, i));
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
export function dayNamesFor(
  sOrStartDay?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6,
): readonly string[] {
  return weekStartDayOf(sOrStartDay) === 6
    ? (["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const)
    : dayNames;
}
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
export function formatDayHeading(
  date: string,
  index: number,
  sOrStartDay?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6,
): string {
  return `${dayNamesFor(sOrStartDay)[index]} ${formatShortDate(date)}`;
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
  s?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6,
): WeekRow[] {
  const groups = new Map<number | null, WeekRow>(),
    dates = weekDates(week, s);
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
  const mode = s.overtimeMode ?? "daily";
  let overtime: number;
  if (mode === "weekly") {
    overtime = s.weekly > 0 ? Math.max(0, sumHours([total, -s.weekly])) : 0;
  } else if (mode === "both") {
    const dailyOt = sumHours(
      days.map((v, i) => (isRestDay(i, s) ? v : Math.max(0, v - s.daily))),
    );
    const weeklyExtra =
      s.weekly > 0 ? Math.max(0, sumHours([total, -dailyOt]) - s.weekly) : 0;
    overtime = sumHours([dailyOt, weeklyExtra]);
  } else {
    // B2: daily mode applies only the daily threshold and rest days; never clamps by s.weekly.
    overtime = sumHours(
      days.map((v, i) => (isRestDay(i, s) ? v : Math.max(0, v - s.daily))),
    );
  }
  return { days, total, overtime, regular: sumHours([total, -overtime]) };
}
export type WeekOperation =
  | { kind: "delete"; id: number; label: string }
  | {
      kind: "save";
      id?: number;
      label: string;
      body: TimesheetPayload & { row_index?: number };
    };
/** Explicit zero split is intentional: backend only honors BOTH regular_hours and overtime_hours. */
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
  const maxDaily = Math.min(24, s.maxDaily ?? 24);
  const ops: WeekOperation[] = removed.map((id) => ({
    kind: "delete",
    id,
    label: `Removed entry #${id}`,
  }));
  const mode = s.overtimeMode ?? "daily";
  let remainingWeekly = s.weekly;
  for (const [i, date] of weekDates(week, s).entries()) {
    let remainingDaily =
      mode === "weekly" ? maxDaily : isRestDay(i, s) ? 0 : s.daily;
    for (const [r, row] of rows.entries()) {
      const h = hours(row.hours[i]),
        existing = row.existing[i],
        label = `${date} / row ${r + 1}${existing ? ` / #${existing.id}` : ""}`;
      if (h > 0) {
        if (!Number.isFinite(h) || h > 24)
          throw Error(`${label}: Hours must be between 0 and 24.`);
        const regCandidate =
          mode === "weekly"
            ? Math.min(h, remainingWeekly)
            : mode === "both"
              ? Math.min(h, remainingDaily, remainingWeekly)
              : Math.min(h, remainingDaily);
        if (mode !== "weekly") remainingDaily = Math.max(0, remainingDaily - regCandidate);
        if (mode !== "daily") remainingWeekly = Math.max(0, remainingWeekly - regCandidate);
        ops.push({
          kind: "save",
          id: existing?.id,
          label,
          body: {
            employee_id: employeeId,
            project_id: row.projectId,
            work_date: date,
            total_hours: h,
            regular_hours: regCandidate,
            overtime_hours: h - regCandidate,
            is_billable: row.projectId !== null,
            billing_category: "standard",
            notes: notes.trim(),
            status: existing?.status ?? "DRAFT",
            meta_json: existing?.meta_json ?? {},
            row_index: r,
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
  for (const st of ["APPROVED", "CLIENT_SIGNED", "LOCKED"])
    if (entries.every((e) => e.status === st)) return st;
  return entries[0]!.status;
}
export function buildWeekFormSchema(maxPerDay = 24) {
  return z.object({
    notes: z.string(),
    overrideReason: z.string().optional(),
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
                  return parsed !== null && parsed >= 0 && parsed <= maxPerDay;
                }, `Use hours from 0 to ${maxPerDay}.`),
            )
            .length(7),
        }),
      )
      .min(1),
  });
}
export const weekFormSchema = buildWeekFormSchema(24);
/** One worker's whole week, saved together: either every change lands or none does. */
export type TimesheetWeekPayload = {
  employee_id: number;
  week_start: string;
  entries: (TimesheetPayload & { row_index?: number })[];
  delete_ids: number[];
  override_reason?: string;
  expected_policy_token?: string;
};
export const timesheetWeekResultSchema = z.object({
  entries: z.array(timesheetSchema),
  created: minor,
  updated: minor,
  deleted: minor,
});
