import { z } from "zod";
import type { Role } from "../../api/contracts";
import { canSeeCost } from "../../auth/permissions";
import type {
  AgingBucket,
  CloseMethod,
  DayMethod,
  SalesByGroup,
} from "../../api/reports";
import { closeMethods } from "../../api/reports";
import { formatCalendarDate } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { methodLabel } from "../customer-accounts/public";

/** Pure logic of the Reports screens: which views a role sees, wording of figures, the close form's schema. No React, no I/O. */

/* ---- Views (route: /org/{id}/sales/reports/{view}) ---- */
export const reportViews = [
  "aging",
  "sales-by",
  "profit",
  "stock",
  "tax",
  "day-close",
] as const;
export type ReportView = (typeof reportViews)[number];
export const DEFAULT_VIEW: ReportView = "aging";
export const viewLabels: Record<ReportView, string> = {
  aging: "Aging",
  "sales-by": "Sales by",
  profit: "Profit & margin",
  stock: "Stock value",
  tax: "Tax",
  "day-close": "Day close",
};

/** The view a URL segment names; anything unknown (or missing) is the first one. */
export function readView(segment: string | undefined): ReportView {
  return reportViews.find((view) => view === segment) ?? DEFAULT_VIEW;
}

/**
 * The views a role may open. A cashier sees nothing but today's totals (Day close); everyone else reads the reports, and the
 * stock value needs the Inventory module. Which of them may CLOSE the day is `can(role, "closeDay")`.
 */
export function viewsFor(
  role: Role,
  enabledModules: readonly string[],
): ReportView[] {
  if (role === "cashier") return ["day-close"];
  return reportViews.filter((view) => {
    if (view === "stock") return enabledModules.includes("inventory");
    if (view === "profit") return canSeeCost(role);
    return true;
  });
}

export const reportsBase = (orgId: number | null) =>
  `/org/${orgId}/sales/reports`;
export const viewPath = (orgId: number | null, view: ReportView) =>
  `${reportsBase(orgId)}/${view}`;

/* ---- Aging ---- */
export const bucketLabels: Record<AgingBucket, string> = {
  not_due: "Not yet due",
  days_1_30: "1-30 days late",
  days_31_60: "31-60 days late",
  days_61_90: "61-90 days late",
  over_90: "Over 90 days late",
};
/** One line under each bucket tile. */
export const bucketHints: Record<AgingBucket, string> = {
  not_due: "Due today or later",
  days_1_30: "Up to a month late",
  days_31_60: "One to two months",
  days_61_90: "Two to three months",
  over_90: "More than three months",
};
export const AS_OF_PARAM = "as_of";
export const BUCKET_PARAM = "bucket";
export function readBucket(params: URLSearchParams): AgingBucket | null {
  const raw = params.get(BUCKET_PARAM);
  return (
    (Object.keys(bucketLabels) as AgingBucket[]).find((key) => key === raw) ??
    null
  );
}
/** "3 days late", "1 day late", or an em dash when nothing is late. */
export function lateText(days: number | null): string {
  if (days === null || days <= 0) return "";
  return `${formatNumber(days)} ${days === 1 ? "day" : "days"} late`;
}

/* ---- Sales by ---- */
export const groupLabels: Record<SalesByGroup, string> = {
  item: "Item",
  customer: "Customer",
  category: "Category",
  day: "Day",
  method: "Paid by",
};
export const BY_PARAM = "by";
export function readGroup(params: URLSearchParams): SalesByGroup {
  const raw = params.get(BY_PARAM);
  return (
    (Object.keys(groupLabels) as SalesByGroup[]).find((key) => key === raw) ??
    "item"
  );
}
/** The name of the first column, which is the group itself. */
export const groupColumn: Record<SalesByGroup, string> = {
  item: "Item",
  customer: "Customer",
  category: "Category",
  day: "Day",
  method: "Paid by",
};

/* ---- Stock value ---- */
export const VIEW_PARAM = "view";
export function readStockView(params: URLSearchParams): "item" | "category" {
  return params.get(VIEW_PARAM) === "category" ? "category" : "item";
}

/* ---- Day close ---- */
export const DATE_PARAM = "date";
export type VarianceKind = "match" | "short" | "over";
export type Variance = { kind: VarianceKind; text: string; minor: number };
/** counted minus expected, in the words a shop owner uses: "Short by Rs 20", "Over by Rs 30", "Matches". */
export function varianceOf(variance: number, currency: string): Variance {
  if (variance === 0) return { kind: "match", text: "Matches", minor: 0 };
  return variance < 0
    ? {
        kind: "short",
        text: `Short by ${formatMoney(-variance, currency)}`,
        minor: variance,
      }
    : {
        kind: "over",
        text: `Over by ${formatMoney(variance, currency)}`,
        minor: variance,
      };
}

/** The four methods in the server's order, each with its figures (a method the server left out has zeros). */
export function methodRows(methods: readonly DayMethod[]): DayMethod[] {
  return closeMethods.map(
    (method) =>
      methods.find((row) => row.method === method) ?? {
        method,
        received_minor: 0,
        from_sales_minor: 0,
        from_payments_minor: 0,
        refunded_minor: 0,
        payments_count: 0,
        refunds_count: 0,
        expected_minor: 0,
      },
  );
}
export const closeMethodLabel = (method: string) =>
  methodLabel(method) || method;

/** The "Money in the till" line: what the books say is in the cash drawer. */
export const TILL_LABEL = "Money in the till";

const counted = z
  .number()
  .int("Enter a whole amount.")
  .min(0, "The counted amount cannot be negative.")
  .nullable();
/** The close form: what was counted per method (empty = not counted) and a note. At least one method must be counted. */
export const closeFormSchema = z
  .object({
    cash: counted,
    upi: counted,
    card: counted,
    bank: counted,
    note: z.string().max(1000, "Keep the note under 1000 characters."),
  })
  .refine((form) => closeMethods.some((method) => form[method] !== null), {
    message: "Enter the counted amount for at least one payment method.",
    path: ["cash"],
  });
export type CloseForm = z.infer<typeof closeFormSchema>;
export const emptyCloseForm: CloseForm = {
  cash: null,
  upi: null,
  card: null,
  bank: null,
  note: "",
};

/** The counted amounts that were filled in, as the server takes them. */
export function countedPayload(
  form: CloseForm,
): Partial<Record<CloseMethod, number>> {
  const out: Partial<Record<CloseMethod, number>> = {};
  for (const method of closeMethods) {
    const value = form[method];
    if (value !== null) out[method] = value;
  }
  return out;
}

/** The share bar needs a whole percent from 0 to 100. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.min(100, Math.round((part / whole) * 100));
}

export const reopenSchemaMessage = "Tell us why the day is being reopened.";

/** "15 Mar 2026" for a `YYYY-MM-DD` day (a calendar day never shifts with the time zone). */
export function dayText(date: string): string {
  return formatCalendarDate(date, "day");
}
