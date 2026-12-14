# Document status and invoice payments

## Create, edit, and issue

The quote/invoice editor keeps numeric inputs as strings, validates with Zod,
converts them to a `DocumentDraft`, and serializes the payload through
`documentPayload`. Empty lines are omitted. A normal line sends description,
quantity, unit price, type, optional price-book item ID and tax override. A
custom table is sent separately and normalized by the route into `items_json`;
document metadata carries display fields, tax-number snapshot, template
customization, and layout choices. Create requests use a client-generated
idempotency key; updates send `expected_updated_at` for optimistic concurrency.

The form requires a valid issue date, allows an empty due/release date, requires
a normalized currency, and rejects non-finite numeric inputs, negative line
quantity/unit price, and line/subtotal magnitudes over `10^13` minor units. The
Rust payload instead declares issue/due dates optional and does not parse their
calendar format in the save function. It rejects non-finite line quantity and
price and enforces the same absolute line/subtotal/total ceiling, but does not
apply the form's nonnegative line check to direct API callers. Thus clients
that bypass the form can submit negative line values within the server limit.
The server normalizes currency aliases/codes, falls back through metadata and
the existing document currency, then to INR if none normalize.

Rust recomputes document money; client-supplied `total` is not generally
authoritative. Standard line amount is quantity times unit price rounded to
currency minor units; `flatFee` ignores quantity and `descriptionOnly` is
zero. Discounts are applied to subtotal, then tax; shipping, adjustment and
round-off are added before retention is computed from the resulting total.
Explicit line tax categories (`zero_rated`, `exempt`, `reverse_charge`) and
line rates override the document's standard rate. For tax-inclusive prices,
the taxable amount is extracted from the gross line before tax is recorded.
When discounts are apportioned across tax lines, integer shares are assigned
proportionally and the remainder is put on the largest absolute line. Custom
tables calculate their subtotal from configured amount columns, or quantity
times rate columns, while ignoring merged section banners. An empty/zero
subtotal may fall back to a positive legacy `total` field.

Cross-entity and feature checks run on the server: client/project IDs must
belong to the organization; newly linking a client or project requires the
corresponding module; newly adding price-book item IDs requires `price_book`;
payment-application metadata requires payment-applications, projects, and
invoices modules. Adding/changing retention, a BOQ table, or the
construction-subcontractor PDF layout requires projects and the
`milestone_billing` capability. Document kind cannot change on update. An
`expected_updated_at` mismatch returns conflict; the editor reloads the record
so the user can compare before retrying.

Credit notes require an existing invoice that is no longer pre-issue or void,
a strictly positive computed total, and (unless void) total active credits may
not exceed the invoice total. Updating an approved credit note or transitioning
it synchronizes its parent invoice balance. A new approved document may be
created only by a manager. New drafts, open documents, and pending approvals
may defer reference assignment; exposing/approving a quote or invoice assigns
its reference, with collisions rejected. Issued invoices snapshot organization
bank details if no document-specific bank details were supplied.

The invoice detail dialog offers full credit (copy source line items) or a
partial single line (quantity one, entered amount). It inherits the invoice's
client, project, currency, tax rate, inclusive-tax setting, and discount; a
manager may approve immediately, while other editors create a draft. The
default note identifies the original invoice. Active-credit validation counts
all non-void credit notes, including drafts and pending approval, to reserve
room; invoice collectible balance subtracts only approved credit notes. That
balance is `max(total - retention - approved credits - payments, 0)`. Voiding
an approved note removes it from the approved-credit sum and synchronizes the
invoice status/balance. Credit-note creation does not itself issue a refund or
transfer money.

The UI's issue action saves first. A non-manager saves as `pending_approval`
and completes without approving or generating a PDF. A manager saves, then
calls the status endpoint to approve, then renders and uploads the PDF. Editing
an already-issued document saves and regenerates its PDF. PDF/status failures
leave the saved document in place; the UI retries only the unfinished step and
blocks another save until it succeeds or the user explicitly continues editing.
Ordinary draft save does not run the issue/PDF sequence. Local editor recovery
is described in [draft recovery](../technical/draft-recovery.md).

The server prevents edits to issued invoice currency, client/project IDs,
reference, recipient/email/address, tax rate, discount, shipping, adjustment,
round-off, retention percentage, issue date, or line items. The server's lock
comparison does not include due date, notes, payment terms, bank details, or
PDF layout; the UI also presents notes, payment terms, and PDF options as
editable. Exact editability can therefore be broader than the UI warning's
short description.

## Document access and status

The document list and detail handlers use `can_read` and the module for the
document kind. List requires `kind` to be `quote`, `invoice`, or
`credit_note`; it returns an array. Create and update require `can_edit`, check
the relevant module, and perform the save in an immediate transaction.

The transitions endpoint returns the kind, current status, allowed targets,
whether invoice money is locked, and whether payment can be recorded according
to the current status. The UI loads this endpoint to present status actions.
The separate status-update handler requires `can_manage` and the relevant
module before invoking the transition logic. The helper's actor-dependent
transition list must not be mistaken for permission to call that handler.

For a manager, the transition helper permits:

| Kind and current status | Target statuses, excluding the current value |
| --- | --- |
| Invoice: `draft`, `open`, `pending_approval` | `draft`, `open`, `pending_approval`, `approved` |
| Invoice: `approved` | `overdue`, `void` |
| Invoice: `overdue` | `approved`, `void` |
| Invoice: `partially_paid`, `paid`, `paid_retention` | `approved` only when total recorded payments are zero |
| Invoice: `void` | None |
| Quote: `draft`, `open`, `pending_approval` | `draft`, `open`, `pending_approval`, `approved`, `rejected` |
| Quote: `approved` | None |
| Quote: `rejected` | `draft` |
| Credit note: `draft`, `open`, `pending_approval` | `draft`, `pending_approval`, `approved`, `void` |
| Credit note: `approved` | `void` |
| Credit note: `void` | None |

Recorded payments remove `void` from the invoice targets. Setting a status to
its current value is accepted by the transition checker. Invoice paid statuses
cannot be set manually as a different target; they are derived from payments.
The server normalizes `issued` to `approved` and `cancelled` to `void`.
Transitioning a quote or invoice to `open` or `approved` ensures a document
reference. Voiding sets balance to zero and attempts to unlink associated
milestones; it emits status/void events when the status changes.

## Record an invoice payment

The payment dialog defaults the amount to the displayed outstanding balance,
converts it using the effective currency exponent, and sends amount, payment
date, method, notes and metadata. On success it invalidates document data and
closes. The adapter sends an idempotency key and disables automatic refresh for
the request; this alone does not establish server replay behavior.

The server requires invoice-payment capability and `require_edit`. It requires
an amount greater than zero and an invoice belonging to the organization. It
converts the amount to minor units and rejects amounts exceeding
`max(total - retention - credited - paid, 0)`. In an immediate transaction it
inserts the payment, recalculates the invoice balance and status, emits a
payment event and, when applicable, a status-change event. The handler returns
the saved payment row. Payment removal requires `require_manage` and returns
`204` on success.

The transitions endpoint reports payments available only for `approved`,
`overdue`, `partially_paid`, and `paid_retention` invoices. The single-payment
database function inspected here checks document kind and outstanding amount,
but does not itself reject a payment based on invoice status. The separate
multi-invoice allocation path explicitly rejects `draft`, `pending_approval`,
and `void`; do not assume both paths enforce identical conditions.

## Multi-invoice allocation

Allocation requires a positive total and at least one positive allocation,
with no repeated invoice ID. Each target must be an invoice in the current
organization, have an allowed status, share a currency with the other targets,
match the selected client when one is supplied, and not exceed its outstanding
balance. The allocated total cannot exceed the received total; the remainder
is calculated as unapplied. The operation uses an immediate transaction. It
creates one payment row per invoice with a shared payment-group UUID, updates
each invoice's balance/status, and emits payment/status events. On the current
schema, the unapplied remainder is stored on the first payment row. The
response returns group ID, currency, received/allocated/unapplied minor-unit
totals, payment rows, and allocation entries. Allocation-history reads group
rows by that shared ID; a legacy fallback reads the `payment_allocations`
table. That auxiliary table write is best-effort in the inspected code, so
the fallback must not be assumed to provide complete history if its write
failed. Individual payment removal deletes that payment and its auxiliary
allocation rows, then recalculates only its linked invoice; it is not a
whole-group reversal.

## Evidence

- [Document handlers](../../../rust_api/src/routes/documents.rs),
  [transition and status logic](../../../rust_api/src/db/documents.rs),
  [payment handlers](../../../rust_api/src/routes/payments.rs), and
  [payment calculations](../../../rust_api/src/db/payments.rs).
- [Document and payment adapters](../../../frontend/src/api/documents.ts),
  [document editor](../../../frontend/src/features/documents/document-editor.tsx),
  [document form schema](../../../frontend/src/features/documents/schemas.ts),
  [save/issue workflow](../../../frontend/src/features/documents/workflow.ts),
  [document detail](../../../frontend/src/features/documents/document-page.tsx),
  and [payment dialog](../../../frontend/src/features/documents/payment-dialog.tsx).
- Existing UI tests include [document lifecycle](../../../frontend/src/features/documents/final-lifecycle.test.tsx)
  and [payments](../../../frontend/src/features/documents/payments.test.tsx);
  credit-note creation is in [document communications](../../../frontend/src/features/documents/document-communications.tsx).