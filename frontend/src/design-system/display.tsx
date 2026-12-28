import { createContext, useContext } from "react";
import { formatMoney } from "../domain/money";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleCheck,
  CircleHelp,
  Clock,
  Eye,
  FileText,
  Inbox,
  Info,
  Minus,
  SearchX,
  Shield,
  ShieldCheck,
  ShoppingCart,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "./controls";
import { cn } from "./utils";
export type Tone = "neutral" | "success" | "warning" | "danger" | "info";
export type StatusDefinition = { label: string; tone: Tone; icon: LucideIcon };
const status = (
  label: string,
  tone: Tone,
  icon: LucideIcon,
): StatusDefinition => ({ label, tone, icon });
/*
 * Tone standard (docs/design-standard.md 3.1):
 *   success = terminal-positive (approved, paid, disbursed, completed)
 *   warning = in flight, waiting on someone (submitted, pending approval, calculated)
 *   info    = issued / active, no action needed
 *   danger  = overdue, rejected, defaulted, expired
 *   neutral = draft, void, cancelled, inactive, archived, terminated
 * Every entry carries an icon and a text label; colour is never the only signal.
 */
export const statusRegistry: Readonly<
  Record<string, Readonly<Record<string, StatusDefinition>>>
> = {
  client: {
    Active: status("Active", "success", CircleCheck),
    Inactive: status("Inactive", "neutral", CircleHelp),
  },
  supplier: {
    active: status("Active", "success", CircleCheck),
    inactive: status("Inactive", "neutral", CircleHelp),
  },
  contract_item: {
    PENDING: status("Pending", "warning", Clock),
    IN_PROGRESS: status("In progress", "info", Info),
    COMPLETED: status("Completed", "success", CircleCheck),
    BILLED: status("Billed", "success", CircleCheck),
  },
  change_order: {
    DRAFT: status("Draft", "neutral", Clock),
    SUBMITTED: status("Submitted", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    REJECTED: status("Rejected", "danger", TriangleAlert),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
  },
  retention: {
    held: status("Held", "warning", Clock),
    released: status("Released", "success", CircleCheck),
  },
  // Goods the shop holds for customers (goods_ledger); status is derived from received vs released quantity.
  goods: {
    held: status("Held", "warning", Clock),
    partially_released: status("Partially released", "info", Info),
    released: status("Released", "success", CircleCheck),
  },
  project: {
    "Pending contract": status("Pending contract", "warning", Clock),
    Active: status("Active", "info", Info),
    Completed: status("Completed", "success", CircleCheck),
    Paused: status("Paused", "warning", Clock),
  },
  milestone: {
    Pending: status("Pending", "warning", Clock),
    Approved: status("Approved", "success", CircleCheck),
    Invoiced: status("Invoiced", "info", Info),
  },
  notification: {
    pending: status("Pending", "warning", Clock),
    approved: status("Approved", "success", CircleCheck),
    dismissed: status("Dismissed", "neutral", CircleHelp),
  },
  invoice: {
    draft: status("Draft", "neutral", Clock),
    open: status("Open", "info", Info),
    pending_approval: status("Pending approval", "warning", Clock),
    approved: status("Issued", "info", Info),
    overdue: status("Overdue", "danger", TriangleAlert),
    partially_paid: status("Partially paid", "warning", Clock),
    paid_retention: status("Retention held", "warning", Clock),
    paid: status("Paid", "success", CircleCheck),
    void: status("Void", "neutral", CircleHelp),
    rejected: status("Rejected", "danger", TriangleAlert),
  },
  quote: {
    pending_approval: status("Pending internal approval", "warning", Clock),
    draft: status("Draft", "neutral", Clock),
    open: status("Awaiting customer", "info", Info),
    changes_requested: status("Changes requested", "warning", Clock),
    approved: status("Accepted", "success", CircleCheck),
    rejected: status("Declined", "danger", TriangleAlert),
    expired: status("Expired", "danger", TriangleAlert),
    superseded: status("Superseded", "neutral", Minus),
    withdrawn: status("Withdrawn", "neutral", Minus),
  },
  payment_application: {
    draft: status("Draft", "neutral", Clock),
    submitted: status("Submitted", "warning", Clock),
    certified: status("Certified", "success", CircleCheck),
    invoiced: status("Invoiced", "info", Info),
    void: status("Void", "neutral", Minus),
  },
  payroll: {
    DRAFT: status("Draft", "neutral", Clock),
    CALCULATED: status("Calculated", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    PAID: status("Paid", "success", CircleCheck),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
    REVERSED: status("Payment reversed", "warning", TriangleAlert),
  },
  timesheet: {
    DRAFT: status("Draft", "neutral", Clock),
    SUBMITTED: status("Submitted", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    CLIENT_SIGNED: status("Client signed", "success", CircleCheck),
    RETURNED: status("Returned", "warning", Clock),
    LOCKED: status("Locked", "neutral", Clock),
    REJECTED: status("Rejected", "danger", TriangleAlert),
  },
  reimbursement: {
    DRAFT: status("Draft", "neutral", Clock),
    SUBMITTED: status("Submitted", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    PAID: status("Paid", "success", CircleCheck),
    REJECTED: status("Rejected", "danger", TriangleAlert),
  },
  employee_ledger: {
    ADVANCE_DISBURSEMENT: status("Advance disbursed", "info", Info),
    ADVANCE_REPAYMENT: status("Advance repaid", "success", CircleCheck),
    LOAN_DISBURSEMENT: status("Loan disbursed", "info", Info),
    LOAN_REPAYMENT: status("Loan repaid", "success", CircleCheck),
    REIMBURSEMENT_APPROVED: status("Claim approved", "success", CircleCheck),
    REIMBURSEMENT_PAID: status("Claim paid", "success", CircleCheck),
    PAYROLL_NET_PAY: status("Payroll net pay", "info", Info),
    PAYROLL_DEDUCTION: status("Payroll deduction", "info", Info),
    PAYROLL_REVERSAL: status("Payroll adjustment reversed", "warning", TriangleAlert),
    PAYROLL_PAYMENT_REVERSED: status("Payroll payment reversed", "warning", TriangleAlert),
    OTHER: status("Other", "neutral", CircleHelp),
  },
  ledger_direction: {
    DEBIT: status("Disbursement (+)", "warning", Info),
    CREDIT: status("Repayment (−)", "success", CircleCheck),
    PAYOUT: status("Salary payout", "info", Info),
    PAYOUT_REVERSAL: status("Salary payout reversed", "warning", TriangleAlert),
  },
  advance: {
    REQUESTED: status("Requested", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    DISBURSED: status("Disbursed", "success", CircleCheck),
    PARTIALLY_REPAID: status("Partially repaid", "info", Info),
    REPAID: status("Repaid", "success", CircleCheck),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
  },
  loan: {
    REQUESTED: status("Requested", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    ACTIVE: status("Active", "info", Info),
    PAID_OFF: status("Paid off", "success", CircleCheck),
    DEFAULTED: status("Defaulted", "danger", TriangleAlert),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
  },
  compensation: {
    INACTIVE: status("Inactive", "neutral", CircleHelp),
    ACTIVE: status("Active", "success", CircleCheck),
    SUPERSEDED: status("Superseded", "neutral", CircleHelp),
    TERMINATED: status("Terminated", "neutral", CircleHelp),
  },
  employee_document: {
    PENDING: status("Pending", "warning", Clock),
    REJECTED: status("Rejected", "danger", TriangleAlert),
    EXPIRING_SOON: status("Expiring soon", "warning", Clock),
    VALID: status("Valid", "success", CircleCheck),
    EXPIRING: status("Expiring soon", "warning", Clock),
    EXPIRED: status("Expired", "danger", TriangleAlert),
    VERIFIED: status("Verified", "success", CircleCheck),
  },
  // Keys are the strings the employees feature stores (features/employees/model.ts):
  // title-case for employee rows, upper-case for legacy rows.
  employee: {
    Active: status("Active", "success", CircleCheck),
    "On leave": status("On leave", "warning", Clock),
    "Notice Period": status("Notice period", "warning", Clock),
    Terminated: status("Terminated", "neutral", CircleHelp),
    Archived: status("Archived", "neutral", CircleHelp),
    ACTIVE: status("Active", "success", CircleCheck),
    TERMINATED: status("Terminated", "neutral", CircleHelp),
  },
  contract: {
    DRAFT: status("Draft", "neutral", Clock),
    ACTIVE: status("Active", "info", Info),
    COMPLETED: status("Completed", "success", CircleCheck),
    TERMINATED: status("Terminated", "neutral", CircleHelp),
    SUSPENDED: status("Suspended", "warning", Clock),
  },
  // Organization roles (api/contracts.ts roleSchema). Roles are categories, not
  // lifecycle states, so privilege is shown as info vs neutral plus a distinct icon.
  team_role: {
    owner: status("Owner", "info", ShieldCheck),
    admin: status("Admin", "info", Shield),
    member: status("Member", "neutral", UserRound),
    cashier: status("Cashier", "neutral", ShoppingCart),
    viewer: status("Viewer", "neutral", Eye),
    employee: status("Employee", "neutral", UserRound),
  },
  // Inventory (features/inventory): on-hand state of a tracked item, and why a stock movement happened.
  stock: {
    in_stock: status("In stock", "success", CircleCheck),
    low: status("Low stock", "warning", TriangleAlert),
    negative: status("Negative stock", "danger", TriangleAlert),
  },
  stock_reason: {
    opening: status("Opening stock", "neutral", Info),
    purchase: status("Purchase", "info", ArrowDown),
    sale: status("Sale", "neutral", ArrowUp),
    return: status("Return", "info", ArrowDown),
    adjustment: status("Adjustment", "warning", Clock),
    void_restore: status("Void restored", "neutral", Info),
  },
  // Price book items (features/price-book): archived items leave pickers but keep their history.
  item: {
    active: status("Active", "success", CircleCheck),
    archived: status("Archived", "neutral", CircleHelp),
  },
  // Customer account entries (features/customer-accounts): entry type, the settlement of a sale, and overdue.
  // Keys: lower-cased entry_type, the server's `settlement` value, plus `overdue`.
  account_entry: {
    sale: status("Sale", "info", ArrowUp),
    opening: status("Previous balance", "neutral", Info),
    refund: status("Refund", "warning", ArrowUp),
    adjustment: status("Adjustment", "warning", Clock),
    payment: status("Payment", "success", ArrowDown),
    return: status("Return", "info", ArrowDown),
    void: status("Void", "neutral", Minus),
    open: status("Open", "warning", Clock),
    partly_settled: status("Partly paid", "warning", Info),
    settled: status("Paid", "success", CircleCheck),
    overdue: status("Overdue", "danger", TriangleAlert),
    over_limit: status("Over limit", "danger", TriangleAlert),
  },
  // Sales register (features/sales): the server's sale `status` (paid | partly_paid | unpaid | void) plus `overdue`.
  // "unpaid" reads "On credit": the customer was given time to pay.
  sale: {
    paid: status("Paid", "success", CircleCheck),
    partly_paid: status("Partly paid", "warning", Info),
    unpaid: status("On credit", "warning", Clock),
    void: status("Void", "neutral", Minus),
    overdue: status("Overdue", "danger", TriangleAlert),
  },
  // Keys come from features/letters/model.ts letterTypes.
  letter_type: {
    experience: status("Experience letter", "neutral", FileText),
    relieving: status("Relieving letter", "neutral", FileText),
    recommendation: status("Letter of recommendation", "neutral", FileText),
    warning: status("Formal warning", "neutral", FileText),
    termination: status("Termination letter", "neutral", FileText),
    appreciation: status("Appreciation letter", "neutral", FileText),
    promotion: status("Promotion letter", "neutral", FileText),
    salaryRevision: status("Salary revision", "neutral", FileText),
    undertaking: status("Undertaking letter", "neutral", FileText),
    offer: status("Offer letter", "neutral", FileText),
  },
};
/** Registry lookup that is safe for prototype keys and applies the shared unknown fallback. */
export function resolveStatus(domain: string, value: string): StatusDefinition {
  const namespace = Object.hasOwn(statusRegistry, domain)
    ? statusRegistry[domain]
    : undefined;
  return (
    (namespace && Object.hasOwn(namespace, value)
      ? namespace[value]
      : undefined) ?? status(`Unknown (${value})`, "neutral", CircleHelp)
  );
}
/** Human label for filter options and exports so features never show raw keys such as DRAFT. */
export function statusLabel(domain: string, value: string): string {
  return resolveStatus(domain, value).label;
}
export const RecordStatusContext = createContext(false);

export function StatusBadge({
  domain,
  value,
  variant,
}: {
  domain: string;
  value: string;
  /** `table` stays compact; `record` is the recognisable record-header presentation. */
  variant?: "table" | "record";
}) {
  const record = useContext(RecordStatusContext);
  const definition = resolveStatus(domain, value);
  const presentation = variant ?? (record ? "record" : "table");
  const Icon = definition.icon;
  return (
    <span className={`status-badge tone-${definition.tone}${presentation === "record" ? " status-badge-record" : ""}`}>
      <Icon aria-hidden="true" />
      {definition.label}
    </span>
  );
}
export type MoneyTextProps = {
  minor: number;
  currency: string;
  locale?: string;
  className?: string;
};
export function MoneyText({
  minor,
  currency,
  locale,
  className,
}: MoneyTextProps) {
  return (
    <span className={`money-text ${className ?? ""}`}>
      {formatMoney(minor, currency, locale)}
    </span>
  );
}
export function LoadingState({
  label = "Loading",
  rows = 5,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div role="status" aria-busy="true" className="loading-state">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="loading-state-block" key={i} aria-hidden="true" />
      ))}
    </div>
  );
}
export type EmptyStateVariant = "first-use" | "filtered";
export type EmptyStateProps = {
  /** Defaults to "No records yet" (first-use) or "No results" (filtered). */
  title?: string;
  /** One sentence. For the filtered variant, say what is filtered. */
  description?: string;
  /** First-use call to action. Also rendered after Clear filters when both are given. */
  action?: ReactNode;
  variant?: EmptyStateVariant;
  /** Filtered variant only: renders the "Clear filters" action. */
  onClear?: () => void;
  /** @deprecated Use `variant="filtered"`; kept so existing callers compile unchanged. */
  filtered?: boolean;
};
export function EmptyState({
  title,
  description,
  action,
  variant,
  onClear,
  filtered = false,
}: EmptyStateProps) {
  const resolved: EmptyStateVariant =
    variant ?? (filtered ? "filtered" : "first-use");
  const isFiltered = resolved === "filtered";
  const Icon = isFiltered ? SearchX : Inbox;
  return (
    <div
      className={cn(
        "state-panel",
        isFiltered ? "state-panel-filtered" : "state-panel-first-use",
      )}
    >
      <Icon aria-hidden="true" />
      <h2>{title ?? (isFiltered ? "No results" : "No records yet")}</h2>
      {description && <p>{description}</p>}
      {isFiltered && onClear && (
        <Button variant="secondary" onClick={onClear}>
          Clear filters
        </Button>
      )}
      {action}
    </div>
  );
}
const STACK_FRAME = /^\s*at\s.+$/;
const MAX_ERROR_DETAILS = 600;
/**
 * Technical details are for support, not for display of internals: drops stack
 * frames ("   at fn (file:1:2)"), collapses blank runs and caps the length.
 */
export function sanitizeErrorDetails(details: string): string {
  const cleaned = details
    .split(/\r?\n/)
    .filter((line) => !STACK_FRAME.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > MAX_ERROR_DETAILS
    ? `${cleaned.slice(0, MAX_ERROR_DETAILS)}…`
    : cleaned;
}
export function ErrorState({
  title = "Something went wrong",
  description = "Please try again.",
  note,
  icon: Icon = TriangleAlert,
  onRetry,
  action,
  details,
  code,
}: {
  title?: string;
  description?: string;
  note?: ReactNode;
  icon?: LucideIcon;
  onRetry?: () => void;
  action?: ReactNode;
  /** Server/technical message shown in a collapsed section. Stack traces are stripped. */
  details?: string;
  /** Short machine code (for example an API error code) shown with the details. */
  code?: string;
}) {
  const safeDetails = details ? sanitizeErrorDetails(details) : "";
  const hasDetails = safeDetails.length > 0 || !!code;
  const hasActions = Boolean(onRetry || action);
  return (
    <div role="alert" className="state-panel state-panel-error">
      <Icon aria-hidden="true" />
      <h2>{title}</h2>
      <p>{description}</p>
      {note && <p className="text-secondary">{note}</p>}
      {hasActions && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <Button variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          )}
          {action}
        </div>
      )}
      {hasDetails && (
        <details className="error-details">
          <summary>Technical details</summary>
          {code && (
            <p className="error-details-code">
              Code: <code>{code}</code>
            </p>
          )}
          {safeDetails && <pre>{safeDetails}</pre>}
        </details>
      )}
    </div>
  );
}
export type StatDelta = {
  /** Display text such as "+12.4%". Formatting is the caller's job. */
  value: string;
  direction: "up" | "down" | "flat";
  /** Whether the movement is good, bad or neither. Defaults to neutral. */
  tone?: "success" | "danger" | "neutral";
  /** Comparison basis, for example "vs last month". */
  label?: string;
};
const DELTA_ICON: Record<StatDelta["direction"], LucideIcon> = {
  up: ArrowUp,
  down: ArrowDown,
  flat: Minus,
};
const DELTA_TEXT: Record<StatDelta["direction"], string> = {
  up: "Increase",
  down: "Decrease",
  flat: "No change",
};
function StatCardDelta({ delta }: { delta: StatDelta }) {
  const Icon = DELTA_ICON[delta.direction];
  const tone = delta.tone ?? "neutral";
  return (
    <p className={`stat-card-delta stat-card-delta-${tone}`}>
      <Icon aria-hidden="true" />
      <span className="sr-only">{DELTA_TEXT[delta.direction]}: </span>
      <span className="stat-card-delta-value">{delta.value}</span>
      {delta.label && (
        <span className="stat-card-delta-label">{delta.label}</span>
      )}
    </p>
  );
}
export function StatCard({
  label,
  value,
  scope,
  pending = false,
  icon: Icon,
  tone = "neutral",
  delta,
}: {
  label: string;
  value?: ReactNode;
  scope: string;
  pending?: boolean;
  /** Optional visual cue for financial dashboard metrics. Labels remain authoritative. */
  icon?: LucideIcon;
  tone?: Tone;
  /** Optional change versus a previous period. Hidden while pending. */
  delta?: StatDelta;
}) {
  return (
    <section
      className={`stat-card stat-card-tone-${tone}${Icon ? " stat-card-accented" : ""}`}
      aria-label={label}
    >
      <div className="stat-card-heading">
        <p>{label}</p>
        {Icon && (
          <span className={`stat-card-icon tone-${tone}`}>
            <Icon aria-hidden="true" />
          </span>
        )}
      </div>
      {pending ? (
        <LoadingState label={`Loading ${label}`} rows={1} />
      ) : (
        <>
          <div className="stat-value">{value}</div>
          {delta && <StatCardDelta delta={delta} />}
        </>
      )}
      <p className="text-muted">{scope}</p>
    </section>
  );
}
export function DetailPanel({
  title,
  children,
  actions,
  count,
  collapsible = false,
  defaultOpen = true,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  /** Optional item count shown next to the title (related-list style). */
  count?: number;
  /** Adds a header toggle (aria-expanded) that shows or hides the content region. */
  collapsible?: boolean;
  /** Initial state when collapsible. Ignored otherwise. */
  defaultOpen?: boolean;
}) {
  const baseId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const countChip =
    count !== undefined ? (
      <span className="detail-panel-count">
        {count}
        <span className="sr-only"> items</span>
      </span>
    ) : null;
  if (!collapsible && count === undefined) {
    return (
      <section className="detail-panel">
        <div className="panel-header">
          <h2>{title}</h2>
          {actions}
        </div>
        {children}
      </section>
    );
  }
  const titleId = `${baseId}-title`;
  const regionId = `${baseId}-content`;
  return (
    <section
      className={cn("detail-panel", collapsible && "detail-panel-collapsible")}
      data-open={collapsible ? open : undefined}
    >
      <div className="panel-header">
        <div className="panel-title">
          <h2 id={titleId}>
            {collapsible ? (
              <button
                type="button"
                className="panel-toggle"
                aria-expanded={open}
                aria-controls={regionId}
                onClick={() => setOpen((value) => !value)}
              >
                <ChevronDown aria-hidden="true" />
                {title}
              </button>
            ) : (
              title
            )}
          </h2>
          {countChip}
        </div>
        {actions}
      </div>
      {collapsible ? (
        <div
          id={regionId}
          role="region"
          aria-labelledby={titleId}
          className="panel-content"
          hidden={!open}
        >
          {children}
        </div>
      ) : (
        children
      )}
    </section>
  );
}
