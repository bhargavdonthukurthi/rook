# Customer account entries

These are customer-ledger entries, distinct from the separate invoice-payment
flow. The customer-account capability requires the `customer_accounts` and
`clients` modules. Most mutations below also check the [day-close lock](day-close.md).

## Payment and settlement preview

Recording a customer payment requires counter permission, an existing customer
in the organization, a valid entry date, and a positive `amount_minor`.
Cashiers may only use the organization's current date. The server checks or
generates a reference, writes a `PAYMENT` / `CREDIT` entry and event in an
immediate transaction, and returns its computed statement view.

Settlement preview requires read permission and computes a hypothetical credit
entry against the customer's existing statement without inserting it. It
returns the amount, settlements and remaining credit. Unlike persisted
payment recording, the inspected preview path does not validate that the
amount is positive or the optional date is valid before calculating.

## Settlement ordering and balances

Active entries are sorted by `entry_date`, then ID, and partitioned by exact
currency string; there is no cross-currency conversion. `SALE`, `OPENING`,
and `REFUND` are debits; `PAYMENT` and `RETURN` are credits; adjustments use
their stored direction. Voided/non-active rows remain visible but do not
change totals or allocations.

Direct links are applied first and capped by their target's remaining face
amount: a payment can settle its related sale, and a refund can reverse its
related return. Remaining credits are then pooled and allocated by chronological
debit order, so a credit can settle earlier debt or remain available for a
later sale. The statement exposes per-entry `settles`, settled/remaining
amounts, running balance, and line coverage. Line coverage consumes each
debit's settled total in stored line order.

Overdue means a positive remaining debit with a nonempty `due_date` earlier
than organization-local today; due today is not overdue. Currency totals
include sales, payments, returns, refunds, opening balances, debit/credit
totals, positive balance due or credit balance, overdue amount/count/age, and
last payment/entry dates. A customer payment is not capped to current debt;
surplus remains a credit balance.
## Returns, refunds, and adjustments

A return requires counter permission and a positive total derived from lines or
an amount. A cashier is limited to today's date, cannot request an immediate
refund, and must supply lines. The transaction records a `RETURN` / `CREDIT`,
stages applicable stock restock, and, when `refund_now` is true, records a
linked `REFUND` / `DEBIT` entry. The inspected server's role check for
`refund_now` differs from the UI; see the [discrepancy register](../conflicts-and-gaps.md).

Return line amounts are quantity times unit-price minor units, rounded to the
nearest minor unit, and the total must be positive. The return calculation
does not apply sale discounts or tax and stores `tax_minor = 0`. The return UI,
however, previews sales tax on line returns and sends the selected per-line
rates; the server ignores those rates, so the previewed total/refund can exceed
the persisted return amount for exclusive-tax pricing. Amount-only returns
carry no tax rate. Restock staging occurs in the same
immediate transaction, but unlike sale deduction it is not gated by the
organization's inventory module. The restock helper checks only whether the
item is marked `track_stock`; when that is true, it records a stock movement
even with inventory disabled. The UI restricts line quantity to positive and
unit price to nonnegative, but the server does not validate either per-line
value or item ownership; a crafted return can store invalid item lines and
signed stock movements. Immediate refund creates a linked debit equal to the
return total, so the return credit does not also remain as customer credit.

The customer-account dialogs send an `Idempotency-Key` and keep it for retries.
Only the sale route reads that header and persists a key; payment, return,
opening-balance, adjustment, refund, and void handlers ignore it. A timeout
retry can therefore create duplicate payments, returns/refunds, standalone
refunds, or adjustments. Repeating opening-balance or void instead reaches
their ordinary conflict paths, not a replay of the first response. The return
retry can also repeat linked refund and stock effects. This differs from the
sale endpoint's implemented idempotency flow; see the
[discrepancy register](../conflicts-and-gaps.md).

The separate refund and adjustment endpoints require admin access. The
opening-balance endpoint requires edit access; credit-term updates require
admin. Their complete amount, relationship, and balance validations remain
to be audited.

Source-level input constraints differ across these actions: adjustments
require a positive amount, a valid `DEBIT`/`CREDIT` direction, and a nonblank
note. Opening balance allows only one active `OPENING` entry and validates its
date/due-date order, but the inspected save function does not require a
positive amount. Standalone refund validates its date and that an optional
related entry belongs to the customer, but does not check positive amount or
that the linked entry is a return. Return lines also do not reuse the sale
line's quantity, unit-price, and item-ownership validation. These are server
validation gaps, not guarantees supplied by the UI.

## Void an entry

Voiding requires admin access and checks the entry's day when available. It
rejects an already-void entry and performs the update in an immediate
transaction. For a sale or return, the code stages reversal of its stock
movements. It can also void a directly linked payment or refund when the
linked entry is active, has the expected type, and links back to the original.
The server emits an event and returns the recomputed statement view. This is
not a blanket guarantee that every related entry is reversed.

## Evidence

- [Customer-account handlers](../../../rust_api/src/routes/customer_accounts.rs),
  [payment and preview logic](../../../rust_api/src/db/customer_accounts/payments.rs),
  [return and void logic](../../../rust_api/src/db/customer_accounts/adjustments.rs),
  and [statement calculation](../../../rust_api/src/db/customer_accounts/statement.rs).
- [Account UI](../../../frontend/src/features/customer-accounts/) and
  existing [role tests](../../../frontend/src/features/customer-accounts/roles.test.tsx)
  and [dialog tests](../../../frontend/src/features/customer-accounts/dialogs.test.tsx).
- The [return dialog](../../../frontend/src/features/customer-accounts/return-dialog.tsx),
  other customer-account dialogs, and [shared key helper](../../../frontend/src/api/idempotency.ts)
  send/reuse keys; only the sale route consumes one.