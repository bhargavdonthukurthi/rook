# Projects, milestones, and expenses

## Project records

Project list, detail, and profitability handlers require the projects module
and owner, admin, member, or viewer role. Create and update require edit
permission; delete requires manager permission. Project lists accept optional
client, limit, and offset filters and return an array. A supplied client ID is
checked against the current organization before saving.

The UI form requires name, tagline, customer, contract value, and dates as
defined in its schema. The backend payload and save logic are separate and do
not establish identical validation. The save function defaults missing status
to `Active`, writes project data, and emits a created or updated event.

Deleting a project verifies its organization, deletes project milestones and
expenses, clears project links from organization documents, deletes the
project, and emits an event. The inspected function does not wrap this sequence
in an explicit transaction. Other foreign-key or related-record effects have
not been fully audited.

## Milestones and expenses

List handlers verify the parent project belongs to the organization. Create
and update require edit access; delete requires manager access. The UI requires
a milestone title and a billing percentage greater than zero and at most 100;
its milestone payload calculates an amount from project contract value when
the percentage changes. The server save function receives and stores the
provided amount and percentage; its inspected code does not perform that same
UI percentage check.

The milestone editor offers `Pending`, `Approved`, and `Invoiced`; a separate
UI approval action changes `Pending` to `Approved`, and the Invoice action is
shown only for `Approved` milestones. The backend accepts and stores arbitrary
title, status, percentage, amount, and `invoice_id` values without validating
status transitions, amount/percentage bounds, or that the invoice belongs to
the organization/project. The backend project integration test also saves a
`Completed` milestone, a status absent from the editor. Project profitability
counts `Completed` milestones with no invoice as unbilled, while the UI does
not offer invoice creation for that status. Direct API values can therefore
diverge from the visible lifecycle and billing eligibility.

The inspected project, milestone and expense save functions multiply their
major-unit amount by 100 to form minor units, regardless of currency exponent.
Expense creation uses the database current time for `date_logged`, while
expense update uses the supplied date. See the [discrepancy register](../conflicts-and-gaps.md).

Project-expense payloads have no server-side lower bound, finiteness/range
check, description requirement, or category allowlist. Zero and negative
amounts are persisted, with `amount_minor` calculated from the amount times
100; project profitability sums these values into direct expenses. The form
requires a nonblank description and a finite numeric string, but does not
require a positive amount; its category select offers five options while the
API accepts arbitrary type strings. Thus a zero/negative amount can be entered
through the UI, and direct API callers can also submit a blank description or
nonstandard category. Create ignores the submitted expense date and uses the
database's current time; update stores the submitted date.

The nested milestone and expense delete handlers ignore the parent project ID
in the path and delete the child after verifying its organization through its
actual parent. This does not establish that the child belongs to the specific
project named in that nested URL. Milestone invoice creation is described in
the [linked billing workflow](linked-billing.md).

## Profitability calculations

The project detail profitability response uses the organization's current
currency and includes only invoices in that currency. Revenue sums invoice
`total_minor` for every status except `draft` and `void` (so pending-approval
invoices are included); receivables sum their saved `balance_due_minor`, held
retention sums retention amounts whose status is `held`, and cash collected
sums linked invoice payment minor units. These figures are not a cash-basis
revenue calculation.

Contract value comes from non-terminated client contracts when their original
or revised totals are nonzero. Otherwise it falls back to the project's
`contract_value_minor`; revised value adds approved change-order amounts.
Approved/locked timesheets contribute labor cost, hours, and billable value.
Unbilled timesheet work counts only billable, un-invoiced approved/locked
entries. Direct expenses are grouped by normalized type: labor/labour,
material(s)/supply(s), equipment/machinery/tools/plant, subcontractor(s),
travel/transport/mileage, overhead/office/utilities/admin/rent, or other.
Approved/paid employee reimbursements and project-linked supplier `BILL`
entries also contribute to total cost. Subcontractor contract commitments are
reported separately and are not added to cost. Unbilled milestone work counts
only `Completed` milestones without an invoice; the helper converts the saved
major-unit milestone amount using the organization's currency exponent.

Project total cost is approved/locked timesheet labor plus all direct expenses,
approved/paid reimbursements, and supplier bills. Profit is included invoice
revenue minus this cost; projected profit is revised contract value minus
cost. The response also reports cost burn, invoiced progress, cash
realization, margin, and an at-risk flag. A project is over budget when cost
exceeds positive revised value. It is at risk when over budget, burn exceeds
90%, positive-revenue gross margin is below 10%, or burn exceeds invoiced
progress by more than 20 percentage points.

The portfolio summary is not the sum of all project-detail cost components:
it aggregates timesheet labor, project expenses, and approved/paid
reimbursements, but does not include supplier purchase bills or separately
reported subcontractor commitments. Its revenue, cash, and contract aggregates
use the organization's current currency and the same general status filters,
but portfolio risk metrics are recomputed from that narrower cost. See the
[discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Project handlers](../../../rust_api/src/routes/projects.rs),
  [milestone handlers](../../../rust_api/src/routes/milestones.rs),
  [expense handlers](../../../rust_api/src/routes/expenses.rs), and their
  [project](../../../rust_api/src/db/projects.rs),
  [milestone](../../../rust_api/src/db/milestones.rs), and
  [expense](../../../rust_api/src/db/expenses.rs) database logic.
- [Project form schema](../../../frontend/src/features/projects/schemas.ts),
  [project UI](../../../frontend/src/features/projects/), and
  [project tests](../../../frontend/src/features/projects/projects.test.tsx).
- The backend [project subresource tests](../../../rust_api/tests/projects_subresources_test.rs)
    include a successful update to status `Completed`.