# Inventory movements

## Inventory screen

The inventory page displays tracked items, on-hand quantities, reorder levels,
and stock status, with low/negative and category filters. It can also show
untracked items. The UI shows movement actions according to its role helpers
and hides stock value when the role cannot see cost. Item lists and movement
history use separate API queries.

## Movement API

`GET /api/v1/organizations/{org_id}/stock-movements` and
`GET /api/v1/organizations/{org_id}/stock/summary` extract an organization
context and require the inventory module. The inspected handlers do not call a
separate explicit role guard. The movement list supports item, reason, and
date filters, clamps `limit` to 1-200 and `offset` to zero or greater, and
returns `{data, total, limit, offset}`. Its reason filter accepts `opening`,
`purchase`, `sale`, `return`, `adjustment`, and `void_restore`. Cost fields
are replaced with null when `can_see_cost` is false.

`POST /stock-movements` requires the inventory module and counter permission.
It accepts an item ID, signed integer `quantity_milli`, reason, and optional
unit cost, note, and movement date. The inspected database function enforces:

- Quantity must be nonzero and its absolute value no greater than
  10,000,000,000,000 thousandths.
- `opening`, `purchase`, and `return` must be positive; `adjustment` requires
  owner or admin. The inspected write function does not explicitly check the
  reason against the list-filter allowlist, so do not infer that it does.
- The item must belong to the organization and have stock tracking enabled.
- A cashier-supplied movement date must equal the organization's current date.
  Without a supplied date, the server uses that date.
- A cashier's submitted unit cost is discarded; cost is also hidden in the
  response when the caller cannot see it.

The server inserts a stock movement and emits a `stock.adjusted` event. The
list and summary derive quantities from movement data. Sales, returns, and
voids stage their own movements on the same transaction as the account entry.
These automatic paths aggregate all lines by tracked item, round line quantity
to thousandths, and write one movement per item with `reference_type` set to
`account_entry`. Sale movements subtract quantity; return movements add it.
Voiding a sale/return sums its linked movement deltas and inserts the opposite
net movement with reason `void_restore`, avoiding direct edits to stock history.

The standalone movement endpoint itself inserts the movement and emits an
event without an explicit transaction. It saves an optional `unit_cost_minor`
on the movement, but does not update `items.cost_price_minor`; stock valuation
uses the item's current cost field times positive on-hand quantity, not each
movement's cost snapshot. The endpoint checks quantity bounds and
positive-only reasons but does not validate `reason` against the read-filter
allowlist or validate movement-date format. Sale `unit_cost_minor` is
discarded from the API payload; viewer responses hide cost fields.

The inventory dialog can select an untracked price-book item. It first turns
tracking on with a separate item update, then records the movement. If movement
recording fails, tracking remains enabled; the dialog keeps that state so a
retry does not repeat the item update. The stock write has an idempotency key,
but the tracking update and movement are not one atomic operation. Cashiers
may not backdate, and the UI presents the server's signed quantity rules.

## Evidence

- [Inventory UI](../../../frontend/src/features/inventory/stock-page.tsx),
  [stock adapter](../../../frontend/src/api/stock.ts), and
  [permission helpers](../../../frontend/src/auth/permissions.ts).
- [Stock handlers](../../../rust_api/src/routes/retail_stock.rs) and
  [stock database logic](../../../rust_api/src/db/retail_stock.rs).
- Existing [inventory tests](../../../frontend/src/features/inventory/inventory.test.tsx)
  and [movement tests](../../../frontend/src/features/inventory/add-stock.test.tsx),
  plus [role and key tests](../../../frontend/src/features/inventory/roles-and-keys.test.tsx).