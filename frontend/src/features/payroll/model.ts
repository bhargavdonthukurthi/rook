import { z } from "zod";
import { idSchema, type Role } from "../../api/contracts";
import { metadataSchema, rowText } from "../../api/resource-schemas";
import { dateOnlySchema, localCalendarDate } from "../../domain/dates";
import { canManage } from "../../auth/permissions";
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
