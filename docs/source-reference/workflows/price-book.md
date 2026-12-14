# Price book items

## Browse and price resolution

The price-book page lists items with search, category, archived, and product or
service filters. The item list API requires the `price_book` module and
returns a paged envelope; its limit is clamped to 1-200 and offset to zero or
greater. The handler hides cost prices when `can_see_cost` is false. Stock
data depends on inventory enablement and the item's tracking setting.

The list and detail endpoints can resolve pricing for a specific price list
or customer. The server rejects a request containing both IDs. It verifies a
provided list or customer belongs to the organization. The adapter comment
describing different precedence is recorded in the [discrepancy register](../conflicts-and-gaps.md).

## Create, edit, and change price

Creating, importing, or fully updating an item requires edit access and the
price-book module. The create function checks SKU uniqueness
case-insensitively and barcode uniqueness within the organization. For an item
whose metadata identifies it as a service, it disables stock tracking and
clears the reorder level. Creation and its event run inside an immediate
transaction. Further update and import validation remains to be reviewed.

The separate price-only endpoint requires counter permission, including
cashier, and accepts an integer `price_minor` from zero through
10,000,000,000,000. It verifies the item, updates its price, and emits
`item.price_updated`. Cost is hidden in the response when the role cannot see
it. This permission differs from the full item-edit endpoint.

## Spreadsheet import

The item importer parses CSV/XLSX in the browser, maps configurable columns,
and sends up to 500 rows per request. It supports `update` or `skip` for
existing items; duplicate SKUs or duplicate names without SKUs within one file
are row errors. A dry run previews the row plan. A non-dry-run request is one
immediate transaction, and any row error rejects the whole batch before
writes. The server defaults `on_duplicate` to `update` and otherwise treats
any value other than `skip` as `update`; it does not enforce the UI batch-size
limit.

The import path validates nonblank names and duplicate identifiers, but does
not reuse the normal item create/update validators for numeric ranges. Direct
API callers can supply negative prices, costs, tax rates, reorder levels, or
opening-stock quantities; with inventory enabled, a negative opening quantity
can be written as an `opening` stock movement. The UI parser prevents those
invalid values.

There is also a payload-type mismatch for opening stock: the frontend sends
the exact decimal quantity as a string, while the Rust `ItemImportRow` expects
`opening_stock: Option<f64>`. Serde row parsing therefore rejects those rows;
the import code reports its generic invalid-row message (“name is required”),
and a non-dry-run batch containing one is rejected. No backend test exercises
the UI's string payload for opening stock. The UI sends an idempotency key per
committing batch, but the import route does not read it and the importer does
not persist a key; a retry receives a fresh operation result rather than an
idempotent replay.

## Archive, restore, and delete

Owner or admin can archive, restore, or delete an item. Archive sets an
archive timestamp; restore clears it. Deletion is rejected if stock
movements exist or if the inspected account-entry/document JSON checks find
the item. Otherwise the server deletes its price-list item rows and the item,
then emits an event. The deletion sequence has no explicit transaction in the
inspected function. The UI offers archive as an alternative to deletion.

## Evidence

- [Item page](../../../frontend/src/features/price-book/items-page.tsx),
  [item API adapter](../../../frontend/src/api/items.ts), and
  [item UI tests](../../../frontend/src/features/price-book/price-book.test.tsx).
- [Item handlers](../../../rust_api/src/routes/retail_items.rs) and
  [item database logic](../../../rust_api/src/db/retail_items.rs).
- The [item import dialog](../../../frontend/src/features/price-book/item-import-dialog.tsx),
  [import parser](../../../frontend/src/features/price-book/import-model.ts),
  and existing [import dialog tests](../../../frontend/src/features/price-book/item-import-dialog.test.tsx).