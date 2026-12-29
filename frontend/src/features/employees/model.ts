import { z } from "zod";
import { idSchema } from "../../api/contracts";
import { metadataSchema, rowText, rowNumber } from "../../api/resource-schemas";
import type { EmployeePayload, CompensationPayload } from "../../api/generated";
import type { Role } from "../../api/contracts";
import { canManage } from "../../auth/permissions";
import { dateOnlySchema, localCalendarDate } from "../../domain/dates";
import {
  mergeAddressMeta,
  readAddressComponents,
  validateStructuredAddress,
} from "../../domain/address";
import {
  currencyExponents,
  exponentForCurrency,
  toMinor,
  fromMinor,
  normalizeCurrency,
} from "../../domain/money";
export const employeeTextFields = [
  "name",
  "first_name",
  "last_name",
  "middle_name",
  "preferred_name",
  "email",
  "personal_email",
  "phone",
  "alternate_phone",
  "role",
  "department",
  "nationality",
  "national_id",
  "passport_number",
  "contractor_type",
  "employee_code",
  "work_location",
  "address",
  "termination_reason",
] as const;
export const employeeDates = [
  "joining_date",
  "probation_end_date",
  "notice_start_date",
  "leaving_date",
  "date_of_birth",
  "passport_expiry",
] as const;
export const employeeMetaFields = [
  "emergency_contact_name",
  "emergency_contact_phone",
  "emergency_contact_relation",
  "bank_name",
  "account_number",
  "ifsc_code",
  "upi_id",
] as const;
export const employeeAddressFields = [
  "address_line1",
  "address_line2",
  "city",
  "state",
  "state_code",
  "postal_code",
  "country",
] as const;
const integer = z.number().int().safe();
const nullableDate = z.string().nullish();
export const componentSchema = z.object({
  id: idSchema.optional(),
  name: z.string(),
  component_type: z
    .enum(["EARNING", "DEDUCTION", "REIMBURSEMENT", "BENEFIT"])
    .default("EARNING"),
  amount_minor: integer,
  percentage: rowNumber,
  frequency: z.enum(["RECURRING", "ONE_TIME"]).default("RECURRING"),
  is_taxable: z
    .union([z.boolean(), z.literal(0), z.literal(1)])
    .default(true)
    .transform((v) => v === true || v === 1),
  meta_json: metadataSchema,
});
export const compensationSchema = z.object({
  id: idSchema,
  employee_id: idSchema,
  pay_type: z.string(),
  rate_minor: integer,
  currency: z.string(),
  overtime_rate_minor: integer.default(0),
  overtime_multiplier: z.number().finite().default(1.5),
  standard_hours_per_day: z.number().finite().default(8),
  standard_hours_per_week: z.number().finite().default(40),
  pay_group_id: idSchema.nullish(),
  status: z.string().default("ACTIVE"),
  effective_from: z.string(),
  effective_to: nullableDate,
  notes: rowText,
  components: z.array(componentSchema).default([]),
  meta_json: metadataSchema,
  /** Existing fields represent payroll calculation support for this agreement. */
  calculation_supported: z.boolean().optional(),
  calculation_support_reason: z.string().nullish(),
  payroll_calculation_supported: z.boolean().optional(),
  payroll_calculation_support_reason: z.string().nullish(),
  /** Whether the agreement itself provides an automatic timesheet cost basis (does not check per-project/site/date overrides). */
  automatic_timesheet_costing_supported: z.boolean().optional(),
  automatic_timesheet_costing_support_reason: z.string().nullish(),
  working_hours_basis: z
    .enum(["INHERIT_ORG", "OVERRIDE", "LEGACY_PINNED"])
    .optional(),
  overtime_rates_basis: z
    .enum(["INHERIT_ORG", "OVERRIDE", "LEGACY_PINNED"])
    .optional(),
  policy_reason: z.string().nullish(),
  org_policy_version_id: idSchema.nullish(),
  half_day_hours_threshold: z.number().finite().nullish(),
  overtime_calculation_mode: z.string().nullish(),
  weekend_overtime_multiplier: z.number().finite().nullish(),
  schedule_id: idSchema.nullish(),
  updated_at: z.string().optional(),
});
export type Compensation = z.infer<typeof compensationSchema>;
export const employeeSchema = z.object({
  id: idSchema,
  name: z.string(),
  first_name: rowText,
  last_name: rowText,
  middle_name: rowText,
  preferred_name: rowText,
  email: rowText,
  personal_email: rowText,
  phone: rowText,
  alternate_phone: rowText,
  role: rowText,
  department: rowText,
  salary: z.number().finite().nullish(),
  joining_date: rowText,
  probation_end_date: nullableDate,
  notice_start_date: nullableDate,
  leaving_date: nullableDate,
  termination_date: nullableDate,
  termination_reason: rowText,
  status: z.string().default("Active"),
  nationality: rowText,
  national_id: rowText,
  passport_number: rowText,
  date_of_birth: nullableDate,
  passport_expiry: nullableDate,
  worker_type: z
    .enum(["employee", "contractor", "subcontractor"])
    .default("employee"),
  contractor_type: rowText,
  employee_code: rowText,
  employment_type: z.string().default("FULL_TIME"),
  manager_id: idSchema.nullish(),
  manager_name: rowText,
  work_location: rowText,
  address: rowText,
  documents_count: rowNumber,
  expiring_docs_count: rowNumber,
  direct_reports_count: rowNumber,
  pii_masked: z.boolean().default(false),
  pii_unavailable: z.boolean().default(false),
  active_compensation: compensationSchema.nullish(),
  meta_json: metadataSchema,
});
export type Employee = z.infer<typeof employeeSchema>;
export const piiHidden = (
  r: Pick<Employee, "pii_masked" | "pii_unavailable">,
) => r.pii_masked || r.pii_unavailable;
export const employeeDisplayName = (r: Employee) =>
  r.preferred_name
    ? r.first_name && r.last_name
      ? `${r.first_name} (${r.preferred_name}) ${r.last_name}`
      : r.preferred_name
    : r.name;
export function employeeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || !parts[0]) return "E";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0]! + parts[parts.length - 1]![0]!).toUpperCase();
}
export function employeeCurrency(r: Employee, fallback: string) {
  return (
    normalizeCurrency(r.active_compensation?.currency) ||
    normalizeCurrency(
      typeof r.meta_json.currency === "string"
        ? r.meta_json.currency
        : undefined,
    ) ||
    fallback
  );
}
/** Supported currency codes plus the record's own code when it is not on the list (never silently dropped). */
export function currencyChoices(current?: string) {
  const code = current?.trim();
  return [
    ...new Set([...(code ? [code] : []), ...Object.keys(currencyExponents)]),
  ]
    .sort()
    .map((value) => ({ value, label: value }));
}
export const workerTypeLabels: Record<Employee["worker_type"], string> = {
  employee: "Direct staff",
  contractor: "Contractor",
  subcontractor: "Subcontractor",
};
/**
 * Client-side mask for fields the backend does not seal (bank account, IFSC and UPI live in
 * meta_json). Shows at most the last four characters; short values are fully hidden.
 */
export function maskSecret(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  return text.length > 4
    ? `${"•".repeat(Math.min(text.length - 4, 8))}${text.slice(-4)}`
    : "••••";
}
export function lifecycleActions(role: Role, status: string) {
  if (!canManage(role)) return [];
  return [
    ...(!["Terminated", "Archived"].includes(status) ? ["terminate"] : []),
    ...(status !== "Archived" ? ["archive"] : []),
    ...(status === "Archived" ? ["restore"] : []),
    ...(status === "Terminated" ? ["reactivate"] : []),
    ...(status === "Archived" ? ["delete"] : []),
  ] as ("terminate" | "archive" | "restore" | "reactivate" | "delete")[];
}
export type EmployeeForm = Record<
  | (typeof employeeTextFields)[number]
  | (typeof employeeDates)[number]
  | (typeof employeeMetaFields)[number]
  | (typeof employeeAddressFields)[number]
  | "currency"
  | "salary"
  | "manager_id"
  | "worker_type"
  | "employment_type"
  | "status",
  string
>;
const optionalDate = z
  .string()
  .refine(
    (v) => !v || dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  );
const decimal = z
  .string()
  .refine(
    (v) => !v || (Number.isFinite(Number(v)) && Number(v) >= 0),
    "Enter a nonnegative amount.",
  );
export const employeeFormSchema = z
  .object(
    Object.fromEntries(
      [
        ...employeeTextFields,
        ...employeeDates,
        ...employeeMetaFields,
        ...employeeAddressFields,
        "currency",
        "salary",
        "manager_id",
        "worker_type",
        "employment_type",
        "status",
      ].map((k) => [
        k,
        employeeDates.includes(k as (typeof employeeDates)[number])
          ? optionalDate
          : k === "salary"
            ? decimal
            : z.string(),
      ]),
    ),
  )
  .superRefine((v, ctx) => {
    if (!v.name?.trim() && !v.first_name?.trim())
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Name is required.",
      });
    if (v.date_of_birth && v.joining_date && v.date_of_birth > v.joining_date)
      ctx.addIssue({
        code: "custom",
        path: ["date_of_birth"],
        message: "Birth date cannot be after joining date.",
      });
    validateStructuredAddress(v, ctx);
  }) as unknown as z.ZodType<EmployeeForm, EmployeeForm>;
export function employeeDefaults(
  r: Employee | undefined,
  currency: string,
  today = localCalendarDate(new Date()),
  defaultCountry = "",
): EmployeeForm {
  const v = Object.fromEntries(
    [
      ...employeeTextFields,
      ...employeeDates,
      ...employeeMetaFields,
      ...employeeAddressFields,
      "currency",
      "salary",
      "manager_id",
      "worker_type",
      "employment_type",
      "status",
    ].map((k) => [k, ""]),
  ) as EmployeeForm;
  for (const k of employeeTextFields) v[k] = r?.[k] ?? "";
  for (const k of employeeDates) v[k] = r?.[k]?.slice(0, 10) ?? "";
  for (const k of employeeMetaFields)
    v[k] =
      typeof r?.meta_json[k] === "string" ? (r.meta_json[k] as string) : "";
  const addr = readAddressComponents(r?.meta_json);
  Object.assign(v, {
    address_line1: addr.address_line1 ?? "",
    address_line2: addr.address_line2 ?? "",
    city: addr.city ?? "",
    state: addr.state ?? "",
    state_code: addr.state_code ?? "",
    postal_code: addr.postal_code ?? "",
    country: addr.country || defaultCountry,
    currency: r ? employeeCurrency(r, currency) : currency,
    salary: r && !piiHidden(r) && r.salary != null ? String(r.salary) : "",
    manager_id: r?.manager_id ? String(r.manager_id) : "",
    worker_type: r?.worker_type ?? "employee",
    employment_type: r?.employment_type ?? "FULL_TIME",
    status: r?.status ?? "Active",
    joining_date: r?.joining_date.slice(0, 10) || today,
  });
  if (r && piiHidden(r)) {
    v.national_id = "";
    v.passport_number = "";
    v.date_of_birth = "";
  }
  return v;
}
/** PUT is a complete relational replacement. Preserve every source field; hidden PII is always omitted. */
export function employeePayload(
  v: EmployeeForm,
  r?: Employee,
): EmployeePayload {
  const p: EmployeePayload = {};
  for (const k of employeeTextFields) p[k] = v[k].trim();
  const merged = mergeAddressMeta(
    r?.meta_json,
    {
      address_line1: v.address_line1,
      address_line2: v.address_line2,
      city: v.city,
      state: v.state,
      state_code: v.state_code,
      postal_code: v.postal_code,
      country: v.country,
    },
    v.address,
  );
  p.address = merged.address;
  p.name =
    v.name.trim() ||
    [v.first_name, v.middle_name, v.last_name]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" ");
  Object.assign(p, {
    status: v.status,
    worker_type: v.worker_type,
    employment_type: v.employment_type,
    manager_id: v.manager_id ? Number(v.manager_id) : null,
    joining_date: v.joining_date,
    passport_expiry: v.passport_expiry || null,
  });
  for (const k of [
    "probation_end_date",
    "notice_start_date",
    "leaving_date",
  ] as const)
    if (v[k]) p[k] = v[k];
  p.meta_json = { ...merged.meta_json, currency: v.currency };
  for (const k of employeeMetaFields) p.meta_json[k] = v[k].trim();
  if (r && piiHidden(r)) {
    delete p.national_id;
    delete p.passport_number;
  } else {
    p.salary = Number(v.salary || 0);
    if (v.date_of_birth) p.date_of_birth = v.date_of_birth;
  }
  return p;
}
export const quickSchema = z.object({
  name: z.string().trim().min(1, "Name is required."),
  email: z
    .string()
    .refine(
      (v) => !v.trim() || z.email().safeParse(v.trim()).success,
      "Enter a valid email address.",
    ),
  role: z.string(),
  department: z.string(),
  joining_date: z
    .string()
    .refine((v) => dateOnlySchema.safeParse(v).success, "Enter a valid date."),
  salary: decimal,
  currency: z
    .string()
    .refine((v) => !!normalizeCurrency(v), "Use a currency code."),
  worker_type: z.enum(["employee", "contractor", "subcontractor"]),
});
export type QuickForm = z.infer<typeof quickSchema>;
export function quickPayload(v: QuickForm): EmployeePayload {
  const p: EmployeePayload = {
    name: v.name.trim(),
    joining_date: v.joining_date,
    worker_type: v.worker_type,
    meta_json: { currency: v.currency },
  };
  for (const k of ["email", "role", "department"] as const)
    if (v[k].trim()) p[k] = v[k].trim();
  if (v.salary.trim()) p.salary = Number(v.salary);
  return p;
}
export function activeCompensation(
  rows: readonly Compensation[],
  date: string,
) {
  return rows
    .filter(
      (r) =>
        r.effective_from <= date && (!r.effective_to || r.effective_to >= date),
    )
    .sort(
      (a, b) => b.effective_from.localeCompare(a.effective_from) || b.id - a.id,
    )[0];
}
export function compensationWindow(
  rows: readonly Compensation[],
  from: string,
  to: string | null,
  id?: number,
) {
  if (to && to < from)
    return { error: "End date must be on or after start date.", effect: "" };
  let effect = "";
  for (const r of rows.filter((r) => r.id !== id)) {
    if (r.effective_from === from)
      return {
        error:
          "An active revision already starts on this date. Choose another start date or edit that revision.",
        effect: "",
      };
    if (!r.effective_to && r.effective_from < from) {
      effect =
        effect ||
        "Select the checkbox below to end the previous open agreement the day before this revision.";
      continue;
    }
    if (
      (!to || to >= r.effective_from) &&
      (!r.effective_to || from <= r.effective_to)
    )
      return {
        error: "Agreement dates overlap with an existing revision.",
        effect: "",
      };
  }
  return { error: "", effect };
}
const numberText = z
  .string()
  .trim()
  .min(1, "Required.")
  .refine(
    (v) => Number.isFinite(Number(v)) && Number(v) >= 0,
    "Use a nonnegative number.",
  );
const componentFormSchema = z.object({
  name: z.string().trim().min(1, "Name is required."),
  component_type: z.enum(["EARNING", "DEDUCTION", "REIMBURSEMENT", "BENEFIT"]),
  amount: numberText,
  percentage: numberText,
  frequency: z.enum(["RECURRING", "ONE_TIME"]),
  is_taxable: z.boolean(),
  meta_json: z.record(z.string(), z.unknown()),
});
export const compensationFormSchema = z
  .object({
    pay_type: z.string(),
    rate: numberText.refine(
      (v) => Number(v) > 0,
      "Rate must be greater than zero.",
    ),
    currency: z
      .string()
      .refine((v) => !!normalizeCurrency(v), "Use a currency code."),
    /** Pay multiplier for approved Sunday work; blank means no special Sunday pay. */
    sunday_multiplier: z
      .string()
      .refine(
        (v) => v.trim() === "" || (Number.isFinite(Number(v)) && Number(v) >= 0),
        "Use a number such as 2, or leave it empty.",
      ),
    overtime_mode: z.enum(["multiplier", "fixed"]),
    overtime_rate: numberText,
    overtime_multiplier: numberText,
    standard_hours_per_day: numberText,
    standard_hours_per_week: numberText,
    working_hours_basis: z.enum(["INHERIT_ORG", "OVERRIDE", "LEGACY_PINNED"]),
    overtime_rates_basis: z.enum(["INHERIT_ORG", "OVERRIDE", "LEGACY_PINNED"]),
    policy_reason: z.string(),
    half_day_hours_threshold: decimal,
    overtime_calculation_mode: z.string(),
    weekend_overtime_multiplier: decimal,
    close_previous_open: z.boolean(),
    pay_group_id: z.string(),
    status: z.string(),
    effective_from: z
      .string()
      .refine(
        (v) => dateOnlySchema.safeParse(v).success,
        "Enter a valid date.",
      ),
    effective_to: optionalDate,
    notes: z.string(),
    lop_divisor: z.string(),
    daily_method: z.string(),
    daily_full_threshold: decimal,
    daily_half_threshold: decimal,
    night_shift_rate: decimal,
    components: z.array(componentFormSchema),
  })
  .superRefine((v, c) => {
    if (v.effective_to && v.effective_to < v.effective_from)
      c.addIssue({
        code: "custom",
        path: ["effective_to"],
        message: "End date must be on or after start date.",
      });
  });
export type CompensationForm = z.infer<typeof compensationFormSchema>;

export const SUPPORTED_NEW_PAY_TYPES = [
  "monthly_salary",
  "monthly_with_lop",
  "annual_salary",
  "hourly",
  "daily",
] as const;

export const ADVANCED_PAY_TYPES = [
  "monthly_hourly_prorated",
  "shift",
  "piece_rate",
  "project_fixed",
  "commission",
  "hybrid",
] as const;

export const SUPPORTED_TIMESHEET_COST_PAY_TYPES = [
  "hourly",
  "daily",
  "monthly_salary",
  "monthly_with_lop",
  "annual_salary",
] as const;

const supportedNewPayTypeSet = new Set<string>(SUPPORTED_NEW_PAY_TYPES);
const supportedTimesheetCostPayTypeSet = new Set<string>(
  SUPPORTED_TIMESHEET_COST_PAY_TYPES,
);

export function isSupportedNewPayType(type: string): boolean {
  return supportedNewPayTypeSet.has(type.trim().toLowerCase());
}

export function isSupportedTimesheetCostPayType(type: string): boolean {
  return supportedTimesheetCostPayTypeSet.has(type.trim().toLowerCase());
}

export function unsupportedDailyOptionReason(
  meta: Record<string, unknown> | undefined,
  stdHoursDay: number,
): string | null {
  if (!meta) return null;
  const rawMethod = meta.daily_method;
  if (rawMethod != null) {
    const method = String(rawMethod).trim().toUpperCase();
    if (method && method !== "THRESHOLD")
      return `Daily qualification method "${method}" is not supported in payroll yet. Switch to Threshold mode before calculating.`;
  }
  const effectiveStdDay =
    Number.isFinite(stdHoursDay) && stdHoursDay > 0 ? stdHoursDay : 8;
  const effectiveHalf = Math.max(effectiveStdDay / 2, 0.5);
  const parseOpt = (val: unknown): number | null | "invalid" => {
    if (val == null || String(val).trim() === "") return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : "invalid";
  };
  const full = parseOpt(meta.daily_full_threshold);
  if (
    full === "invalid" ||
    (full !== null && (full <= 0 || Math.abs(full - effectiveStdDay) > 1e-6))
  )
    return "Custom daily full-day threshold is not supported in payroll yet. Leave it unset or match standard hours per day.";
  const half = parseOpt(meta.daily_half_threshold);
  if (
    half === "invalid" ||
    (half !== null && (half <= 0 || Math.abs(half - effectiveHalf) > 1e-6))
  )
    return "Custom daily half-day threshold is not supported in payroll yet. Leave it unset or match half of standard hours per day.";
  return null;
}

export function payrollSupportIssue(
  comp: Pick<
    Compensation,
    | "pay_type"
    | "meta_json"
    | "standard_hours_per_day"
    | "calculation_supported"
    | "calculation_support_reason"
    | "payroll_calculation_supported"
    | "payroll_calculation_support_reason"
  >,
): string | null {
  const explicitSupported =
    comp.payroll_calculation_supported ?? comp.calculation_supported;
  if (explicitSupported === false)
    return (
      comp.payroll_calculation_support_reason?.trim() ||
      comp.calculation_support_reason?.trim() ||
      "Payroll calculation requires review before running payroll."
    );
  const norm = comp.pay_type.trim().toLowerCase();
  if (!isSupportedNewPayType(norm))
    return (
      payTypeInfo[norm]?.help ??
      "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations."
    );
  if (norm === "daily")
    return unsupportedDailyOptionReason(
      comp.meta_json,
      comp.standard_hours_per_day,
    );
  return null;
}

/** Whether the agreement itself lacks an automatic timesheet cost basis (ignores project/site/assignment/manual overrides). */
export function automaticCostingSupportIssue(
  comp: Pick<
    Compensation,
    | "pay_type"
    | "automatic_timesheet_costing_supported"
    | "automatic_timesheet_costing_support_reason"
  >,
): string | null {
  if (comp.automatic_timesheet_costing_supported === false)
    return (
      comp.automatic_timesheet_costing_support_reason?.trim() ||
      "This pay agreement does not support automatic timesheet costing. Use an effective project or site override for this worker, an assignment cost override, or an owner/admin manual cost rate."
    );
  if (!isSupportedTimesheetCostPayType(comp.pay_type))
    return "This pay agreement does not support automatic timesheet costing. Use an effective project or site override for this worker, an assignment cost override, or an owner/admin manual cost rate.";
  return null;
}

export function compensationSupportIssue(
  comp: Pick<
    Compensation,
    | "pay_type"
    | "meta_json"
    | "standard_hours_per_day"
    | "calculation_supported"
    | "calculation_support_reason"
    | "payroll_calculation_supported"
    | "payroll_calculation_support_reason"
  >,
): string | null {
  return payrollSupportIssue(comp);
}

/** What each pay type means to the person filling the form: wording, the unit the rate is quoted in, and whether overtime applies. */
export const payTypeInfo: Record<
  string,
  { label: string; rateLabel: string; unit: string; overtime: boolean; help: string }
> = {
  monthly_salary: { label: "Monthly salary", rateLabel: "Monthly salary", unit: "month", overtime: true, help: "A fixed amount every month." },
  monthly_with_lop: { label: "Monthly salary, deduct unpaid leave", rateLabel: "Monthly salary", unit: "month", overtime: true, help: "A fixed monthly amount, reduced for unpaid days off." },
  monthly_timesheet_hours: { label: "Monthly salary, paid by timesheet hours", rateLabel: "Monthly salary", unit: "month", overtime: true, help: "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations." },
  monthly_hourly_prorated: { label: "Monthly salary, prorated by hours", rateLabel: "Monthly salary", unit: "month", overtime: true, help: "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations." },
  annual_salary: { label: "Annual salary", rateLabel: "Annual salary", unit: "year", overtime: true, help: "A yearly amount, paid in twelve equal parts." },
  hourly: { label: "Hourly", rateLabel: "Hourly rate", unit: "hour", overtime: true, help: "Paid for approved timesheet hours." },
  daily: { label: "Daily", rateLabel: "Daily rate", unit: "day", overtime: true, help: "Paid per day worked in Threshold mode (full day = standard hours/day, half day = half). Overtime is not calculated in daily payroll." },
  shift: { label: "Per shift", rateLabel: "Rate per shift", unit: "shift", overtime: true, help: "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations." },
  piece_rate: { label: "Per piece", rateLabel: "Rate per piece", unit: "piece", overtime: false, help: "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations." },
  project_fixed: { label: "Fixed project fee", rateLabel: "Project fee", unit: "project", overtime: false, help: "Payroll and automatic timesheet costing are not supported. Existing records remain readable; review before new calculations." },
  commission: { label: "Commission", rateLabel: "Base pay per period", unit: "period", overtime: true, help: "Payroll supports a fixed base each period plus extra pay below (fixed amount or percentage of base pay; not linked to sales). Automatic timesheet costing needs an explicit rate override." },
  hybrid: { label: "Hybrid", rateLabel: "Base pay per period", unit: "period", overtime: true, help: "Payroll supports a fixed base each period plus overtime and any extra pay below. Automatic timesheet costing needs an explicit rate override." },
};
export function payTypeLabel(type: string): string {
  return payTypeInfo[type.toLowerCase()]?.label ?? type.replaceAll("_", " ");
}
/**
 * Hourly pay (minor units) that overtime is a multiple of, derived the way the server derives it when it
 * is given a multiplier and no overtime rate: monthly pay over 160 hours, daily pay over 8, annual pay over
 * a year of standard hours. Null for pay types the server cannot convert to an hourly figure.
 */
export function overtimeBasisMinor(
  payType: string,
  rateMinor: number,
  weeklyHours = 40,
): number | null {
  if (rateMinor <= 0) return null;
  switch (payType.toLowerCase()) {
    case "hourly":
      return rateMinor;
    case "monthly_salary":
    case "monthly_with_lop":
      return rateMinor >= 160 ? Math.floor(rateMinor / 160) : rateMinor;
    case "daily":
      return rateMinor >= 8 ? Math.floor(rateMinor / 8) : rateMinor;
    case "annual_salary":
      // A year of standard hours: weekly hours x 52 (2,080 for a 40-hour week).
      return Math.max(1, Math.round(rateMinor / ((weeklyHours > 0 ? weeklyHours : 40) * 52)));
    default:
      return null;
  }
}
/** "multiplier" when the stored overtime rate is just rate x multiplier (or unset), otherwise a fixed hourly rate. */
export function overtimeModeFor(r: Compensation | undefined): "multiplier" | "fixed" {
  if (!r || r.overtime_rate_minor <= 0) return "multiplier";
  const basis = overtimeBasisMinor(r.pay_type, r.rate_minor, r.standard_hours_per_week);
  if (basis === null) return "fixed";
  return Math.abs(r.overtime_rate_minor - Math.round(basis * r.overtime_multiplier)) <= 1
    ? "multiplier"
    : "fixed";
}
export function compensationDefaults(
  r: Compensation | undefined,
  currency: string,
): CompensationForm {
  const cur = r?.currency || currency,
    exp = exponentForCurrency(cur);
  return {
    pay_type: r?.pay_type ?? "monthly_salary",
    rate: r ? String(fromMinor(r.rate_minor, exp)) : "",
    currency: cur,
    sunday_multiplier:
      Number(r?.meta_json.sunday_multiplier) > 0
        ? String(r?.meta_json.sunday_multiplier)
        : "",
    overtime_mode: overtimeModeFor(r),
    overtime_rate: String(fromMinor(r?.overtime_rate_minor ?? 0, exp)),
    overtime_multiplier: String(r?.overtime_multiplier ?? 1.5),
    standard_hours_per_day: String(r?.standard_hours_per_day ?? 8),
    standard_hours_per_week: String(r?.standard_hours_per_week ?? 40),
    working_hours_basis: r
      ? (r.working_hours_basis ?? "LEGACY_PINNED")
      : "INHERIT_ORG",
    overtime_rates_basis: r
      ? (r.overtime_rates_basis ?? "LEGACY_PINNED")
      : "INHERIT_ORG",
    policy_reason: r?.policy_reason ?? "",
    half_day_hours_threshold:
      r?.half_day_hours_threshold != null
        ? String(r.half_day_hours_threshold)
        : "",
    overtime_calculation_mode: r?.overtime_calculation_mode ?? "",
    weekend_overtime_multiplier:
      r?.weekend_overtime_multiplier != null
        ? String(r.weekend_overtime_multiplier)
        : "",
    close_previous_open: false,
    pay_group_id: r?.pay_group_id ? String(r.pay_group_id) : "",
    status: r?.status ?? "ACTIVE",
    effective_from:
      r?.effective_from.slice(0, 10) ?? localCalendarDate(new Date()),
    effective_to: r?.effective_to?.slice(0, 10) ?? "",
    notes: r?.notes ?? "",
    lop_divisor: String(r?.meta_json.lop_divisor ?? "period_workdays"),
    daily_method:
      r?.meta_json.daily_method != null
        ? String(r.meta_json.daily_method)
        : "THRESHOLD",
    daily_full_threshold:
      r?.meta_json.daily_full_threshold != null
        ? String(r.meta_json.daily_full_threshold)
        : "",
    daily_half_threshold:
      r?.meta_json.daily_half_threshold != null
        ? String(r.meta_json.daily_half_threshold)
        : "",
    night_shift_rate: String(r?.meta_json.night_shift_rate ?? ""),
    components:
      r?.components.map((c) => ({
        ...c,
        amount: String(fromMinor(c.amount_minor, exp)),
        percentage: String(c.percentage),
      })) ?? [],
  };
}
export function compensationRevisionDefaults(
  from: Compensation,
  currency: string,
): CompensationForm {
  return {
    ...compensationDefaults(from, currency),
    effective_from: localCalendarDate(new Date()),
    effective_to: "",
    close_previous_open: false,
    notes: "",
  };
}
export type CompensationSavePayload = CompensationPayload & {
  working_hours_basis?: "INHERIT_ORG" | "OVERRIDE" | "LEGACY_PINNED";
  overtime_rates_basis?: "INHERIT_ORG" | "OVERRIDE" | "LEGACY_PINNED";
  policy_reason?: string | null;
  half_day_hours_threshold?: number | null;
  overtime_calculation_mode?: string | null;
  weekend_overtime_multiplier?: number | null;
  close_previous_open?: boolean;
};

export function compensationPayload(
  v: CompensationForm,
  r?: Compensation,
): CompensationSavePayload {
  const exp = exponentForCurrency(v.currency);
  const meta = { ...r?.meta_json };
  if (v.pay_type.toLowerCase() === "monthly_with_lop")
    meta.lop_divisor = v.lop_divisor;
  else if (v.pay_type.toLowerCase() === "daily") {
    const method = v.daily_method.trim() || "THRESHOLD";
    meta.daily_method = method;
    if (v.daily_full_threshold.trim() !== "")
      meta.daily_full_threshold = Number(v.daily_full_threshold);
    else delete meta.daily_full_threshold;
    if (v.daily_half_threshold.trim() !== "")
      meta.daily_half_threshold = Number(v.daily_half_threshold);
    else delete meta.daily_half_threshold;
  }
  if (Number(v.sunday_multiplier) > 0)
    meta.sunday_multiplier = Number(v.sunday_multiplier);
  else delete meta.sunday_multiplier;
  return {
    pay_type: v.pay_type as CompensationPayload["pay_type"],
    rate_minor: toMinor(Number(v.rate), exp),
    currency: v.currency,
    // A multiplier means "let the server work the overtime rate out"; only a fixed rate is sent as-is.
    overtime_rate_minor:
      v.overtime_mode === "fixed" ? toMinor(Number(v.overtime_rate), exp) : 0,
    overtime_multiplier: Number(v.overtime_multiplier),
    standard_hours_per_day: Number(v.standard_hours_per_day),
    standard_hours_per_week: Number(v.standard_hours_per_week),
    working_hours_basis: v.working_hours_basis,
    overtime_rates_basis: v.overtime_rates_basis,
    policy_reason: v.policy_reason.trim() || null,
    half_day_hours_threshold:
      v.half_day_hours_threshold.trim() !== ""
        ? Number(v.half_day_hours_threshold)
        : null,
    overtime_calculation_mode: v.overtime_calculation_mode.trim() || null,
    weekend_overtime_multiplier:
      v.weekend_overtime_multiplier.trim() !== ""
        ? Number(v.weekend_overtime_multiplier)
        : null,
    ...(v.close_previous_open ? { close_previous_open: true } : {}),
    ...(r?.updated_at ? { expected_updated_at: r.updated_at } : {}),
    pay_group_id: v.pay_group_id ? Number(v.pay_group_id) : null,
    status: v.status,
    effective_from: v.effective_from,
    effective_to: v.effective_to || null,
    notes: v.notes,
    meta_json: meta,
    components: v.components.map((c) => ({
      name: c.name,
      component_type: c.component_type,
      amount_minor: toMinor(Number(c.amount), exp),
      percentage: Number(c.percentage),
      frequency: c.frequency,
      is_taxable: c.is_taxable,
      meta_json: c.meta_json,
    })),
  };
}
export const assignmentSchema = z.object({
  id: idSchema,
  employee_id: idSchema,
  job_title: rowText,
  department: rowText,
  manager_id: idSchema.nullish(),
  manager_name: rowText,
  location: rowText,
  employment_type: rowText,
  effective_from: nullableDate,
  effective_to: nullableDate,
  notes: rowText,
});
export const employeeDocumentSchema = z.object({
  id: idSchema,
  employee_id: idSchema,
  document_type: z.string(),
  title: z.string(),
  document_number_masked: rowText,
  issue_date: nullableDate,
  expiry_date: nullableDate,
  status: rowText,
  temporal_status: z.string().default("VALID"),
  is_expiring_soon: z.boolean().default(false),
  is_expired: z.boolean().default(false),
  days_remaining: integer.nullish(),
  file_url: rowText,
  attachment_id: idSchema.nullish(),
  notes: rowText,
  meta_json: metadataSchema,
});
export const attachmentSchema = z.object({
  id: idSchema,
  owner_type: z.literal("employee"),
  owner_id: idSchema,
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: integer.nonnegative(),
  created_at: rowText,
});
export type EmployeeDocument = z.infer<typeof employeeDocumentSchema>;
export type Attachment = z.infer<typeof attachmentSchema>;
export type PayGroup = z.infer<typeof payGroupSchema>;
export const payGroupSchema = z.object({
  id: idSchema,
  name: z.string(),
  frequency: z.string(),
  standard_hours_per_day: rowNumber,
  standard_hours_per_week: rowNumber,
  description: rowText,
  meta_json: metadataSchema,
});

/** Source monthly-base preview only; currencies remain separate and variable pay is excluded. */
export function workforceObligation(
  rows: readonly Employee[],
  fallback: string,
) {
  const major = new Map<string, number>();
  let variable = 0,
    hidden = 0;
  for (const row of rows.filter((r) => r.status === "Active")) {
    if (piiHidden(row)) {
      hidden++;
      continue;
    }
    const comp = row.active_compensation;
    const type = comp?.pay_type.toLowerCase();
    if (
      row.employment_type.toUpperCase() === "HOURLY" ||
      ["hourly", "daily", "shift", "piece_rate", "project_fixed"].includes(
        type ?? "",
      )
    ) {
      variable++;
      continue;
    }
    const currency = employeeCurrency(row, fallback);
    const exp = exponentForCurrency(currency);
    const salary =
      comp?.rate_minor != null && comp.rate_minor > 0
        ? fromMinor(comp.rate_minor, exp)
        : row.salary != null && row.salary > 0
          ? row.salary
          : 0;
    if (salary <= 0) continue;
    major.set(
      currency,
      (major.get(currency) ?? 0) +
        salary / (type === "annual_salary" ? 12 : 1),
    );
  }
  return {
    amounts: [...major]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, value]) => ({
        currency,
        minor: toMinor(value, exponentForCurrency(currency)),
      })),
    variable,
    hidden,
  };
}

export const employeeLabels: Record<string, string> = {
  name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  middle_name: "Middle name",
  preferred_name: "Preferred name",
  email: "Work email",
  personal_email: "Personal email",
  phone: "Phone",
  alternate_phone: "Alternate phone",
  role: "Role / position",
  department: "Department",
  nationality: "Nationality",
  national_id: "National ID",
  passport_number: "Passport number",
  contractor_type: "Contractor classification",
  employee_code: "Worker ID / code",
  work_location: "Work location",
  address: "Address",
  address_line1: "Address line 1",
  address_line2: "Address line 2",
  city: "City",
  state: "Emirate / State",
  state_code: "State code",
  postal_code: "Postal code",
  country: "Country",
  termination_reason: "Termination reason",
  joining_date: "Joining date",
  probation_end_date: "Probation end date",
  notice_start_date: "Notice start date",
  leaving_date: "Leaving date",
  date_of_birth: "Date of birth",
  passport_expiry: "Passport expiry",
  emergency_contact_name: "Emergency contact name",
  emergency_contact_phone: "Emergency contact phone",
  emergency_contact_relation: "Emergency contact relationship",
  bank_name: "Bank name",
  account_number: "Account number / IBAN",
  ifsc_code: "IFSC / routing / SWIFT",
  upi_id: "UPI ID",
};
