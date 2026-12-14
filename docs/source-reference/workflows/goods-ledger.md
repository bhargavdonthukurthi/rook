# Goods held and released

## Browse

The goods-ledger page lists holdings and supports status, customer, and search
filters. Its age filter is applied only to the currently loaded page, not the
entire server-side result set. The API list requires the goods-ledger module,
accepts status `held`, `released`, or `all`, clamps limit to 1-200 and offset
to zero or greater, and returns a paged result. The inspected list and summary
handlers do not add an explicit role guard after organization and module
checks.

## Receive and release

Receiving and releasing require counter permission and the goods-ledger
module. A receipt requires a customer in the organization, nonblank
description, and positive `quantity_milli`. It records an `IN` entry and an
event. If no entry date is supplied, the inspected function uses the UTC date.

A release requires a positive quantity no greater than the currently held
quantity. It records an `OUT` entry linked to the holding and emits an event.
Held quantity is the receipt quantity less linked releases; the UI presents
held, partially released, or released status. The inspected release function
reads the holding and inserts the release without an encompassing
transaction. Concurrent requests can both validate against the same held
quantity and insert releases whose sum exceeds the receipt. The table has no
check constraint enforcing positive quantities or the held-quantity ceiling.
The insert also precedes the event write; if event emission fails, the release
remains persisted while the request returns an error, so a client retry can
record it again. The UI displays server errors and keeps the release dialog
open, but does not reconcile this ambiguous persisted-write outcome.

## Edit and delete

The update API uses counter permission, though the UI limits edit controls to
its edit roles. Once releases exist, description and unit cannot be changed;
ticket reference and note can still be updated. Deletion requires owner or
admin. A release can be deleted; a holding with releases cannot be deleted
until those releases are removed.

## Evidence

- [Goods handlers](../../../rust_api/src/routes/goods_ledger.rs) and
  [receipt/release logic](../../../rust_api/src/db/goods_ledger.rs).
- [Goods page](../../../frontend/src/features/goods-ledger/goods-page.tsx),
  [goods adapter](../../../frontend/src/api/goods.ts), and
  [goods UI tests](../../../frontend/src/features/goods-ledger/goods.test.tsx).