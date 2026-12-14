# Employee records

## Access and sensitive data

The employees module is required. Owner, admin, member, and viewer may list
and read employee records; owner, admin, and member may create and update.
Termination, archive, restore, deletion, explicit PII reveal, and the inspected
compensation routes require owner or admin. List and detail handlers pass a
compensation-visibility flag only for owner/admin; non-managers receive a null
salary in the inspected shaping path. Explicit PII access emits a
`employee.pii_viewed` event. The [PII reference](../technical/employee-pii.md)
describes the inspected masking and encryption configuration.

## Reporting hierarchy

When a manager is supplied, validation checks that the manager exists in the
organization and is not terminated or archived. An employee cannot report to
themselves, and the update path checks for cycles and a reporting chain deeper
than 50 levels. These are employee hierarchy checks, separate from team
membership roles.

## Terminate, archive, restore, delete

Termination changes status to `Terminated`, records leaving date and reason,
and reassigns direct reports to a supplied manager or clears their manager.
It attempts to end employee assignments and emits an event. The inspected
assignment update ignores its result, and the function does not wrap the full
sequence in an explicit transaction.

Archive sets status to `Archived`. Restore sets status to `Active` only when
the employee has no nonempty leaving date. Hard deletion checks for timesheets,
advances, loans, reimbursements, ledger entries, payslips, letters, and direct
reports; when found it returns an error recommending terminate or archive.
The history-check function ignores individual query failures, and the inspected
delete loop also ignores individual delete errors before emitting its event.
Therefore a successful response alone does not establish that every associated
row was deleted. Full attachment and storage cleanup behavior remains to be
reviewed.

## Evidence

- [Employee handlers](../../../rust_api/src/routes/employees.rs),
  [employee hierarchy, PII and lifecycle logic](../../../rust_api/src/db/employees.rs),
  and [PII implementation](../../../rust_api/src/db/pii.rs).
- [Employee UI](../../../frontend/src/features/employees/) and existing
  [workforce tests](../../../frontend/src/features/employees/workforce.test.tsx).