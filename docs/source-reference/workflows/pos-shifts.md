# POS shifts

## Open and view

The POS editor opens a shift dialog. The shift API permits owner, admin,
member, and cashier roles; the inspected shift handlers do not explicitly
check a module. They use direct database connections rather than the standard
`AppState::conn` helper.

Opening requires a nonnegative `opening_float_minor` and rejects an existing
open shift for the same organization and user. The list returns the current
user's latest open shift and up to 25 recent shifts for the organization.
The inspected open function checks and inserts in separate operations; its
concurrency guarantees need further review.

## Reconcile and close

The server calculates expected cash as opening float plus cash payments minus
cash refunds recorded since the shift opened. The inspected query filters by
organization, cash method, time, and nonvoided entries; it does not filter by
shift user or outlet. Thus overlapping shifts can include the same cash
activity. Closing requires a nonnegative counted cash amount and an open shift,
then stores expected cash and variance (`counted - expected`).

The close handler authorizes the caller's role and the database function
verifies the shift belongs to the organization. The inspected function does
not additionally require the shift to belong to the current user. Events for
opening and closing are best effort. The inspected sale-entry handler does not
establish that an open shift is required before recording a sale.

## Concurrency and cash scope

Opening checks for an existing open shift, then inserts in a separate
statement; the schema index is not unique. Concurrent open requests for one
user can therefore both pass the check. Closing reads the shift, computes cash
activity, then updates by organization and shift ID without a transaction or
`status='open'` condition. Concurrent close attempts can both compute/store
results, with the later update replacing the earlier count and both potentially
emitting events. A payment committed after the cash query but before the close
update can be absent from the stored expected total.

Cash activity is selected by `created_at >= opened_at`, organization, active
status, and method `cash`; it does not filter by shift user, outlet, or entry
date and has no end-time bound until queried. Any active cash `PAYMENT` row
counts as cash-in, while `REFUND` counts as cash-out. The helper does not
require a linked sale/return. Thus separate overlapping shifts can include
the same cash entries, and any member/cashier allowed by the route can close
another user's organization shift.

## Evidence

- [Shift handlers](../../../rust_api/src/routes/shifts.rs),
  [shift calculation and persistence](../../../rust_api/src/db/shifts.rs), and
  [sale-entry handler](../../../rust_api/src/routes/customer_accounts.rs).
- [POS shift dialog](../../../frontend/src/features/customer-accounts/pos-shift-dialog.tsx)
  and [shift adapter](../../../frontend/src/api/shifts.ts).