# Employee leave and compensation

## Leave

Leave routes require the employees module. Owner, admin, member, and viewer
may list; owner, admin, and member may create; owner or admin may change
status. Creation validates real `YYYY-MM-DD` dates with end not before start,
finite `days_count` greater than zero and at most 366, finite `hours_count`
from zero through 24, and a trimmed leave type of 1-32 bytes. It verifies the
employee belongs to the organization and emits a leave event.

The inspected status function verifies the leave exists, stores the supplied
status, sets the approving user only for `APPROVED`, records an approval date,
and emits an event. It does not contain an explicit status allowlist or
transition table. Payroll's unpaid-leave calculation and any database-level
constraints require separate review.

The leave request payload itself includes `status` and defaults it to
`APPROVED`. The create route allows owner, admin, and member; it persists that
payload status directly, while the separate status route is owner/admin-only.
Thus a member using the create API can create an already-approved leave
without the manager status endpoint. The status updater also accepts arbitrary
status strings and stamps `approved_date` on every update, not only approval.
The normal leave UI path and intended approval default need a product-level
decision.

## Compensation

The inspected compensation list, create, active lookup, update, and delete
handlers require owner/admin and the employees module. Active lookup defaults
to the UTC date and chooses the matching effective period with the latest
start date, then highest ID. No match returns an empty object from the handler.

When `rate_minor` or `overtime_rate_minor` is provided, the save function uses
it. Otherwise it converts the corresponding major-unit value by multiplying by
100 and rounding, regardless of currency exponent. Employee and compensation
IDs are checked within the organization, and the save function also checks
that an updated compensation record belongs to the named employee. Full
component, effective-date, overlap, and payroll calculation rules remain to
be audited.

The UI blocks overlapping effective-date windows, but the server does not.
Active compensation lookup ignores the stored `status` and chooses the
matching date range with latest `effective_from`, then highest ID (inclusive
end date). Updating a compensation record deletes its old components and
reinserts the submitted components without a transaction; individual component
insert errors are ignored, so a saved agreement can have missing/partial
components. Component major-unit fallback also multiplies by 100.

Payroll currently consumes only `EARNING` and `DEDUCTION` components. Positive
fixed minor amount takes precedence; otherwise a positive percentage is based
on basic pay. The calculation does not consult component `frequency` or
`is_taxable`, and does not apply `REIMBURSEMENT` or `BENEFIT` component types.
See [payroll calculations](payroll.md) and the
[discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Employee routes](../../../rust_api/src/routes/employees.rs) and
  [leave and compensation logic](../../../rust_api/src/db/employees.rs).
- [Employee compensation UI](../../../frontend/src/features/employees/compensation-panel.tsx)
  and [timesheet UI](../../../frontend/src/features/timesheets/).