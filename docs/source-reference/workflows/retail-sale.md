# Retail sale entry

## UI and endpoint

The sale entry screen is `/org/:orgId/sales/new`. It accepts a customer ID
in the URL or `mode=walkin`, protects unsaved changes, and offers save with a
receipt or save and start another sale. It uses the customer-account adapter
to post to `POST /api/v1/organizations/{org_id}/customer-accounts/{client_id}/sales`.
The server requires `require_counter` and the sale-entry capability, and
checks that the business day is open.

## Validation and calculation

- The customer must exist in the current organization. A cashier may only
  record a sale dated today in the organization's timezone.
- The request supplies either sale lines or `amount_minor`, not both. Lines
  must be nonempty and each requires a description, valid quantity, and a
  nonnegative bounded unit price. A referenced item must belong to the org.
- A line's gross amount is calculated using quantity in thousandths and the
  unit price in minor units, rounded using integer arithmetic, before line
  discounts. Bill-level discount is applied to the line subtotal. The resulting
  amount must remain positive and within the server limit.
- Tax is applied only when organization account-sales tax is enabled. For
  amount-only sales, the rate is the payload rate or organization rate. For
  line sales, each line uses explicit line rate (including explicit zero),
  then the linked item's rate, then organization rate, then zero. A bill-level
  discount is allocated across line nets before line tax is calculated. For
  exclusive prices tax is added to the discounted subtotal; for inclusive
  prices the tax portion is extracted and the payable total does not grow.
  Rates must be finite and in 0..100. The amount-only path stores one tax
  amount; line sales persist per-line rates and tax amounts in `items_json`.
  The UI rate input is quantized to 0.001 percentage points, but the server
  accepts more precision. Its exclusive calculation uses the raw float rate,
  while the inclusive calculation rounds to thousandths of a percentage
  point, so direct requests with extra precision can differ from the UI
  preview.
- The amount paid now cannot exceed the total. A walk-in sale must be paid in
  full. If there are multiple tenders, each must be positive and within the
  limit, and the server sums them; otherwise it uses the single payment fields.
- An explicit due date cannot precede the sale date. Otherwise, paid-in-full
  and walk-in sales have no due date; credit sales use customer credit days or
  the organization default.
- When a credit limit applies, policy `warn` returns a warning for an
  over-limit sale; policy `block` rejects it unless the request explicitly
  overrides and the role is owner or admin. Policy `off` does not apply the
  check.

## Persistence and retry

The sale database function stages the sale, events, applicable inventory
deduction, linked payment entries, and any idempotency record in an immediate
transaction. The POS UI sends one stable UUID per sale dialog and reuses it on
retry; successful save renews the key for the next sale. The header is optional
to direct API callers; when supplied it is trimmed and limited to 1-200 UTF-8
bytes. The key is unique per organization, user principal, and key value; the
request hash covers the endpoint and serialized payload. An identical request
returns the stored response with HTTP 200 and `idempotent-replay: true`. Reuse
with a changed payload returns 422. A failed sale transaction rolls back its
idempotency record, so retrying the same request may run normally; on a
concurrent uniqueness conflict the handler re-reads and returns the matching
saved response.

Inventory deduction is skipped unless the organization has the `inventory`
module enabled. When enabled, only line items whose item has `track_stock`
enabled produce a movement; quantities for repeated lines of the same item are
summed into one `sale` movement linked to the account entry. The sale path
does not compare the deduction with on-hand stock, so it can create a negative
balance. A stock movement or event failure rolls the enclosing sale
transaction back. The existing backend test covers deduction, idempotent
replay, and no movement when the module is disabled, but does not establish a
negative-stock rejection policy.

The sales register is a separate read flow. It requires `require_read` and the
sales-register capability, supports filters, and clamps list `limit` to 1-200
and `offset` to at least zero. Cost visibility for its summary is passed from
`can_see_cost`.

## Evidence

- [Sale page](../../../frontend/src/features/customer-accounts/sale-pos-page.tsx),
  [sale editor](../../../frontend/src/features/customer-accounts/sale-pos-editor.tsx),
  and [account adapter](../../../frontend/src/api/accounts.ts).
- [Sale handler](../../../rust_api/src/routes/customer_accounts.rs),
  [sale persistence](../../../rust_api/src/db/customer_accounts/sales.rs),
  and [sales register handler](../../../rust_api/src/routes/sales.rs).
- Tax precedence and discount cases are covered by the backend
  [domain 4 tests](../../../rust_api/tests/domain4_test.rs) and frontend
  [sale-tax tests](../../../frontend/src/features/customer-accounts/sale-tax.test.tsx).
- Replay and changed-payload behavior are covered by the backend
  [domain 4 idempotency test](../../../rust_api/tests/domain4_test.rs).
- The frontend key lifecycle is in the
  [write-key helper](../../../frontend/src/api/idempotency.ts) and sale editor.
- Existing [point-of-sale UI tests](../../../frontend/src/features/customer-accounts/sale-pos.test.tsx).