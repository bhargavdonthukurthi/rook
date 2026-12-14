# Retail day close

## Access and totals

Daily-close routes require both sales and customer-accounts modules. Owner,
admin, member, viewer, and cashier may read daily totals; a cashier is limited
to the implementation's current day. History excludes cashier. Only owner or
admin may close or reopen a day.

The inspected day-close implementation obtains its current day from UTC,
not the organization's timezone. This differs from the cashier sale-entry date
check; see the [discrepancy register](../conflicts-and-gaps.md).

## Close and reopen

Closing requires a date not later than the implementation's current day and
at least one counted value among `cash`, `upi`, `card`, and `bank`, expressed
in minor units. An already-closed day returns conflict. The server calculates
expected figures, stores expected and counted values and their variance
(`counted - expected`), records the actor and note, and emits `day.closed`.
The exact composition of expected figures requires a separate calculation
audit.

Reopening requires a nonblank reason and a currently closed day. The server
marks the day `reopened`, stores the reason and actor, and emits
`day.reopened`. A nonexistent day or one that is not closed is rejected.

## Expected figures

Figures include only account entries in the organization's selected currency
and the half-open date interval `[close_date, close_date + 1 day)`. Active
`SALE` rows contribute to sales count/total. The informational cash-sales
total includes a sale when it has any active linked `PAYMENT` row; it does not
check that payment's method is cash. Expected method totals instead use active
`PAYMENT` rows grouped by lowercased method. Linked payments are separately
reported as `from_sales`; unlinked payments as `from_payments`.

Active `REFUND` rows subtract from their method's expected amount. `RETURN`
rows are reported separately but do not alter expected cash unless a linked
refund entry exists. Unknown payment methods are accumulated in
`unclassified_minor` and excluded from the four expected method totals; unknown
refund methods subtract from that unclassified amount. Posted SQL expenses for
the date reduce cash expected only. Each method's expected amount is
`received - refunded - cash expenses (cash only)`. Variance is counted minus
expected for methods the closer supplied; omitted methods have no variance
entry. The server requires at least one counted field, but does not itself
reject negative counted values or validate date format.

Voided entries are summarized separately. A voided payment/refund is omitted
from this summary when its linked source entry is also void, avoiding a double
count of the cascaded pair. These totals are operational reconciliation
figures, not a ledger balance across currencies.

## Effect on retail entries

The customer-account handlers call `ensure_day_open` before recording sales,
payments, returns, adjustments, and refunds, and before voiding an entry when
its date is found. The helper checks the first ten characters of the supplied
date against a closed day and returns conflict when it finds one. Empty dates
and a missing day-close table bypass that helper's check. Other write paths must
be evaluated individually; this is not a universal lock on every API write.
Close/reopen and account-entry lock checks do not share one transaction, so a
close can race with a write already in progress. This close/write boundary has
not been tested end to end.

## Petty-cash display difference

The close UI combines SQL `source='day_close'` expenses with legacy expenses
in organization metadata. It subtracts only the legacy/unbooked remainder from
the server's expected cash for display and clamps that preview at zero. The
server close calculation subtracts posted SQL cash expenses only; it does not
include legacy metadata expenses and does not clamp a negative expected cash
figure. Consequently, a close made while legacy expenses remain can show a
different preview variance from the expected/variance stored by the server.
See the [discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Daily-close handlers](../../../rust_api/src/routes/reports.rs),
  [close and lock implementation](../../../rust_api/src/db/day_close.rs), and
  [customer-account handlers](../../../rust_api/src/routes/customer_accounts.rs).
- [Day-close UI](../../../frontend/src/features/reports/day-close-panel.tsx),
  [report adapter](../../../frontend/src/api/reports.ts), and
  [reports tests](../../../frontend/src/features/reports/reports.test.tsx).