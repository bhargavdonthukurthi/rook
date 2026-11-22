# Retail release runbook

Companion to `docs/OPERATIONS.md` and `docs/retail-api-contract.md`. For the engineer or operator who ships and supports the retail modules (`price_book`, `customer_accounts`, `inventory`, `goods_ledger`, `sales`) and what came with them: the `cashier` role, the organization timezone and the optional sales tax. Commands run from `backend/` unless stated. Everything here is something a person does; no monitor or alert is claimed to exist unless it says so.

## 1. What ships

| Area | Change |
| :--- | :--- |
| Database | Migrations 29 to 37 (section 3). |
| Modules | 15 registered modules. Retail adds `price_book`, `customer_accounts`, `inventory`, `goods_ledger` (migration 29) and `sales` (33). Dependencies: `inventory` needs `price_book`; `customer_accounts` and `goods_ledger` need `clients`; `sales` needs `customer_accounts` (`domain.MODULE_REQUIRES`). |
| Roles | `cashier` joins `owner`, `admin`, `member`, `viewer` (migration 34). |
| Organization | `orgs.timezone` (34), four sales-tax columns (35), the `day_closes` table (36), and the credit-limit policy, the three bill-number prefixes and the customer credit-term columns (37). |
| Preset | The `retail` business type switches on `dashboard`, `clients`, `invoices`, `payments`, `team`, `price_book`, `customer_accounts`, `sales`. `inventory` and `goods_ledger` stay off. |
| Clients | The retail screens exist in the React web app only. The Flutter app has none of them (section 12). |

## 2. Deploy checklist

Do these in order. Stop at the first failure.

1. **Take a recovery marker on production.** Note the time (UTC) just before the deploy and write it in the release ticket: this is the point-in-time-recovery target if the deploy must be undone (`docs/OPERATIONS.md` section 2). Also take one fresh logical backup if backups are enabled: `python scripts/run_backup.py`, then confirm the new row with `SELECT object_key, status FROM backup_runs ORDER BY id DESC LIMIT 1`. If backups are not enabled yet, say so in the ticket: PITR is then the only way back. Check the retention window on your Turso plan covers the time you need.
2. **Check production for duplicate reference numbers** before migration 30 renumbers them (section 3, M30). Save the result.
3. **Rehearse on a staging copy of production.** Migration 34 rebuilds `org_members` and has so far been tested only against the sqlite fake. Create a branch of production (`turso db create rook-staging --from-db <production>`, as in `docs/OPERATIONS.md` section 1), point staging at it (`STAGING_BACKEND_ENV`) and deploy `develop`. Migrations run at API start, so the staging API logs are the rehearsal. Watch them until the API reports ready. Then check section 4 on that copy.
4. **Run the backend tests** (`python -m pytest tests/ -q`, also run by CI before deploy).
5. **Promote to `main`** only when the staging logs are clean and the staging smoke test (section 6) passes.
6. **Deploy one API instance at a time.** Migrations 29 to 37 all end with `INSERT OR IGNORE INTO schema_migrations`, so two instances that start together on a database that has not been migrated do not fail on the primary key. They would still both run the same steps (migration 34 rebuilds a table), so start one instance, wait until it is ready, and only then start another. The compose files run one API.
7. **Watch the production API logs** until it is ready, then run the smoke test (section 6).
8. **Tell owners** the retail tools are off for existing organizations until they turn them on (section 5).

**Rollback.** Migrations only move forward. Every change except migration 34 is additive (new tables, new columns with defaults, an index). An older API build keeps working on the new schema, with two cautions: it does not know the retail routes, and a member with the `cashier` role breaks the Flutter team screen (section 12). To undo a bad deploy the way back is Turso PITR to the marker from step 1, which loses every write after that time, so it is a last resort. Prefer a forward fix.

## 3. Migrations 29 to 37

All of them are idempotent where it matters (`CREATE ... IF NOT EXISTS`, duplicate-column errors ignored). Source: `backend/app/migrations.py`.

| # | What it does | Risk and what to check |
| :--- | :--- | :--- |
| 29 | Creates `items`, `stock_movements`, `account_entries`, `goods_ledger_entries` and their indexes, including partial unique indexes on item SKU (case-insensitive) and barcode and on `stock_movements (org_id, reference_type, reference_id, item_id, reason)`. Adds an `org_modules` row **enabled = 0** for every existing org and each retail module (`INSERT OR IGNORE`, one batch). | Low. The backfill writes `orgs x 5` rows in one batch. Existing orgs see no change in navigation. |
| 30 | **Renumbers duplicate `account_entries.reference_no` values, then builds `uq_account_entries_ref` on `(org_id, reference_no) WHERE reference_no <> ''`.** The lowest id of a duplicated number keeps it. Later ids take the next free number of their prefix (`S-`, `R-`, `RT-`, `RF-`, `OB-`, `AD-`, `X-` for an unknown type), counted up from the highest in that org. | Medium. Nothing enforced uniqueness before, so a database with duplicates changes visible numbers on the renumbered entries (printed receipts and statements keep the old number). A fresh install has no data here. Check before: `SELECT org_id, reference_no, COUNT(*) FROM account_entries WHERE reference_no <> '' GROUP BY org_id, reference_no HAVING COUNT(*) > 1`. Zero rows means a no-op. |
| 31 | Index `idx_account_entries_type_date` on `(org_id, entry_type, status, entry_date)`. | Low. Used by the payments list, the dashboard overview and the sales register. |
| 32 | Creates `price_lists` (unique name per org among non-archived lists) and `price_list_items` (unique per list and item). Adds the nullable column `clients.price_list_id` and an index. | Low. The `ALTER` tolerates a column that already exists. |
| 33 | Adds the `sales` module row **enabled = 0** for every existing org. | Low. |
| 34 | Adds `orgs.timezone TEXT NOT NULL DEFAULT 'UTC'`. **Rebuilds `org_members`** so its `CHECK(role IN (...))` allows `cashier`: it copies the live table definition with the relaxed check into `org_members_v34`, copies the rows, drops `org_members`, renames, and recreates `idx_org_members_user`, all in one `atomic_batch` (a transaction whatever `TURSO_TRANSACTIONAL_BATCHES` says). Does nothing when the table already allows `cashier` or has no role CHECK. Raises, and the API does not start, when the CHECK text is not the expected `IN ('owner','admin','member','viewer')`. | **Highest.** Tested only on the sqlite fake. It copies with `INSERT ... SELECT *`, so the column order of the live table must match (it does, since the new table is built from the live DDL). `UNIQUE(org_id, user_id)` is part of the table definition and is kept. If this step were to fail midway the transaction leaves the original table alone, but real Turso behaviour is not yet verified (section 12). Rehearse it on the staging copy. Check after: member count equals before, section 4. |
| 35 | Adds `orgs.account_sales_tax_enabled` (0), `account_sales_prices_include_tax` (0), `account_sales_tax_rate` (null), `account_sales_tax_label` ('Tax') and `account_entries.tax_minor` (0). | Low. Defaults mean nothing changes until an owner or admin switches tax on. Existing entries keep `tax_minor = 0` and are never rewritten. |
| 36 | Creates `day_closes` (one row per organization and calendar day: `expected_json`, `counted_json`, `variance_json`, `note`, `status` `closed` or `reopened`, who closed and reopened it and when) and the unique index `uq_day_closes_org_date` on `(org_id, close_date)`. | Low. A new table, no data change: no day is closed until an owner or admin closes one, so every organization behaves as before. See section 13. |
| 37 | Adds `clients.credit_days INTEGER` and `clients.credit_limit_minor INTEGER` (both nullable: not set), `orgs.credit_limit_policy` ('off'), `orgs.account_sale_prefix` ('S-'), `account_receipt_prefix` ('R-') and `account_return_prefix` ('RT-'). Each `ALTER` ignores a column that already exists. (Migration 36 belongs to the reports work; the numbers are applied independently, in any order.) | Low. Pure additive columns with defaults that reproduce today's behaviour: policy `off` (no limit is checked) and the same `S-` / `R-` / `RT-` numbers. Existing numbers and due dates never change. Customer terms are columns, not `meta_json`, so a customer edit does not clear them. Check after: `SELECT credit_limit_policy, account_sale_prefix, account_receipt_prefix, account_return_prefix FROM orgs LIMIT 3` shows `off / S- / R- / RT-`, and `SELECT COUNT(*) FROM clients WHERE credit_limit_minor IS NOT NULL` is 0. Support notes: a sale refused with "This sale would take the customer over their credit limit" means the organization policy is `block`; look at the customer's `credit_limit_minor` and balance, and at `account.credit_terms_set` and `credit_limit_override` in the activity log. A changed prefix only affects new numbers. Writing a customer's credit days or limit (`PUT /customer-accounts/{id}/credit-terms`) is owner and admin only: a member, cashier or viewer gets 403 `Your organization role cannot perform this action`. The customer import (members may run it) only fills a term that is still unset, so it can never raise, lower or clear a limit. |

## 4. Rehearsal and post-migration checks

Run these in the staging copy, then again in production after the deploy. Use the Turso shell (`turso db shell <db>`).

```sql
-- versions applied
SELECT version FROM schema_migrations WHERE version >= 29 ORDER BY version;           -- expect 29..37
-- members survived migration 34 (compare with the number you noted before the deploy)
SELECT COUNT(*) AS members FROM org_members;
SELECT sql FROM sqlite_master WHERE name = 'org_members';                              -- CHECK must list 'cashier'
SELECT name FROM sqlite_master WHERE tbl_name = 'org_members' AND type = 'index';      -- expect idx_org_members_user plus the UNIQUE autoindex
-- no leftover temp table
SELECT name FROM sqlite_master WHERE name = 'org_members_v34';                         -- expect no row
-- every org has the retail module rows, switched off unless chosen
SELECT module_id, enabled, COUNT(*) FROM org_modules
WHERE module_id IN ('price_book','customer_accounts','inventory','goods_ledger','sales') GROUP BY module_id, enabled;
-- the unique reference index exists, and no duplicates remain
SELECT name FROM sqlite_master WHERE name = 'uq_account_entries_ref';
SELECT COUNT(*) FROM (SELECT 1 FROM account_entries WHERE reference_no <> '' GROUP BY org_id, reference_no HAVING COUNT(*) > 1);
-- every org has the new columns with defaults
SELECT COUNT(*) FROM orgs WHERE timezone IS NULL OR timezone = '';                     -- expect 0
```

Then on the API: add a `cashier` member to a test org (`POST /api/v1/organizations/{org_id}/members` with role `cashier`) and confirm it is listed.

## 5. How the modules roll out to existing organizations

- Migrations 29 and 33 add the five retail module rows as **disabled** for every existing organization. Navigation does not change.
- Owners and admins of an organization that has no retail module on (and is not a retail business) see a **New: retail tools** card on the Dashboard with **Choose modules** (opens Settings > Modules & Features) and **Not now**. "Not now" is remembered per person per organization, in that browser only (local storage), so it comes back in another browser.
- Owners switch modules on in **Settings > Modules & Features** (the Retail group). The server refuses a combination that breaks a dependency (422).
- New organizations created as `retail` get `price_book`, `customer_accounts` and `sales` on; `custom` gets all 15.
- Switching a module off hides it and keeps its data. Retail routes use `strict_modules=True`: a retail route of a module that is off answers 403 (`Your organization is not subscribed to the '<module>' module`) **whatever `MODULE_ENFORCEMENT` is set to**. The `log` / `enforce` switch of `docs/OPERATIONS.md` section 8 only governs the older, non-strict routes.

## 6. Feature behaviour switches

| Switch | Where | Default | Effect |
| :--- | :--- | :--- | :--- |
| Module on or off | `org_modules` (Settings > Modules & Features, `PUT .../modules`) | Off for existing orgs | The retail routes and screens. |
| `MODULE_ENFORCEMENT` | env | `log` | Does not affect retail routes (always strict). |
| `TURSO_TRANSACTIONAL_BATCHES` | env | `false` | See section 12. The customer-account writes always run atomically regardless. |
| Organization timezone | `orgs.timezone`, `PUT /organizations/{id}` (owner or admin) | `UTC` (the web create-organization page sends the browser's timezone) | Decides "today" for every retail date. Web screen: **Settings > Organization Profile** > **Business details & regional preferences** > **Timezone**, and the **Timezone** box when creating an organization. Owners and admins also see a **Set timezone** notice (retail Dashboard and Settings) while the zone is still UTC and the browser's is not. Through the API: `PUT` with `timezone`, an IANA name; an omitted `timezone` keeps the stored one. |
| Sales tax | `PUT /organizations/{id}`: `account_sales_tax_enabled`, `account_sales_prices_include_tax`, `account_sales_tax_rate`, `account_sales_tax_label` | Off | Per-line tax on account sales and returns. Web screens: **Settings > Taxes & VAT** > **Sales tax** (owners and admins), a **Tax %** per line in the Record sale and return forms, tax on receipts and statements, **Reports > Tax** and the **Tax collected** tile on the Sales page. |
| Day close and the day lock | `POST /reports/daily-close` (owner or admin) | No day closed | A closed day takes no new sale, payment, return, opening balance, adjustment or refund, and no void, dated that day (409). Reopen it to lift the lock. See section 13. |
| Inventory stock hooks | `inventory` module on **and** inside the plan (`retail_stock.inventory_enabled`) | Off | Sales, returns and issued invoices move stock for items with `track_stock`. |

## 7. Post-deploy smoke test

Use a test organization, never a customer's. Minutes, not hours.

1. `GET /health` returns `{"status":"ok"}`. `GET /ready` returns `{"status":"ready"}` (it runs `SELECT 1` against Turso; 503 means Turso is not configured, and an error response means the query failed).
2. Sign in on the web app. The organization picker lists your organizations.
3. Create a test organization as **Direct Sales & Quick Retail**. Confirm `GET /organizations/{id}/modules` lists the retail preset modules, and `GET /organizations/{id}` returns `timezone` (the browser's zone when the organization is created on the web page, `UTC` through the API without one).
4. Set the test organization's timezone (**Settings > Organization Profile**, or the API with an IANA name). Confirm a bad name gives 422 `Unknown timezone; use an IANA name such as Asia/Kolkata or America/New_York`.
5. Add an item in **Price book** (with a base price) and one customer in **Clients**.
6. In **Customer accounts** record: a credit sale of 2 bills, a cash sale (**Paid now** = full), and a payment smaller than the open balance. Confirm the payment's preview (**This payment will clear**) lists the oldest bill and that the cash sale stays **Paid**.
7. **Statement parity.** Compare three views of one customer; they must give the same balance:
   - the customer's row in **Customer accounts** (`GET /customer-accounts`: `balance_minor`),
   - the statement header (`GET /customer-accounts/{client_id}/statement`: `summary.balance_due_minor`),
   - the Dashboard **Owed by customers** (`GET /customer-accounts/overview`: `totals.owed_minor`) when this is the only customer.
   And `GET /sales/summary` for the same range: `paid_minor + credit_minor = sales_total_minor`.
8. Void the credit sale as an admin. The balance falls by its amount; the entry stays on the statement.
9. Turn on **Inventory** and **Track stock** for the item; add opening stock; record a sale; the stock falls. Void the sale; the stock returns (`void_restore`).
10. Add a `cashier` member. Sign in as the cashier: record a sale dated today (works); try a date in the past (403 `A cashier can only record entries dated today`); try `refund_now` (403). Cost price fields come back `null`.
11. Create a price list, set a price, assign it to the customer and check the item's price in the sale form.
12. Delete the test organization (`DELETE /organizations/{id}?confirm=<slug>`; owner only). It is purged after the grace period.

## 8. Monitoring suggestions

Nothing below is configured in this repository. They are suggestions for the Axiom setup in `docs/OPERATIONS.md` section 7.

- 5xx share, p95 latency, `/ready` failures: as already recommended, and watch them on the retail routes (`/customer-accounts`, `/sales`, `/items`) specifically after the release.
- **422 `Too many sales in this range; choose a shorter date range`** on `GET /sales/summary`: the summary refuses ranges over 20,000 sales. A steady count means an organization has outgrown the limit.
- **409 `Could not allocate a free reference number; try again`**: reference numbering lost eight races in a row. Should be zero.
- Rate of `account.entry_voided` per organization per day. A spike means a person or a bug is rewriting history.
- `stock.adjusted` per organization, and a count of items with negative stock (`stock/summary.negative_count`) per organization, to spot stock that is never reconciled.
- Request time of `GET /customer-accounts` and `GET /customer-accounts/overview` per organization. Both read every active entry of the organization on every call (section 12), so their latency grows with the number of entries.
- API start failures. Migrations run at start, so a migration error shows up as an API that does not come up. Alert on a crash loop of the `api` container after any deploy that adds a migration.
- Any `module.access_denied_shadow` log stays an old-route signal; retail routes do not produce it.

## 9. "A customer's balance looks wrong"

### 9.1 How the balance is worked out

The balance and every "settled" figure are **derived on every read, never stored** (`customer_accounts.compute_statement`). The customer list, its `summary`, the dashboard overview, the statement, the payments list and the Sales register all call the same derivation, so they must agree. If two screens disagree, one of them is stale (a cached page) or reading different data. Work through the rules:

1. **Entries.** `account_entries`, one row per event. Debits (customer owes more): `SALE`, `OPENING`, `REFUND` and an `ADJUSTMENT` with direction `DEBIT`. Credits: `PAYMENT`, `RETURN` and an `ADJUSTMENT` with direction `CREDIT`. Amounts are integer minor units.
2. **Order.** Entries are sorted by `(entry_date, id)`. The order is by entry date, not by due date and not by the time it was typed in.
3. **Currency.** Each currency is settled on its own scale. Entries in a currency other than the organization's are never mixed in. An entry with an empty `currency` is its own group.
4. **Voided entries** (`status = 'void'`) are shown but contribute nothing.
5. **Oldest first.** All active debits, in order, form a running scale of what is owed. All active credits form a running scale of money received. Each debit is covered by whatever part of the credit scale overlaps it. So the oldest debits are cleared first. This is the only allocation rule; there is no choosing.
6. **Direct links take priority over the pool.**
   - A **cash sale** has a `PAYMENT` whose `related_entry_id` is the `SALE` (same customer, same currency, both active). That payment settles that sale first, up to the sale amount, and both leave the scales for that amount. An older open debt (a previous balance, say) therefore stays open and the cash sale shows `settled`. If the sale is void or missing, the payment is an ordinary credit.
   - A **return refunded in cash** has a `REFUND` whose `related_entry_id` is the `RETURN`. The refund cancels the return up to the return's amount and both leave the scales, so a return refunded in cash neither pays an older bill nor leaves an open refund debt. A refund larger than its return keeps the extra as an ordinary debit.
7. **Walk-in customer.** A system customer (`clients.meta_json.walk_in = 1`). Hidden from the customer list and `top_debtors`, **included** in `owed_minor`, `overdue_minor` and `customers_owing` of the list summary and the overview, and in the sales figures. If a total looks higher than the sum of the visible rows, an unpaid walk-in sale is the usual reason.
8. **Overdue.** A debit is overdue when it still has something remaining and its `due_date` is before today in the **organization's timezone**. A wrong timezone shifts overdue by a day.
9. **Return and refund netting** is by link only. A return is **not** linked to the sale it came from; it is a plain credit and is settled in date order.
10. **Tax.** With tax on, `amount_minor` includes the tax (exclusive mode), and all of the above works on that total.

### 9.2 Inspect one customer

Replace `:org` and `:client`. Use the Turso shell or a read-only connection.

```sql
-- every entry, in settlement order
SELECT id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no,
       status, related_entry_id, method, note, created_by_user_id, created_at
FROM account_entries
WHERE org_id = :org AND client_id = :client
ORDER BY entry_date, id;

-- the balance by currency (positive = the customer owes). Compare with statement.currencies / summary.balance_due_minor
SELECT currency,
       SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE -amount_minor END) AS balance_minor,
       SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END)  AS debits_minor,
       SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END) AS credits_minor
FROM account_entries
WHERE org_id = :org AND client_id = :client AND status = 'active'
GROUP BY currency;

-- voided entries and why
SELECT id, entry_type, amount_minor, reference_no, void_reason, voided_at
FROM account_entries WHERE org_id = :org AND client_id = :client AND status = 'void' ORDER BY id;

-- broken or unexpected links (a payment or refund pointing at the wrong thing)
SELECT p.id, p.entry_type, p.amount_minor, p.related_entry_id, s.entry_type AS target_type, s.status AS target_status,
       s.client_id AS target_client, s.amount_minor AS target_amount
FROM account_entries p LEFT JOIN account_entries s ON s.id = p.related_entry_id AND s.org_id = p.org_id
WHERE p.org_id = :org AND p.client_id = :client AND p.related_entry_id IS NOT NULL;

-- who recorded what, and when (audit trail)
SELECT id, event_type, entity_id, payload_json, actor_type, actor_id, created_at
FROM events WHERE org_id = :org AND entity_type = 'account_entries' AND entity_id IN (
  SELECT id FROM account_entries WHERE org_id = :org AND client_id = :client)
ORDER BY id;
```

Notes: the `events` rows of account entries carry `entity_type = 'account_entries'` and the entry id as `entity_id`. The `debits_minor - credits_minor` of the second query is the `balance_minor` of the customer list **in that currency**. A void entry never counts. The order of the first query is the order the derivation uses.

To reproduce the exact settlement the API shows, call `GET /customer-accounts/{client_id}/statement` and read each entry's `settled_minor`, `remaining_minor`, `settlement` and `settles`; the question "why did this payment not clear that bill" is answered by `settles` of the payment. `GET .../settlement-preview?amount_minor=` shows what a new payment would clear.

### 9.3 Verify list vs statement parity

For a customer, the three must be equal (minor units):

1. `GET /customer-accounts?q=<name>`: the row's `balance_minor` (and `overdue_minor`).
2. `GET /customer-accounts/{client_id}/statement`: `summary.balance_due_minor` (when the customer owes) or `credit_balance_minor`, and `summary.overdue_minor`.
3. The SQL balance of section 9.2 for the organization's currency.

A mismatch between 1 and 2 would be a real defect (they share the derivation): stop and report it with the customer id, both responses and the entry list. A mismatch with 3 usually means voided entries, a different currency group, or a cash-sale / refund link (section 9.1 rule 6), because the SQL sum does not do the direct links. It is still the right total: links only change **which** bill is settled, not the balance.

For the organization: `summary.total_owed_minor` of the list equals `totals.owed_minor` of the overview. Both include walk-in; the visible rows do not.

### 9.4 Common causes

| Complaint | Likely cause |
| :--- | :--- |
| "I paid, yet this bill is open" | The payment cleared an older debit first (oldest first). See `settles` on the payment. |
| "Customer shows overdue when they paid" | The payment cleared another bill, or the due date was already past; or the organization timezone is wrong. |
| "Total owed is more than the sum of the list" | The walk-in customer has an unpaid sale. |
| "Cash sale left an old balance" | By design: a cash sale settles only itself. |
| "Return did not reduce an old bill" | A cash-refunded return cancels itself against its refund and leaves the scales. Without the refund it is an ordinary credit. |
| "Amount differs by a unit" | Rounding per line (half up). Not a settlement problem. |
| "Statement and receipt number differ" | Migration 30 renumbered a duplicate reference. |

## 10. Stock integrity

- `stock_movements` is append-only: no route updates or deletes a row. Stock on hand is `SUM(quantity_milli)` per item, never stored. A correction is another movement (reason `adjustment`, owner or admin).
- Reasons: `opening`, `purchase`, `sale`, `return`, `adjustment`, `void_restore`. `sale` and `void_restore` are written only by the system. `opening`, `purchase` and `return` must add stock.
- **One movement per item per document.** The partial unique index `uq_stock_movements_ref (org_id, reference_type, reference_id, item_id, reason) WHERE reference_id IS NOT NULL` makes a repeated deduction or restore a no-op (`INSERT OR IGNORE`), so a retry cannot double-count.
- **Void restores what was recorded.** Voiding a sale or issued invoice adds a `void_restore` movement of the opposite sign, one per item, taken from the movements that were actually recorded for that document, not from the current lines or the module flag. A second void adds nothing.
- Stock moves only when the `inventory` module is on **and** in the plan, and only for items with `track_stock = 1` in that organization. If the module was off when a sale was recorded, no movement exists and a later void restores nothing.
- Negative stock is allowed on purpose.
- Deleting an item is refused when it has movements or is used on a sale line, invoice or quote line.

Inspect one item (replace `:org`, `:item`):

```sql
SELECT id, movement_date, reason, quantity_milli, reference_type, reference_id, unit_cost_minor, note, created_by_user_id
FROM stock_movements WHERE org_id = :org AND item_id = :item ORDER BY movement_date, id;

SELECT SUM(quantity_milli) AS on_hand_milli FROM stock_movements WHERE org_id = :org AND item_id = :item;   -- 1000 = 1 unit

-- a sale that never moved stock (module off, untracked item, or a line without an item)
SELECT e.id, e.reference_no, e.entry_date FROM account_entries e
WHERE e.org_id = :org AND e.entry_type = 'SALE' AND e.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.org_id = e.org_id AND m.reference_type = 'account_entry' AND m.reference_id = e.id)
ORDER BY e.id DESC LIMIT 50;

-- voided sales whose stock was not restored although it was deducted
SELECT e.id, e.reference_no FROM account_entries e
WHERE e.org_id = :org AND e.entry_type = 'SALE' AND e.status = 'void'
  AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.org_id = e.org_id AND m.reference_type = 'account_entry' AND m.reference_id = e.id AND m.reason = 'sale')
  AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.org_id = e.org_id AND m.reference_type = 'account_entry' AND m.reference_id = e.id AND m.reason = 'void_restore');
```

The last query should return nothing. The third lists sales with no movement for review, not defects. For invoices use `reference_type = 'document'`.

Never edit or delete `stock_movements` rows by hand to "fix" a count. Add an adjustment through the API so the audit trail (`stock.adjusted`) stays intact.

## 11. Export, backup and purge

- **Backup.** The nightly logical backup and PITR in `docs/OPERATIONS.md` section 2 copy every table, so the retail tables are covered with no change.
- **Org export** (`GET /organizations/{id}/export`, owner only) now carries `items`, `stock_movements`, `account_entries`, `goods_ledger_entries`, `price_lists`, `price_list_items` and `day_closes`, together with the other organization data. `clients` rows carry `price_list_id`, `credit_days` and `credit_limit_minor`. The text under **Settings > Data & Export** lists the price book (items and price lists), stock movements, customer account entries and goods held, but does not name `day_closes` yet.
- **Purge.** The 30-day purge (`tenant.ORG_TABLES`) deletes the retail tables, including `price_list_items`, `price_lists` and `day_closes`, with the organization. A purge leaves one `org.purged` event with row counts.
- **Idempotency keys.** Retail `POST` routes accept `Idempotency-Key`. A key whose first request never recorded an outcome answers 409 for 5 minutes, then the request runs again. Finished keys replay for 14 days. Both web import dialogs (items and customers) send one key per committing batch of 500 rows; if a batch's answer is lost they say it "may have been saved" and ask the user to check the list before importing again.
- **CSV exports.** Eight list exports (customers, a customer statement, sales, payments received, items, stock, a price list, goods held) plus `?format=csv` on the four reports. Owner, admin, member and viewer only (the cashier gets 403), strict module gating, UTF-8 with a byte-order mark and CRLF; more than 100,000 rows answers 422; each export writes one `data.exported` event (filter names only, never values). A phone that starts with `+` is written as the text literal `="+91 98765 43210"` so Excel keeps the plus sign; the customer import reads it back. Text filters are length-capped (`q` 200, `sku`, `barcode` and `category` 100, `method` 40, dates 10): a longer value is a plain 422. See the contract, "Exports".

## 12. Known limitations and open risks

**Scalability.**
- `GET /customer-accounts` (the list) and `GET /customer-accounts/overview` load **all active entries of the organization** on every call and settle every customer in Python (`_settled_accounts`). That is fine up to roughly tens of thousands of entries per organization. Beyond that they need a summary table or incremental balances. Watch the latency in section 8.
- `GET /sales/summary` reads the sales of the range line by line and refuses more than 20,000 sales or more than 366 days (`Too many sales in this range; choose a shorter date range`, `The date range cannot be longer than 366 days`).
- The aging report and every CSV export load all the active entries (or all the matching rows) of the organization into memory on each request, then settle or format them in Python: fine to tens of thousands of entries per organization, after that they need a summary table. The exports' "streaming" response only avoids one more copy; it is not a streaming query. Exports refuse more than 100,000 rows.
- Every Turso statement is an HTTP round trip; the retail screens fire several calls per page.
- `PUT /organizations/{org_id}` has no version check: a client that re-sends the whole organization can revert a bill prefix or credit-limit policy that another admin changed since the page loaded. Ask admins to reload before saving Settings.
- Two customer imports with the same rows racing each other WITHOUT an `Idempotency-Key` can both create the customer (the match is a read before the write). The web import dialogs send one key per committing batch, so this only concerns a client that sends none.
- **Document templates (older note, superseded by migration 39 and the next two bullets).** The template library is stored in the organization's `meta_json.document_templates` and saved by sending the whole `meta_json` (`PUT /organizations/{id}`): the last save wins, so two admins changing templates (or other organization settings) in different tabs can overwrite each other. Ask them to reload before editing. `meta_json` is capped at 16 KB for the whole organization; the web app allows 8 templates, warns from about 12 KB and refuses a save over about 14 KB ("Your templates are too large to save: delete a template or shorten text."). A client that goes past 16 KB gets a 422 naming the size limit.
- **Document template versions (migration 40).** Each template keeps at most 50 saved versions (the oldest are pruned when a 51st is saved); `GET /document-templates/{id}/versions` lists them and `POST .../versions/{version}/restore` saves an old one as a new version. History starts with the baseline row migration 40 gives each existing template, so nothing from before that migration can be restored. **Deleting a template is permanent and takes its whole history with it; there is no undo** (the web app can send `DELETE ?version=N` so an admin cannot delete a template another admin just edited; soft-delete is a pending owner decision). Restoring a version whose name another template of the kind now uses is refused (409), so rename that template first. The history table is part of the organization export and is removed by the purge; a very large library (100 templates x 50 versions x up to 64 KB) makes the export large.
- **Document template validation.** The server checks the structure of a saved canvas (version 2, a known kind and block types, at most 200 rows and 6 columns per row, length caps, no `javascript:` or other non-http(s) links, embedded images at most 20 KB, nesting at most 12 levels) and answers 422 with a list of at most 10 plain sentences. It is deliberately lenient: unknown keys are accepted and only the listed fields are type-checked, so a template the web app produces is never refused for a field the server has not heard of. Templates already stored are not re-validated until they are next saved with a canvas. The block and kind lists in `backend/app/template_validation.py` are copied from the frontend and must be updated when the editor gains a block type or canvas kind, or saving a design that uses it is refused with 422. Two admins setting the default for a kind at once: the server retries once, then answers 409 `Another template just became the default for this kind; reload and try again`. The wording of a unique-constraint error from real Turso is inferred from SQLite and not yet verified.
- **Template usage counts (migration 41).** `GET /document-templates/usage` counts documents per template with a JSON scan of `documents.meta_json` (`json_extract(meta_json, '$.template_ref')` joined to the organization's templates) on every call: there is no index or column for `template_ref`. That is fine up to tens of thousands of documents per organization; beyond that the screen that shows the counts gets slow and the fix is a `documents.template_ref` column (backfilled from `meta_json`) with an index on `(org_id, template_ref)`. Letters are not counted. Template categories (migration 41) replace the one-default-per-kind index with one per (kind, category); the expression index and the customer-default upserts have only been run on SQLite, not on a real Turso database.

**Flutter parity (the retail modules are web only; the Flutter app was not changed).**
- Applying a preset or toggling in the Flutter modules screen (`lib/screens/settings/modules_section.dart`, `_applyPreset`) replaces the enabled set with the preset's list. A module id the app does not know (the retail ones) is lost, so using it can switch retail modules off.
- The Flutter team screen (`lib/screens/team_screen.dart`) has no `cashier` entry in its role dropdowns. A member with that role is expected to break the dropdown. Do not manage members from the Flutter app once a cashier exists.
- Flutter still hard-deletes clients through `DELETE /clients/{id}`. The server now refuses it for a customer with account entries or goods held (409), but a customer without them is deleted outright. There is no client archive.

**Verification not done yet.**
- `TURSO_TRANSACTIONAL_BATCHES` is `false` by default. Customer-account writes (sale, payment, return, opening balance, adjustment, refund, void, walk-in) always run with `atomic=True`, so they are transactional regardless. Item writes, goods writes and most price-list writes use the default mode: with it off, statements run in order and stop at the first failure and the event is written last, so a crash between the two can leave a change without its event, or a half-applied multi-statement change. Invoice-driven stock deduction is in the same group. Turn the flag on only after `python scripts/verify_turso_transactions.py` passes against real Turso (`docs/OPERATIONS.md` sections 8 and 9).
- Migrations 30 and 34 have not been run against a real Turso database (the sqlite fake and the local libSQL server in `docs/OPERATIONS.md` section 9 are the only checks so far). Do the staging rehearsal in section 2.
- The retail browser specs have never been run. They are `frontend/e2e/retail-*.spec.ts` (4 files, 19 tests by `playwright test --list`) against the fixture API `frontend/e2e/retail-server.mjs`, configured in `frontend/playwright.retail.config.ts` and started with `pnpm test:e2e:retail`. `.github/workflows/ci.yml` runs them in the job "Playwright E2E & Browser Gates" (step "Retail screens browser checks", on pull requests, or by hand with `run_browser_e2e`), after the existing `foundation.spec.ts` run. Browsers were blocked on the authoring machine, so the first CI run is the first time they execute: expect selector or timing fixes. Component and wire-format tests (vitest) do run.
- Retail data on real organizations has not been load-tested.

**Product gaps that support will be asked about** (also in `docs/retail-user-guide.md`, "Not available yet").
- The timezone and the sales-tax option have web screens (Settings > Organization Profile, and Settings > Taxes & VAT > Sales tax), but an organization made before migration 34 stays on UTC until an owner or admin sets the zone, so its retail day follows UTC until then.
- No thermal printing. Customer import (with previous balances and credit terms), opening stock in the item import and the CSV exports are built.
- A return is not linked to its sale.
- The walk-in customer's unpaid sales count in owed totals but the walk-in customer is not listed.

**Doc fixes noted while writing this runbook** (code is the reference):
- The contract's implementation notes for customer accounts say the export "now also carries items, stock_movements, account_entries and goods_ledger_entries"; the code also exports `price_lists` and `price_list_items` (the price-lists section of the contract does say so).
- The convention line at the top of the contract ("POST/PUT = EDIT_ROLES") is overridden for price lists: create, rename, archive, restore and delete are MANAGE (owner, admin), and the screens match.

## 13. Reports and day close (migration 36)

**What it is.** Four read-only reports (`GET /reports/aging`, `sales-by`, `stock-valuation`, `tax-summary`, each also `?format=csv`) and the daily cash close (`GET`/`POST /reports/daily-close`, `POST /reports/daily-close/{date}/reopen`, `GET /reports/daily-close/history`). All need the `sales` and `customer_accounts` modules (stock value also `inventory`). Contract: `docs/retail-api-contract.md`, "Reports and day close". The reports compute nothing of their own: aging settles each customer with `compute_statement`, sales-by and the tax summary read the same rows as `GET /sales/summary`, stock value uses the arithmetic of `GET /stock/summary`. They read all active entries (aging) or all sales of the range (at most 20,000 and 366 days), so their latency grows like the customer list and the sales summary (section 12).

**Migration 36.** Creates `day_closes` and `uq_day_closes_org_date`. Nothing else changes, and no row exists until someone closes a day. To roll back the feature without a code change, nothing is needed: with no `closed` rows there is no lock.

**The lock.** While a row has `status = 'closed'`, `day_close.ensure_day_open` (called first in `record_sale`, `record_payment`, `record_return`, `set_opening_balance`, `record_account_adjustment`, `record_refund` and `void_account_entry`) answers 409 `This day is closed; ask an owner or admin to reopen it` for an entry dated that day. It compares the first 10 characters of the entry's date with `close_date` (one indexed lookup on `uq_day_closes_org_date`). The cashier (today only) is locked out of a closed today. Stock movements, goods entries and invoices are not covered.

**Closing a busy day.** The close reads the day's figures and then writes the record with a statement that re-checks the day's active entries (count, amounts, ids); a sale, payment or void dated that day that lands in between makes the close answer 409 `A sale or payment for this day was just recorded or voided; review the totals and close the day again` and writes nothing. Close while the till is quiet. The reverse race (a sale that passed the lock check just before the close committed) is not covered: if a closed day's books look different from its recorded figures, reopen the day (owner or admin) and close it again to recompute. The reopen reason is stored in the `day.reopened` event, so tell staff not to put personal data in it.

**Unclassified payments.** `GET /reports/daily-close` returns `totals.unclassified_minor` and `unclassified_count` for PAYMENT / REFUND rows of the day whose `method` is none of cash, upi, card, bank (legacy imports, hand-edited rows). They are not in any method's expected figure. Find them with `SELECT id, entry_type, method, amount_minor FROM account_entries WHERE org_id = <org> AND entry_date >= '<day>' AND entry_date < '<next day>' AND status = 'active' AND entry_type IN ('PAYMENT', 'REFUND') AND LOWER(COALESCE(method, '')) NOT IN ('cash', 'upi', 'card', 'bank');` and fix the method with SQL (and say so in the incident notes) before closing the day.

**Reopening a day in an emergency.**
1. Preferred: an owner or admin opens **Reports > Day close**, picks the day, chooses **Reopen day** and gives a reason. This records `day.reopened` with the actor.
2. If nobody who can do that can sign in, reopen with SQL and say so in the incident notes (this writes no event):
   `UPDATE day_closes SET status = 'reopened', reopened_at = datetime('now'), reopen_reason = 'emergency reopen: <why>', updated_at = datetime('now') WHERE org_id = <org> AND close_date = '<YYYY-MM-DD>' AND status = 'closed';`
   Then ask an owner to close the day again when the fix is in. Never `DELETE` the row: the history and the audit trail would lose the close. (A `reopened` row is closed again by `POST /reports/daily-close`, which replaces its figures; the unique index allows one row per day.)

**Inspect `day_closes`** (Turso shell; always filter by `org_id`):
```sql
-- the latest closes of one organization, with who closed and reopened them
SELECT d.close_date, d.status, d.counted_json, d.expected_json, d.variance_json, d.note,
       d.closed_at, cu.display_name AS closed_by, d.reopened_at, ru.display_name AS reopened_by, d.reopen_reason
FROM day_closes d LEFT JOIN users cu ON cu.id = d.closed_by_user_id LEFT JOIN users ru ON ru.id = d.reopened_by_user_id
WHERE d.org_id = ? ORDER BY d.close_date DESC LIMIT 30;
-- which days are locked right now
SELECT close_date FROM day_closes WHERE org_id = ? AND status = 'closed' ORDER BY close_date DESC;
-- the audit trail of closes and reopens
SELECT created_at, event_type, actor_id, payload_json FROM events
WHERE org_id = ? AND event_type IN ('day.closed', 'day.reopened') ORDER BY id DESC LIMIT 50;
```
The figures in `expected_json` are fixed when the day is closed. To compare them with what the books say now, call `GET /reports/daily-close?date=<day>` (the live `methods`) and compare with `close.expected`: they differ only if entries dated that day were changed after the close by a route outside the lock (nothing in the web app does) or by SQL.

**Common questions.**
- *"A cashier says they cannot record a sale."* Check the lock above; the message is `This day is closed; ask an owner or admin to reopen it`.
- *"Expected cash looks wrong."* Expected = cash payments received (cash sales and payments on account) minus cash refunds, active entries dated that day, organization currency, by `entry_date` (not by when it was typed in). A voided entry is not counted. A return that was only credited pays nothing out. See `docs/retail-api-contract.md`.
- *"The day is today's date but the server says it has not happened."* The organization timezone (`orgs.timezone`, default UTC) decides today. See section 6.
- *"A cashier cannot see who closed the day or the counted amounts."* By design: for the cashier `close` is always `null` and only today is readable.
- *"Aging for an earlier date does not match today's balance."* `as_of` is a true as-of: only entries dated on or before it are settled, so a customer's total equals the statement's balance due with `to=as_of`. Without `as_of` it is today's figure.
- *"Aging total differs from the overdue figure on the statement."* The statement flags overdue only for entries with a due date; aging ages an entry without one (an adjustment) from its entry date. Aging total equals the statement's balance due.
