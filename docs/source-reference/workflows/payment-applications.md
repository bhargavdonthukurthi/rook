# Payment applications

## Access and baseline

Application endpoints require the `payment_applications`, `projects`, and
`invoices` modules. Owner, admin, member, and viewer can list, read, and obtain
a contract baseline; create, update, status changes, and conversion require
edit permission. The list returns an array and accepts optional project,
contract, limit, and offset filters.

The contract baseline endpoint verifies the contract and its project in the
organization, resolves the client from the contract or project, and reads the
most recent application by application number to prepare previous progress.
It copies contract items in sort-order/item-number/ID order. Previous values
come from the highest-numbered application regardless of status, matching
contract-item ID first and item number as fallback. Application number is the
next unused positive number within that contract across rows and create/update
events. Reference is a global organization sequence in the form
`PA/<UTC-year>/<three-digit-counter>`, also considering event history. Client
details fall back from contract to project; retention comes from the contract,
tax defaults to 5%, and currency comes from the contract.

## Create and calculate

Creation verifies the project and any supplied contract belong to the
organization and calls the application sequence validator. The payload's
default status is `submitted`, default retention is 10 percent, default tax is
5 percent, and default currency is `AED` when those fields are omitted. These
are payload defaults, not a guarantee of the values shown in every UI form.

The form restricts application number to 1..1,000,000, validates issue date,
normalizes currency, and limits retention/tax to 0..100. The line editor
calculates current amount as scheduled total times current progress percent,
previous amount as scheduled total times previous progress, and cumulative as
previous plus current; the server does not recompute these line fields from
percentages. It sums the supplied `total_amount_minor`, `previous_amount_minor`,
and `current_amount_minor` values. Retention is rounded from current work,
current net is work minus retention, tax is rounded on that net, and total is
net plus tax.

The inspected server calculation sums line totals, previous amounts, and
current amounts in minor units. It then calculates retention by rounding
`current work * retention percent / 100`, subtracts retention from current
work, calculates tax by rounding the remaining amount times tax percent, and
adds tax to obtain the total. Non-draft applications with nonpositive current
work or total are rejected. This calculation is distinct from the generic
[document money helpers](../technical/money.md).

Updates are permitted when the current status is `draft` or `submitted`;
additional sequence and payload validation applies. The UI offers list,
detail, editor, PDF preview/download, and status actions, subject to its own
role and capability checks.

On both create and update, the server writes each line's overall progress and
adds its current amount to the referenced contract item's `billed_amount_minor`.
Update reconciles by subtracting old line current amounts and adding new ones.
This reconciliation runs regardless of application status, including `draft`.
The save path verifies project and contract IDs individually belong to the
organization, but does not verify that the contract belongs to that project or
that each `contract_item_id` belongs to the selected contract. Its item update
is constrained by organization and item ID only. See the
[discrepancy register](../conflicts-and-gaps.md).

## Status and conversion

The status endpoint accepts `draft`, `submitted`, `certified`, or `void`.
Only a submitted application can be moved to draft; an invoiced or void
application cannot be changed through this endpoint. Submitting or certifying
requires positive current work and total. When submitting or certifying with no
saved bank details, the server can snapshot the organization's bank details.
Do not infer a stricter transition graph from the UI's displayed sequence.

Conversion to an invoice requires a submitted or certified application,
positive current work and total, and a payload whose kind is `invoice`.
Already-invoiced applications return a conflict. An immediate transaction
creates the invoice, conditionally changes the application to `invoiced`,
stores the invoice ID and reference, and emits an event. A concurrent change
that prevents the conditional update results in a conflict. The response
contains the invoice and updated application.

## Evidence

- [Application handlers](../../../rust_api/src/routes/payment_applications.rs),
  [database logic and payload](../../../rust_api/src/db/payment_applications.rs),
  and [capability checks](../../../rust_api/src/capabilities.rs).
- [Detail UI](../../../frontend/src/features/payment-applications/payment-application-detail-page.tsx)
  and [API adapter](../../../frontend/src/api/payment-applications.ts).
- Existing [application UI tests](../../../frontend/src/features/payment-applications/payment-applications.test.tsx)
  and [detail tests](../../../frontend/src/features/payment-applications/payment-application-detail.test.tsx).