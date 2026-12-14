# Recurring invoice schedules

## Schedule management

The recurring invoices screen lists schedules and offers creation and manual
draft generation. The API requires the invoices module. Owner, admin, member,
and viewer may list; owner, admin, and member may create, update, toggle, and
generate; owner or admin may archive, restore, or permanently delete. These
handlers use direct database connections, not the `AppState::conn` helper.

The schedule page's remove action archives a schedule; it does not hard-delete
it. Archived schedules are hidden from that page and appear under Settings →
Cleanup, where they can be restored or permanently deleted. Permanent deletion
requires the schedule to be archived and never to have generated an invoice;
the database returns a conflict otherwise. The recurring page's archive
confirmation says restore is available in Cleanup, and previously generated
invoices remain available.

A schedule requires a nonblank title, an organization customer, and at least
one line. Frequency must be `weekly`, `monthly`, or `quarterly`; its default is
monthly. A supplied project is checked within the organization. Due days and
tax rate are clamped to at least zero. The inspected create function stores the
trimmed next-run date but does not itself validate its date format.

Each stored line has description, quantity and unit price in minor units. The
server trims descriptions but does not require nonblank text or validate
quantity/price ranges; the page only creates one positive-amount, quantity-one
line. A schedule does not store currency. Generation uses the organization's
current normalized currency and exponent to turn saved unit-price minor units
into invoice prices, so a currency change between schedule creation and
generation changes the interpreted major-unit price. Tax rate defaults to
zero in the route payload and is clamped only at zero, with no upper bound.

## Generate a draft

Manual generation loads the schedule, creates an invoice using its scheduled
date and due-day offset, advances the next-run date, emits an event, and
commits these operations in an immediate transaction. It uses the
organization's normalized currency and exponent to convert stored line prices
into invoice line values. Weekly advances by seven days; monthly and quarterly
use calendar-month addition with a day-count fallback.

The generated invoice uses the schedule's client/project, lines, note and tax
rate; due date is `next_run_date + max(due_days, 0)`. It is a `draft` invoice
with the generic document calculation and numbering behavior. A valid monthly
or quarterly date advances by one or three calendar months; invalid stored
dates are returned unchanged by both the date-add and next-run helpers. Each
generation creates one invoice and advances the date once; there is no
catch-up loop.

The worker automatically processes up to 200 schedules whose next-run date is
due, ordered by date then ID. It selects only active schedules for active
organizations with the invoices module enabled. Each generation uses an
immediate transaction to create the invoice, advance the schedule, and emit
the event. A per-schedule error is logged and skipped; other due schedules
continue. The worker uses the schedule creator as invoice actor, falling back
to the earliest org member and then user ID 1. Manual generation still does
not check the active flag, though it rejects archived schedules. The shared
generation function does not recheck the selected due date, so manual
generation racing with a worker-selected schedule can generate another invoice
for that schedule before the worker advances it.

## Evidence

- [Recurring handlers](../../../rust_api/src/routes/recurring.rs),
  [schedule and generation logic](../../../rust_api/src/db/recurring.rs), and
  [worker pass](../../../rust_api/src/worker/mod.rs).
- [Recurring UI](../../../frontend/src/features/documents/recurring-page.tsx),
  [recurring API adapter](../../../frontend/src/api/recurring.ts), and
  [UI tests](../../../frontend/src/features/documents/recurring-page.test.tsx).