# Price lists

## Access and lifecycle

Price-list routes require the `price_book` module. Owner or admin may create,
rename, archive, restore, or delete a list; updating list prices and assigning
a list to a customer require edit permission. The inspected read handlers do
not add an explicit role guard after the organization and module checks.

Active list names are checked case-insensitively for duplicates. Restoring a
list fails when another active list has the same name. The inspected delete
function clears customer assignments, deletes list item overrides, deletes the
list, and emits an event; it does not wrap that sequence in an explicit
transaction. The UI's archived-list restrictions are described separately in
the [discrepancy register](../conflicts-and-gaps.md).

## Item prices and assignments

A price-list item view shows the base item price, an optional override, and
the effective price. When no override exists, the query falls back to the
base price. A customer can be assigned a list or have its assignment cleared.
Item lookups accept either an explicit price-list ID or a customer ID, not
both; the server checks that supplied records belong to the organization.

Bulk updates accept 1-500 rows. Each row identifies an item by ID or SKU, not
both; a nonnegative `price_minor` sets an override and null removes it. An
archived item cannot receive a non-null price through the inspected branch.
The response describes created, updated, removed, unchanged, and error rows.
Dry runs report the proposed result without applying it. A non-dry run with
any validation errors returns a structured 422 response; valid operations
are committed together in an immediate transaction with an event.

List, item and assignment endpoints use paged responses; the handlers clamp
limit to 1-200 and offset to zero or greater. Complete import, duplicate-row,
and concurrency behavior still needs separate review.

## Spreadsheet import and bulk-update ordering

The Import prices dialog parses CSV/XLSX in the browser; it does not upload a
file or create an import job. It matches SKU and Price columns, converts
spreadsheet major-unit prices using the organization currency exponent, and
leaves rows with an empty price out rather than removing an override. Unknown
SKUs and invalid server rows appear in the preview; the user must either fix
them or choose to leave them out. Dry-run requests are split into 500-row
batches, then valid rows are committed in sequential batches of the same size.

Each server batch is applied in one immediate transaction, but the client
commits batches separately. If a later batch fails, earlier batches remain
saved and the UI reports that partial progress; the rejected batch is not
partially applied. A 422 triggers a dry run of that batch to recover row
errors. Retrying an already-saved batch with the same prices normally produces
`unchanged` upserts, but there is no server idempotency key or optimistic
version check, and values can change between the original dry run and commit.

Duplicate SKUs in the spreadsheet are not rejected or coalesced. The bulk
writer processes rows in input order against a simulated current-price map,
so later rows for the same item see earlier rows' proposed changes and the
last row's price wins. Reports can count a duplicate item as both `created`
and `updated`; this behavior also applies to direct bulk API requests.

## Evidence

- [Price-list handlers](../../../rust_api/src/routes/price_lists.rs),
  [price-list logic](../../../rust_api/src/db/price_lists.rs), and
  [item price resolution](../../../rust_api/src/db/retail_items.rs).
- [Price-list API adapter](../../../frontend/src/api/price-lists.ts),
  [price-list page](../../../frontend/src/features/price-book/price-list-page.tsx),
  and existing [price-list tests](../../../frontend/src/features/price-book/price-lists.test.tsx).