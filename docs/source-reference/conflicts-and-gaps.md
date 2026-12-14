# Discrepancies and gaps

This register records observed differences, not fixes. Tests using mocked API
responses are not evidence that the actual server persists or enforces the
same behavior. Other discrepancies may exist in the unaudited routes.

Existing README freshness and review status are tracked separately in the
[README freshness register](readme-freshness.md). None is treated as
authoritative for implemented behavior.

## README/source mismatches

- The [Rust API README](../../rust_api/README.md) lists legacy
	`/employee-financials` and `/payroll/runs` route shapes; the current router
	registers employee-finance operations under employee-specific paths and
	payroll under `/payroll-runs...`.
- The [domain README](../../frontend/src/domain/README.md) omits
	`DraftScope.workflowSource`; the current [draft store](../../frontend/src/domain/draft-store.ts)
	includes it in the key and scope validation.
- The [repository README](../../README.md) references `backend/.env` for
	Compose. Compose uses that path, but the tracked example is
	`rust_api/.env.example`; no tracked `backend/.env.example` is present.

These are documentation/configuration observations, not changes made by this
audit. The setup path should be resolved separately with maintainers before
rewriting setup instructions.

## Payroll employee-scope edits

The [payroll run save logic](../../rust_api/src/db/payroll.rs) only clears
payslips, totals, and status when the period dates or currency change. It saves
`employee_ids` in either branch, so changing only the selected employees on a
calculated run leaves the previous payslips and totals attached until the user
recalculates. The UI flow and intended product behavior for that case need
separate review.

## Employee invite acceptance can commit before reporting failure

The [invite acceptance flow](../../rust_api/src/db/employee_portal.rs) commits
the new/reused login, employee link, and accepted timestamp, then emits
`employee.invite_accepted` outside the transaction. If event emission fails,
the endpoint returns an error after the invite has been consumed and the
employee linked. The public page shows the API error; retrying the token is
rejected, so the worker must proceed to sign in and a manager must inspect the
linked status. Current backend tests cover normal one-time acceptance and
existing-account proof, but not this post-commit failure branch. The invite
itself is a manually shared link; the UI does not send email.

## Document editor and API validation

The [document form schema](../../frontend/src/features/documents/schemas.ts)
requires a valid issue date and nonnegative line quantity/unit price. The Rust
[document payload and save logic](../../rust_api/src/db/documents.rs) make
issue/due dates optional and check line values for finiteness and absolute
minor-unit limits, but do not reject negative line quantities or prices. A
caller bypassing the UI can therefore persist negative line amounts within the
server ceiling. The UI and server also differ in how much status-step/PDF work
is performed for non-manager issue submissions; see the
[document authoring workflow](workflows/document-payments.md).

## Project detail versus portfolio profitability

The [project detail profitability query](../../rust_api/src/db/projects.rs)
includes project-linked supplier `BILL` entries in total cost and reports
subcontractor commitments separately. The same file's portfolio summary builds
cost from approved/locked timesheets, project expenses, and approved/paid
reimbursements only; it omits supplier bills and commitments. Thus project
detail cost/profit and portfolio cost/profit can differ for the same project.
The intended aggregate definition has not been established from source.

## Dashboard project and monthly metric definitions

The [dashboard SQL](../../rust_api/src/db/analytics.rs) computes project cost
from project expenses only and revenue from same-organization-currency
invoices, excluding drafts/voids. It omits timesheets, reimbursements,
supplier bills, contracts, and revised change-order value used by the detailed
project profitability calculation. The dashboard response also has a
`month_billing` scalar based on invoice `created_at` in SQLite UTC, while the
command-center period cards and chart derive values from `issue_date` in
client-side calendar ranges. Its scalar invoiced/outstanding values aggregate
minor units across currencies alongside a separate per-currency array; the UI
uses the latter for invoice cards.

## Payment-application item reconciliation

The [payment-application save path](../../rust_api/src/db/payment_applications.rs)
checks that the selected project and contract each belong to the organization,
but does not verify their relationship or that line `contract_item_id` values
belong to that contract. It updates contract items by organization and item ID
only. It also applies line progress/billed deltas during create/update without
checking application status, so saving a draft can change contract-item
progress and billed totals. The normal form gets lines from the baseline, but
the server does not enforce that provenance.

## Change-order status through edit payload

The [change-order status route](../../rust_api/src/routes/contracts.rs)
requires manager access, but create/update routes require only edit access.
Their shared [save function](../../rust_api/src/db/contracts.rs) accepts and
persists payload `status` without transition or role validation. An editor can
therefore set `APPROVED` through that save path instead of the manager-only
status operation; the save path also skips approval metadata, the revised-value
recalculation, and the approval event. The normal UI keeps the current status
when editing, but the server contract does not enforce that boundary.

## Progress invoice validation differs by caller

The [claim UI](../../frontend/src/features/billing/claim-dialog.tsx) selects
rows from the filtered unbilled-work response and validates SOV progress to
0..100. The [invoice generator](../../rust_api/src/db/contracts.rs) loads
selected timesheets by organization and ID without rechecking billable status
or project/contract association, and applies progress overrides without a
range check. UI filtering is not equivalent to server validation for direct
API callers.

## Timesheet regular/overtime split validation

The [timesheet save logic](../../rust_api/src/db/timesheets.rs) accepts
`regular_hours` and `overtime_hours` together, clamps each at zero, but does
not verify that their sum equals `total_hours` or stays within it. The weekly
editor derives the split from policy, but direct API requests can persist an
inconsistent split that affects payroll cost, billable totals, and payroll
hours. If either split field is omitted, the server derives the split instead.

## Customer-account amount validation

The [settlement preview](../../rust_api/src/db/customer_accounts/payments.rs)
does not validate positive amount or date before inserting a hypothetical
payment into the statement calculation. Persisted payments do validate both.
The [opening-balance writer](../../rust_api/src/db/customer_accounts/adjustments.rs)
does not require a positive amount, and standalone refund does not require a
positive amount or a return-type related entry. Return-line calculation does
not reuse the sale line's quantity, unit-price, item ownership, discount, or
tax checks. The UI may constrain these fields, but direct API requests are not
subject to those same validations.

## Day-close petty cash and concurrency

The [day-close UI](../../frontend/src/features/reports/day-close-panel.tsx)
subtracts legacy metadata petty-cash expenses from expected cash for its
preview, and clamps the display at zero. The [server calculation](../../rust_api/src/db/day_close.rs)
subtracts posted SQL `day_close` cash expenses only and can return a negative
expected cash value. If legacy expenses remain, the variance shown before
closing can differ from the stored server variance. Also, close/reopen and
account-entry lock checks do not share one transaction, so the exact close
boundary can race with concurrent writes.

## Aging default as-of does not filter future entries

The [aging report](../../rust_api/src/db/reports.rs) sets its default as-of
day to UTC today, but adds `entry_date <= as_of` to the account-entry query
only when the caller explicitly supplies `as_of`. The default UI request omits
that parameter. Future-dated active entries can therefore participate in the
statement settlement used for today's aging, potentially changing remaining
balances and bucket totals. The [aging panel](../../frontend/src/features/reports/aging-panel.tsx)
also describes the default as organization/shop-local today, while the helper
uses UTC.

## POS shift ownership and concurrency

The [shift close route](../../rust_api/src/routes/shifts.rs) allows member and
cashier roles, while the [close function](../../rust_api/src/db/shifts.rs)
checks that the shift is open and belongs to the organization but does not
check its `user_id`. Open checks and inserts are separate, the schema index is
not unique, and close calculation/update are not transactional or conditional
on still-open status. Concurrent open/close operations can therefore create
duplicate open shifts or overwrite a prior close count. Cash activity is
scoped by organization and created time, not shift owner or outlet; one payment
can contribute to multiple overlapping shifts.

## Inventory tracking is enabled separately from the movement

The [inventory dialog](../../frontend/src/features/inventory/adjust-stock-dialog.tsx)
enables stock tracking with an item update before submitting a movement. These
requests are not atomic: a failed movement leaves tracking enabled. The
movement's optional unit cost is stored on the movement, but stock valuation
uses `items.cost_price_minor`; the inspected movement writer does not update
that item cost. This can leave movement-cost detail and stock valuation using
different cost bases.

## Member/key creation constraints differ from UI

The [member create path](../../rust_api/src/db/organizations.rs) generates a
random password when omitted but does not return it, and commits a new user
before separately inserting organization membership. Optional HR employee
creation is best-effort. The [API-key UI](../../frontend/src/features/settings/api-keys.tsx)
offers fixed expirations and filters unmapped scopes, but the server accepts
any integer expiration and any known catalogue scope; negative/zero expiry
creates an already-expired key, and known-but-unmapped scopes authorize no
route. Unrevoked expired keys still count toward the organization key limit.

## Export audit filters can be absent

The shared [export delivery helper](../../rust_api/src/routes/exports.rs)
records `ExportResult.applied_filters`. The [sales export serializer](../../rust_api/src/db/exports.rs)
applies query filters to its list call but returns an empty `applied_filters`
vector, so its `data.exported` audit event omits those filters. The file's
other export implementations should be checked individually before assuming
their audit event records the complete applied filter set.

## Notification approve-and-send is not atomic

The [notification route](../../rust_api/src/routes/tenant.rs) checks that a
draft is pending, calls the shared email provider, then calls the decision
writer. The [decision writer](../../rust_api/src/db/automation.rs) rechecks by
reading status but its `UPDATE` is not conditional on `status = 'pending'` and
the send and decision are not one transaction. Concurrent approvals can send
twice; a provider acceptance followed by a local decision failure can leave a
pending draft for a later retry. Delivery rows are created after provider
success and linked to the draft, but are not used to enforce idempotent sends.

## Recurring generation can race between worker and manual action

The [worker processor](../../rust_api/src/db/recurring.rs) selects due
schedules, then calls the shared invoice generator. The manual route calls the
same generator. The generator re-reads the schedule inside an immediate
transaction but does not compare the current `next_run_date` with the date
selected by the worker or otherwise record a claimed period. If a manual
generation runs after worker selection but before the worker transaction, the
worker can create a second invoice for the next period. Review whether this
workflow needs a period-level idempotency key or atomic due-date claim.

## Goods release is not concurrency-safe or atomic with its event

The [goods release function](../../rust_api/src/db/goods_ledger.rs) reads the
current held amount, then inserts an `OUT` row without a transaction, atomic
balance predicate, or database constraint on aggregate releases. Two requests
can each pass validation against the same quantity and together over-release
the holding. It emits the event after the insert; an event-write failure leaves
the release persisted even though the API returns an error, making blind
client retries unsafe. The [release dialog](../../frontend/src/features/goods-ledger/goods-page.tsx)
keeps the form open after an error and does not reconcile this uncertain write.

## Email webhook delivery lookup

The [email webhook handler](../../rust_api/src/email/mod.rs) updates by
`provider_message_id` without constraining provider or organization. Provider
message IDs may be provider-specific, so collisions could update unrelated
delivery rows. The route authenticates a shared token, not provider-signed
payloads. Review the intended trust boundary and lookup key before treating
webhook status as strongly bound to one provider delivery.

## Supplier bill tax and last-cost reversals

The [purchase bill writer](../../rust_api/src/db/suppliers.rs) stores the
computed line total in `purchase_entries.amount_minor` and stores supplied
line/header tax separately; it does not add tax to the amount. The
[tax-summary report](../../rust_api/src/db/reports.rs) computes purchase input
base as `max(amount_minor - tax_minor, 0)`, which treats amount as tax-inclusive.
This can understate recoverable input base. Also, voiding a purchase deletes
linked stock movements but does not restore the prior `items.cost_price_minor`
that bill creation may have overwritten. Both are accounting/inventory
behaviors needing maintainer review.

## Supplier payments can target archived suppliers through the API

The [supplier detail UI](../../frontend/src/features/suppliers/supplier-detail-page.tsx)
hides the payment action for archived suppliers, but the [payment route](../../rust_api/src/routes/suppliers.rs)
and [writer](../../rust_api/src/db/suppliers.rs) only verify that the supplier
exists in the organization. The writer does not reject `archived_at`, validate
the payment date, or restrict method text beyond nonblank. A caller with the
normal supplier write role can therefore add payments to archived suppliers
through the API.

## Timesheet export includes cost for viewer role

The [timesheet export route](../../rust_api/src/routes/exports.rs) allows
owner, admin, member, and viewer, but the
[serializer](../../rust_api/src/db/exports.rs) selects and emits
`cost_amount_minor` as a `Cost Amount` column for every caller. Unlike item and
stock exports, it does not receive a cost-visibility flag or null the field for
viewers. This differs from the ordinary timesheet response shaping and should
be reviewed as a role-based cost disclosure.

## Leave approval through create payload

The leave payload defaults `status` to `APPROVED`, and the member-capable
[create route](../../rust_api/src/routes/employees.rs) passes it to a save
function that stores the value directly. The separate status endpoint is
owner/admin-only, but the create endpoint does not force a submitted/requested
state. The leave status function also has no status allowlist. Payroll consumes
approved unpaid leave, so this is a role and pay-input boundary requiring
maintainer review.

## Compensation UI/server calculation differences

The [compensation form](../../frontend/src/features/employees/model.ts)
prevents overlapping effective-date windows, but the server save path does not
check overlap; active lookup uses date range and ignores compensation `status`.
It also deletes old components and ignores individual insert errors while
recreating them. The payroll calculator consumes only `EARNING` and
`DEDUCTION` components and ignores their `frequency` and `is_taxable` fields.
The compensation UI describes additional pay types that the current payroll
calculator falls through to monthly-base handling. See the
[payroll calculation reference](workflows/payroll.md).

## Employee-finance write-path validation

The [advance create route](../../rust_api/src/routes/employee_financials.rs)
allows members, and [advance save](../../rust_api/src/db/employee_financials.rs)
accepts payload `status` directly. Supplying `DISBURSED` on create records the
advance as disbursed and writes its ledger entry without the separate
owner/admin disbursement endpoint; the normal UI omits status and gets
`REQUESTED`. The save path also lacks a positive amount check.

The same employee-finance save module stores reimbursement amount/date/text
without positive-amount, date-format, or nonblank-description validation,
although the UI validates these fields. Payroll later includes approved
reimbursements in its next calculation, so the direct API boundary affects
payroll inputs.

## Retention-release endpoint differs from UI eligibility

The [retention UI predicate](../../frontend/src/features/billing/model.ts)
requires a paid invoice and matured release date, while the
[server release function](../../rust_api/src/db/payments.rs) only requires an
invoice with positive held retention and a zero top-level retention percent.
It does not cap the new invoice to the original retention amount. The UI
creates its release invoice first and marks the source invoice released in a
separate retryable request; the dedicated endpoint performs both operations
in one transaction. Shared document saving can fall back to
`meta_json.retention_percent` when the top-level value is zero, so retained
source metadata may also reapply retention to a release invoice.

## Client tax number

The [client form](../../frontend/src/features/clients/schemas.ts) sends
`tax_id`, and the [schema](../../frontend/src/api/resource-schemas.ts) reads it
back. The database migration adds a `clients.tax_id` column. However, the
[Rust client payload](../../rust_api/src/routes/clients.rs) does not contain
the field, and the [save statements](../../rust_api/src/db/clients.rs) do not
write it. The [frontend test](../../frontend/src/features/clients/clients.test.tsx)
uses a mocked server; it verifies the UI request, not backend persistence.

## Sign-in identifier

The [login screen](../../frontend/src/auth/login-page.tsx) labels its input
"Email or username", but [password authentication](../../rust_api/src/auth.rs)
looks up the supplied string in the `email` column, case-insensitively. A
separate username lookup is not present in the inspected password function.

## Invoice payment status

The [transition response](../../rust_api/src/db/documents.rs) reports payment
availability for a restricted set of invoice statuses, while the inspected
[single-payment function](../../rust_api/src/db/payments.rs) checks kind and
outstanding amount without an explicit status rejection. Multi-invoice
allocation explicitly rejects draft, pending approval, and void invoices.
The broader effects and whether additional constraints apply elsewhere still
need verification.

## Portal checkout return feedback

The [checkout creation code](../../rust_api/src/db/portal.rs) uses `paid=1`
and `cancelled=1` in its return URLs. The [portal page](../../frontend/src/features/portal/public-portal-page.tsx)
checks `payment=success` and `payment=cancelled` to show return feedback.
This mismatch concerns the visible return message; it does not by itself prove
that the separate Stripe webhook fails to record a payment.

The webhook applies `min(session amount, current collectible balance)` and
marks the session completed even if that amount is zero or lower than the
original Checkout amount. The excess is not represented as unapplied credit or
automatically refunded; users need to reconcile that changed-balance case
outside the success page.

## Retail date boundaries

The [day-close helper](../../rust_api/src/db/day_close.rs) obtains its current
date from UTC. The [sale-entry logic](../../rust_api/src/db/customer_accounts/sales.rs)
uses `org_today` for the cashier's date restriction. These checks can use
different calendar dates near a timezone boundary. Other date-sensitive
workflows have not yet been exhaustively compared.

## Price resolution parameters

The [item adapter](../../frontend/src/api/items.ts) contains a comment saying
an explicit price list wins when both a list and customer are supplied. The
[server pricing-context function](../../rust_api/src/db/retail_items.rs)
instead returns 422 when both are supplied. Whether a particular UI path can
produce this combination needs separate review.

## Immediate refund on return

The [UI permission table](../../frontend/src/auth/permissions.ts) assigns
refund to owner and admin. The [return handler](../../rust_api/src/routes/customer_accounts.rs)
permits counter roles, including member, and the inspected
[return function](../../rust_api/src/db/customer_accounts/adjustments.rs)
explicitly rejects `refund_now` for cashier but does not contain an equivalent
member rejection. The separate refund endpoint requires admin access. Other
middleware or database constraints have not been exhaustively assessed.

## Archived price lists

The [price-list page](../../frontend/src/features/price-book/price-list-page.tsx)
makes archived lists read-only, and the [selector](../../frontend/src/features/price-book/price-list-select.tsx)
does not offer archived lists. The inspected server
[bulk-update and assignment functions](../../rust_api/src/db/price_lists.rs)
verify that the list exists but do not explicitly reject it when archived.
Database-level constraints and all alternate entry points remain to be checked.

## Price-list import permits duplicate SKU rows and stale previews

The [price import dialog](../../frontend/src/features/price-book/price-import-dialog.tsx)
does not detect duplicate SKUs. The [bulk writer](../../rust_api/src/db/price_lists.rs)
processes rows in order and updates its in-memory current-price map, so later
rows overwrite earlier rows for the same item and the report may count both a
create and an update. Dry-run and commit are separate requests, and the server
does not compare a list version or price snapshot at commit, so the preview
can become stale before saving. Imports commit 500-row batches independently;
a later batch failure leaves prior batches committed.

## Item import opening-stock payload and validation differ from the UI

The [item import parser](../../frontend/src/features/price-book/import-model.ts)
sends `opening_stock` as an exact decimal string, but the Rust
[import row](../../rust_api/src/db/retail_items.rs) expects `Option<f64>`.
Rows with opening stock therefore fail deserialization and are reported with
the generic invalid-row message. The importer validates names and duplicate
identifiers but does not apply the regular item price/tax/stock bounds; a
direct API request can persist negative item values or a negative `opening`
stock movement. The import dialog also sends per-batch idempotency keys that
the [route](../../rust_api/src/routes/retail_items.rs) does not consume, so
there is no server replay guarantee. Existing frontend import tests mock the
API and do not verify these server contracts.

## Goods-ledger editing

The [goods page](../../frontend/src/features/goods-ledger/goods-page.tsx)
uses `canEditRecords` for holding edits, excluding cashiers. The
[API update handler](../../rust_api/src/routes/goods_ledger.rs) instead uses
`require_counter`, which includes cashier. Other restrictions may apply in
the underlying operation.

## Project amount scale and expense date

The [project](../../rust_api/src/db/projects.rs),
[milestone](../../rust_api/src/db/milestones.rs), and
[expense](../../rust_api/src/db/expenses.rs) save functions calculate their
minor-unit fields by multiplying by 100, independently of the currency-aware
[document helpers](../../rust_api/src/db/documents.rs). This differs for
zero- and three-decimal currencies. The expense create statement also uses the
database's current time rather than the submitted `date_logged`, while its
update statement uses the supplied value. Project-expense writes have no server
lower bound for amount, no description requirement, and no category allowlist;
zero and negative amounts are included in project direct-expense profitability
sums. The form also accepts finite zero/negative amounts, although it requires
a description and offers only five categories. Effects on reports and
existing data have not yet been assessed.

## Milestone state and invoice links are not validated by the server

The [milestone save path](../../rust_api/src/db/milestones.rs) persists the
supplied status, billing percentage, amount, and `invoice_id` without
transition/range checks or verifying that the invoice belongs to the project
and organization. The UI offers only `Pending`, `Approved`, and `Invoiced`,
and only shows invoice creation for `Approved`; the backend integration test
successfully stores `Completed`, which project profitability counts as
unbilled when `invoice_id` is null. A direct caller can therefore create
milestone state the UI cannot produce, or mark a milestone linked using an
arbitrary invoice ID.

## Retail sale tax rate precision differs for direct API callers

The [POS rate input](../../frontend/src/domain/sales-tax.ts) stores tax rates
to thousandths of a percentage point. The [sale calculator](../../rust_api/src/db/customer_accounts/sales.rs)
accepts any finite rate from 0 to 100; exclusive tax uses the raw float rate,
while inclusive tax rounds it to thousandths before extracting the tax. Rates
with more than three decimal places can therefore produce an exclusive-tax
amount different from the UI's preview. Normal UI-originated rates stay within
the three-decimal precision.

## Customer-account idempotency is implemented only for sales

The customer-account UI attaches an `Idempotency-Key` to payment, return,
opening-balance, adjustment, refund, and void writes, but their Rust handlers
do not read headers and their writers do not persist idempotency records. Only
the sale handler implements key lookup and transactional persistence. Retrying
a payment, return/refund, or adjustment can create duplicate ledger entries;
opening-balance and void retries return their ordinary conflict instead of
replaying the first result. The UI adapter tests confirm that keys are sent,
but do not exercise server-side replay for these endpoints.

Return retries also repeat stock effects. Return restocking is unconditional
on the inventory module, unlike sale deduction. The server validates only that
the overall return amount is positive; line quantity, unit price, and item
ownership are not validated, so direct API callers can produce signed stock
movements or store invalid item references. See the [return flow](workflows/customer-accounts.md).

## Team member defaults and password checks differ by caller

The [add-member route](../../rust_api/src/routes/organizations.rs) defaults
`create_hr_employee` to true when omitted, while the [team form](../../frontend/src/features/team/member-dialogs.tsx)
defaults it to false and sends the value. Direct add-member requests also
receive no server-side email-syntax or password-length validation. The reset
form enforces an eight-character minimum, but the server accepts any nonempty
password; the generated or supplied reset password is returned once in the
response. Member creation is direct account attachment/creation, not a
pending invitation or email-delivery flow.

## Return tax preview is not persisted by the API

The [return dialog](../../frontend/src/features/customer-accounts/return-dialog.tsx)
previews tax on line returns and includes line tax rates in the request, as
covered by the [sale-tax UI tests](../../frontend/src/features/customer-accounts/sale-tax.test.tsx).
The [Rust return writer](../../rust_api/src/db/customer_accounts/adjustments.rs)
ignores those rates, calculates the return from quantity and unit price only,
and inserts `tax_minor = 0`. For exclusive-tax sales, the displayed return or
immediate refund can therefore be larger than the server's persisted credit.

## Document import objects can outlive jobs or become orphaned

The [upload route](../../rust_api/src/routes/document_imports.rs) writes the
source object before inserting the import-job row. If job creation fails, no
import-path cleanup removes that object. The same module does not delete the
source on extraction failure, stale-job failure, or successful commit. A
failed job cannot be committed and requires a new upload, while the old source
remains unless an external object-lifecycle rule or organization purge later
removes it. The intended per-job retention period and orphan cleanup policy
are not established in the inspected code.

## Verification limitations

The Rust route-catalogue and backend behavior tests could not run because Cargo
is unavailable in the current environment. The API route inventory was
compared to the tenancy matrix with a local source comparison, which is not a
substitute for executing those tests. Full action, contract, schema, and
workflow coverage remains pending in the [coverage ledger](coverage.md).