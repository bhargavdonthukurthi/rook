# Retail modules API contract (price_book, customer_accounts, inventory, goods_ledger, sales)

Source of truth for the backend agents and the frontend agents building these modules in parallel. The backend implementation must follow it exactly; if it has to deviate, update this file in the same change. Approved plan: `~/.claude/plans/precious-watching-tiger.md` (summary in the PR description).

Conventions
- Base path `/api/v1/organizations/{org_id}`. Every route uses `org_context(roles=..., modules=(...), strict_modules=True)`. Roles: GET = READ_ROLES, POST/PUT = EDIT_ROLES, DELETE and void/adjust/refund/archive/restore = MANAGE_ROLES, plus the `cashier` exceptions listed in "Roles and the cashier" below (the cashier is in none of those three sets; the retail routes opt in through `RETAIL_READ_ROLES` / `COUNTER_ROLES`).
- Money is integer minor units (`*_minor`) in the **organization currency** (retail v1 is single-currency per org). Quantities in stock and goods are integer thousandths (`*_milli`, 3 decimals). Sale/return **lines** use a decimal `quantity` (max 3 decimals) and `unit_price_minor`.
- Dates are `YYYY-MM-DD`. Booleans are real booleans in JSON. Unknown request fields are rejected (422).
- Paged lists return `{ "data": [...], "total": n, "limit": n, "offset": n }` (extra top-level keys allowed where stated). `limit` default 50, max 200.
- Errors are FastAPI `{ "detail": "..." }` (422 validation, 404 not found / other org, 409 conflict, 403 role/module).
- Handler function names are the OpenAPI operation ids: keep them unique and stable (listed in brackets).
- Every mutating route records an event (names in `events.EVENT_TYPES`).
- `Idempotency-Key` on a POST: a key whose first request never recorded its outcome (still in flight) answers 409 for 5 minutes; after that the same key runs the request again. Finished keys replay for 14 days as before. A request body with `NaN`/`Infinity` is a normal 422 (never 500).

## Timezone (one per organization; migration 34)

- `orgs.timezone`: an IANA zone name, `TEXT NOT NULL DEFAULT 'UTC'`. Existing organizations are UTC, so nothing changes until an owner or admin sets it.
- Exposed on the organization: `GET /organizations/{org_id}` (and the create / update responses) carry `"timezone": "Asia/Kolkata"` (additive key).
- Set it on `POST /organizations` (optional `timezone`; omitted = `UTC`) and `PUT /organizations/{org_id}` (MANAGE_ROLES; optional `timezone`: **omitted keeps the stored zone**, so the other settings screens that do not send it never reset it). Validated against the tz database (IANA names only: `Asia/Kolkata`, `America/New_York`, `UTC`; no abbreviations such as `IST`, no offsets such as `UTC+5`). The audit event is the usual `org.settings_changed`.
- Every retail "today" is the organization's local calendar day: overdue (a bill is overdue the day after its due date, at LOCAL midnight), the dashboard overview (`as_of`, `sales_today_minor`, `received_today_minor`, month window, trend days), the customer list / statement / settlement preview, the Sales register and summary (`as_of`, default range "this month so far", `today` and `month_to_date` blocks), Payments Received settlement, the default `entry_date` of goods receipts / releases, the default `movement_date` of a stock movement, and the date a voided sale's stock is restored. Invoice / quote / payroll date logic is NOT affected.
- A date the client sends (an entry's `entry_date`, `due_date`, a range) is always taken as is: the zone only decides what "today" is. The web app should send the local date of the shop, which is what the server compares against.

### Errors (exact `detail` strings)
- `Unknown timezone; use an IANA name such as Asia/Kolkata or America/New_York` (422, create and update organization).
- Setting it needs an owner or admin: 403 `Your organization role cannot perform this action` for everyone else (cashier included).

## Roles and the cashier (migration 34)

Roles are `owner`, `admin`, `member`, `viewer` and `cashier` (a counter person). `GET /organizations` returns the caller's role per organization as a plain string; `GET /organizations/{org_id}/members` lists `"role": "cashier"` like any other. Add or change a member with `POST /members` / `PUT /members/{user_id}/role`; their `role` now accepts `cashier`. Rank for member management: viewer < cashier < member < admin < owner (an admin can manage and grant cashiers, not admins or owners; an owner can do anything). Migration 34 rebuilds `org_members` so its `CHECK(role IN (...))` allows `cashier` (copy, drop, rename in one transaction; existing members, ids and join dates are kept). API keys are bound to one organization and require the exact scope for an explicitly mapped route; see the [Rust API key policy](../rust_api/README.md#api-key-and-deletion-compatibility).

The cashier is in no existing role set, so every route that is not listed below answers 403 `Your organization role cannot perform this action` (members list, projects, documents, employees, dashboard, API keys, events, tax rates, ...).

| Area | Cashier can | Cashier cannot |
| --- | --- | --- |
| Organization | `GET /organizations/{org_id}`, `GET /modules` | update organization / timezone / modules / presets, members and roles, API keys, billing, export, delete |
| Customers | `GET /clients`, `GET /customer-accounts`, `/overview`, `/payments`, `/{client_id}/statement`, `/{client_id}/settlement-preview`, `/{client_id}/credit-check` (the credit-limit check of a sale; read only), `POST /customer-accounts/walk-in` | create / edit / delete a customer (`/clients` POST, PUT, DELETE), customer overview with documents (`/clients/{id}/overview`), assign a price list, set credit days or a credit limit (`PUT /customer-accounts/{client_id}/credit-terms`: owner and admin only), import customers |
| Counter | `POST /customer-accounts/{client_id}/sales` (credit, cash, amount-only), `/payments`, `/returns` BY LINES | `refund_now`, a return by amount alone, `/refunds`, `/adjustments`, `/opening-balance`, `/entries/{id}/void` |
| Items and prices | `GET /items`, `/items/categories`, `/items/{id}` (also by `sku`, `barcode`, `q`, `price_list_id`, `client_id`: effective prices), `GET /price-lists`, `/price-lists/{id}`, `/price-lists/{id}/items`, `/price-lists/assignments` | create / edit / import / archive / restore / delete items, `suggest-sku`, any price-list write |
| Stock | `GET /stock-movements`, `GET /stock/summary` (stock levels), item `stock_on_hand_milli` | `POST /stock-movements` of any reason (opening, purchase, adjustment, return) |
| Sales | `GET /sales`, `/sales/{entry_id}`, `/sales/summary` (without margin) | |
| Day close | `GET /reports/daily-close` for today only (the day's totals and `locked`; `close` is always `null`) | any other date (403 `A cashier can only see today's totals`), the history, closing or reopening a day, every other report, every CSV export |
| Goods | `GET /goods-ledger`, `/summary`, `POST /goods-ledger/receipts`, `POST /goods-ledger/{id}/releases` (as a member) | `PUT` / `DELETE` of a holding |

`viewer` is unchanged (reads everything it read, writes nothing) except that it no longer sees cost (below). `member` and above are unchanged.

### Back-dating
A cashier's `entry_date` on a sale, payment or return, and a goods receipt / release (explicit `entry_date`; an omitted one is today anyway), must equal today in the **organization's timezone**: neither earlier (no back-dating) nor later. Owner, admin and member are not restricted. Reconciliation depends on a till not rewriting past days. The unit price on a sale line is still whatever the client sends (the till can discount); price enforcement is not part of this role.

### Hidden fields (cashier and viewer; owner, admin and member see them)
The keys stay in the response with a `null` value (response shapes do not change by role):
- `cost_price_minor` on every item: `GET /items` (list, `sku` / `barcode` / `q` lookups, price-list and customer resolution), `GET /items/{id}`.
- `unit_cost_minor` on every row of `GET /stock-movements`.
- `stock_value_minor` and `archived_stock_value_minor` on `GET /stock/summary` (the four counts, `tracked_items`, `low_stock_count`, `negative_count` and `archived_items_with_stock`, are unchanged: only the two values are hidden).
- `margin` on `GET /sales/summary` is `null` instead of the margin object.
The frontend must render `null` here as "not shown", not as zero.

### Errors (exact `detail` strings; whitelist them in `src/api/errors.ts`)
- `Your organization role cannot perform this action` (403): the route is not for this role, as for every route.
- `A cashier can only record entries dated today` (403): a sale, payment, return or goods receipt / release whose date is not today in the organization's timezone.
- `A cashier can only record a return by lines; ask an owner or admin to record it by amount` (403): `POST /returns` with `amount_minor` instead of `lines`.
- `Only an owner or admin can refund money with a return` (403, existing string): `refund_now` by a cashier (or member).

## price_book (modules: `price_book`)

Item: `{ id, name, sku, barcode, unit, category, price_minor, cost_price_minor, tax_rate, track_stock, reorder_level_milli, archived_at, stock_on_hand_milli, meta_json, created_at, updated_at }`
- `sku`, `barcode`, `cost_price_minor`, `tax_rate`, `reorder_level_milli`, `archived_at` may be `null`. `stock_on_hand_milli` is `null` unless the `inventory` module is enabled for the org and the item has `track_stock`.
- ItemPayload: `{ name (1-200, required), sku?, barcode?, unit? (default "each"), category? (default ""), price_minor (>=0, required), cost_price_minor?, tax_rate? (0-100), track_stock? (default false), reorder_level_milli?, meta_json? }`. Strings are trimmed; empty `sku`/`barcode` become null. SKU unique per org case-insensitively; barcode unique per org; violation = 409.

- `GET /items` [list_items]: query `q` (matches name, sku, barcode, category), `sku`, `barcode` (exact), `category`, `archived` (default false), `track_stock`, `limit`, `offset`. Ordered by name. Paged.
- `GET /items/categories` [list_item_categories]: `string[]` of distinct non-empty categories, sorted.
- `GET /items/suggest-sku` [suggest_item_sku] (READ, module `price_book`, strict): query `category` (max 100) and `name` (max 200), both optional. Returns `{ "sku": "GRO-0001" }`: prefix = the first up to 3 ASCII letters of `category`, upper case (`ITM` when there are none), then `-` and the next free number for that prefix in this org, zero-padded to 4 digits. Next free = the highest numeric suffix among this org's SKUs of the form `PREFIX-<digits>` (case-insensitive, archived items included) + 1, and never a SKU that exists. Read-only: no write, no event, nothing is reserved (a concurrent writer can still take it; the item write then answers 409 and the client asks again). `name` is accepted for later use and does not change the suggestion. Declared before `/items/{item_id}`.
- `POST /items` [create_item] (EDIT) -> Item. Event `item.created`.
- `GET /items/{item_id}` [get_item] -> Item.
- `PUT /items/{item_id}` [update_item] (EDIT) -> Item. Event `item.updated`.
- `POST /items/{item_id}/archive` [archive_item] (MANAGE) -> Item. `POST /items/{item_id}/restore` [restore_item] (MANAGE) -> Item. Events `item.archived` / `item.restored`.
- `DELETE /items/{item_id}` [delete_item] (MANAGE) -> 204. 409 if the item has stock movements (`This item has stock movements and cannot be deleted; archive it instead`) or is named on any sale line / invoice or quote line of the organization, void ones included (`This item is used on sales or invoices and cannot be deleted; archive it instead`). The line check is a bounded, boundary-safe text match on `"itemId": <id>` in `account_entries.items_json` and `documents.items_json` (id 5 never matches 50), and is repeated inside the DELETE statement so a sale recorded meanwhile still blocks it. Event `item.deleted`.
- `POST /items/import` [import_items] (EDIT): body `{ rows: ItemPayload[] (1-500), dry_run: bool (default true), on_duplicate: "update" | "skip" (default "update") }`. A row matches an existing item by SKU (case-insensitive) when it has one, else by name (case-insensitive). Response `{ dry_run, created, updated, skipped, errors: [{ index, field, message }], results: [{ index, action: "create"|"update"|"skip"|"error", item_id }] }`. When `dry_run` is false and any row has an error, nothing is written and the response is 422 with the same body under `detail`. Duplicate SKUs inside one batch are an error. Event `items.imported` (one per committed batch).

Implementation notes (price_book, as built)
- Field limits beyond the contract: `sku`/`barcode`/`category` max 100 chars, `unit` max 30, money/quantity fields max 10^13. `tax_rate`, `cost_price_minor`, `reorder_level_milli` accept `null`. An empty/whitespace `unit` becomes `"each"`.
- `GET /items`: `archived=false` (default) lists only active items, `archived=true` lists only archived ones. `sku` is an exact, case-insensitive match; `category=` (empty) selects items with no category. `stock=low|negative` returns 422 when the `inventory` module is off; `low` needs `track_stock` and a `reorder_level_milli` and means on hand <= reorder level. `stock_on_hand_milli` is `0` (not null) for a tracked item with no movements while inventory is on.
- `POST /items/{id}/archive` and `/restore` are idempotent (archiving an archived item keeps its original `archived_at`) and always record their event.
- `rows` of `POST /items/import` are typed in OpenAPI as `ItemPayload[]` but validated per row on the server, so one invalid row is reported in `errors` (`index` is the 0-based position in `rows`; `field` is the payload field) instead of rejecting the whole request. A row that is not a JSON object, more than 500 rows, or zero rows is a plain 422. Rows without a SKU that share a name (case-insensitive), and rows sharing a barcode, are also in-batch duplicates (row errors). A barcode held by a different existing item is a row error (rows skipped by `on_duplicate=skip` are not checked). Name matching prefers an active item over an archived one; an update keeps the item's archived state. A unique-index conflict at commit time (a concurrent writer) rolls the whole batch back and returns 409.
- An import row that updates an existing item changes only the fields the row carries (`name` and `price_minor` always): a file with no stock, cost, tax or reorder column leaves those untouched, so it can never untrack an item or wipe its reorder level and `meta_json`. An explicit `null` clears a nullable field. (Create and `PUT /items/{id}` still take the whole payload.)

Client behaviour (price book dropdowns and SKUs)
- Category and unit stay free text on the wire; the item form offers them as searchable dropdowns. Categories: the org's used categories (`GET /items/categories`) followed by a built-in starter list (Groceries, Beverages, Snacks, Dairy, Bakery, Fruits & Vegetables, Meat & Fish, Household, Personal care, Stationery, Electronics, Clothing, Footwear, Hardware, Toys, Other); a typed name offers `Create "<text>"`. There is no category table: a category exists once an item uses it, and the Price book category filter lists only categories that exist on items. Units: the standard units are stored as short text (pcs, each, kg, g, l, ml, m, box, pack, dozen, carton, bag, bottle), plus units already used by loaded items and any created text; the default is `each`.
- Import: common unit words map to the stored text (Kg, KG, kilogram -> `kg`; pcs, piece, nos -> `pcs`; litre -> `l`, and so on); unknown text is kept as given. The option "Create a SKU for rows that have none" (default off) works after the first dry run: rows that would be created and have no SKU get one (one `suggest-sku` request per prefix, then counted up locally inside the file), and the file is dry-run again with those SKUs before the import is offered. Rows that match an existing item by name get no SKU, so they still match it.

### Opening stock in item import (module `inventory`; additive to `POST /items/import`)

- A row may carry `opening_stock`: the quantity in hand today in the item's own unit (a number >= 0 and < 10^9 with at most 3 decimals; a decimal string such as `"7.250"` is accepted too and read exactly). `null` or absent is "no opening stock". Row errors use FastAPI's own text on the field `opening_stock` (negative; `Decimal input should have no more than 3 decimal places`; not a number).
- When the `inventory` module is on (and in the plan), the item is or becomes stock-tracked, and it has NO stock movements yet, the commit also records one `opening` stock movement: `quantity_milli` = quantity x 1000, `movement_date` = today in the organization timezone, `unit_cost_minor` = the row's `cost_price_minor`, else the item's own cost price (null only when the item has none either), `reference_type`/`reference_id` null (as a manual opening), `note` `Opening stock (import)`, `created_by_user_id` = the caller. The insert is guarded in SQL (`NOT EXISTS` a movement of the item), so a re-import or a race never doubles the stock. `track_stock` becomes true for a row with `opening_stock` > 0 unless the row says `track_stock: false`. A quantity of 0 records nothing and does not start tracking.
- Ignored with a row WARNING (never an error; the rest of the row is still imported): `Opening stock was ignored: the inventory module is off`, `Opening stock was ignored: this item already exists and was skipped` (on_duplicate `skip`), `Opening stock was ignored: this row says the item does not track stock`, `Opening stock was ignored: this item already has stock movements`.
- Response, additive and ONLY when at least one row carries a non-null `opening_stock` (otherwise the body and the `items.imported` event are byte-identical to before): `opening_stock_set` (rows that record a movement) and `warnings: [{ index, field: "opening_stock", message }]`; in the 422 `detail` as well. The `items.imported` payload then also carries `opening_stock_set`. No per-movement `stock.adjusted` event is written for an import.
- OpenAPI types `rows` as an array of the named `ItemImportRow` schema (`ItemPayload` fields plus the optional `opening_stock`; one object with `additionalProperties: false`, no `allOf`), with `minItems` 1 and `maxItems` 500. The request is accepted exactly as before: the rows are kept raw on the server, so one invalid row is a per-row error in the report and a malformed `rows` (not a list, not objects, 0 or more than 500) is the same plain FastAPI 422.

## Price lists (module: `price_book`; the customer routes also need `customer_accounts` and `clients`)

A shop has several named price lists (Retail, Wholesale, Staff ...). Items keep their single base `price_minor` (the implicit default list). A price list stores an override price per item; an item without a row in a list **falls back to its base price**, so a base price change flows through to every list that does not override it. Prices are integer minor units in the organization currency, like items. Percentage-based lists are not part of v1. No new module id: every route here is gated by `price_book` (strict). Human-only: none of these routes has an API-key scope.

PriceList: `{ id, name, description, archived_at, item_count, assigned_customer_count, meta_json, created_at, updated_at }`. `item_count` = active (non-archived) items that have a price in this list; `assigned_customer_count` = customers whose default list this is. Both are derived on every read.
PriceListPayload (create and rename): `{ name (1-100, trimmed, required), description? (max 500, default ""), meta_json? }`. A name is unique per org case-insensitively **among non-archived lists** (violation = 409); the name of an archived list is free to reuse.

- `GET /price-lists` [list_price_lists] (READ): query `q` (name or description), `include_archived` (default false: archived lists are hidden; true: active lists first by name, then archived ones), `limit`, `offset`. Paged.
- `POST /price-lists` [create_price_list] (MANAGE) -> PriceList. Event `price_list.created`.
- `GET /price-lists/assignments` [list_price_list_assignments] (READ; modules `price_book` + `customer_accounts` + `clients`): customers and their default list. Query `client_id`, `price_list_id`, `q` (customer name), `limit`, `offset`. Row: `{ client_id, client_name, price_list_id|null, price_list_name|null, price_list_archived }`. Without `client_id` only customers that have a list are returned (ordered by customer name); with `client_id` that customer is returned even when it has none (`price_list_id: null`). An unknown or foreign `client_id` / `price_list_id` is 404. Paged. Declared before `/price-lists/{price_list_id}`.
- `GET /price-lists/{price_list_id}` [get_price_list] (READ) -> PriceList.
- `PUT /price-lists/{price_list_id}` [update_price_list] (MANAGE): PriceListPayload (replaces name, description and meta_json) -> PriceList. Allowed on an archived list. Event `price_list.updated`.
- `POST /price-lists/{price_list_id}/archive` [archive_price_list] and `/restore` [restore_price_list] (MANAGE) -> PriceList. Idempotent (archiving an archived list keeps its original `archived_at`) and always record their event (`price_list.archived` / `price_list.restored`). Restoring is 409 when an active list already uses the name.
- `DELETE /price-lists/{price_list_id}` [delete_price_list] (MANAGE) -> 204. Removes the list **and its prices**. Refused with 409 while any customer has it as their default list (archive it instead, or clear the customers first). An archived list that nobody uses may be deleted. Event `price_list.deleted` (written only when the list went).
- `GET /price-lists/{price_list_id}/items` [list_price_list_items] (READ): every item of the org with this list's price next to its base price. Query `q` (name, sku, barcode, category), `category` (exact), `only_overridden` (default false; true = only items that have a price in this list), `archived` (default false = active items; true = archived items), `limit`, `offset`. Ordered by item name. Paged. Row: `{ item_id, name, sku, barcode, unit, category, archived_at, base_price_minor, price_minor, effective_price_minor, source }`: `price_minor` is the list's own price (`null` when the item falls back), `effective_price_minor` = `price_minor` or else `base_price_minor`, `source` = `"list"` when the list has a price for the item, else `"base"`. A price of `0` is a price (`source: "list"`). Works on archived lists (read-only view).
- `PUT /price-lists/{price_list_id}/items` [update_price_list_items] (EDIT): bulk upsert, the per-list import path (the client parses the file and sends rows). Body `{ rows: [{ item_id | sku, price_minor: int >= 0 | null }] (1-500), dry_run: bool (default **true**, like `POST /items/import`) }`. A row names its item by exactly one of `item_id` or `sku` (SKU matched case-insensitively, trimmed); `price_minor` is required and `null` **removes** the item's price from the list (it falls back to base). Response `{ dry_run, created, updated, removed, unchanged, errors: [{ index, field, message }], results: [{ index, action: "create"|"update"|"remove"|"unchanged"|"error", item_id|null }] }` (`index` is the 0-based position in `rows`; `unchanged` = the same price is already stored, or a removal of a price that does not exist). `dry_run: true` validates and reports, writes nothing and records no event. With `dry_run: false` and any row error **nothing is written** and the answer is 422 with the same report under `detail` (`dry_run: false`); otherwise the whole batch commits atomically. Rows stay raw objects in OpenAPI so one bad row is a per-row error, not a failed request; a row that is not an object, zero rows, or more than 500 rows is a plain 422. Event `price_list.items_updated` with counts only `{ created, updated, removed, unchanged, rows }`. 409 when the list is archived (dry run included).
- `PUT /customer-accounts/{client_id}/price-list` [assign_customer_price_list] (EDIT; modules `price_book` + `customer_accounts` + `clients`): body `{ price_list_id: int | null }` (the key is required; `null` clears the customer's list) -> `{ client_id, client_name, price_list_id|null, price_list_name|null, price_list_archived }`. Both ids must belong to the org (404 otherwise). An archived list cannot be assigned (409); clearing is always allowed. Event `price_list.customer_assigned` (entity = the customer; payload `{ price_list_id, previous_price_list_id }`).

Customer's default list: stored as the nullable column `clients.price_list_id` (not in `clients.meta_json`: `PUT /clients` replaces `meta_json` wholesale, so a key kept there would be wiped by any client edit from the web or Flutter; the column is not part of `ClientPayload`, so client edits leave it untouched). It is exposed only through `PUT /customer-accounts/{client_id}/price-list` and `GET /price-lists/assignments`; the customer-account list and statement are not changed. Client rows read with `SELECT *` (e.g. `GET /clients`) now also carry a `price_list_id` key; clients may ignore it.

Price resolution (for the sale dialog and the item picker). `GET /items` and `GET /items/{item_id}` accept optional query `price_list_id` and `client_id`. When **neither** is given the response is exactly what it was before. When either is given, each item additionally carries `effective_price_minor`, `price_source` (`"list"` | `"base"`) and `price_list_id` (the list actually used, or `null`); `price_minor` stays the base price. `client_id` resolves through the customer's default list; if both are given `price_list_id` wins (a sale-time override). The exact lookups (`sku=`, `barcode=`) take the same params. Unknown or foreign ids are 404 `Resource not found`. An archived list (or a customer without a list) resolves to base prices: `price_source: "base"`, `price_list_id: null`. The backend does not recompute prices on a sale: the client sends the resolved unit prices.

Archiving: an archived list cannot be assigned or priced and is ignored for resolution; customers already assigned keep the id (shown with `price_list_archived: true`) but resolve to base prices, and restoring the list brings their prices back. Items: archiving an item keeps its prices (hidden from the default item view of the list but still stored; `item_count` counts active items only); deleting an item removes its prices from every list in the same unit of work (and is refused as before when it has stock movements or is referenced). The org export and purge include `price_lists` and `price_list_items`.

Events: `price_list.created|updated|archived|restored|deleted|items_updated|customer_assigned`.

Errors (`detail` strings the frontend can whitelist in `src/api/errors.ts`)
- 404 `Resource not found` (list, customer or other-org id).
- 403 `Your organization role cannot perform this action` (role) and `Your organization is not subscribed to the 'price_book' module` (module; the text names `customer_accounts` or `clients` for the customer routes).
- 409 `A price list with this name already exists` (create, rename, restore).
- 409 `This price list is archived; restore it to change its prices` (bulk price update on an archived list).
- 409 `An archived price list cannot be assigned to a customer`.
- 409 `This price list is assigned to customers; unassign them or archive it instead` (delete).
- 422 on a bulk update with `dry_run: false` and row errors: `detail` is the report object (see above). Row `message` values: `Unknown item` (field `item_id`), `Unknown SKU` (field `sku`), `Item is archived` (setting a price on an archived item; removing one is allowed), `Give an item_id or a sku`, `Give either item_id or sku, not both`, `Duplicate row for this item (also row N)` (N = 0-based index of the first row for that item), and pydantic text for a bad price (`Input should be greater than or equal to 0`, `Field required` for a missing `price_minor`, `Input should be a valid integer, got a number with a fractional part`). Other 422 are standard FastAPI validation lists.

## inventory (modules: `inventory`, `price_book`)

Movement: `{ id, item_id, item_name, quantity_milli, reason, reference_type, reference_id, unit_cost_minor, note, movement_date, created_by_user_id, created_at }`. `reason` is one of `opening|purchase|sale|return|adjustment|void_restore`. Append-only.
- `GET /stock-movements` [list_stock_movements]: query `item_id`, `reason`, `date_from`, `date_to`, `limit`, `offset`; newest first. Paged.
- `POST /stock-movements` [record_stock_movement] (EDIT; reason `adjustment` needs MANAGE): `{ item_id, quantity_milli (signed, non-zero), reason: "opening"|"purchase"|"adjustment"|"return", unit_cost_minor? (0 to 10^13), note?, movement_date? (default today) }` -> Movement. `sale` and `void_restore` are system-only (422). The item must exist in this org and have `track_stock`. Negative stock is allowed. `opening`, `purchase` and `return` must add stock (a negative `quantity_milli` is 422: `a purchase must add stock (a positive quantity); use an adjustment to take stock out`); only `adjustment` may go either way, and a member posting one gets 403 `Only an owner or admin can record a stock adjustment`. `quantity_milli` is limited to +/- 10^12 (a thousand million units). Event `stock.adjusted`.
- `GET /stock/summary` [stock_summary]: `{ tracked_items, low_stock_count, negative_count, stock_value_minor, archived_stock_value_minor, archived_items_with_stock }` (low = on hand <= `reorder_level_milli`, value = on hand x `cost_price_minor`, negatives count as zero value). One aggregate query. `stock_value_minor` includes stock held for archived items (it is still on the shelf); `archived_stock_value_minor` is the part of it that belongs to archived items and `archived_items_with_stock` counts them. The other counts stay active-only.
- `GET /items` additionally returns `stock_on_hand_milli` when inventory is on; add query `stock` = `low` | `negative` to filter.
- Stock list ordering is `movement_date` desc, then `id` desc. `date_from`/`date_to` are inclusive `YYYY-MM-DD`; an unknown `reason` or a malformed date is 422. `quantity_milli` is limited to +/- 10^12. `stock/summary` counts non-archived tracked items only (the value also includes archived items, see above); `low_stock_count` includes negative items that have a reorder level; value = round-half-up(on hand x cost / 1000) per item.
- Invoice integration: a document line (`LineItemPayload`) takes an optional `item_id` (alias `itemId`, positive), stored as `"itemId"` in `items_json` only when set. Only `standard` lines move stock. An invoice that is created already `approved`, or that moves from `draft`/`open`/`pending_approval` to `approved` (document save or `PATCH .../status`, including quote conversion), deducts one `sale` movement per tracked item (`reference_type = "document"`, `movement_date` = the invoice's issue date); voiding it adds one `void_restore` movement per item. Retention-release invoices never move stock. Stock hooks (`retail_stock.StockReference`) gained an optional `where` filter for lookup references (documents are looked up by `reference` and `kind = 'invoice'`, newest id wins). Stock only moves when the `inventory` module is enabled AND in the organization's plan: the item routes and the hooks share one rule (`retail_stock.inventory_enabled` / `inventory_entitled`).
- Quantities: invoice/quote lines take a finite `quantity` of 0 to 10^9 and a finite `unit_price` within +/- 10^11 (major units), and quantity x unit price within +/- 10^11, else 422 (NaN and Infinity are 422, never 500). Stock quantities are converted to thousandths exactly (decimal arithmetic), so 999999999.999 is accepted and a 4th decimal place is 422. Sale and return lines keep `quantity` > 0, at most 3 decimals, below 10^9.

## customer_accounts (modules: `customer_accounts`, `clients`)

Entry types: `SALE` (debit), `OPENING` (debit), `REFUND` (debit), `PAYMENT` (credit), `RETURN` (credit), `ADJUSTMENT` (debit or credit). Settlement is **derived** (never stored): all active debits in `(entry_date, id)` order form a running scale of amounts owed; all active credits form a running scale of money received; each debit is covered by the overlap. A cash sale's linked `PAYMENT` (its `related_entry_id` names an active `SALE` of the same customer) settles that sale directly first, up to the sale's amount, and leaves both scales for that amount, so older open debts such as an opening balance stay open and the cash sale shows `settled` (a linked payment whose sale is void or missing is an ordinary payment; any remainder joins the general pool). A return's refund works the same way: a `REFUND` whose `related_entry_id` names an active `RETURN` of the same customer (the refund-now refund, or a manual refund naming the return) cancels that return up to the return's amount and leaves both scales for it, so a return refunded in cash neither settles an older sale nor leaves the refund open as a debt (the return's `settles` then lists that refund; a refund larger than its return keeps the excess as an ordinary open debit). The customer list, its `summary`, the overview and the statement all use this one derivation and always agree. Voided entries (`status: "void"`) are shown but never counted.

Entry: `{ id, client_id, entry_type, direction ("DEBIT"|"CREDIT"), amount_minor, currency, entry_date, due_date, reference_no, method, note, lines, related_entry_id, status ("active"|"void"), void_reason, voided_at, created_at, created_by_user_id, running_balance_minor, settled_minor, remaining_minor, settlement ("open"|"partly_settled"|"settled"|null), overdue (bool), settles }`
- `lines`: `[{ description, quantity (decimal), unit_price_minor, amount_minor, item_id|null, covered_minor, coverage ("covered"|"partial"|"open") }]` (empty for entries with only a total). Line `amount_minor = round(quantity * unit_price_minor)`; entry `amount_minor` = sum of line amounts, or the given total when there are no lines.
- `settled_minor`/`remaining_minor`/`settlement`/`overdue` are set for debits (`null`/`0`/`false` for credits and void entries). `overdue` = `remaining_minor > 0` and `due_date` is before today.
- `settles` (credits only): `[{ entry_id, reference_no, entry_date, amount_minor }]` = which debits this credit's money settled.
- `running_balance_minor`: balance after this entry, debits minus credits over active entries up to and including it (positive = customer owes).
- `reference_no`: per-org sequence generated by the server when not supplied (sales and receipts: e.g. `S-000012`, `R-000007`; the sale, receipt and return prefixes are configurable, see "Bill numbers").
- Default `due_date` for SALE/OPENING = `entry_date` + the customer's `credit_days` (the `clients.credit_days` column, else the legacy `clients.meta_json.credit_days`) else the org `default_due_days` (see "Credit terms and limits").

Routes
- `GET /customer-accounts` [list_customer_accounts]: query `q`, `only_owing` (bool), `overdue` (bool), `include_walk_in` (default false), `limit`, `offset`. Paged, plus top-level `summary: { total_owed_minor, customers_owing, overdue_minor }`. Row: `{ client_id, name, phone, balance_minor, overdue_minor, oldest_overdue_days, last_payment_date, last_entry_date }`. Sorted by balance desc.
- `GET /customer-accounts/{client_id}/statement?from=&to=` [get_customer_statement]: `{ client: { id, name, phone, email }, currency, from, to, opening_balance_minor, closing_balance_minor, entries: Entry[] (in range, with running balance continuing from opening; settlement computed from the full history), summary: { total_sales_minor, total_received_minor, balance_due_minor, credit_balance_minor, overdue_minor, oldest_overdue_days, last_payment_date } }` (summary figures are for the whole account up to `to`; defaults: whole history).
- `POST /customer-accounts/{client_id}/sales` [record_sale] (EDIT): `{ entry_date, due_date?, note?, reference_no?, lines?: [{ description, quantity, unit_price_minor, item_id? }], amount_minor?, paid_now_minor?, method? }`. Needs `lines` (>=1) or `amount_minor` > 0, not both. With `paid_now_minor` > 0 (cash sale) a linked PAYMENT is created in the same unit of work (`related_entry_id` on both). Returns `{ sale: Entry, payment: Entry|null }`. Event `account.sale_recorded`.
- `POST /customer-accounts/{client_id}/payments` [record_customer_payment] (EDIT): `{ entry_date, amount_minor (>0), method ("cash"|"upi"|"card"|"bank"), note?, reference_no? }` -> Entry (with `settles`). Event `account.payment_recorded`.
- `GET /customer-accounts/{client_id}/settlement-preview?amount_minor=&entry_date=` (`entry_date` optional, default today) [preview_settlement]: read-only `{ amount_minor, settles: [{ entry_id, reference_no, entry_date, amount_minor, remaining_after_minor }], credit_left_minor }` = what a payment of that amount would settle now.
- `POST /customer-accounts/{client_id}/returns` [record_return] (EDIT; `refund_now` needs MANAGE): `{ entry_date, lines?, amount_minor?, note?, refund_now?: bool, refund_method? }` -> `{ return: Entry, refund: Entry|null }`. Events `account.return_recorded` (+ `account.refund_recorded`). Paying money out is the refund route's MANAGE rule: a member sending `refund_now: true` gets 403 `Only an owner or admin can refund money with a return`. A return by amount alone (no lines) restocks nothing, so while the `inventory` module is on a member gets 403 `Only an owner or admin can record a return without lines while stock is tracked`; with lines a member can still record it. (Returns are not tied to a sale in v1.)
- `POST /customer-accounts/{client_id}/opening-balance` [set_opening_balance] (EDIT): `{ entry_date, amount_minor (>0), due_date?, note? }` -> Entry. 409 if an active opening balance already exists (void it first). Event `account.opening_balance_set`.
- `POST /customer-accounts/{client_id}/adjustments` [record_account_adjustment] (MANAGE): `{ entry_date, direction, amount_minor (>0), note (required) }` -> Entry. Event `account.adjusted`.
- `POST /customer-accounts/{client_id}/refunds` [record_refund] (MANAGE): `{ entry_date, amount_minor (>0), method, note?, related_entry_id? }` -> Entry. Event `account.refund_recorded`.
- `POST /customer-accounts/entries/{account_entry_id}/void` [void_account_entry] (MANAGE): `{ reason (required) }` -> Entry. Voiding a SALE/RETURN restores/removes stock when inventory is on (phase 3). A cash sale's linked payment is voided with it. Event `account.entry_voided` (and `stock.restored`) are written only by the call that really voided the entry; a void that lost a race with another void answers 409 `This entry is already void` and writes nothing.
- `POST /customer-accounts/walk-in` [get_walk_in_client] (EDIT): returns `{ client_id, name }` of the org's system walk-in client, creating it on first use (`clients.meta_json.walk_in = true`). The `walk_in` key is reserved: `POST`/`PUT /clients` silently ignore it in `meta_json` (no other customer can be flagged, and an edit of the walk-in customer keeps its flag whatever is sent).
- Implementation notes: entries in a currency other than the org's are settled on their own scale and never mixed (statement adds `balances_by_currency`); statement `summary` also carries `total_returns_minor`, `total_refunds_minor`, `total_opening_minor`; `from`/`to` echo `null` when not given; the list `summary` ignores `q`/`only_owing`/`overdue`; reference prefixes `S-` sale, `R-` payment, `RT-` return, `RF-` refund, `OB-` opening, `AD-` adjustment (race-safe via unique index, migration 30); voiding a SALE voids its linked cash-sale PAYMENT and voiding a RETURN voids its refund-now REFUND; a cash sale also records `account.payment_recorded`.
- `DELETE /clients/{client_id}` (MANAGE; module `clients`) is refused with 409 for a customer that has any account entry (active or void) `This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted`, any goods-ledger entry `This customer has goods in the goods ledger and cannot be deleted`, or is the walk-in customer `The walk-in customer is a system customer and cannot be deleted`. 404 and 403 are unchanged. (There is no client archive yet.)
- `clients.tax_id` (migration 42, `TEXT NOT NULL DEFAULT ''`): the customer's tax registration number (GST, VAT or TRN), printed on quotes and invoices next to the organization's own. `POST /clients` and `PUT /clients/{id}` accept `tax_id` (string, at most 50 characters after trimming; longer is a 422) and every client read (`GET /clients`, the create and update responses, `/clients/{id}/overview`, the organization export) returns it as a string (`""` when not set). A column, not a `meta_json` key, because `PUT /clients` replaces `meta_json`. On `PUT`, a body that does not send `tax_id` keeps the stored value (an older client that sends the record back cannot wipe it); sending `""` clears it. Readable by every role that can read customers, including `cashier` and `viewer`; written with the same roles as the other client fields. No new event type (`client.created` and `client.updated` as before). The customer import does not read or write it.
- The organization currency cannot change once the organization has any account entry or price-book item: `PUT /organizations/{org_id}` answers 409 `The currency cannot be changed once the organization has customer account entries or price-book items` (re-sending the same currency, or the same code written as a symbol, is fine).
- Reference numbers are allocated with a range on `(org_id, reference_no)` (case-sensitive: `s-000099` is not an `S-` number); migration 30 renumbers pre-existing duplicate references (lowest id keeps its number) before building the unique index; migration 31 adds `(org_id, entry_type, status, entry_date)`. The payments list and the overview compare `entry_date` directly (range with an exclusive upper bound) so that index is used.
- The organization export now also carries `items`, `stock_movements`, `account_entries` and `goods_ledger_entries`.

### Customer import (modules `customer_accounts` + `clients`, strict)

- `POST /customer-accounts/import` [import_customers] (EDIT: owner, admin, member; a cashier or a viewer gets 403 `Your organization role cannot perform this action`; with either module off, 403 `Your organization is not subscribed to the '<module>' module`). Moves an existing credit book (khata) into Rook: customers, and what each owes today as one OPENING debit.
- Body: `{ rows: [Row] (1-500; anything else is a plain FastAPI 422 list), dry_run: bool (default true), duplicates: "skip" | "update" (default "skip") }`. Row: `{ name (required, 1-200), phone? (max 40), email? (max 200), address? (max 500), opening_balance_minor? (integer >= 0, max 10^13; 0 or null adds nothing), opening_date? ("YYYY-MM-DD"; default today in the organization timezone), due_date? ("YYYY-MM-DD"; default as the opening-balance route: the customer's `credit_days`, else the organization's default due days), credit_days? (whole number 0-3650; blank = not set), credit_limit_minor? (integer >= 0, max 10^13; 0 is a real limit meaning "no credit"; blank = no limit) }`. Text fields are trimmed; an empty `opening_date` or `due_date` counts as absent. Rows stay raw objects in OpenAPI (typed inline), so one invalid row is reported in `errors` instead of failing the request.
- Matching, per row, against this organization's customers only and never the walk-in customer: first by phone (digits only: `98765 43210`, `(98765) 43210` and `98765-43210` are the same; no country-code handling), then by name (trimmed, every run of whitespace counted as one space, case-insensitive for ASCII: `Ravi  Kumar` and `ravi kumar` are the same name, also for the duplicate check inside the file). A phone written as the text literal of our own CSV export (`="+91 98765 43210"`) is read as the number inside it. With several candidates the lowest id wins. `skip` leaves a matched customer untouched; `update` fills only the customer's BLANK `phone`, `email` and `address` from the row (a non-empty value is never overwritten, the name is never changed). Credit terms (`credit_days`, `credit_limit_minor`, see Credit terms and limits) are written to those two COLUMNS of `clients` (never `meta_json`) in the same unit of work: a new customer gets what its row carries; a matched customer gets a term only with `update` and only where its stored value is NULL (a set value, including 0, is never overwritten); `skip` leaves terms alone. The walk-in customer is never matched, so it never gets terms.
- A row with a balance creates the OPENING entry through the same code as `POST /customer-accounts/{client_id}/opening-balance` (reference `OB-` numbers, consecutive for the request; one active OPENING per customer; settles like an oldest bill), for a new customer and also for a matched one that has none yet (`balance_added: true` on a `skip` row too). A matched customer that already has an active OPENING entry is a WARNING, not an error: the balance in that row is not added.
- Response (also the 422 `detail` of a committing request with any error, with `dry_run: false`): `{ dry_run, created, updated, skipped, balances, balance_total_minor, errors: [{ index, field, message }], warnings: [{ index, field, message }], results: [{ index, action: "create"|"update"|"skip"|"error", client_id, balance_added }] }`. `updated` counts matched customers whose blank fields are filled (`duplicates: "update"` only); every other matched customer is `skipped`; `balances` / `balance_total_minor` count the balances that will be (or were) added, whatever the action. `client_id` is the matched customer, or the new one after a commit (null for `create` in a dry run and for `error`). `index` is the 0-based position in `rows`. `terms_set` (additive: present ONLY when at least one row carries `credit_days` or `credit_limit_minor`, so a request without terms answers exactly as before, and in the `customers.imported` payload too) counts the customers whose terms are written; a matched customer whose only change is a filled term is `updated`. A dry run writes nothing (no rows, no events). A commit is ONE atomic unit of work: all rows or nothing.
- Row errors (exact messages; the field names the offending key): `Duplicate phone number in this file (also row N)` (phone), `Duplicate name in this file (also row N)` (name), `Matches the same existing customer as row N` (name; `N` is the 0-based index of the earlier row), `due_date cannot be before opening_date` (due_date, also against the default opening date), `must be a date in YYYY-MM-DD format` (opening_date / due_date, also for `2026-02-31`), `This day is closed; ask an owner or admin to reopen it` (opening_date; the day lock of the daily close applies to an imported balance like any other entry, so only a row that would add a balance is refused). `credit_days must be a whole number from 0 to 3650` (credit_days), `credit_limit_minor must be a whole number`, `credit_limit_minor cannot be negative`, `credit_limit_minor is too large` (credit_limit_minor). Other field problems carry FastAPI's own text (empty name: `String should have at least 1 character`; negative or fractional balance; an unknown key: `Extra inputs are not permitted`). Warning: `This customer already has a previous balance; the balance in this row was not added` (field `opening_balance_minor`). A lost reference-number race is retried; after eight attempts 409 `Could not allocate a free reference number; try again`.
- Events: one `customers.imported` per committed request, payload `{ created, updated, skipped, balances, balance_total_minor, rows, duplicates }` (counts only, no names, phones or addresses), plus the per-record events the single-record routes write: `client.created` (payload `{ source: "import" }`) per new customer, `client.updated` (payload `{ source: "import", fields: [...] }`, field names only) per filled customer, `account.opening_balance_set` per added balance (entity is the new entry; `client_id` in its payload is null for a customer created by the same request), `account.credit_terms_set` per customer whose terms are written (the event of `PUT /customer-accounts/{client_id}/credit-terms`: `{ client_id, before, after }` plus `source: "import"`; `client_id` is null for a customer created by the same request, `before` is all null). One event per customer, like the balance events.
- The server checks duplicates within ONE request. The web client batches a file at 500 rows, so it also checks the whole file for a repeated name or phone before sending (a duplicate across two batches would otherwise create two customers). Two identical imports racing each other WITHOUT an `Idempotency-Key` can both create the customer (the match is a read before the write); clients that retry should send one `Idempotency-Key` per committed batch so a retry or double click replays the first answer instead of running twice (the web import dialog sends one per committing batch, `batchKeys.keyFor(n)`, stable across retries of the same batch; a dry run sends none). If a batch's answer is lost (dropped connection, timeout, 5xx) the dialog says the batch "may have been saved" and asks the user to check the customer list before importing again, and only a refused batch (4xx) says that nothing from it was saved.

### Money received (payments list)

- `GET /customer-accounts/payments` [list_account_payments] (`RETAIL_READ_ROLES`: owner, admin, member, viewer and cashier; `strict_modules=True`, modules `customer_accounts` + `clients`): the active `PAYMENT` entries of the organization as one paged list, so the Payments Received screen can show them next to invoice payments. A cash sale's linked payment is included; voided payments (and the payment of a voided cash sale) are not. Declared before the `/customer-accounts/{client_id}/...` routes, so `payments` is never read as a client id.
- Query: `limit` (default 50, max 200), `offset` (default 0), `date_from` / `date_to` (inclusive `YYYY-MM-DD`; a malformed date or `date_from` after `date_to` is 422), `method` (one of the entry methods, matched case-insensitively), `q` (case-insensitive text in the customer name or the reference number; `%` and `_` are literal; blank means no filter). Out-of-range paging values are 422.
- Order: `entry_date` desc, then `id` desc.
- Response: `{ data, total, limit, offset }` (`total` counts every row matching the filters). Row: `{ id, client_id, client_name, amount_minor, currency, entry_date, method, reference_no, note, related_entry_id, settles }`. `currency` is the entry's currency (the org currency when the entry has none). `related_entry_id` is the sale of a cash sale, else `null`. `settles` is exactly the `settles` of that entry on the customer statement (`[{ entry_id, reference_no, entry_date, amount_minor }]`, empty when the payment settled nothing): it is derived from the customer's full active history, never from the page alone.
- The walk-in customer's payments are included (their `client_name` is the walk-in customer's name). Read only: no event, not exposed to agents.

## goods_ledger (modules: `goods_ledger`, `clients`)

Holding (an IN entry): `{ id, client_id, client_name, direction: "IN", description, quantity_milli, unit, entry_date, ticket_ref, note, released_milli, held_milli, status ("held"|"partially_released"|"released"), releases: Release[], created_at }`; Release (an OUT entry): `{ id, parent_entry_id, quantity_milli, entry_date, note, created_at }`.
- `GET /goods-ledger` [list_goods_entries]: query `client_id`, `status` ("held" default | "released" | "all"), `q`, `limit`, `offset`; holdings newest first. Paged.
- `GET /goods-ledger/summary` [goods_summary]: `{ data: [{ client_id, client_name, open_holdings, held_lines }], total_open_holdings }`. `open_holdings` = number of holdings with something still held; `held_lines` = `[{ description, unit, held_milli }]`, what is still held for that customer grouped by description + unit (case-insensitive). Customers with nothing held are omitted; sorted by client name.
- `POST /goods-ledger/receipts` [receive_goods] (EDIT): `{ client_id, description (1-300), quantity_milli (>0), unit?, entry_date? (default today), ticket_ref?, note? }` -> Holding. Event `goods.received`.
- `POST /goods-ledger/{entry_id}/releases` [release_goods] (EDIT): `{ quantity_milli (>0), entry_date?, note? }` -> Holding. 409 when more than is still held (race-safe). `entry_id` must be a holding (IN); a release id or another org's id is 404. Dates must be `YYYY-MM-DD`; `quantity_milli` must be an integer (floats and strings are 422). Event `goods.released`.
- `PUT /goods-ledger/{entry_id}` [update_goods_entry] (EDIT): `{ description?, unit?, ticket_ref?, note? }` (description/unit only while there are no releases: 409 when they would change after a release; an empty body is 422; only holdings can be edited, a release id is 404) -> Holding. Event `goods.updated`.
- `DELETE /goods-ledger/{entry_id}` [delete_goods_entry] (MANAGE) -> 204. The path parameter is named `goods_entry_id` in the OpenAPI spec (URL unchanged). An OUT (release) can always be deleted; an IN only when it has no releases (else 409). Event `goods.deleted`.

## Exports (CSV for Excel; one per screen)

Eight read-only routes copy a list out of the app as a spreadsheet file. Each reuses the query function of the list it belongs to (same filters, same order, same figures), but has no paging.

- **Roles: owner, admin, member and viewer only** (`READ_ROLES`). The cashier is refused on every export with 403 `Your organization role cannot perform this action`: an export carries a whole book, and the cashier only works at the counter. Strict module gating, the same modules as the list (below); a module that is off answers 403 as everywhere. Human-only (no API-key scope).
- **File.** `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="<name>-<YYYY-MM-DD>.csv"` (today in the organization's timezone; the name is ASCII only), `Cache-Control: no-store`. UTF-8 with a byte-order mark (Excel then reads accents correctly), CRLF line endings, RFC 4180 quoting. Built by `backend/app/csv_export.py` (`csv_response`, `minor_to_decimal`, `milli_to_decimal`).
- **Formula injection.** A text cell that starts with `=`, `+`, `-`, `@`, TAB or CR gets a leading `'` so a spreadsheet shows it as text (a customer called `=HYPERLINK(...)` is harmless). Numbers are never prefixed: a negative balance stays `-5.00`. **Phone columns** (customers export, aging report) are the one exception to the apostrophe: a phone that is ONLY an optional leading `+`, digits, spaces, `(`, `)` and `-` and starts with `+` is written as the text literal `="+91 98765 43210"` (RFC 4180-quoted in the file), which Excel shows as exactly `+91 98765 43210`; the strict full-match pattern means no payload can ride in it. Anything else in a phone field (`+1+cmd|...`, `=1+1`) keeps the apostrophe. The customer import reads the literal back (digits-only matching, and the number inside is what is stored).
- **Numbers.** Money is a plain decimal from the integer minor units with the currency's own decimals (0, 2 or 3; never a float, a symbol or a thousands separator). Quantities (`*_milli`) are decimals with trailing zeros dropped (`12.5`, `3`). A `Currency` column precedes the money columns. Dates are `YYYY-MM-DD`. Yes / No flags are the words `Yes` and `No`.
- **Cost.** `/items/export` and `/stock/export` leave the cost columns out entirely (`Cost`; `Unit cost` and `Stock value`) for a role that cannot see cost (`can_see_cost`: the viewer). The header then has fewer columns.
- **Limit.** The rows are collected in memory and then sent with a streaming response; the streaming only avoids one more copy of the file, it is not a streaming query (an export loads every matching row first, and the aging and report CSVs load every active entry of the organization). More than 100,000 rows answers 422 `This export has more than 100,000 rows; narrow the filters and try again` (checked before the rest is read; never a truncated file).
- **Filter limits.** Text filters have maximum lengths and a longer value is a plain 422: `q` 200 characters, `sku`, `barcode` and `category` 100, `method` and `payment_method` 40, `date_from` / `date_to` 10. The same limits apply to the matching list routes (`GET /customer-accounts/payments` and the Sales list also cap `q`, `method` and the dates the same way).
- **Audit.** One event `data.exported` per export, entity `orgs`, payload `{ kind, rows, filters }` where `filters` is the sorted list of filter NAMES that were used (never their values) and nothing else: no customer name, amount or e-mail. A refused or failed export records nothing.
- The exports router is included before the item and sales routers, so `/items/export` and `/sales/export` are never read as `/items/{item_id}` or `/sales/{entry_id}`.

| Route [handler] | Modules | Filters (as the list) | Columns |
| --- | --- | --- | --- |
| `GET /customer-accounts/export` [export_customers] file `customers-<date>.csv` | `customer_accounts`, `clients` | `q`, `only_owing`, `overdue`, `include_walk_in` | Customer, Phone, Email, Price list (blank when `price_book` is off), Currency, Balance (negative = credit), Overdue, Oldest overdue (days), Last payment, Last activity. Order: largest balance first, as the list |
| `GET /customer-accounts/{client_id}/statement/export` [export_customer_statement] file `statement-<customer>-<to or today>.csv` | `customer_accounts`, `clients` | `from`, `to` | Date, Reference, Type, Description (lines), Method, Due date, Currency, Bill amount (bills, opening, refunds, debit adjustments), Paid / returned (receipts, returns, credit adjustments), Running balance, Settled, Remaining (bills only), Settled by (a bill lists the receipts that cleared it, a receipt the bills it cleared, from the whole history), Status (`Active` / `Void`), Overdue, [Subtotal, Tax only when the statement carries tax], Note. A voided entry keeps its amount and the `Void` status |
| `GET /sales/export` [export_sales] file `sales-<date>.csv` | `sales`, `customer_accounts` | `date_from`, `date_to`, `client_id`, `status`, `payment_method`, `overdue`, `include_void`, `q`, `sort` | Date, Bill no, Customer, Items, Lines, Currency, Amount, [Subtotal, Tax when tax is enabled or any row has tax], Paid, Remaining, Status (`Paid` / `Partly paid` / `Unpaid` / `Void`), Overdue, Due date, Type (`Cash sale` / `Credit sale`), Payment method, Note |
| `GET /customer-accounts/payments/export` [export_account_payments] file `payments-received-<date>.csv` | `customer_accounts`, `clients` | `date_from`, `date_to`, `method`, `q` | Date, Receipt no, Customer, Method, Currency, Amount, Settles (bills cleared), Note. Customer account payments only (invoice payments have no export) |
| `GET /items/export` [export_items] file `items-<date>.csv` | `price_book` | `q`, `sku`, `barcode`, `category`, `archived`, `track_stock`, `stock` | Item, SKU, Barcode, Category, Unit, Currency, Price, [Cost], Tax rate (%), Tracks stock, [Stock on hand when `inventory` is on], Reorder level, Status (`Active` / `Archived`) |
| `GET /stock/export` [export_stock] file `stock-<date>.csv` | `inventory`, `price_book` | `q`, `category`, `stock` (`low` / `negative`) | Item, SKU, Category, Unit, Stock on hand, Reorder level, Low stock, Status, [Currency, Unit cost, Stock value: positive stock with a known cost, rounded half up, as `/stock/summary`]. Items that track stock |
| `GET /price-lists/{price_list_id}/export` [export_price_list_prices] file `price-list-<name>-<date>.csv` | `price_book` | `q`, `category`, `only_overridden`, `archived` | Item, SKU, Category, Unit, Currency, Base price, List price (blank when the item uses the base price), Effective price. 404 for a list of another organization |
| `GET /goods-ledger/export` [export_goods_held] file `goods-held-<date>.csv` | `goods_ledger`, `clients` | `client_id`, `status` (`held` default, `released`, `all`), `q` | Received, Customer, Description, Unit, Received qty, Released qty, Held qty, Status (`Held` / `Partially released` / `Released`), Ticket, Note |

Errors: 422 for a bad filter (`status`, dates, `from cannot be after to`) and for the row limit above; 404 for a customer or price list of another organization.

### Organization export (JSON, owner only; `GET /organizations/{org_id}/export`)
Unchanged route. It carries the organization row (currency, timezone, sales tax settings), `org_modules`, `clients` (with `price_list_id`), `items`, `stock_movements`, `account_entries`, `goods_ledger_entries`, `price_lists`, `price_list_items`, `day_closes` (the daily cash-close records, reopened ones included), projects with milestones and expenses, documents, invoice payments, letters, tax rates, notification drafts, attachments, API keys (hashes removed), events, members and employees. It does not carry payroll runs, payslips, compensation, timesheets or contracts. The text under Settings > Data & Export lists the same record types except `day_closes`, which it does not name yet.

## Wire fixtures

`frontend/src/test/retail-wire/` holds the real response of every route the frontend calls (plus the main 409/422 bodies), generated by `backend/tests/retail_wire_fixtures.py` from the requests the frontend adapters and form payload builders send (`requests.json`, recorded by `frontend/src/test/retail-wire.test.ts`). The vitest file parses each response with the frontend zod schemas and fails when the shapes drift apart; see the docstring of the script for the three regeneration steps.

## Retail dashboard overview (module: `customer_accounts`, requires `clients`)

- `GET /customer-accounts/overview` [get_customer_accounts_overview] (`RETAIL_READ_ROLES`: owner, admin, member, viewer and cashier; `strict_modules=True`): one call for the retail dashboard. Query `days` (integer 7-90, default 30) sets the trend window. Response:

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
  - `owed_minor`, `overdue_minor`, `customers_owing` are the same figures as the `summary` of `GET /customer-accounts` (credit balances are not netted against what others owe). Both count every customer with a positive balance, the walk-in customer included (an unpaid walk-in sale is a receivable and its sale is in the sales figures too); the list rows and `top_debtors` still leave the walk-in customer out.
  - "Sales" are active SALE entries; "received" are active PAYMENT entries (a cash sale counts as both). "Month" is the calendar month of `as_of`; "today" is `as_of`. Void entries are never counted.
  - `trend` has one row per day for the last `days` days ending today, oldest first, zeros included.
  - `top_debtors`: up to 5 customers with a positive balance, largest first, the walk-in customer excluded; `oldest_overdue_days` is null when nothing is overdue.
  - `recent`: the 8 latest entries by (`entry_date` desc, `id` desc), void ones included with `status: "void"`.
  - Implementation notes: sales/received figures and the trend only add entries in the org's currency; like the list `summary`, `owed_minor`/`overdue_minor`/`customers_owing` include the walk-in customer; `recent` includes walk-in and every entry type, and is not filtered by currency; `days` outside 7-90 (or not an integer) is 422.
  - Event: none (read only). Not exposed to agents.

## Sales (modules: `sales`, `customer_accounts`; `sales` requires `customer_accounts`)

One register of every sale across customers, with KPIs. The module **creates nothing**: new sales are still recorded with `POST /customer-accounts/{client_id}/sales` (the Sales page reuses the Record sale dialog), so there are no write routes and no events. All three routes are read only: `RETAIL_READ_ROLES` (owner, admin, member, viewer and the cashier), `org_context(modules=("sales", "customer_accounts"), strict_modules=True)`, every query `WHERE org_id = ?`, not exposed to agents. Existing organizations get `sales` switched **off** (migration 33); the retail preset and `custom` switch it on for new organizations. A module that is off answers 403 `Your organization is not subscribed to the '<module>' module` (the module named is `sales` or `customer_accounts`).

Terms used below
- A **sale** is an active `SALE` entry of `account_entries`. A **voided** sale is shown only on request and has `status: "void"`.
- A **cash sale** is a sale that has a linked `PAYMENT` (`related_entry_id` names the sale, same customer, same currency, same state as the sale): it was recorded with `paid_now_minor` > 0. `method` is that payment's method (`cash`, `upi`, `card`, `bank`); it is `null` for every other sale. A cash sale paid only in part (`paid_now_minor` below the total) is still a cash sale, and its `status` is `partly_paid`. A voided cash sale stays a cash sale in the void view.
- **Settlement** (`settled_minor`, `remaining_minor`, `overdue`, `status`) is never stored. It is derived exactly like the customer statement (`compute_statement` over the **full active history of the customers involved**, as of today), so a sale shows the same numbers here as on its customer's statement whatever the page, filter or date range. A later ordinary payment settles the oldest sales first; a cash sale's payment settles its own sale first.
- `status`: `paid` (settled >= amount), `partly_paid` (0 < settled < amount), `unpaid` (settled = 0), `void`. A void sale has `settled_minor` = `remaining_minor` = 0 and `overdue: false`.

### `GET /sales` [list_sales]

Query (all optional): `date_from`, `date_to` (inclusive, `YYYY-MM-DD`), `client_id`, `status` (`paid` | `partly_paid` | `unpaid` | `void`), `payment_method` (cash sales only, case-insensitive; blank means no filter), `overdue` (bool; true keeps sales that are overdue), `include_void` (bool, default false), `q` (customer name or reference number, case-insensitive, `%` and `_` are literal), `sort` (`date_desc` default | `date_asc` | `amount_desc` | `amount_asc`), `limit` (default 50, 1-200), `offset` (>= 0).

- `status=void` lists voided sales only (no `include_void` needed); `status=paid|partly_paid|unpaid` and `overdue=true` never return voided sales. Without `include_void`, voided sales are excluded.
- Sort ties: `date_*` break by `id` in the same direction; `amount_*` break by (`entry_date` desc, `id` desc).
- Sales in every currency are listed (each row carries its `currency`); settlement is per currency, as on the statement.

Response `{ data, total, limit, offset }` (`total` counts every matching row). Row:

```json
{
  "id": 12, "reference_no": "S-000007", "client_id": 3, "client_name": "Ravi",
  "entry_date": "2026-03-02", "due_date": "2026-03-10", "amount_minor": 1300, "currency": "INR",
  "settled_minor": 600, "remaining_minor": 700, "status": "partly_paid", "overdue": true,
  "is_cash_sale": false, "method": null,
  "line_count": 2, "items_summary": "Widget, Bag", "note": "", "created_by_user_id": 1
}
```
`items_summary` is the first two line descriptions joined with `, ` plus ` +N more` when there are more than two (empty when the sale has no lines). `due_date` is `null` when none is stored.

### `GET /sales/summary` [get_sales_summary]

Query: `date_from`, `date_to` (inclusive). Default: this month so far (`date_from` = the first day of the month of `date_to`, `date_to` = today). Declared before `/sales/{entry_id}`, so `summary` is never read as an entry id.

Everything is computed **in the organization currency only** over active sales dated in the range: sales in another currency are never mixed in and are only counted in `other_currency_count`. Counts, sums, `by_day`, `by_method` and `top_customers` are SQL aggregates; only the sales of the range are read line by line.

```json
{
  "currency": "INR", "as_of": "2026-03-15", "date_from": "2026-03-01", "date_to": "2026-03-15",
  "sales_count": 4, "sales_total_minor": 4700, "average_sale_minor": 1175,
  "paid_minor": 2000, "credit_minor": 2700,
  "cash_sales_total_minor": 2900, "credit_sales_total_minor": 1800,
  "voided_count": 1, "other_currency_count": 1,
  "by_day": [{ "date": "2026-03-01", "count": 0, "total_minor": 0 }],
  "by_method": [{ "method": "upi", "count": 1, "total_minor": 900 }],
  "top_items": {
    "by_revenue": [{ "item_id": 5, "name": "Widget", "quantity": 3.0, "revenue_minor": 1500 }],
    "by_quantity": [{ "item_id": null, "name": "Bag", "quantity": 5.0, "revenue_minor": 500 }]
  },
  "top_customers": [{ "client_id": 4, "name": "Mina", "sales_count": 2, "sales_total_minor": 2500 }],
  "margin": { "known_cost_revenue_minor": 1500, "known_cost_cogs_minor": 900, "margin_minor": 600, "coverage_percent": 31.9 },
  "today": { "date": "2026-03-15", "sales_count": 1, "sales_total_minor": 500 },
  "month_to_date": { "date_from": "2026-03-01", "date_to": "2026-03-15", "sales_count": 4, "sales_total_minor": 4700 }
}
```
- `sales_total_minor` = sum of the amounts; `average_sale_minor` = total / count rounded half up (0 when there are no sales).
- `paid_minor` is the money actually settled against these sales and `credit_minor` what is still open on them, both as of today (so a payment recorded after the range still counts as paid); `paid_minor + credit_minor = sales_total_minor`.
- `cash_sales_total_minor` = total of the sales that are cash sales (see above), `credit_sales_total_minor` = the rest of `sales_total_minor`.
- `voided_count` = voided sales in the range (organization currency). `other_currency_count` = active sales in the range in another currency.
- `by_day` has one row per calendar day of the range, oldest first, zeros included (at most 366 days).
- `by_method`: only for cash-sale payments; one row per method present (`count` payments, `total_minor` = the payments' amounts), largest first.
- `top_items`: the 5 best by revenue and the 5 best by quantity, from the `lines` of the sales (sales recorded as a plain total have no lines and are not in it). Lines are grouped by `item_id` when present, else by description (trimmed, case-insensitive; `item_id` is `null`). `name` is the item's current name when the group has an `item_id` that still exists, else the first description seen. Ties are broken by name. `quantity` is a decimal.
- `top_customers`: the 5 customers with the largest sales total (ties by name).
- `margin` is an **estimate that uses each item's current `cost_price_minor`** (looked up now, not the cost at the time of the sale), and only over lines that have an `item_id` whose item has a cost: `known_cost_revenue_minor` = revenue of those lines, `known_cost_cogs_minor` = sum of round-half-up(quantity x current cost), `margin_minor` = revenue - cost, `coverage_percent` = `known_cost_revenue_minor` / `sales_total_minor` x 100 rounded to one decimal (0.0 when there are no sales). Lines without an item or without a cost are left out of all three amounts.
- `today` and `month_to_date` are always returned, whatever the range (active sales, organization currency; `month_to_date` runs from the first of the month of `as_of` to `as_of`).
- Limits: a range longer than 366 days is rejected, and so is a range with more than 20,000 sales (the summary reads those line by line); there is no truncated result.

### `GET /sales/{entry_id}` [get_sale]

One sale: every field of the list row plus

```json
{
  "lines": [{ "description": "Widget", "quantity": 2.0, "unit_price_minor": 500, "amount_minor": 1000, "item_id": 5, "covered_minor": 600, "coverage": "partial" }],
  "settled_by": [{ "id": 40, "reference_no": "R-000003", "entry_date": "2026-03-10", "method": "cash", "amount_minor": 600, "payment_amount_minor": 600, "is_linked": false }],
  "linked_payment": { "id": 41, "reference_no": "R-000004", "entry_date": "2026-03-02", "method": "upi", "amount_minor": 900, "status": "active" },
  "void": { "reason": "mistake", "voided_at": "2026-03-04 10:00:00" },
  "created_at": "2026-03-02 09:00:00"
}
```
- `lines`: exactly the statement's lines of the sale (`coverage` is `covered` | `partial` | `open`, `covered_minor` the part of the line the settlement covers; all `open` for a void sale). Empty for a sale recorded as a plain total.
- `settled_by`: the active payments whose `settles` on the statement name this sale, oldest first. `id` is the payment entry, `amount_minor` what it applied to THIS sale, `payment_amount_minor` its full amount, `is_linked` true for a cash sale's own payment.
- `linked_payment`: the cash sale's payment (same state as the sale, so a void cash sale shows its void payment), else `null`. `void` is `null` unless the sale is void.
- Returns are not linked to the sale they came from in the ledger (a return carries its own lines and no sale reference), so the detail does not list them; they are on the customer's statement.
- 404 `Resource not found` for an entry that is not a `SALE`, does not exist, or belongs to another organization.

### Errors (exact `detail` strings; the frontend whitelists them in `src/api/errors.ts`)
- `from must be a date in YYYY-MM-DD format` / `to must be a date in YYYY-MM-DD format` (a `date_from` / `date_to` that does not match `YYYY-MM-DD`; a well-formed but impossible date such as `2026-02-31` answers `from ...` / `to ...` followed by the parser's own wording, e.g. `to day 31 must be in range 1..28 for month 2 in year 2026`: the same behaviour as the Payments Received list), both on the list and on the summary.
- `from cannot be after to` (422, list and summary).
- `The date range cannot be longer than 366 days` (422, summary).
- `Too many sales in this range; choose a shorter date range` (422, summary, more than 20,000 sales in the range).
- Malformed `status`, `sort`, `limit` (outside 1-200), `offset` (< 0), `client_id` (< 1), over-long text, or a non-integer `entry_id`: FastAPI's standard 422 validation body.
- `Resource not found` (404).
- 403 `Your organization role cannot perform this action` / `Your organization is not subscribed to the '<module>' module` as for every module route.

## Credit terms and limits (module `customer_accounts`; migration 37)

Per-customer **credit days** and **credit limit**, and an organization **policy** that says what a limit does. Everything is additive: a customer with no terms and an organization on policy `off` (the default) sees every request and response exactly as described above.

### Storage

- `clients.credit_days INTEGER NULL` and `clients.credit_limit_minor INTEGER NULL` (NULL = not set). They are **columns, not `meta_json` keys**: `PUT /clients/{id}` replaces `meta_json` from its payload and never touches them (the walk-in customer cannot have terms). `GET /clients` and `GET /clients/{id}/overview` rows therefore carry the two keys (`null` when unset).
- `orgs.credit_limit_policy TEXT NOT NULL DEFAULT 'off'` (`off` | `warn` | `block`).
- A limit of **0 means "no credit"** (every sale must be paid in full); NULL means "no limit".

### Due date precedence

Default `due_date` of a SALE or OPENING = `entry_date` + the first that is set of: `clients.credit_days` (0 counts as a value), the legacy `clients.meta_json.credit_days`, `orgs.default_due_days`. An explicit `due_date` always wins. Values outside 0-3650 are ignored.

### Routes

- `PUT /customer-accounts/{client_id}/credit-terms` [set_credit_terms] (**MANAGE: owner and admin only**; a member, cashier or viewer gets 403 `Your organization role cannot perform this action`. Only an owner or admin may override a `block` on a sale, so a member who could clear or raise a limit would defeat the policy; modules `customer_accounts` + `clients`): body `{ credit_days?: int 0-3650 | null, credit_limit_minor?: int >= 0 (max 10^13) | null }`. A key that is **not sent stays as it is**; `null` clears it; at least one key is required (422 otherwise); unknown keys are 422. Returns `{ client_id, credit_days, credit_limit_minor, credit_used_minor, credit_available_minor, over_limit }` (every key always present here). The walk-in customer answers 422 `The walk-in customer has no credit terms`. Only the keys sent are written, and each is a compare-and-set against the value the request read: if another request changed the same key in between, nothing is written, no event is recorded and the answer is 409 `These credit terms were just changed; reload and try again` (whitelist it in `src/api/errors.ts`; reload the customer and retry). A PUT of one key never rewrites the other. Event `account.credit_terms_set` (entity = the customer, payload `{ client_id, before: { credit_days, credit_limit_minor }, after: { ... } }`).
- `GET /customer-accounts/{client_id}/credit-check?amount_minor=` [get_credit_check] (READ for every role, cashier included; `amount_minor` >= 0 is the part of a sale **not paid now**): read only, writes nothing. Returns `{ limit_minor (null without a limit), balance_minor, balance_after_minor, over_by_minor, policy, allowed }`. `balance_minor` is what the customer owes now in the organization currency (negative = in credit); `balance_after_minor = balance + amount`; `over_by_minor = max(0, balance_after - limit)` (0 without a limit); `allowed` is false only under `block` with `over_by_minor > 0`, and ignores overrides (an owner or admin can still override). The same figures decide a real sale.
- `PUT /organizations/{org_id}` (MANAGE) takes `credit_limit_policy` (a client that re-sends the WHOLE organization can overwrite a bill prefix or the policy that another admin changed since it loaded the page; reload before saving Settings, there is no version check) (string, trimmed, case-insensitive; null or not sent = unchanged). Anything else is 422 `The credit limit policy must be off, warn or block`. `GET /organizations/{org_id}` returns it. Event `org.settings_changed` carries `payload.retail_settings` with only the columns that **really changed** (re-sending the stored value changes and records nothing).

### Fields on customer objects (additive, only when a term is set)

For a customer with `credit_days` or `credit_limit_minor` set, the customer list rows (`GET /customer-accounts`) and the statement's `client` block gain: `credit_days` (int|null), `credit_limit_minor` (int|null), `credit_used_minor` (what they owe now, never negative, org currency), `credit_available_minor` (null without a limit, else `max(0, limit - balance)`; it can exceed the limit when the customer is in credit) and `over_limit` (bool; false without a limit; true when `balance > limit`). A customer with neither term gets **no new key**, so their rows are byte-identical to before. The list `summary` gains `customers_over_limit` only once at least one customer has a limit set. `GET /customer-accounts?over_limit=true` keeps only customers over their limit. The balance is the current one in the organization currency (the statement figure is not date-bounded); entries in another currency never count.

### Enforcement (policy)

Only `POST /customer-accounts/{client_id}/sales` is checked, because it is the only entry that raises what a customer owes on credit. What counts is the part of the sale **not paid now** (`amount - paid_now_minor`; a fully paid cash sale is never checked). Payments, returns, refunds, adjustments and opening balances are never refused. The check is: `balance + unpaid part > limit` (equal to the limit is allowed). It runs after the payload is validated, before anything is written; two sales racing for the last of a limit are not serialized (the check is a read before the write).

| Policy | Over the limit |
| --- | --- |
| `off` | Ignored. The figures above are still shown. |
| `warn` | The sale succeeds; the response gains `credit_warning: { limit_minor, balance_after_minor, over_by_minor }` (the key is absent otherwise). |
| `block` | 409 `This sale would take the customer over their credit limit`, nothing is written. An owner or admin (or a trusted internal call) can send `override_credit_limit: true` on the sale payload: the sale is recorded and its `account.sale_recorded` event payload gains `credit_limit_override: { limit_minor, balance_after_minor, over_by_minor }`. For a member or cashier the flag has no effect (the same 409). The flag on a sale that is within the limit records nothing. |

The walk-in customer has no terms, so its sales are never limited (existing behaviour). `override_credit_limit` is part of `AccountSalePayload` (default false).

### Customer import

The import accepts `credit_days` (whole days 0-3650, blank = not set) and `credit_limit_minor` (integer minor units >= 0, blank = no limit; **0 is a real limit of no credit**) per customer, with the same meaning as above; they are stored in the columns, never in `meta_json`. The import (EDIT roles) can only FILL a term whose stored value is NULL (a new customer, or a matched one with `update`): it writes only the keys the row carries, each `only where still NULL`, so it can never raise, lower or clear a limit that is set, which keeps the owner/admin-only rule of `PUT .../credit-terms` intact. An imported opening balance is due by the customer's EFFECTIVE `credit_days` (the row's own for a new customer or a blank one, else the stored one, else the organization default); a row-level `due_date` still wins.

### Errors (exact `detail` strings; whitelisted in `src/api/errors.ts`)

- `This sale would take the customer over their credit limit` (409, `block`).
- `The credit limit policy must be off, warn or block` (422).
- `The walk-in customer has no credit terms` (422).
- `These credit terms were just changed; reload and try again` (409, `PUT .../credit-terms` lost a race on the same key).
- Role errors are the usual 403 `Your organization role cannot perform this action` (credit-terms for a member, cashier or viewer) and 404 for another organization's customer.

## Bill numbers (module `customer_accounts`; migration 37)

The numbers of customer sales, payment receipts and returns have an organization-configurable **prefix**; the number after it is a zero-padded sequence of **6 digits** (`S-000123`).

| Column on `orgs` | Default | Numbers |
| --- | --- | --- |
| `account_sale_prefix` | `S-` | SALE (and a cash sale's bill) |
| `account_receipt_prefix` | `R-` | PAYMENT, including the payment of a cash sale |
| `account_return_prefix` | `RT-` | RETURN |

Refunds (`RF-`), opening balances (`OB-`) and adjustments (`AD-`) keep their fixed prefixes. Set through `PUT /organizations/{org_id}` (MANAGE; fields `account_sale_prefix`, `account_receipt_prefix`, `account_return_prefix`; a field not sent or null stays; the response and `GET /organizations/{id}` carry all three). Event `org.settings_changed` with `payload.retail_settings` listing only the prefixes that really changed.

Validation (422, plain string; the three are checked together against the stored values):
- `A bill number prefix must be 1 to 10 characters` (after trimming).
- `A bill number prefix can only use letters, numbers, - and /`.
- `A bill number prefix must end with a letter, - or /` (so the sequences `S-1` / `S-10` can never be read as the prefix `S-1` plus a number).
- `RF-, OB- and AD- are reserved for refunds, opening balances and adjustments` (any case).
- `The sales, receipt and return prefixes must all be different` (compared ignoring case; two can be swapped in one request).

Numbering: `next = 1 + the highest number among this organization's references that start with the prefix` (the existing range on `(org_id, reference_no)`; case-sensitive). So **changing a prefix starts that prefix's own sequence** at max existing + 1 (1 when none), switching back continues the old one, and **existing numbers never change**. Numbers stay gapless: a void keeps its number and the next bill does not reuse it. The unique `(org_id, reference_no)` index (migration 30) still protects races, and an explicit `reference_no` that starts with the prefix counts toward the sequence. The three sequences are independent. A number after the prefix that is not all digits counts as 0.

## Sales tax (optional; GST / VAT on customer-account sales and returns)

Tax is an **option an organization switches on**. While it is off (the default), every request, stored value and response is exactly as described in the sections above: a `tax_rate` sent on a payload is ignored (even an invalid one), nothing is written to the new columns, and no entry, list row or statement gains a tax key (`GET /sales/summary` gains `tax_total_minor: 0` and `by_tax_rate: []`, and `GET /organizations/{id}` gains the settings below). The web app builds its receipts and statements from the fields below (Settings > Taxes & VAT > Sales tax edits the settings, the Record sale and return dialogs have a Tax % per line, receipts and statements print the tax, and Reports has a Tax tab).

### Settings (additive columns on `orgs`, migration 35)

Changed through `PUT /organizations/{org_id}` (MANAGE; event `org.settings_changed` with `payload.sales_tax` = the changed columns). A field that is **not sent** keeps its stored value; a null boolean or label also changes nothing; an explicit `"account_sales_tax_rate": null` clears the override. `POST /organizations` does not take them (new organizations start with tax off).

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `account_sales_tax_enabled` | bool | false | The switch. |
| `account_sales_prices_include_tax` | bool | false | false: tax is added on top of the entered prices. true: entered prices already contain the tax. |
| `account_sales_tax_rate` | float or null | null | The organization's default sales rate, a **percent** (7.5 = 7.5 %, 0-100, three decimals kept), exactly like `tax_rates.percent`, `items.tax_rate` and `documents.tax_percent`. null = use the existing default row of `tax_rates` (Settings > Taxes & VAT, `is_default`), else no default (0 %). |
| `account_sales_tax_label` | string | `"Tax"` | What receipts call it ("GST", "VAT", ...). Trimmed, at most 20 characters; blank becomes `"Tax"`. |

`GET /organizations/{org_id}` returns these four (booleans as booleans) plus the read-only `account_sales_default_tax_rate` (float or null) = the effective default rate (the override, else the `tax_rates` default row). The registration number on receipts is the existing `orgs.tax_id`. Changing a setting never rewrites old entries.

### Rate per line

Payload additions (both optional, ignored while tax is disabled): `lines[].tax_rate` (percent, 0 = zero-rated / exempt) and, for a plain total only, a top-level `tax_rate` on the sale payload (ignored when `lines` are sent). While tax is enabled the rate of a line is, in order: the line's `tax_rate` (an explicit 0 counts) -> the line's item `tax_rate` (`items.tax_rate`, through `item_id`; another organization's item is the usual 404 `Resource not found`) -> the organization default rate -> 0. A plain total uses its `tax_rate`, else the organization default.

### Computation (integer minor units, any currency exponent: 0, 2 or 3 decimals)

Let `rate_milli` = rate x 1000 rounded half up (thousandths of a percent) and `S = 100000`.
- Line `amount_minor` = round-half-up(quantity x unit price) as always (the entered price, exclusive or inclusive).
- Exclusive: line tax = `round-half-up(amount x rate_milli / S)` (the arithmetic of `money.percent_of`).
- Inclusive: line tax = `amount - round-half-up(amount x S / (S + rate_milli))`.
- Entry `tax_minor` = sum of the line taxes (a plain total: the tax of the total). Entry `amount_minor` (what is owed; **every** settlement, balance, overdue and cash-sale figure uses it) = sum of line amounts + `tax_minor` when exclusive, = sum of line amounts when inclusive. Tax is always worked out per line, so the lines add up to the entry.
- `subtotal_minor` = `amount_minor - tax_minor`: the amount **before tax**, in both modes.
- A cash sale's `paid_now_minor` may not exceed the tax-inclusive `amount_minor`; the linked payment settles that total.

Stored: `account_entries.tax_minor INTEGER NOT NULL DEFAULT 0`; `account_entries.meta_json` = `{"tax": {"inclusive": bool}}` (plus `"rate"` for a plain total); each taxed line in `items_json` also carries `taxRate` and `taxMinor`. All written only for an entry recorded while tax was enabled, so every other entry is stored as before. Stock movements, balances, overdue, due dates and voiding never look at tax.

### Returns

A return made from `lines` is priced like a sale (same rate precedence, the current mode): its `amount_minor` includes the tax, `tax_minor` is stored, and a `refund_now` refund pays back that tax-inclusive amount. A return by amount only (`amount_minor`, no lines) **cannot be split**: it is stored exactly as given, with `tax_minor` 0 and no tax keys. Returns are not linked to a sale, so the rate and mode are those of the return request and the settings at that moment. REFUND, ADJUSTMENT, PAYMENT and OPENING never carry tax. Voiding an entry needs no tax handling.

### Response fields (additive; present only on an entry recorded with tax, so an organization without it sees no new key)

- Entry (`POST` responses and statement entries): `tax_minor`, `subtotal_minor`, `tax_rate` (float for a plain total, else null), `prices_include_tax` (bool: the mode the entry was recorded in), `tax_breakdown: [{ rate, taxable_minor, tax_minor }]` (ascending by rate; `taxable_minor` is before tax). Each taxed line gains `tax_rate`, `tax_minor` and `total_minor` (what the customer owes for the line: `amount_minor + tax_minor` when exclusive, `amount_minor` when inclusive). Line `coverage` / `covered_minor` walk `total_minor`.
- Statement: when the organization has tax enabled, or any entry of the customer carries tax, `tax: { enabled, label, registration_number, prices_include_tax, default_rate }` (the receipt header; `prices_include_tax` and `default_rate` are the current settings, each entry says what it used) and `summary.total_tax_minor` = tax of the active sales minus tax of the active returns made from lines (organization currency, up to `to`).
- `GET /sales` rows: `tax_minor` and `subtotal_minor` on a taxed sale. `GET /sales/{id}`: the same plus `tax_rate`, `prices_include_tax`, `tax_breakdown`, the line tax fields and the `tax` receipt block above.
- `GET /sales/summary` (always): `tax_total_minor` = tax of the active sales of the range (voids and other currencies excluded; returns are not netted, like the rest of the summary) and `by_tax_rate: [{ rate, taxable_minor, tax_minor }]` ascending by rate, plain-total sales included at their own rate. `sales_total_minor`, `by_day`, `paid_minor` and the like stay amounts owed (tax included). The revenue that feeds margin is **before tax**: `top_items[].revenue_minor`, `margin.known_cost_revenue_minor` and `margin_minor` use the line amount minus its tax for an inclusive entry (an exclusive entry's line amount is already before tax; an entry without tax data is unchanged); `coverage_percent` = `known_cost_revenue_minor` / (`sales_total_minor` - `tax_total_minor`) x 100.

### Errors (exact `detail` strings; add them to the frontend whitelist in `src/api/errors.ts`)
- `The tax rate must be between 0 and 100` (422): a line or plain-total `tax_rate` (only checked while tax is enabled; NaN and Infinity included) or `account_sales_tax_rate` in the settings.
- `The tax label must be at most 20 characters` (422, settings).
- `The total amount is too large` (422, existing string): the tax-inclusive total of an entry exceeds 10^13 minor units.
- `paid_now_minor cannot be more than the sale total` (422, existing string): now measured against the tax-inclusive total.
- A member, viewer or cashier changing the settings gets the usual 403 of `PUT /organizations/{org_id}` (MANAGE only).

## Reports and day close (module `sales`; strict: `sales` + `customer_accounts`)

Read-only reports over the customer-account ledger, plus the daily cash close and the day lock it creates. Everything is under `/api/v1/organizations/{org_id}/reports/`, every query is `WHERE org_id = ?`, none is exposed to agents (human-only), and a module that is off answers 403 `Your organization is not subscribed to the '<module>' module`. Existing organizations are unchanged: no day is closed until an owner or admin closes one (migration 36).

| Route [handler] | Roles | Notes |
| --- | --- | --- |
| `GET /reports/aging` [report_aging] | owner, admin, member, viewer | cashier 403 |
| `GET /reports/sales-by` [report_sales_by] | owner, admin, member, viewer | cashier 403 |
| `GET /reports/stock-valuation` [report_stock_valuation] | owner, admin, member, viewer | also needs module `inventory`; cashier 403 |
| `GET /reports/tax-summary` [report_tax_summary] | owner, admin, member, viewer | cashier 403 |
| `GET /reports/daily-close` [get_daily_close] | all five roles | the **cashier only for today** (see below) |
| `GET /reports/daily-close/history` [list_daily_closes] | owner, admin, member, viewer | cashier 403 |
| `POST /reports/daily-close` [post_daily_close] | owner, admin | closes (and locks) a day |
| `POST /reports/daily-close/{close_date}/reopen` [post_reopen_day] | owner, admin | lifts the lock |

The four reports take `?format=csv` (default `json`): the same figures as a CSV download (`csv_export.csv_response`, Excel-friendly UTF-8 with BOM, money as exact decimals from `minor_to_decimal`), always **every row** (no paging), one `data.exported` event (`kind` `report_aging`, `report_sales_by`, `report_stock_valuation`, `report_tax_summary`; `filters` = the NAMES of the filters actually used, never their values: aging `as_of`, `q`, `min_balance`, `bucket`; sales-by `group_by` plus `date_from` / `date_to`; stock valuation `group_by`; tax summary `date_from` / `date_to`), the same role rules (the cashier is refused). A role that cannot see cost gets no cost, margin, unit cost or value column. More than 100,000 rows is 422 `This export has more than 100,000 rows; narrow the filters and try again`. The aging report (JSON and CSV) loads every active entry of the organization on each request; fine to tens of thousands of entries (see the runbook, known limits).

All money is integer minor units in the organization currency; entries in another currency are never mixed in (`other_currency_count`). Dates are `YYYY-MM-DD`; a malformed one is 422 `<name> must be a date in YYYY-MM-DD format` (`as_of`, `date`, `from`, `to`, `date_from`, `date_to`).

### `GET /reports/aging`

Query: `as_of` (default today in the organization timezone), `q` (customer name, phone or contact), `min_balance` (minor units; customers owing at least this), `bucket` (`not_due` | `days_1_30` | `days_31_60` | `days_61_90` | `over_90`: only customers with something in that bucket), `limit` (default 50, 1-200), `offset`.

What it adds up is the **remaining** of every open debit (SALE, OPENING, REFUND and debit ADJUSTMENT) after the derived settlement (`compute_statement`), so a customer's `total_minor` equals the `balance_due_minor` of their statement and the sum over customers equals `owed_minor` of the dashboard overview (the walk-in customer's unpaid sales included, as there). An entry is late by the days between its `due_date` (its `entry_date` when it has none) and `as_of`: 0 or fewer = `not_due`, 1-30, 31-60, 61-90, 91 and over = `over_90` (boundaries 0, 1, 30, 31, 60, 61, 90, 91). `as_of` is a **true as-of**: when it is sent, only the entries dated on or before it are settled, so a sale or a payment dated after `as_of` does not exist yet that day and the customer's `total_minor` equals the `balance_due_minor` of their statement with `to=as_of`. Without `as_of` the report is today's (every active entry is settled, exactly like the customer list). The statement flags overdue only for entries that have a due date, so the four late buckets can exceed the statement's `overdue_minor` by debits without one (an adjustment).

```json
{ "currency": "INR", "as_of": "2026-03-15", "other_currency_count": 0,
  "data": [{ "client_id": 6, "name": "Ravi", "phone": "555",
             "buckets": { "not_due": 100, "days_1_30": 600, "days_31_60": 0, "days_61_90": 0, "over_90": 12800 },
             "total_minor": 13500, "oldest_days_past_due": 91 }],
  "total": 1, "limit": 50, "offset": 0,
  "totals": { "not_due": 100, "days_1_30": 600, "days_31_60": 0, "days_61_90": 0, "over_90": 12800, "total_minor": 13500, "customers": 1 } }
```
Rows are ordered by `total_minor` descending, then name. `totals` covers every customer matching the filters, not just the page. A customer with nothing open is not listed. `oldest_days_past_due` is null when nothing is late. 422 for an unknown `bucket`.

### `GET /reports/sales-by`

Query: `group_by` (`item` default | `customer` | `category` | `day` | `method`), `date_from`, `date_to` (default this month so far; **the range rules, the 366-day limit and the 20,000-sale limit of `GET /sales/summary`**, same error strings), `limit` (default 50, 1-200: cuts item, customer and category rows; day and method rows are never cut), `offset` (default 0; skips rows of an item, customer or category report like every other paged report; day and method rows are always returned whole, so `offset` is not applied there and echoes 0).

Over the active sales of the range in the organization currency (voids excluded):

```json
{ "currency": "INR", "group_by": "item", "date_from": "2026-03-01", "date_to": "2026-03-15", "other_currency_count": 0,
  "data": [{ "key": "5", "label": "Soap", "count": 2, "quantity": 3.0, "revenue_minor": 1500, "tax_minor": 0, "total_minor": 1500,
             "known_cost_revenue_minor": 1500, "cost_minor": 900, "margin_minor": 600, "share_percent": 41.1 }],
  "total": 5, "limit": 50, "offset": 0, "totals": { "key": "total", "label": "Total", "count": 5, "quantity": null, "revenue_minor": 3650, "...": "..." } }
```
- `revenue_minor` is **before tax** (the basis of the summary's top items and margin); `tax_minor` is the tax of those sales; `total_minor = revenue_minor + tax_minor` (what was billed). Over all rows of `customer`, `day` and `method`, `total_minor` adds up to `sales_total_minor` and `tax_minor` to `tax_total_minor` of `GET /sales/summary` for the same range; an item or category row adds up only the lines in it (a line's tax is its own `tax_minor`; lines of an inclusive-price sale give their tax back).
- `key`/`label`: `item` = the item id and its current name (a line without an item is `d:<description lower case>`, a sale recorded as a plain total is `none` / "Sales without items"); `customer` = client id and name; `category` = `items.category` of the line's item, **empty `key` and label "Uncategorised"** for a line without an item, an item without category and a plain-total sale; `day` = the date (every day of the range, zeros included, oldest first); `method` = the method of the sale's linked payment (`cash`, `upi`, `card`, `bank`) or `credit` for a sale with no payment linked, ordered cash, upi, card, bank, credit.
- `count` = sales (a sale with two lines of one item counts once in that item); `quantity` is a decimal for `item` rows and `null` otherwise; `share_percent` = `revenue_minor` of the row / `revenue_minor` of the totals, one decimal.
- Cost is the summary's estimate: each item's **current** cost, only over lines whose item has one. `known_cost_revenue_minor`, `cost_minor` and `margin_minor` (= known-cost revenue - cost) are `null` for a role that cannot see cost (`can_see_cost`: cashier and viewer; the keys stay) and for a row with no known cost; the totals' margin equals `margin.margin_minor` of the summary.
- `total` = rows before `limit`; `limit` echoes the request (or the row count when unlimited, as in the CSV) and `offset` the rows skipped (additive key); `totals` always covers every sale, and its `count` is the number of sales (not the sum of the rows' counts).

### `GET /reports/stock-valuation`

Query: `group_by` (`item` default | `category`), `limit` (default 50, 1-200), `offset`. Needs module `inventory` as well. Paged `{ currency, group_by, data, total, limit, offset, totals }`; the arithmetic is that of `GET /stock/summary` (on hand x cost, round half up, negative stock is zero value, archived items that still hold stock included).

- Item row: `{ item_id, name, sku, category, unit, archived, on_hand_milli, unit_cost_minor, value_minor }`: every **tracked** item that is active, plus archived tracked items with stock (`archived: true`); biggest value first. An item with no cost price has `unit_cost_minor` and `value_minor` null (counted in `items_without_cost`).
- Category row: `{ key, label, item_count, archived_item_count, value_minor }` (empty `key` / "Uncategorised").
- `totals`: `{ tracked_items (active), stock_value_minor, archived_stock_value_minor, archived_items_with_stock, items_without_cost }`; `stock_value_minor` and `archived_stock_value_minor` equal the same fields of `GET /stock/summary`.
- A role that cannot see cost gets `unit_cost_minor`, `value_minor` and both total values as `null` (keys stay); quantities are shown.

### `GET /reports/tax-summary`

Query: `date_from`, `date_to` (the summary's range rules). Tax charged on the active sales of the range **minus** the tax credited by active returns made from lines (a return by amount alone carries no tax), organization currency:

```json
{ "currency": "INR", "as_of": "2026-03-15", "date_from": "2026-01-01", "date_to": "2026-03-15",
  "tax": { "enabled": true, "label": "GST", "registration_number": "GSTIN-9", "prices_include_tax": false, "default_rate": 10.0 },
  "sales_count": 3, "returns_count": 1,
  "totals": { "sales_taxable_minor": 4400, "sales_tax_minor": 300, "returns_taxable_minor": 1000, "returns_tax_minor": 100, "net_taxable_minor": 3400, "net_tax_minor": 200 },
  "by_rate": [{ "rate": 10.0, "sales_taxable_minor": 0, "...": "same six fields" }],
  "by_month": [{ "month": "2026-02", "sales_taxable_minor": 0, "...": "same six fields" }] }
```
`taxable` amounts are before tax; `by_rate` is ascending by rate (a 0 % line is a row with tax 0); `by_month` only months with a taxed entry, ascending. `totals.sales_tax_minor` = `tax_total_minor` of the sales summary for the range and `totals.net_tax_minor` = the statement's `total_tax_minor`. With sales tax off (and no taxed entry in the range) the shape is the same with zeros, empty lists and `tax.enabled: false`: never 404.

### Daily close

**Expected money** for a day D, per payment method (`cash`, `upi`, `card`, `bank`), from **active** account entries dated D (`entry_date`) in the organization currency:

> `expected(method) = received(method) - refunded(method)`

- `received(method)` = the PAYMENT entries of that method: the payment of a **cash sale** (paid now at the counter; `from_sales_minor`) and any later payment taken **on account** (`from_payments_minor`), both dated D.
- `refunded(method)` = the REFUND entries of that method (money paid back out: the refund of a return with `refund_now`, or a manual refund). A return that is only credited to the customer's account pays nothing out and is not subtracted.
- **Expected cash in the till** = `expected("cash")` = cash payments received (cash sales and payments on account) minus cash refunds.
- A voided entry is never counted: voiding a sale or payment takes it out of the figures. The day is the entry's date, so the organization timezone only decides what "today" is (default date, "today or earlier", the cashier's day).

`GET /reports/daily-close?date=` (default today) answers:

```json
{ "date": "2026-03-15", "today": "2026-03-15", "is_today": true, "is_future": false, "currency": "INR",
  "sales": { "count": 3, "total_minor": 2000, "cash_sales_minor": 1000, "credit_sales_minor": 1000 },
  "returns": { "count": 1, "total_minor": 200 },
  "voided": { "count": 2, "total_minor": 450 },
  "methods": [{ "method": "cash", "received_minor": 700, "from_sales_minor": 600, "from_payments_minor": 100, "refunded_minor": 200,
                "payments_count": 2, "refunds_count": 1, "expected_minor": 500 }, "... upi, card, bank (always four, in this order)"],
  "totals": { "received_minor": 1350, "refunded_minor": 200, "expected_minor": 1150, "unclassified_minor": 0 },
  "unclassified_count": 0,
  "expected_cash_minor": 500,
  "locked": false,
  "close": null }
```
`sales` = active sales dated D, classified **per sale, not split by amount**: `cash_sales_minor` is the whole amount of every sale that has a linked payment (as in the Sales register), so a sale of 1000 paid 400 at the counter counts 1000 here and 0 in `credit_sales_minor`; `credit_sales_minor` is the whole amount of the sales with no payment linked. The money actually taken at the counter is in `methods[].from_sales_minor`. `totals.unclassified_minor` and `unclassified_count` (additive; 0 when nothing is unclassified) report PAYMENT and REFUND entries dated D whose `method` is none of `cash`, `upi`, `card`, `bank` (legacy or empty rows; case does not matter): `unclassified_minor` is their payments minus their refunds and `unclassified_count` how many entries there are. They are NOT in any `methods` row, in `received_minor`, `refunded_minor` or `expected_minor` (those stay the four methods), so a non-zero `unclassified_count` is a warning that the day's money does not all appear in the figures above and the screen should say so. `returns` = active returns. `voided` = voided entries dated D, **not** counting the payment of a voided cash sale or the refund of a voided return again. `locked` = a close with status `closed` exists. `close` is the record (below) or `null`. A malformed date is 422; a future date is readable (all zeros) but cannot be closed.

**Close record** (`close`, and every row of the history): `{ id, close_date, status ("closed"|"reopened"), expected: {cash, upi, card, bank} (minor, fixed when it was closed), counted: {only the methods that were counted}, variance: {counted - expected for those methods}, variance_total_minor, note, closed_by_user_id, closed_by_name, closed_at, reopened_by_user_id, reopened_by_name, reopened_at, reopen_reason }`. Stored in `day_closes` (migration 36): `UNIQUE (org_id, close_date)`, one row per day whatever happens to it. Variance is **negative when the till is short and positive when it is over**.

- `POST /reports/daily-close` `{ date, counted: { cash?, upi?, card?, bank? } (integer minor units >= 0), note? (max 1000) }` (MANAGE: owner and admin only) -> the day as above (with `close` and `locked: true`). At least one method must be counted; a method left out was not counted (no variance for it). Only today or an earlier day (in the organization timezone). A day that was `reopened` is closed again by replacing its figures (the record remembers it was reopened). Event `day.closed` (payload `close_date`, `expected`, `counted`, `variance`). **Close while the till is quiet.** The figures are read first and the close is then written by a statement that also checks that the day's active entries (count, amounts, ids) are still exactly what was read; if a sale, payment, return or void dated that day landed in between, nothing is recorded, no event is written, the day is not locked and the answer is 409 `A sale or payment for this day was just recorded or voided; review the totals and close the day again` (a second close recomputes). The reverse race is not covered: a sale that passed the day-lock check just before the close committed can still land in a closed day; reopen and close again to recompute the figures. If a concurrent close wins the unique day the answer is `This day is already closed`; if that row has meanwhile been closed and reopened, the close is retried once from the current state.
- `POST /reports/daily-close/{close_date}/reopen` `{ reason (1-500, required) }` (MANAGE) -> the day, now with `close.status "reopened"` and `locked: false`. 404 `Resource not found` when the day was never closed. Event `day.reopened`: its payload keeps the free-text `reason` for the audit trail, so **do not put personal data in the reason** (it is capped at 500 characters; longer is a plain 422).
- `GET /reports/daily-close/history`: query `date_from`, `date_to`, `limit` (default 50, 1-200), `offset` -> `{ data: [close record], total, limit, offset }`, newest day first, reopened ones included.

**Cashier.** The cashier may call `GET /reports/daily-close` **only for today** (no `date`, or `date` = today in the organization timezone): the day's totals at the till, and `locked`. The cashier's `close` is always `null`, even for a closed day: the counted amounts, the variance, the note and who closed the day are for the other roles. Any other date is 403 `A cashier can only see today's totals`; every other report route, the history and both writes answer 403 `Your organization role cannot perform this action`. (A viewer and a member read the day and the history but cannot close or reopen.)

### The day lock

While a day's close has status `closed`, **no customer-account entry dated that day can be recorded or voided**: `POST /customer-accounts/{client_id}/sales`, `/payments`, `/returns`, `/opening-balance`, `/adjustments`, `/refunds` (by the `entry_date` in the body) and `POST /customer-accounts/entries/{id}/void` (by the date of the entry, and of the entry that goes with it) answer 409 `This day is closed; ask an owner or admin to reopen it`. One helper, `day_close.ensure_day_open(db, org_id, entry_date)` (it fails closed: an empty date is a programming error, never an "open" day), is called at the start of every one of those operations, after the customer lookup and the cashier's own-day rule and before anything is built or written. The cashier, who may only record entries dated today, is therefore locked out of a closed today. Other days, other organizations and any day that was never closed (or was reopened) are unaffected; stock movements, goods and invoices are not covered.

### Errors (exact `detail` strings; whitelisted in `src/api/errors.ts`)
- `This day is closed; ask an owner or admin to reopen it` (409, the lock).
- `This day is already closed` (409, close of a closed day, also a lost race on the unique day).
- `This day is not closed` (409, reopen of a day that is open or already reopened).
- `A sale or payment for this day was just recorded or voided; review the totals and close the day again` (409, an entry dated that day changed while the figures were being read; add it to the frontend whitelist).
- `You can only close today or an earlier day` (422).
- `Enter the counted amount for at least one payment method` (422).
- `A cashier can only see today's totals` (403).
- `Your organization role cannot perform this action` (403, as everywhere).
- 422 standard validation bodies for a malformed `date`, `as_of`, a counted amount that is negative, fractional or for an unknown method, an empty `reason`, an unknown `bucket` or `group_by`.
- From the shared range rules: `from cannot be after to`, `The date range cannot be longer than 366 days`, `Too many sales in this range; choose a shorter date range`.
