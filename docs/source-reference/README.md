# Source-verified reference

This reference describes behavior observed in the application source. Existing
documentation and generated API types are not treated as authoritative. A test
reference means that a test exists, not necessarily that it was run for this
audit.

## Snapshot

- Audit date: 2026-12-13
- Current base revision: `11a8fd5138d0d1eeac350e8c1fb5f1572fa83a20`.
  The earlier audit began at `40940321f1b21021a2ad82265e7ceef29daa083e`;
  only [timesheet database logic](../../rust_api/src/db/timesheets.rs) changed
  between these revisions. The documentation itself is uncommitted.
- Status: **in progress**. The pages below do not yet cover the complete API,
  UI, background processes, or all constraints.

## Workflows

- [Password sign-in](workflows/sign-in.md)
- [Client records](workflows/clients.md)
- [Employee self-service timesheets](workflows/self-service-timesheets.md)
- [Document status and invoice payments](workflows/document-payments.md)
- [Retail sale entry](workflows/retail-sale.md)
- [Quote and milestone billing](workflows/linked-billing.md)
- [Payroll runs](workflows/payroll.md)
- [Organization lifecycle](workflows/organizations.md)
- [Payment applications](workflows/payment-applications.md)
- [Document imports](workflows/document-imports.md)
- [Public customer portal](workflows/public-portal.md)
- [Team and API keys](workflows/team-and-api-keys.md)
- [Inventory movements](workflows/inventory.md)
- [Retail day close](workflows/day-close.md)
- [Price book items](workflows/price-book.md)
- [Price lists](workflows/price-lists.md)
- [Customer account entries](workflows/customer-accounts.md)
- [Templates and document PDFs](workflows/templates-and-pdf.md)
- [Letters](workflows/letters.md)
- [Local PDF stamping](workflows/stamper.md)
- [Email and document delivery](workflows/email-delivery.md)
- [Suppliers and purchases](workflows/suppliers.md)
- [Goods held and released](workflows/goods-ledger.md)
- [Projects, milestones, and expenses](workflows/projects.md)
- [Contracts and change orders](workflows/contracts.md)
- [Manager timesheets](workflows/timesheets.md)
- [Employee financial records](workflows/employee-finance.md)
- [Employee records](workflows/employees.md)
- [Recurring invoice schedules](workflows/recurring-invoices.md)
- [Notification drafts](workflows/notifications.md)
- [POS shifts](workflows/pos-shifts.md)
- [Tax rates and reports](workflows/tax-and-reports.md)
- [Dashboard and report calculations](workflows/reports-dashboard.md)
- [Employee attachments](workflows/employee-attachments.md)
- [Employee leave and compensation](workflows/leave-and-compensation.md)

## Technical Reference

- [Sessions, access, and modules](technical/access.md)
- [Permission matrix](technical/permissions.md)
- [Runtime and configuration](technical/runtime.md)
- [Document money helpers](technical/money.md)
- [Background worker](technical/worker.md)
- [API errors and retries](technical/errors-and-retries.md)
- [Storage, backup, and purge](technical/storage-and-backup.md)
- [Database runtime](technical/database.md)
- [Document draft recovery](technical/draft-recovery.md)
- [Employee PII](technical/employee-pii.md)
- [Frontend request and action lifecycle](technical/frontend-runtime.md)
- [Shared UI states and forms](technical/ui-states-and-forms.md)

## API Reference

- [Authentication endpoints](api/authentication.md)
- [Registered API routes](api/routes.md)
- [Registered handler signatures and direct guards](api/handler-index.md)
- [Frontend adapter index](api/adapters.md)
- [Exports and accounting formats](api/exports.md)

## Coverage

See the [coverage ledger](coverage.md) for audited and pending areas. The
cross-cutting technical reference, remaining workflows, endpoint behavior,
and comparison with older documentation are pending. The [UI route inventory](ui-routes.md)
maps registered paths to their page and boundary. Verified mismatches are
listed in the [discrepancy register](conflicts-and-gaps.md). The
[verification log](verification.md) records checks actually run for this audit.
The [README freshness register](readme-freshness.md) lists existing README
files and whether they were used as evidence.