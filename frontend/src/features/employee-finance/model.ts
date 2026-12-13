import { z } from "zod";
import { idSchema, type Role } from "../../api/contracts";
import { metadataSchema, rowText, rowNumber } from "../../api/resource-schemas";
import { canManage } from "../../auth/permissions";
import { dateOnlySchema, localCalendarDate } from "../../domain/dates";
import {
  normalizeCurrency,
  toMinor,
  exponentForCurrency,
  decimalMoney,
  sumMinor,
} from "../../domain/money";
import type {
  AdvancePayload,
  LoanPayload,
  ReimbursementPayload,
} from "../../api/generated";
const minor = z.number().int().safe();
const base = z.object({
  id: idSchema,
  employee_id: idSchema,
  org_id: idSchema.optional(),
  currency: rowText,
  status: z.string().default("REQUESTED"),
  notes: rowText,
  meta_json: metadataSchema,
  request_date: rowText,
  purpose: rowText,
  payment_reference: rowText,
  disbursed_date: z.string().nullish(),
  created_at: rowText,
  updated_at: rowText,
});
export const advanceSchema = base.extend({
  advance_number: rowText,
  advance_type: z.string().default("SALARY"),
  amount_minor: minor.default(0),
  repaid_amount_minor: minor.default(0),
  recovery_method: z.string().default("NEXT_PAYROLL"),
  installments_count: minor.optional(),
  needed_by_date: z.string().nullish(),
});
export const loanSchema = base.extend({
  loan_number: rowText,
  loan_type: rowText,
  principal_minor: minor.default(0),
  interest_rate: rowNumber,
  term_months: minor.default(12),
  monthly_installment_minor: minor.default(0),
  total_repayable_minor: minor.nullish(),
  total_repaid_minor: minor.default(0),
  balance_minor: minor.default(0),
  start_deduction_date: z.string().nullish(),
});
export const reimbursementSchema = base.extend({
  claim_number: rowText,
  category: z.string().default("TRAVEL"),
  title: rowText,
  description: rowText,
  expense_date: z.string(),
  amount_minor: minor.default(0),
  receipt_url: rowText,
  project_id: idSchema.nullish(),
  contract_id: idSchema.nullish(),
  project_name: rowText,
  is_billable: z
    .union([z.boolean(), z.literal(0), z.literal(1)])
    .default(false)
    .transform((v) => v === true || v === 1),
  rejection_reason: rowText,
  payment_method: z.string().nullish(),
  paid_date: z.string().nullish(),
  paid_at: z.string().nullish(),
  approved_date: z.string().nullish(),
});
export const ledgerSchema = z.object({
  id: idSchema,
  employee_id: idSchema,
  currency: rowText,
  entry_date: z.string(),
  entry_type: z.string(),
  direction: z.string(),
  amount_minor: minor,
  balance_after_minor: minor,
  reference_type: rowText,
  reference_id: idSchema.nullish(),
  notes: rowText,
  description: rowText,
});
export const financeSummarySchema = z.object({
  employee_id: idSchema,
  total_advance_balance_minor: minor,
  active_advances_count: minor,
  total_loan_balance_minor: minor,
  active_loans_count: minor,
  total_pending_reimbursement_minor: minor,
  pending_reimbursements_count: minor,
  net_receivable_minor: minor,
  pending_requests_count: minor,
});
export type Advance = z.infer<typeof advanceSchema>;
export type Loan = z.infer<typeof loanSchema>;
export type Reimbursement = z.infer<typeof reimbursementSchema>;
export type LedgerEntry = z.infer<typeof ledgerSchema>;
export type FinanceKind = "advances" | "loans" | "reimbursements";
export type FinanceRecord = Advance | Loan | Reimbursement;
export const advanceTypes = [
  "SALARY",
  "TRAVEL",
  "EMERGENCY",
  "SITE_DISBURSEMENT",
  "OTHER",
] as const;
export const loanTypes = [
  "PERSONAL",
  "HOUSING",
  "VEHICLE",
  "EDUCATION",
  "EMERGENCY",
  "OTHER",
] as const;
export const claimCategories = [
  "TRAVEL",
  "FUEL",
  "MEALS",
  "LODGING",
  "TOOLS_MATERIALS",
  "CLIENT_ENTERTAINMENT",
  "MEDICAL",
  "OTHER",
] as const;
const requiredDate = z
  .string()
  .refine((v) => dateOnlySchema.safeParse(v).success, "Enter a valid date.");
const optionalDate = z
  .string()
  .refine(
    (v) => !v || dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  );
const numeric = z
  .string()
  .trim()
  .refine((v) => v !== "" && Number.isFinite(Number(v)), "Enter a number.");
export const financeFormSchema = z.object({
  currency: z
    .string()
    .refine((v) => !!normalizeCurrency(v), "Use a currency code."),
  amount: numeric.refine((v) => Number(v) > 0, "Enter a positive amount."),
  type: z.string(),
  request_date: requiredDate,
  needed_by_date: optionalDate,
  recovery_method: z.enum(["NEXT_PAYROLL", "INSTALLMENTS", "DIRECT"]),
  installments_count: numeric.refine(
    (v) => Number.isSafeInteger(Number(v)) && Number(v) >= 1,
    "Use at least one installment.",
  ),
  purpose: z.string().trim(),
  notes: z.string(),
  interest_rate: numeric.refine(
    (v) => Number(v) >= 0,
    "Use a nonnegative rate.",
  ),
  term_months: numeric.refine(
    (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 120,
    "Use 1–120 months.",
  ),
  start_deduction_date: optionalDate,
  title: z.string().trim(),
  description: z.string().max(500),
  expense_date: requiredDate,
  receipt_url: z.string(),
  project: z.string(),
  is_billable: z.boolean(),
});
export type FinanceForm = z.infer<typeof financeFormSchema>;
export function recordText(
  row: FinanceRecord | undefined,
  key: string,
  fallback = "",
): string {
  if (!row) return fallback;
  const field = (row as unknown as Record<string, unknown>)[key];
  const value =
    field === undefined || field === null || field === ""
      ? row.meta_json[key]
      : field;
  return typeof value === "string" ? value : fallback;
}
export const financeCurrencyError =
  "Financial currency is unavailable. Set a valid employee or organization currency before financial actions.";
export function financeCurrency(
  row: FinanceRecord | undefined,
  fallback: string,
) {
  const raw = recordText(row, "currency").trim();
  const currency = normalizeCurrency(raw || fallback);
  if (!currency) throw new RangeError(financeCurrencyError);
  return currency;
}
export function financeDefaults(
  kind: FinanceKind,
  currency: string,
  row?: FinanceRecord,
  today: string = localCalendarDate(new Date()),
): FinanceForm {
  const c = financeCurrency(row, currency),
    a =
      row && "principal_minor" in row
        ? row.principal_minor
        : row && "amount_minor" in row
          ? row.amount_minor
          : 0;
  return {
    currency: c,
    amount: row ? decimalMoney(a, exponentForCurrency(c)) : "",
    type: recordText(
      row,
      kind === "advances"
        ? "advance_type"
        : kind === "loans"
          ? "loan_type"
          : "category",
      kind === "advances" ? "SALARY" : kind === "loans" ? "PERSONAL" : "TRAVEL",
    ),
    request_date: recordText(row, "request_date", today),
    needed_by_date: recordText(row, "needed_by_date"),
    recovery_method:
      row && "recovery_method" in row
        ? (row.recovery_method as FinanceForm["recovery_method"])
        : "NEXT_PAYROLL",
    installments_count: String(
      (row && "installments_count" in row
        ? row.installments_count
        : undefined) ??
        row?.meta_json.installments_count ??
        1,
    ),
    purpose: recordText(row, "purpose"),
    notes: row?.notes ?? "",
    interest_rate: String(
      row && "interest_rate" in row ? row.interest_rate : 0,
    ),
    term_months: String(row && "term_months" in row ? row.term_months : 12),
    start_deduction_date: recordText(row, "start_deduction_date"),
    title: recordText(
      row,
      "title",
      row && "description" in row ? row.description : "",
    ),
    description: row && "description" in row ? row.description : "",
    expense_date: row && "expense_date" in row ? row.expense_date : today,
    receipt_url: row && "receipt_url" in row ? row.receipt_url : "",
    project:
      row && "project_id" in row && row.project_id
        ? String(row.project_id)
        : "",
    is_billable: !!(row && "is_billable" in row && row.is_billable),
  };
}
export function loanPreview(p: number, annual: number, n: number) {
  if (
    p <= 0 ||
    n <= 0 ||
    !Number.isFinite(p) ||
    !Number.isInteger(n) ||
    n > 120 ||
    annual < 0
  )
    return { emi: 0, total: 0 };
  if (annual === 0) return { emi: p / n, total: p };
  const r = annual / 100 / 12;
  let pow = 1;
  for (let i = 0; i < n; i++) pow *= 1 + r;
  const emi = (p * r * pow) / (pow - 1);
  return Number.isFinite(emi) ? { emi, total: emi * n } : { emi: 0, total: 0 };
}
/** Unknown metadata survives; owned metadata is updated because backend uses setdefault. */
export function financePayload(
  kind: "advances",
  employee: number,
  v: FinanceForm,
  row?: FinanceRecord,
): AdvancePayload;
export function financePayload(
  kind: "loans",
  employee: number,
  v: FinanceForm,
  row?: FinanceRecord,
): LoanPayload;
export function financePayload(
  kind: "reimbursements",
  employee: number,
  v: FinanceForm,
  row?: FinanceRecord,
): ReimbursementPayload;
export function financePayload(
  kind: FinanceKind,
  employee: number,
  v: FinanceForm,
  row?: FinanceRecord,
): AdvancePayload | LoanPayload | ReimbursementPayload;
export function financePayload(
  kind: FinanceKind,
  employee: number,
  v: FinanceForm,
  row?: FinanceRecord,
): AdvancePayload | LoanPayload | ReimbursementPayload {
  const currency = row
    ? financeCurrency(row, v.currency)
    : normalizeCurrency(v.currency);
  if (!currency) throw Error("Use a valid currency.");
  const amount = toMinor(Number(v.amount), exponentForCurrency(currency));
  if (amount <= 0) throw Error("Amount must be at least one minor unit.");
  const meta = { ...row?.meta_json, currency },
    common = {
      employee_id: employee,
      currency,
      notes: v.notes.trim(),
      meta_json: meta,
    };
  if (kind === "advances") {
    if (!v.purpose.trim()) throw Error("Please specify purpose.");
    return {
      ...common,
      advance_type: v.type as AdvancePayload["advance_type"],
      amount_minor: amount,
      request_date: v.request_date,
      needed_by_date: v.needed_by_date || null,
      recovery_method: v.recovery_method,
      installments_count: Number(v.installments_count),
      purpose: v.purpose.trim(),
      meta_json: {
        ...meta,
        request_date: v.request_date,
        needed_by_date: v.needed_by_date || null,
        installments_count: Number(v.installments_count),
        purpose: v.purpose.trim(),
      },
    };
  }
  if (kind === "loans") {
    if (!v.purpose.trim()) throw Error("Please specify purpose.");
    return {
      ...common,
      loan_type: v.type,
      principal_minor:
        row && "principal_minor" in row ? row.principal_minor : amount,
      interest_rate: Number(v.interest_rate),
      term_months: Number(v.term_months),
      request_date: v.request_date,
      start_deduction_date: v.start_deduction_date || null,
      purpose: v.purpose.trim(),
      meta_json: {
        ...meta,
        loan_type: v.type,
        request_date: v.request_date,
        start_deduction_date: v.start_deduction_date || null,
        purpose: v.purpose.trim(),
      },
    };
  }
  if (!v.title.trim()) throw Error("Claim title is required.");
  return {
    ...common,
    category: v.type as ReimbursementPayload["category"],
    title: v.title.trim(),
    description: v.description.trim() || v.title.trim() || v.type,
    amount_minor: amount,
    expense_date: v.expense_date,
    receipt_url: v.receipt_url.trim(),
    project_id: v.project ? Number(v.project) : null,
    contract_id: row && "contract_id" in row ? row.contract_id : null,
    is_billable: v.is_billable,
    meta_json: { ...meta, title: v.title.trim() },
  };
}
export type FinanceAction =
  | "create"
  | "edit"
  | "delete"
  | "disburse"
  | "repay"
  | "submit"
  | "approve"
  | "reject"
  | "pay";
export function financeActions(
  kind: FinanceKind,
  role: Role,
  status?: string,
  balance = 0,
): FinanceAction[] {
  if (role === "viewer") return [];
  const manage = canManage(role);
  if (!status) return kind === "loans" && !manage ? [] : ["create"];
  if (kind === "advances" || kind === "loans") {
    if (status === "REQUESTED")
      return manage ? ["edit", "delete", "disburse"] : [];
    if (
      (kind === "advances" ? status === "DISBURSED" : status === "ACTIVE") &&
      balance > 0 &&
      manage
    )
      return ["repay", "delete"];
    return manage ? ["delete"] : [];
  }
  if (status === "DRAFT")
    return ["edit", ...(manage ? ["delete" as const] : []), "submit"];
  if (status === "SUBMITTED" && manage) return ["approve", "reject", "delete"];
  if (status === "APPROVED" && manage) return ["pay", "delete"];
  return manage ? ["delete"] : [];
}
export function repaymentAmount(
  kind: "advances" | "loans",
  row: FinanceRecord,
) {
  return kind === "loans" && "balance_minor" in row
    ? Math.min(row.monthly_installment_minor, row.balance_minor)
    : "amount_minor" in row && "repaid_amount_minor" in row
      ? sumMinor([row.amount_minor, -row.repaid_amount_minor])
      : 0;
}
export function outstanding(row: FinanceRecord): number {
  return "balance_minor" in row
    ? row.balance_minor
    : "repaid_amount_minor" in row
      ? sumMinor([row.amount_minor, -row.repaid_amount_minor])
      : row.amount_minor;
}
export function currencySummary(
  advances: readonly Advance[],
  loans: readonly Loan[],
  claims: readonly Reimbursement[],
  fallback: string,
) {
  const groups = new Map<
    string,
    {
      currency: string;
      advances: number;
      loans: number;
      claims: number;
      net: number;
    }
  >();
  const add = (
    row: FinanceRecord,
    key: "advances" | "loans" | "claims",
    value: number,
  ) => {
    const currency = financeCurrency(row, fallback);
    const group = groups.get(currency) ?? {
      currency,
      advances: 0,
      loans: 0,
      claims: 0,
      net: 0,
    };
    group[key] = sumMinor([group[key], value]);
    group.net = sumMinor([group.advances, group.loans, -group.claims]);
    groups.set(currency, group);
  };
  for (const r of advances)
    if (r.status === "DISBURSED") add(r, "advances", outstanding(r));
  for (const r of loans)
    if (r.status === "ACTIVE") add(r, "loans", r.balance_minor);
  for (const r of claims)
    if (r.status === "APPROVED") add(r, "claims", r.amount_minor);
  return [...groups.values()];
}
export function ledgerBalances(
  rows: readonly { currency: string; balance_after_minor: number }[],
  fallback: string,
): (number | null)[] {
  const currencies = new Set(
    rows.map(
      (r) => normalizeCurrency(r.currency) ?? normalizeCurrency(fallback),
    ),
  );
  return rows.map((r) => (currencies.size > 1 ? null : r.balance_after_minor));
}
