import { formatMoney } from "../domain/money";
import {
  CircleCheck,
  CircleHelp,
  Clock,
  TriangleAlert,
  Info,
  Inbox,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./controls";
export type Tone = "neutral" | "success" | "warning" | "danger" | "info";
export type StatusDefinition = { label: string; tone: Tone; icon: LucideIcon };
const status = (
  label: string,
  tone: Tone,
  icon: LucideIcon,
): StatusDefinition => ({ label, tone, icon });
export const statusRegistry: Readonly<
  Record<string, Readonly<Record<string, StatusDefinition>>>
> = {
  client: {
    Active: status("Active", "success", CircleCheck),
    Inactive: status("Inactive", "neutral", CircleHelp),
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
  project: {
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
    pending_approval: status("Pending approval", "warning", Clock),
    draft: status("Draft", "neutral", Clock),
    open: status("Open", "info", Info),
    approved: status("Approved", "success", CircleCheck),
    rejected: status("Rejected", "danger", TriangleAlert),
  },
  payroll: {
    DRAFT: status("Draft", "neutral", Clock),
    CALCULATED: status("Calculated", "info", Info),
    APPROVED: status("Approved", "info", Info),
    PAID: status("Paid", "success", CircleCheck),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
  },
  timesheet: {
    DRAFT: status("Draft", "neutral", Clock),
    SUBMITTED: status("Submitted", "warning", Clock),
    APPROVED: status("Approved", "success", CircleCheck),
    RETURNED: status("Returned", "warning", Clock),
    LOCKED: status("Locked", "neutral", Clock),
    REJECTED: status("Rejected", "danger", TriangleAlert),
  },
  reimbursement: {
    DRAFT: status("Draft", "neutral", Clock),
    SUBMITTED: status("Submitted", "warning", Clock),
    APPROVED: status("Approved", "info", Info),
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
    OTHER: status("Other", "neutral", CircleHelp),
  },
  ledger_direction: {
    DEBIT: status("Disbursement (+)", "warning", Info),
    CREDIT: status("Repayment (−)", "success", CircleCheck),
    PAYOUT: status("Salary payout", "info", Info),
  },
  advance: {
    REQUESTED: status("Requested", "warning", Clock),
    APPROVED: status("Approved", "info", Info),
    DISBURSED: status("Disbursed", "info", Info),
    PARTIALLY_REPAID: status("Partially repaid", "info", Info),
    REPAID: status("Repaid", "success", CircleCheck),
    CANCELLED: status("Cancelled", "neutral", CircleHelp),
  },
  loan: {
    REQUESTED: status("Requested", "warning", Clock),
    APPROVED: status("Approved", "info", Info),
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
};
export function StatusBadge({
  domain,
  value,
}: {
  domain: string;
  value: string;
}) {
  const namespace = Object.hasOwn(statusRegistry, domain)
    ? statusRegistry[domain]
    : undefined;
  const definition =
    (namespace && Object.hasOwn(namespace, value)
      ? namespace[value]
      : undefined) ?? status(`Unknown (${value})`, "neutral", CircleHelp);
  const Icon = definition.icon;
  return (
    <span className={`status-badge tone-${definition.tone}`}>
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
        <div className="skeleton" key={i} aria-hidden="true" />
      ))}
    </div>
  );
}
export function EmptyState({
  title,
  description,
  action,
  filtered = false,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  filtered?: boolean;
}) {
  return (
    <div className="state-panel">
      <Inbox aria-hidden="true" />
      <h2>{title}</h2>
      <p>{description}</p>
      {filtered && <span className="sr-only">No matching results</span>}
      {action}
    </div>
  );
}
export function ErrorState({
  title = "Something went wrong",
  description = "Please try again.",
  onRetry,
  action,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
  action?: ReactNode;
}) {
  return (
    <div role="alert" className="state-panel">
      <TriangleAlert aria-hidden="true" />
      <h2>{title}</h2>
      <p>{description}</p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
      {action}
    </div>
  );
}
export function StatCard({
  label,
  value,
  scope,
  pending = false,
  icon: Icon,
  tone = "neutral",
}: {
  label: string;
  value?: ReactNode;
  scope: string;
  pending?: boolean;
  /** Optional visual cue for financial dashboard metrics. Labels remain authoritative. */
  icon?: LucideIcon;
  tone?: Tone;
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
        <div className="stat-value">{value}</div>
      )}
      <p className="text-muted">{scope}</p>
    </section>
  );
}
export function DetailPanel({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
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
