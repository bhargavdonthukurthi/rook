# Retail modules API contract (price_book, customer_accounts, inventory, goods_ledger)

Source of truth for the backend agents and the frontend agents building these modules in parallel. The backend implementation must follow it exactly; if it has to deviate, update this file in the same change. Approved plan: `~/.claude/plans/precious-watching-tiger.md` (summary in the PR description).

Conventions
- Base path `/api/v1/organizations/{org_id}`. Every route uses `org_context(roles=..., modules=(...), strict_modules=True)`. Roles: GET = READ_ROLES, POST/PUT = EDIT_ROLES, DELETE and void/adjust/refund/archive/restore = MANAGE_ROLES.
- Money is integer minor units (`*_minor`) in the **organization currency** (retail v1 is single-currency per org). Quantities in stock and goods are integer thousandths (`*_milli`, 3 decimals). Sale/return **lines** use a decimal `quantity` (max 3 decimals) and `unit_price_minor`.
- Dates are `YYYY-MM-DD`. Booleans are real booleans in JSON. Unknown request fields are rejected (422).
- Paged lists return `{ "data": [...], "total": n, "limit": n, "offset": n }` (extra top-level keys allowed where stated). `limit` default 50, max 200.
- Errors are FastAPI `{ "detail": "..." }` (422 validation, 404 not found / other org, 409 conflict, 403 role/module).
- Handler function names are the OpenAPI operation ids: keep them unique and stable (listed in brackets).
- Every mutating route records an event (names in `events.EVENT_TYPES`).

## price_book (modules: `price_book`)

Item: `{ id, name, sku, barcode, unit, category, price_minor, cost_price_minor, tax_rate, track_stock, reorder_level_milli, archived_at, stock_on_hand_milli, meta_json, created_at, updated_at }`
- `sku`, `barcode`, `cost_price_minor`, `tax_rate`, `reorder_level_milli`, `archived_at` may be `null`. `stock_on_hand_milli` is `null` unless the `inventory` module is enabled for the org and the item has `track_stock`.
- ItemPayload: `{ name (1-200, required), sku?, barcode?, unit? (default "each"), category? (default ""), price_minor (>=0, required), cost_price_minor?, tax_rate? (0-100), track_stock? (default false), reorder_level_milli?, meta_json? }`. Strings are trimmed; empty `sku`/`barcode` become null. SKU unique per org case-insensitively; barcode unique per org; violation = 409.

- `GET /items` [list_items]: query `q` (matches name, sku, barcode, category), `sku`, `barcode` (exact), `category`, `archived` (default false), `track_stock`, `limit`, `offset`. Ordered by name. Paged.
- `GET /items/categories` [list_item_categories]: `string[]` of distinct non-empty categories, sorted.
- `POST /items` [create_item] (EDIT) -> Item. Event `item.created`.
- `GET /items/{item_id}` [get_item] -> Item.
- `PUT /items/{item_id}` [update_item] (EDIT) -> Item. Event `item.updated`.
- `POST /items/{item_id}/archive` [archive_item] (MANAGE) -> Item. `POST /items/{item_id}/restore` [restore_item] (MANAGE) -> Item. Events `item.archived` / `item.restored`.
- `DELETE /items/{item_id}` [delete_item] (MANAGE) -> 204. 409 if the item has stock movements (archive instead). Event `item.deleted`.
- `POST /items/import` [import_items] (EDIT): body `{ rows: ItemPayload[] (1-500), dry_run: bool (default true), on_duplicate: "update" | "skip" (default "update") }`. A row matches an existing item by SKU (case-insensitive) when it has one, else by name (case-insensitive). Response `{ dry_run, created, updated, skipped, errors: [{ index, field, message }], results: [{ index, action: "create"|"update"|"skip"|"error", item_id }] }`. When `dry_run` is false and any row has an error, nothing is written and the response is 422 with the same body under `detail`. Duplicate SKUs inside one batch are an error. Event `items.imported` (one per committed batch).

Implementation notes (price_book, as built)
- Field limits beyond the contract: `sku`/`barcode`/`category` max 100 chars, `unit` max 30, money/quantity fields max 10^13. `tax_rate`, `cost_price_minor`, `reorder_level_milli` accept `null`. An empty/whitespace `unit` becomes `"each"`.
- `GET /items`: `archived=false` (default) lists only active items, `archived=true` lists only archived ones. `sku` is an exact, case-insensitive match; `category=` (empty) selects items with no category. `stock=low|negative` returns 422 when the `inventory` module is off; `low` needs `track_stock` and a `reorder_level_milli` and means on hand <= reorder level. `stock_on_hand_milli` is `0` (not null) for a tracked item with no movements while inventory is on.
- `POST /items/{id}/archive` and `/restore` are idempotent (archiving an archived item keeps its original `archived_at`) and always record their event.
- `rows` of `POST /items/import` are typed in OpenAPI as `ItemPayload[]` but validated per row on the server, so one invalid row is reported in `errors` (`index` is the 0-based position in `rows`; `field` is the payload field) instead of rejecting the whole request. A row that is not a JSON object, more than 500 rows, or zero rows is a plain 422. Rows without a SKU that share a name (case-insensitive), and rows sharing a barcode, are also in-batch duplicates (row errors). A barcode held by a different existing item is a row error (rows skipped by `on_duplicate=skip` are not checked). Name matching prefers an active item over an archived one; an update keeps the item's archived state. A unique-index conflict at commit time (a concurrent writer) rolls the whole batch back and returns 409.
- An import row that updates an existing item changes only the fields the row carries (`name` and `price_minor` always): a file with no stock, cost, tax or reorder column leaves those untouched, so it can never untrack an item or wipe its reorder level and `meta_json`. An explicit `null` clears a nullable field. (Create and `PUT /items/{id}` still take the whole payload.)

## inventory (modules: `inventory`, `price_book`)

Movement: `{ id, item_id, item_name, quantity_milli, reason, reference_type, reference_id, unit_cost_minor, note, movement_date, created_by_user_id, created_at }`. `reason` is one of `opening|purchase|sale|return|adjustment|void_restore`. Append-only.
- `GET /stock-movements` [list_stock_movements]: query `item_id`, `reason`, `date_from`, `date_to`, `limit`, `offset`; newest first. Paged.
- `POST /stock-movements` [record_stock_movement] (EDIT): `{ item_id, quantity_milli (signed, non-zero), reason: "opening"|"purchase"|"adjustment"|"return", unit_cost_minor?, note?, movement_date? (default today) }` -> Movement. `sale` and `void_restore` are system-only (422). The item must exist in this org and have `track_stock`. Negative stock is allowed. Event `stock.adjusted`.
- `GET /stock/summary` [stock_summary]: `{ tracked_items, low_stock_count, negative_count, stock_value_minor }` (low = on hand <= `reorder_level_milli`, value = on hand x `cost_price_minor`, negatives count as zero value).
- `GET /items` additionally returns `stock_on_hand_milli` when inventory is on; add query `stock` = `low` | `negative` to filter.
- Stock list ordering is `movement_date` desc, then `id` desc. `date_from`/`date_to` are inclusive `YYYY-MM-DD`; an unknown `reason` or a malformed date is 422. `quantity_milli` is limited to +/- 10^12. `stock/summary` counts non-archived tracked items only; `low_stock_count` includes negative items that have a reorder level; value = round-half-up(on hand x cost / 1000) per item.
- Invoice integration: a document line (`LineItemPayload`) takes an optional `item_id` (alias `itemId`, positive), stored as `"itemId"` in `items_json` only when set. Only `standard` lines move stock. An invoice that is created already `approved`, or that moves from `draft`/`open`/`pending_approval` to `approved` (document save or `PATCH .../status`, including quote conversion), deducts one `sale` movement per tracked item (`reference_type = "document"`, `movement_date` = the invoice's issue date); voiding it adds one `void_restore` movement per item. Retention-release invoices never move stock. Stock hooks (`retail_stock.StockReference`) gained an optional `where` filter for lookup references (documents are looked up by `reference` and `kind = 'invoice'`, newest id wins).

## customer_accounts (modules: `customer_accounts`, `clients`)

Entry types: `SALE` (debit), `OPENING` (debit), `REFUND` (debit), `PAYMENT` (credit), `RETURN` (credit), `ADJUSTMENT` (debit or credit). Settlement is **derived** (never stored): all active debits in `(entry_date, id)` order form a running scale of amounts owed; all active credits form a running scale of money received; each debit is covered by the overlap. A cash sale's linked `PAYMENT` (its `related_entry_id` names an active `SALE` of the same customer) settles that sale directly first, up to the sale's amount, and leaves both scales for that amount, so older open debts such as an opening balance stay open and the cash sale shows `settled` (a linked payment whose sale is void or missing is an ordinary payment; any remainder joins the general pool). Voided entries (`status: "void"`) are shown but never counted.

Entry: `{ id, client_id, entry_type, direction ("DEBIT"|"CREDIT"), amount_minor, currency, entry_date, due_date, reference_no, method, note, lines, related_entry_id, status ("active"|"void"), void_reason, voided_at, created_at, created_by_user_id, running_balance_minor, settled_minor, remaining_minor, settlement ("open"|"partly_settled"|"settled"|null), overdue (bool), settles }`
- `lines`: `[{ description, quantity (decimal), unit_price_minor, amount_minor, item_id|null, covered_minor, coverage ("covered"|"partial"|"open") }]` (empty for entries with only a total). Line `amount_minor = round(quantity * unit_price_minor)`; entry `amount_minor` = sum of line amounts, or the given total when there are no lines.
- `settled_minor`/`remaining_minor`/`settlement`/`overdue` are set for debits (`null`/`0`/`false` for credits and void entries). `overdue` = `remaining_minor > 0` and `due_date` is before today.
- `settles` (credits only): `[{ entry_id, reference_no, entry_date, amount_minor }]` = which debits this credit's money settled.
- `running_balance_minor`: balance after this entry, debits minus credits over active entries up to and including it (positive = customer owes).
- `reference_no`: per-org sequence generated by the server when not supplied (sales and receipts: e.g. `S-000012`, `R-000007`).
- Default `due_date` for SALE/OPENING = `entry_date` + the customer's `credit_days` (`clients.meta_json.credit_days`) else the org `default_due_days`.

Routes
- `GET /customer-accounts` [list_customer_accounts]: query `q`, `only_owing` (bool), `overdue` (bool), `include_walk_in` (default false), `limit`, `offset`. Paged, plus top-level `summary: { total_owed_minor, customers_owing, overdue_minor }`. Row: `{ client_id, name, phone, balance_minor, overdue_minor, oldest_overdue_days, last_payment_date, last_entry_date }`. Sorted by balance desc.
- `GET /customer-accounts/{client_id}/statement?from=&to=` [get_customer_statement]: `{ client: { id, name, phone, email }, currency, from, to, opening_balance_minor, closing_balance_minor, entries: Entry[] (in range, with running balance continuing from opening; settlement computed from the full history), summary: { total_sales_minor, total_received_minor, balance_due_minor, credit_balance_minor, overdue_minor, oldest_overdue_days, last_payment_date } }` (summary figures are for the whole account up to `to`; defaults: whole history).
- `POST /customer-accounts/{client_id}/sales` [record_sale] (EDIT): `{ entry_date, due_date?, note?, reference_no?, lines?: [{ description, quantity, unit_price_minor, item_id? }], amount_minor?, paid_now_minor?, method? }`. Needs `lines` (>=1) or `amount_minor` > 0, not both. With `paid_now_minor` > 0 (cash sale) a linked PAYMENT is created in the same unit of work (`related_entry_id` on both). Returns `{ sale: Entry, payment: Entry|null }`. Event `account.sale_recorded`.
- `POST /customer-accounts/{client_id}/payments` [record_customer_payment] (EDIT): `{ entry_date, amount_minor (>0), method ("cash"|"upi"|"card"|"bank"), note?, reference_no? }` -> Entry (with `settles`). Event `account.payment_recorded`.
- `GET /customer-accounts/{client_id}/settlement-preview?amount_minor=&entry_date=` (`entry_date` optional, default today) [preview_settlement]: read-only `{ amount_minor, settles: [{ entry_id, reference_no, entry_date, amount_minor, remaining_after_minor }], credit_left_minor }` = what a payment of that amount would settle now.
- `POST /customer-accounts/{client_id}/returns` [record_return] (EDIT): `{ entry_date, lines?, amount_minor?, note?, refund_now?: bool, refund_method? }` -> `{ return: Entry, refund: Entry|null }`. Events `account.return_recorded` (+ `account.refund_recorded`).
- `POST /customer-accounts/{client_id}/opening-balance` [set_opening_balance] (EDIT): `{ entry_date, amount_minor (>0), due_date?, note? }` -> Entry. 409 if an active opening balance already exists (void it first). Event `account.opening_balance_set`.
- `POST /customer-accounts/{client_id}/adjustments` [record_account_adjustment] (MANAGE): `{ entry_date, direction, amount_minor (>0), note (required) }` -> Entry. Event `account.adjusted`.
- `POST /customer-accounts/{client_id}/refunds` [record_refund] (MANAGE): `{ entry_date, amount_minor (>0), method, note?, related_entry_id? }` -> Entry. Event `account.refund_recorded`.
- `POST /customer-accounts/entries/{account_entry_id}/void` [void_account_entry] (MANAGE): `{ reason (required) }` -> Entry. Voiding a SALE/RETURN restores/removes stock when inventory is on (phase 3). A cash sale's linked payment is voided with it. Event `account.entry_voided`.
- `POST /customer-accounts/walk-in` [get_walk_in_client] (EDIT): returns `{ client_id, name }` of the org's system walk-in client, creating it on first use (`clients.meta_json.walk_in = true`).
- Implementation notes: entries in a currency other than the org's are settled on their own scale and never mixed (statement adds `balances_by_currency`); statement `summary` also carries `total_returns_minor`, `total_refunds_minor`, `total_opening_minor`; `from`/`to` echo `null` when not given; the list `summary` ignores `q`/`only_owing`/`overdue`; reference prefixes `S-` sale, `R-` payment, `RT-` return, `RF-` refund, `OB-` opening, `AD-` adjustment (race-safe via unique index, migration 30); voiding a SALE voids its linked cash-sale PAYMENT and voiding a RETURN voids its refund-now REFUND; a cash sale also records `account.payment_recorded`.

## goods_ledger (modules: `goods_ledger`, `clients`)

Holding (an IN entry): `{ id, client_id, client_name, direction: "IN", description, quantity_milli, unit, entry_date, ticket_ref, note, released_milli, held_milli, status ("held"|"partially_released"|"released"), releases: Release[], created_at }`; Release (an OUT entry): `{ id, parent_entry_id, quantity_milli, entry_date, note, created_at }`.
- `GET /goods-ledger` [list_goods_entries]: query `client_id`, `status` ("held" default | "released" | "all"), `q`, `limit`, `offset`; holdings newest first. Paged.
- `GET /goods-ledger/summary` [goods_summary]: `{ data: [{ client_id, client_name, open_holdings, held_lines }], total_open_holdings }`. `open_holdings` = number of holdings with something still held; `held_lines` = `[{ description, unit, held_milli }]`, what is still held for that customer grouped by description + unit (case-insensitive). Customers with nothing held are omitted; sorted by client name.
- `POST /goods-ledger/receipts` [receive_goods] (EDIT): `{ client_id, description (1-300), quantity_milli (>0), unit?, entry_date? (default today), ticket_ref?, note? }` -> Holding. Event `goods.received`.
- `POST /goods-ledger/{entry_id}/releases` [release_goods] (EDIT): `{ quantity_milli (>0), entry_date?, note? }` -> Holding. 409 when more than is still held (race-safe). `entry_id` must be a holding (IN); a release id or another org's id is 404. Dates must be `YYYY-MM-DD`; `quantity_milli` must be an integer (floats and strings are 422). Event `goods.released`.
- `PUT /goods-ledger/{entry_id}` [update_goods_entry] (EDIT): `{ description?, unit?, ticket_ref?, note? }` (description/unit only while there are no releases: 409 when they would change after a release; an empty body is 422; only holdings can be edited, a release id is 404) -> Holding. Event `goods.updated`.
- `DELETE /goods-ledger/{entry_id}` [delete_goods_entry] (MANAGE) -> 204. The path parameter is named `goods_entry_id` in the OpenAPI spec (URL unchanged). An OUT (release) can always be deleted; an IN only when it has no releases (else 409). Event `goods.deleted`.

## Wire fixtures

`frontend/src/test/retail-wire/` holds the real response of every route the frontend calls (plus the main 409/422 bodies), generated by `backend/tests/retail_wire_fixtures.py` from the requests the frontend adapters and form payload builders send (`requests.json`, recorded by `frontend/src/test/retail-wire.test.ts`). The vitest file parses each response with the frontend zod schemas and fails when the shapes drift apart; see the docstring of the script for the three regeneration steps.

## Retail dashboard overview (module: `customer_accounts`, requires `clients`)

- `GET /customer-accounts/overview` [get_customer_accounts_overview] (READ roles, `strict_modules=True`): one call for the retail dashboard. Query `days` (integer 7-90, default 30) sets the trend window. Response:

```json
{
  "currency": "INR",
  "as_of": "2026-10-30",
  "totals": {
    "owed_minor": 0, "overdue_minor": 0, "customers_owing": 0,
    "sales_today_minor": 0, "sales_month_minor": 0, "sales_count_month": 0,
    "received_today_minor": 0, "received_month_minor": 0, "payments_count_month": 0
  },
  "trend": [{ "date": "2026-10-30", "sales_minor": 0, "received_minor": 0 }],
  "top_debtors": [{ "client_id": 1, "name": "Ravi", "balance_minor": 0, "overdue_minor": 0, "oldest_overdue_days": null }],
  "recent": [{ "id": 1, "client_id": 1, "client_name": "Ravi", "entry_type": "SALE", "direction": "DEBIT", "amount_minor": 0, "entry_date": "2026-10-30", "reference_no": "S-000001", "status": "active" }]
}
```
  - `owed_minor`, `overdue_minor`, `customers_owing` are the same figures as the `summary` of `GET /customer-accounts` (credit balances are not netted against what others owe).
  - "Sales" are active SALE entries; "received" are active PAYMENT entries (a cash sale counts as both). "Month" is the calendar month of `as_of`; "today" is `as_of`. Void entries are never counted.
  - `trend` has one row per day for the last `days` days ending today, oldest first, zeros included.
  - `top_debtors`: up to 5 customers with a positive balance, largest first, the walk-in customer excluded; `oldest_overdue_days` is null when nothing is overdue.
  - `recent`: the 8 latest entries by (`entry_date` desc, `id` desc), void ones included with `status: "void"`.
  - Event: none (read only). Not exposed to agents.
