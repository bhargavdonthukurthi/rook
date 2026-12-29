import { z } from "zod";
import { idSchema, type Role } from "../../api/contracts";
import { metadataSchema, rowText } from "../../api/resource-schemas";
import { dateOnlySchema, localCalendarDate } from "../../domain/dates";
import { canManage } from "../../auth/permissions";
import { normalizeCurrency, sumMinor } from "../../domain/money";
import { formatHours, formatNumber } from "../../domain/number-format";
const money = z.number().int().safe();
export const exceptionSchema = z
  .object({
    type: z.string(),
    employee_id: idSchema.optional(),
    employee_name: rowText,
    message: rowText,
    entry_ids: z.array(idSchema).default([]),
  })
  .passthrough();
export const payrollRunSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  run_number: rowText,
  title: z.string(),
  period_start: z.string(),
  period_end: z.string(),
  pay_date: z.string(),
  currency: z.string().default("INR"),
  status: z.string().default("DRAFT"),
  archived_at: z.string().nullish(),
  total_gross_minor: money.default(0),
  total_deductions_minor: money.default(0),
  total_reimbursements_minor: money.default(0),
  total_net_minor: money.default(0),
  employees_count: money.default(0),
  payment_reference: rowText,
  paid_date: z.string().nullish(),
  notes: rowText,
  employee_ids: z
    .array(idSchema)
    .nonempty()
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  employee_ids_invalid: z.boolean().optional().default(false),
  pay_group_id: idSchema.nullish(),
  run_type: z.string().optional().default("REGULAR"),
  parent_run_id: idSchema.nullish(),
  adjustment_reason: rowText,
  updated_at: z.string().optional(),
  meta_json: metadataSchema,
  exceptions: z.array(exceptionSchema).default([]),
  overrides: z
    .array(
      z.object({
        reason: rowText,
        entry_ids: z.array(idSchema).default([]),
        user_id: z.number().nullish(),
        timestamp: rowText,
      }),
    )
    .default([]),
});
export type PayrollRun = z.infer<typeof payrollRunSchema>;
export const payslipLineSchema = z.object({
  category: z.enum(["EARNING", "DEDUCTION", "REIMBURSEMENT"]),
  name: z.string(),
  amount_minor: money,
  unit: rowText,
  quantity: z.number().finite().default(1),
  base_rate_minor: money.default(0),
  multiplier: z.number().finite().default(1),
  effective_rate_minor: money.default(0),
  rate_source: rowText,
  rule_used: rowText,
  source_type: rowText,
  source_ids: z.array(idSchema).default([]),
  work_dates: z.array(z.string()).default([]),
  reference_type: z.string().nullish(),
  reference_id: idSchema.nullish(),
});
export const payslipSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  payroll_run_id: idSchema,
  employee_id: idSchema,
  payslip_number: rowText,
  employee_name: rowText,
  employee_code: rowText,
  employee_role: rowText,
  department: rowText,
  period_start: rowText,
  period_end: rowText,
  pay_date: rowText,
  currency: z.string(),
  status: z.string(),
  notes: rowText,
  regular_hours: z.number().finite().default(0),
  overtime_hours: z.number().finite().default(0),
  basic_salary_minor: money.default(0),
  allowances_minor: money.default(0),
  overtime_pay_minor: money.default(0),
  gross_pay_minor: money,
  total_deductions_minor: money,
  reimbursements_minor: money,
  net_pay_minor: money,
  line_items: z.array(payslipLineSchema).default([]),
  meta_json: metadataSchema,
});
export type Payslip = z.infer<typeof payslipSchema>;
export const runFormSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    period_start: dateOnlySchema,
    period_end: dateOnlySchema,
    pay_date: dateOnlySchema,
    currency: z.string().min(1),
    notes: z.string(),
    employee_ids: z.array(idSchema).nonempty().nullable(),
  })
  .refine((v) => v.period_start <= v.period_end, {
    path: ["period_end"],
    message: "End date must follow start date.",
  });
export type RunForm = z.input<typeof runFormSchema>;
export function runDefaults(
  currency: string,
  today: string = localCalendarDate(new Date()),
  initial?: { periodStart: string; periodEnd: string; employeeIds: number[] },
): RunForm {
  const referenceDate = initial?.periodStart ?? today;
  const [year, month] = referenceDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const next = new Date(Date.UTC(year, month, 5));
  return {
    title: `${new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${referenceDate}T12:00:00Z`))} Payroll`,
    period_start: initial?.periodStart ?? `${today.slice(0, 7)}-01`,
    period_end:
      initial?.periodEnd ??
      `${today.slice(0, 7)}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`,
    pay_date: next.toISOString().slice(0, 10),
    currency,
    notes: "",
    employee_ids:
      (initial?.employeeIds as [number, ...number[]] | undefined) ?? null,
  };
}
export function payrollActions(status: string, role: Role): string[] {
  if (role === "viewer") return [];
  const edit = ["DRAFT", "CALCULATED"].includes(status)
    ? ["edit", "calculate"]
    : [];
  if (!canManage(role)) return edit;
  return [
    ...edit,
    ...(status === "CALCULATED" ? ["approve"] : []),
    ...(status === "APPROVED" ? ["pay"] : []),
    ...(["DRAFT", "CALCULATED", "APPROVED"].includes(status) ? ["cancel"] : []),
    ...(["DRAFT", "CANCELLED"].includes(status) ? ["delete"] : []),
  ];
}
export function overridePayload(
  exceptions: readonly { type: string; entry_ids: number[] }[],
  ids: number[],
  reason: string,
) {
  const allowed = new Set(
    exceptions
      .filter((e) => e.type === "UNAPPROVED_HOURS")
      .flatMap((e) => e.entry_ids),
  );
  if (!ids.length || ids.some((i) => !allowed.has(i)) || !reason.trim())
    throw Error("Select unapproved entries and enter an override reason.");
  return {
    override_entry_ids: [...new Set(ids)],
    override_reason: reason.trim(),
  };
}

/** Display names for the exception types the payroll engine emits; unknown types read as sentence case. */
const EXCEPTION_LABELS: Readonly<Record<string, string>> = {
  UNAPPROVED_HOURS: "Unapproved hours",
  PARTIAL_PERIOD_PAY: "Partial-period pay",
  DEDUCTION_CAPPED: "Deduction reduced",
  PENDING_OVERTIME: "Overtime awaiting approval",
  MISSING_TIMESHEET_HOURS: "Missing timesheet hours",
  PROJECT_FEE_NO_END_DATE: "Project fee has no end date",
};
export function exceptionLabel(type: string): string {
  if (Object.hasOwn(EXCEPTION_LABELS, type)) return EXCEPTION_LABELS[type]!;
  const words = type.replaceAll("_", " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Exception";
}
/** Count of exceptions per readable type, in first-seen order. */
export function exceptionCounts(
  exceptions: readonly { type: string }[],
): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of exceptions) {
    const label = exceptionLabel(e.type);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count }));
}
const PAYSLIP_CATEGORY_LABELS = {
  EARNING: "Earning",
  DEDUCTION: "Deduction",
  REIMBURSEMENT: "Reimbursement",
} as const;
export function payslipCategoryLabel(
  category: keyof typeof PAYSLIP_CATEGORY_LABELS,
): string {
  return PAYSLIP_CATEGORY_LABELS[category];
}

type TimesheetEntry = {
  id: number;
  employee_id?: number;
  employee_name: string;
  work_date: string;
  total_hours: number;
  regular_hours: number;
  overtime_hours: number;
};
export type EntryRef = {
  id: number;
  employeeId?: number | null;
  employee: string;
  /** Null while timesheets are unavailable; the id then stays as secondary text. */
  date: string | null;
  hours: number | null;
};
/**
 * Joins timesheet entry ids from an exception/override with the loaded timesheets so rows can show
 * employee, date and hours. Unknown ids keep the exception's employee name and no date/hours.
 */
export function resolveEntries(
  ids: readonly number[],
  fallbackEmployee: string,
  timesheets: readonly TimesheetEntry[] | undefined,
): EntryRef[] {
  const byId = new Map((timesheets ?? []).map((t) => [t.id, t] as const));
  return [...new Set(ids)].map((id) => {
    const entry = byId.get(id);
    return entry
      ? {
          id,
          employeeId: entry.employee_id ?? null,
          employee: entry.employee_name || fallbackEmployee,
          date: entry.work_date,
          hours: entry.total_hours || entry.regular_hours + entry.overtime_hours,
        }
      : { id, employeeId: null, employee: fallbackEmployee, date: null, hours: null };
  });
}

/**
 * Calendar year in which a paid run was disbursed: the recorded paid date, else the scheduled pay
 * date. Null when neither is a usable date.
 */
export function disbursementYear(
  run: Pick<PayrollRun, "paid_date" | "pay_date">,
): number | null {
  const text = run.paid_date?.trim() || run.pay_date;
  const match = /^(\d{4})-\d{2}-\d{2}/.exec(text);
  return match ? Number(match[1]) : null;
}
export type DisbursedTotal = { currency: string; minor: number | null };
/** Net pay of PAID runs disbursed in `year`, summed per currency (currencies are never mixed). */
export function disbursedNetForYear(
  runs: readonly PayrollRun[],
  year: number,
): DisbursedTotal[] {
  const byCurrency = new Map<string, number[]>();
  for (const run of runs) {
    if (run.status !== "PAID" || disbursementYear(run) !== year) continue;
    const currency = normalizeCurrency(run.currency) || run.currency;
    byCurrency.set(currency, [
      ...(byCurrency.get(currency) ?? []),
      run.total_net_minor,
    ]);
  }
  return [...byCurrency].map(([currency, values]) => {
    try {
      return { currency, minor: sumMinor(values) };
    } catch {
      return { currency, minor: null };
    }
  });
}

/** Calendar date for employee-facing PDF text (stored ISO dates never reach a document unformatted). */
export function formatDateOnly(value: string | null | undefined): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value ?? "");
  if (!match) return value ?? "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${match[1]}T12:00:00Z`));
  } catch {
    return value ?? "";
  }
}

/** "8 h" for hour-based lines, "3 days" for other units; empty when the line has no meaningful quantity. */
export function lineQuantityText(item: {
  quantity: number;
  unit: string;
}): string {
  const unit = item.unit.trim();
  if (/^(h|hr|hrs|hour|hours)$/i.test(unit)) return formatHours(item.quantity);
  if (!unit) return item.quantity === 1 ? "" : formatNumber(item.quantity);
  return `${formatNumber(item.quantity)} ${unit}`;
}
