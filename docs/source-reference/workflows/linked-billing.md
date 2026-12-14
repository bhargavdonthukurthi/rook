# Quote and milestone billing

## Create a project from a quote

`POST /api/v1/organizations/{org_id}/quotes/{quote_id}/create-project`
requires the quotes and projects modules and edit permission. The server
requires an existing quote in the organization, status `approved`, and a
pricing mode other than `rates_only`.

The project receives the quote's client, total as contract value, `Active`
status, current start time, and metadata containing the source quote ID. Its
name comes from the quote project field or a recipient-based fallback; the
tagline comes from the first line of notes or a quote-reference fallback. The
function links the quote to the new project, emits `quote.converted_to_project`,
and returns both records. The inspected handler does not wrap this sequence
in an explicit transaction, so this page does not claim atomicity or duplicate
prevention for this path.

## Dedicated milestone invoice endpoint

`POST /api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}/invoice`
requires edit permission and progressive-billing capability: projects and
invoices modules plus the `milestone_billing` feature. The milestone must
belong to the given project in the organization, and the payload must be an
invoice targeting that project. An existing milestone invoice ID or status
`Invoiced`/`Billed` produces a conflict.

The handler uses an immediate transaction around invoice creation, a
conditional milestone update to `Invoiced`, and event emission. If the
conditional update affects no rows, the function reports a conflict. The
response contains the invoice and updated milestone. Other document validation
inside the shared save logic still applies.

## Linked invoice UI

The linked invoice screen supports quote, milestone, and retention sources.
It loads the source and related data before constructing a draft. The quote
branch requires an approved quote. The milestone branch requires the UI's
`milestoneEligible` predicate and a valid project ID. The retention branch
applies its own eligibility predicate.

This UI does **not** call the dedicated milestone-invoice endpoint in the
inspected flow. It saves through the regular document editor and later links
the saved invoice with a separate milestone update. The `LinkedInvoiceWorkflow`
tracks the saved document and a `link-failed` state, allowing the linking step
to be retried without creating another invoice. These requests are not the
same atomic operation as the dedicated endpoint. Quote linking and retention
linking likewise use their own subsequent requests; their complete behavior
remains to be traced.

## Retention release

The UI action is offered only when the source invoice has positive retention,
is `paid` or `paid_retention`, remains `held`, and its release date is before
the browser's current time. It builds a draft invoice with reference
`RET-{original reference}`, one line for the saved retention amount, and
top-level `retention_percent = 0`. After the invoice is saved, a separate
optimistic-concurrency document update marks the original invoice's retention
as released. The linked workflow retains the saved invoice identity and lets
the user retry only that source update if it fails; invoice creation and source
release are not one transaction in this UI path.

The dedicated `POST /invoices/{invoice_id}/retention-release` route instead
requires progressive-billing capability and edit permission and runs invoice
creation plus the original retention-status update in one immediate
transaction. The server verifies invoice kind, positive retention amount,
held/not-yet-released status, and a top-level zero retention percent, but does
not check that the original invoice is paid or that the release date matured.
It also does not cap the new invoice's amount to the source retention amount.
Because shared document saving can read `retention_percent` from `meta_json`
when the top-level value is zero, a copied source metadata value can potentially
restore a positive rate on the release invoice. These server/UI differences
are recorded in the [discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Workflow handlers](../../../rust_api/src/routes/workflows.rs),
  [workflow database logic](../../../rust_api/src/db/workflows.rs),
  [capability checks](../../../rust_api/src/capabilities.rs), and
  [route registration](../../../rust_api/src/routes/mod.rs).
- [Linked invoice UI](../../../frontend/src/features/billing/linked-invoice-page.tsx)
  and [draft and link workflow](../../../frontend/src/features/billing/model.ts).
- Existing [billing model tests](../../../frontend/src/features/billing/model.test.ts)
  and [billing UI tests](../../../frontend/src/features/billing/billing.test.tsx).