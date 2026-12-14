# Suppliers and purchases

## Supplier records

The supplier module provides a list and a statement per supplier. Owner,
admin, member, and viewer may read; owner, admin, and member may create or
update; only owner and admin may delete. A new supplier requires a nonblank
name. Deletion is rejected if the supplier has purchase entries, including
bills or payments.

These handlers obtain a connection directly from `state.db.connect()` rather
than through `AppState::conn`; the latter's five-second busy-timeout setup is
not applied by the inspected supplier handlers.

## Purchase bill

An owner, admin, or member may record a bill. The supplier must belong to the
organization; a supplied project must also belong to it. The entry date must
be nonblank. A bill can use a nonempty line list or, when lines are absent, a
positive `amount_minor`. Each line requires a description, finite positive
quantity and nonnegative unit cost. The function converts quantity to
thousandths, calculates line totals in minor units, and requires a positive
bill total. An immediate payment must be between zero and that total.

The server creates the bill and any immediate payment in an immediate
transaction. For each referenced tracked item it records a purchase stock
movement; a positive supplied unit cost also updates the item's cost price.
The handler explicitly requires the suppliers module; the inspected bill
function does not separately check inventory module enablement before staging
those tracked-item movements. Bill and payment events are emitted and the
updated supplier statement is returned.

Line total is quantity converted to thousandths times unit cost minor units,
rounded; the bill amount is the sum of those line totals, or a positive
`amount_minor` for an amount-only bill. Header tax uses a nonnegative supplied
`tax_minor`, otherwise the sum of line tax minors; tax rate is clamped to at
least zero and tax category is normalized. Tax is stored separately and is
not added to the computed bill amount. Immediate payment must be between zero
and that computed amount. When positive, it creates a separate `PAYMENT` row
in the same transaction, using the supplied method or `bank`; it is not linked
to a particular bill.

## Supplier payment

Recording a payment requires the same write roles and suppliers module. The
server verifies the supplier, requires a positive minor-unit amount and
nonblank payment method, and creates a payment in an immediate transaction.
It does not reject archived suppliers, validate the date format, or restrict
the method beyond nonblank text. The supplier detail UI hides Pay supplier
for archived records, so payment to an archived supplier is reachable through
the API rather than the normal screen.
The statement calculates billed, paid, and payable totals from non-void
purchase entries. It allocates the supplier's total payments FIFO across active
bills ordered by entry date then ID; an unpaid amount is overdue only when that
bill has a due date earlier than UTC today. There is no per-payment bill
allocation. Standalone payment does not validate entry-date format or cap the
amount at current payable, so excess payment produces a negative payable
balance (supplier credit).

Purchase-entry update changes date, due date, reference, method, note, project
and metadata only; it does not edit amounts, tax or lines. Voiding is
transactional, excludes the entry from statement totals and deletes stock
movements linked to the entry. It does not restore the item's previous
`cost_price_minor` after a voided bill had updated it.

The tax summary's purchase-input calculation treats `amount_minor` as a
tax-inclusive figure and reports `max(amount_minor - tax_minor, 0)` as the
input base. Since the bill writer stores computed line totals in
`amount_minor` and stores tax separately without adding it to that amount, the
reported input base can be understated for bills with nonzero tax. See the
[discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Supplier handlers](../../../rust_api/src/routes/suppliers.rs),
  [supplier and purchase logic](../../../rust_api/src/db/suppliers.rs), and
  [standard connection factory](../../../rust_api/src/state.rs).
- [Supplier page](../../../frontend/src/features/suppliers/suppliers-page.tsx),
  [supplier adapter](../../../frontend/src/api/suppliers.ts), and
  [supplier UI tests](../../../frontend/src/features/suppliers/suppliers-page.test.tsx).