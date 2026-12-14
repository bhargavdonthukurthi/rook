# Contracts and change orders

## Access and records

Contract routes require the projects module. Owner, admin, member, and viewer
can list and read contracts, items, change orders, and unbilled work. Create
and update require edit permission; contract and item deletion and
change-order status/deletion require manager permission. Contract invoice
generation additionally requires the invoices module.

Saving a contract verifies that its project belongs to the organization and
checks a supplied or project-derived client. Contract numbers are checked for
case-insensitive duplicates within the organization. A contract with active
billed documents cannot be deleted; a contract item already billed cannot be
deleted. Complete billing-model, item, and invoice-generation constraints
remain to be audited.

## Change orders

The inspected status function allows these transitions:

| Current | Allowed targets |
| --- | --- |
| `DRAFT` | `SUBMITTED`, `APPROVED`, `CANCELLED` |
| `SUBMITTED` | `APPROVED`, `REJECTED`, `CANCELLED` |
| `REJECTED` | `DRAFT`, `CANCELLED` |
| `APPROVED` | `CANCELLED` |

An unchanged status returns the current record; other transitions are
rejected. Approval records an approver and date. Status changes recalculate
the contract's revised value as original value plus approved change-order
amounts and emit an event. The inspected function does not wrap its status
update, contract update, and event in an explicit transaction.

Change-order numbers must be nonblank and unique within the contract ignoring
case. Direct editing rejects currently approved or cancelled change orders.
The nested item delete, change-order status and change-order delete handlers
ignore the contract ID in their URL and call their database operations with
the child ID and organization; they do not themselves establish that the
child belongs to the contract named in the URL.

## Schedule of values and progress invoices

Contract records store original value in minor units, currency, retention
percentage, contract type, billing model, status, dates, terms and notes. The
UI converts its major-unit value with the contract currency exponent. The
server verifies project/client ownership and case-insensitive contract-number
uniqueness, and recalculates revised value as original value plus approved
change-order amounts when a contract is edited. The billing-model enum is
stored, but the inspected progress-invoice generator uses the same source
selection logic for every billing model.

SOV item total defaults to quantity times unit-rate minor units, rounded, unless
the payload supplies `total_amount_minor`. The UI requires a description,
nonnegative quantity/rate, and progress from 0 to 100; it derives total and
status (`PENDING`, `IN_PROGRESS`, `COMPLETED`) from progress. The server stores
the supplied total, progress and status without those range checks. Billed SOV
items cannot be deleted.

The unbilled-work response groups: approved, billable, un-invoiced timesheets
linked to the contract or (when `contract_id` is null) its project; milestones
on the project linked to the contract or with no contract, excluding `Billed`
and invoiced milestones; and contract items whose progress is positive and
whose earned amount exceeds billed amount. Earned SOV amount is rounded total
times progress percent; available billable amount is `max(earned - billed, 0)`.

Invoice generation accepts timesheet, milestone and SOV IDs, optional SOV
progress overrides, dates, notes and `apply_retention` (default true). It
rejects an empty resulting line set and previously sourced timesheets or
milestones. Timesheet lines use the stored billable amount and rate; milestones
use their saved amount; SOV lines bill positive earned-minus-billed amount at
the selected progress. Retention uses the contract percentage when enabled.
The generator directly inserts a `draft` invoice in contract currency with
subtotal as total, no tax, a blank reference, issue date defaulting to UTC
today, due date defaulting to issue date, and balance equal to total minus
retention. It obtains client contact details from the contract's linked
client. It does not convert currency if source work differs; the UI warns about
such mismatches.

The invoice, line-source records, timesheet locking, milestone billing links,
SOV billed amounts, and events are committed in an immediate transaction.
Timesheet and milestone updates require their invoice link still be null and
compare affected-row counts to detect concurrent billing. In the inspected
generator, selected timesheet rows are loaded by organization and ID without
rechecking billable/status/project/contract eligibility, and SOV progress
overrides are not server-range-checked. The UI obtains selectable rows from
the filtered unbilled-work endpoint and validates overrides to 0..100; direct
API callers do not receive those same checks.

## Change-order permission boundary

The intended status workflow is the manager-only status endpoint: it applies
the allowed transition table, stamps approver/date for approval, recomputes
contract revised value, and emits the corresponding event. However, the
create/update endpoints require only edit access and their payload contains a
status. The save function accepts that value on create and writes it on an
editable change order without enforcing the transition table or manager role.
That path does not stamp approval metadata or execute the status endpoint's
revised-value update. See the [discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Contract handlers](../../../rust_api/src/routes/contracts.rs) and
  [contract and change-order logic](../../../rust_api/src/db/contracts.rs).
- [Project detail](../../../frontend/src/features/projects/project-page.tsx),
  [billing UI](../../../frontend/src/features/billing/),
  [claim dialog](../../../frontend/src/features/billing/claim-dialog.tsx), and existing
  [billing tests](../../../frontend/src/features/billing/billing.test.tsx).