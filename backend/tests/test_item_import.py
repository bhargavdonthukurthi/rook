"""Price book bulk import: dry run vs commit, matching, duplicates, all-or-nothing, events, tenancy."""
from __future__ import annotations

import pytest
import pytest_asyncio
from fastapi import HTTPException

from app import retail_items


@pytest_asyncio.fixture(autouse=True)
async def only_the_plain_seeded_item(world):
    """The shared world also seeds a stock-tracked item per org (for the inventory tests); these tests count items, so leave each
    org with just its plain price-book item (`retail_item_id`)."""
    for org in (world.a, world.b):
        await world.db.execute("DELETE FROM stock_movements WHERE org_id = ?", [org.org_id])
        await world.db.execute("DELETE FROM items WHERE org_id = ? AND id <> ?", [org.org_id, org.retail_item_id])


def url(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/items/import"


async def do_import(world, org, rows, *, user=None, **options):
    return await world.request("POST", url(org), user or org.owner_id, json={"rows": rows, **options})


def row(name, price=100, **fields):
    return {"name": name, "price_minor": price, **fields}


async def count_items(world, org) -> int:
    return (await world.db.one("SELECT COUNT(*) AS n FROM items WHERE org_id = ?", [org.org_id]))["n"]


async def import_events(world, org):
    return await world.db.query("SELECT payload_json, org_id, actor_id FROM events WHERE org_id = ? AND event_type = 'items.imported'", [org.org_id])


# ---------------------------------------------------------------- dry run

async def test_dry_run_is_the_default_and_writes_nothing(world):
    before = await count_items(world, world.a)
    response = await do_import(world, world.a, [row("New One", sku="N-1"), row("A Widget", price=999), row("New Two")])
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is True
    assert (report["created"], report["updated"], report["skipped"]) == (2, 1, 0)
    assert report["errors"] == []
    assert [(r["index"], r["action"]) for r in report["results"]] == [(0, "create"), (1, "update"), (2, "create")]
    assert report["results"][0]["item_id"] is None                              # nothing exists yet
    assert report["results"][1]["item_id"] == world.a.retail_item_id            # matched by name (no SKU on the row)
    assert await count_items(world, world.a) == before
    assert (await world.db.one("SELECT price_minor FROM items WHERE id = ?", [world.a.retail_item_id]))["price_minor"] == 2500
    assert await import_events(world, world.a) == []


async def test_dry_run_reports_each_bad_row_and_still_counts_the_good_ones(world):
    rows = [row("Good"), {"name": "", "price_minor": 5}, {"name": "No price"}, row("Bad tax", tax_rate=500),
            {"name": "Extra", "price_minor": 1, "colour": "red"}, row("x" * 201)]
    report = (await do_import(world, world.a, rows)).json()
    assert report["created"] == 1 and report["updated"] == 0 and report["skipped"] == 0
    by_index = {}
    for err in report["errors"]:
        by_index.setdefault(err["index"], []).append(err)
        assert set(err) == {"index", "field", "message"} and err["message"]
    assert sorted(by_index) == [1, 2, 3, 4, 5]
    assert by_index[1][0]["field"] == "name" and by_index[2][0]["field"] == "price_minor"
    assert by_index[3][0]["field"] == "tax_rate" and by_index[4][0]["field"] == "colour"
    assert [r["action"] for r in report["results"]] == ["create", "error", "error", "error", "error", "error"]
    assert all(r["item_id"] is None for r in report["results"][1:])


# ---------------------------------------------------------------- commit

async def test_commit_creates_and_updates_and_returns_ids(world):
    await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/items", world.a.owner_id,
                        json=row("Existing", sku="EX-1", price=100, category="Old"))
    rows = [row("Existing renamed", price=250, sku="ex-1", category="Fresh", unit="kg", track_stock=True),
            row("Brand new", sku="BN-1", barcode="9001", category="Fresh", price=700, cost_price_minor=400, tax_rate=12.5)]
    response = await do_import(world, world.a, rows, dry_run=False)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is False and (report["created"], report["updated"], report["skipped"]) == (1, 1, 0)
    created_id = report["results"][1]["item_id"]
    assert created_id and report["results"][0]["item_id"] != created_id
    existing = await world.db.one("SELECT * FROM items WHERE id = ?", [report["results"][0]["item_id"]])
    assert (existing["name"], existing["price_minor"], existing["category"], existing["unit"], existing["track_stock"], existing["sku"]) == \
        ("Existing renamed", 250, "Fresh", "kg", 1, "ex-1")
    new = await world.db.one("SELECT * FROM items WHERE id = ?", [created_id])
    assert (new["org_id"], new["name"], new["barcode"], new["cost_price_minor"], new["tax_rate"]) == (world.a.org_id, "Brand new", "9001", 400, 12.5)
    categories = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/items/categories", world.a.viewer_id)).json()
    assert "Fresh" in categories and "Old" not in categories                    # categories come from the rows


async def test_an_update_row_only_changes_the_fields_it_carries(world):
    org = world.a.org_id
    created = (await world.request("POST", f"/api/v1/organizations/{org}/items", world.a.owner_id, json=row(
        "Tracked", sku="TR-1", price=100, cost_price_minor=60, tax_rate=5, track_stock=True, reorder_level_milli=5000, category="Dry",
        unit="kg", meta_json={"shelf": "A1"}))).json()
    # A file with only name/sku/price (no stock, cost, tax or reorder columns) must not untrack or wipe the item.
    report = (await do_import(world, world.a, [row("Tracked", sku="TR-1", price=150)], dry_run=False)).json()
    assert report["updated"] == 1
    got = (await world.request("GET", f"/api/v1/organizations/{org}/items/{created['id']}", world.a.owner_id)).json()
    assert (got["price_minor"], got["cost_price_minor"], got["tax_rate"], got["track_stock"], got["reorder_level_milli"]) == (150, 60, 5.0, True, 5000)
    assert (got["category"], got["unit"], got["meta_json"]) == ("Dry", "kg", {"shelf": "A1"})
    # A field the row does carry replaces the stored value, and an explicit null clears it.
    report = (await do_import(world, world.a, [row("Tracked", sku="TR-1", price=150, cost_price_minor=None, track_stock=False, category="Wet")],
                              dry_run=False)).json()
    assert report["updated"] == 1
    got = (await world.request("GET", f"/api/v1/organizations/{org}/items/{created['id']}", world.a.owner_id)).json()
    assert (got["cost_price_minor"], got["track_stock"], got["category"], got["reorder_level_milli"]) == (None, False, "Wet", 5000)


async def test_commit_records_one_event_carrying_counts_only(world):
    rows = [row(f"Bulk {i}", sku=f"B-{i}") for i in range(5)] + [row("A Widget", price=1)]
    per_item_events = "SELECT COUNT(*) AS n FROM events WHERE org_id = ? AND event_type IN ('item.created', 'item.updated')"
    before = (await world.db.one(per_item_events, [world.a.org_id]))["n"]
    assert (await do_import(world, world.a, rows, dry_run=False)).status_code == 200
    assert (await world.db.one(per_item_events, [world.a.org_id]))["n"] == before      # one batch event, not one per row
    events = await import_events(world, world.a)
    assert len(events) == 1
    assert events[0]["actor_id"] == world.a.owner_id
    import json
    payload = json.loads(events[0]["payload_json"])
    assert payload == {"created": 5, "updated": 1, "skipped": 0, "rows": 6, "on_duplicate": "update"}
    assert "Bulk" not in events[0]["payload_json"]


async def test_a_full_batch_of_500_commits(world):
    rows = [row(f"Item {i:03d}", sku=f"SKU-{i:03d}", barcode=f"BC{i:03d}") for i in range(500)]
    response = await do_import(world, world.a, rows, dry_run=False)
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 500
    assert await count_items(world, world.a) == 501


@pytest.mark.parametrize("rows", [[], [row(f"R{i}") for i in range(501)]])
async def test_batch_size_must_be_between_1_and_500(world, rows):
    response = await do_import(world, world.a, rows)
    assert response.status_code == 422
    assert await count_items(world, world.a) == 1


# ---------------------------------------------------------------- all-or-nothing

async def test_commit_with_any_row_error_writes_nothing_and_returns_the_report_as_422(world):
    rows = [row("Fine One", sku="F-1"), row("Updated", price=1), row("A Widget", price=1), {"name": "Broken", "price_minor": -5}, row("Fine Two")]
    response = await do_import(world, world.a, rows, dry_run=False)
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["dry_run"] is False
    assert [e["index"] for e in detail["errors"]] == [3] and detail["errors"][0]["field"] == "price_minor"
    assert (detail["created"], detail["updated"]) == (3, 1)
    assert await count_items(world, world.a) == 1
    assert (await world.db.one("SELECT price_minor FROM items WHERE id = ?", [world.a.retail_item_id]))["price_minor"] == 2500
    assert await import_events(world, world.a) == []


async def test_a_unique_violation_at_commit_rolls_the_whole_batch_back(world, monkeypatch):
    other = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/items", world.a.owner_id, json=row("Holder", barcode="TAKEN"))
    assert other.status_code == 200
    real = retail_items._fetch_in

    async def blind_to_barcodes(db, org_id, column_sql, values):       # the pre-check misses a concurrent writer; the unique index must hold
        return [] if column_sql == "barcode" else await real(db, org_id, column_sql, values)

    monkeypatch.setattr(retail_items, "_fetch_in", blind_to_barcodes)
    payload = retail_items.ItemImportPayload(rows=[row("Would be created", sku="NEW-1"), row("Clash", barcode="TAKEN")], dry_run=False)
    with pytest.raises(HTTPException) as caught:
        await retail_items.import_items(world.db, world.a.org_id, payload)
    assert caught.value.status_code == 409
    assert await world.db.one("SELECT 1 AS x FROM items WHERE org_id = ? AND sku = 'NEW-1'", [world.a.org_id]) is None
    assert await import_events(world, world.a) == []


# ---------------------------------------------------------------- matching and duplicates

async def test_match_by_sku_is_case_insensitive_and_wins_over_name(world):
    created = (await do_import(world, world.a, [row("Original", sku="Mixed-Case", price=10)], dry_run=False)).json()
    item_id = created["results"][0]["item_id"]
    report = (await do_import(world, world.a, [row("Totally different name", sku="MIXED-CASE", price=20)], dry_run=False)).json()
    assert (report["created"], report["updated"]) == (0, 1) and report["results"][0]["item_id"] == item_id
    got = await world.db.one("SELECT name, price_minor, sku FROM items WHERE id = ?", [item_id])
    assert (got["name"], got["price_minor"], got["sku"]) == ("Totally different name", 20, "MIXED-CASE")
    assert await count_items(world, world.a) == 2


async def test_a_row_with_a_sku_never_falls_back_to_name_matching(world):
    report = (await do_import(world, world.a, [row("A Widget", sku="BRAND-NEW-SKU")], dry_run=False)).json()
    assert (report["created"], report["updated"]) == (1, 0)
    assert await count_items(world, world.a) == 2


async def test_match_by_name_is_case_insensitive_when_there_is_no_sku(world):
    report = (await do_import(world, world.a, [row("  a WIDGET ", price=3000)], dry_run=False)).json()
    assert (report["created"], report["updated"]) == (0, 1)
    got = await world.db.one("SELECT name, price_minor FROM items WHERE id = ?", [world.a.retail_item_id])
    assert (got["name"], got["price_minor"]) == ("a WIDGET", 3000)


async def test_on_duplicate_skip_leaves_matches_untouched(world):
    rows = [row("A Widget", price=1), row("Fresh Item"), row("Other", sku="A-SKU-1", price=1)]
    report = (await do_import(world, world.a, rows, dry_run=False, on_duplicate="skip")).json()
    assert (report["created"], report["updated"], report["skipped"]) == (1, 0, 2)
    assert [(r["action"], r["item_id"] == world.a.retail_item_id) for r in report["results"][::2]] == [("skip", True), ("skip", True)]
    got = await world.db.one("SELECT name, price_minor FROM items WHERE id = ?", [world.a.retail_item_id])
    assert (got["name"], got["price_minor"]) == ("A Widget", 2500)
    import json
    assert json.loads((await import_events(world, world.a))[0]["payload_json"])["on_duplicate"] == "skip"


async def test_on_duplicate_must_be_update_or_skip(world):
    assert (await do_import(world, world.a, [row("x")], on_duplicate="replace")).status_code == 422


async def test_duplicate_skus_inside_one_batch_are_row_errors(world):
    rows = [row("One", sku="DUP-1"), row("Two", sku="dup-1"), row("Three", sku="OK-1"), row("Four", sku="Dup-1")]
    report = (await do_import(world, world.a, rows)).json()
    assert [(e["index"], e["field"]) for e in report["errors"]] == [(1, "sku"), (3, "sku")]
    assert "row 0" in report["errors"][0]["message"]
    assert (await do_import(world, world.a, rows, dry_run=False)).status_code == 422
    assert await count_items(world, world.a) == 1


async def test_duplicate_barcodes_and_names_without_sku_inside_one_batch_are_errors(world):
    rows = [row("One", barcode="BC-1"), row("Two", barcode="BC-1"), row("Same name"), row("same NAME"), row("Same name", sku="S-1")]
    report = (await do_import(world, world.a, rows)).json()
    assert [(e["index"], e["field"]) for e in report["errors"]] == [(1, "barcode"), (3, "name")]


async def test_empty_sku_and_barcode_in_rows_are_null_and_never_duplicates(world):
    rows = [row("Blank A", sku="", barcode=""), row("Blank B", sku="  ", barcode=None)]
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    assert report["errors"] == [] and report["created"] == 2
    stored = await world.db.query("SELECT sku, barcode FROM items WHERE name IN ('Blank A', 'Blank B')")
    assert stored == [{"sku": None, "barcode": None}] * 2


async def test_barcode_owned_by_a_different_item_is_a_row_error(world):
    other = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/items", world.a.owner_id, json=row("Holder", barcode="HELD"))
    assert other.status_code == 200
    owner = (await do_import(world, world.a, [row("Holder", barcode="HELD", price=5)])).json()           # the owner itself: fine
    assert owner["errors"] == [] and owner["updated"] == 1
    new_item = (await do_import(world, world.a, [row("Wants held barcode", barcode="HELD")])).json()     # a new item: error
    assert [(e["index"], e["field"]) for e in new_item["errors"]] == [(0, "barcode")]
    other_item = (await do_import(world, world.a, [row("A Widget", barcode="HELD")])).json()             # a different existing item: error
    assert [(e["index"], e["field"]) for e in other_item["errors"]] == [(0, "barcode")]
    skipped = (await do_import(world, world.a, [row("A Widget", barcode="HELD")], on_duplicate="skip")).json()
    assert skipped["errors"] == [] and skipped["skipped"] == 1                                           # skipped rows are not checked


async def test_update_keeps_archived_state_and_matches_archived_items(world):
    await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/items/{world.a.retail_item_id}/archive", world.a.owner_id)
    report = (await do_import(world, world.a, [row("Retitled", sku="A-SKU-1", price=5)], dry_run=False)).json()
    assert report["updated"] == 1 and report["created"] == 0                  # the SKU is still taken by the archived item
    got = await world.db.one("SELECT name, archived_at FROM items WHERE id = ?", [world.a.retail_item_id])
    assert got["name"] == "Retitled" and got["archived_at"] is not None


# ---------------------------------------------------------------- roles, tenancy, modules

async def test_import_needs_edit_role_and_the_module(world):
    assert (await do_import(world, world.a, [row("x")], user=world.a.viewer_id, dry_run=False)).status_code == 403
    assert (await do_import(world, world.a, [row("x")], user=world.a.member_id, dry_run=False)).status_code == 200
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'price_book'", [world.a.org_id])
    response = await do_import(world, world.a, [row("y")])
    assert response.status_code == 403 and "price_book" in response.text


async def test_import_never_matches_or_touches_another_orgs_items(world):
    # Org B imports the same SKU and name as org A's seeded item: both are creations in B, and A is untouched.
    report = (await do_import(world, world.b, [row("A Widget", price=1), row("Other", sku="A-SKU-1", price=1, barcode="A-BAR-1")], dry_run=False,
                              user=world.b.owner_id)).json()
    assert (report["created"], report["updated"]) == (2, 0)
    mine = await world.db.one("SELECT name, price_minor, org_id FROM items WHERE id = ?", [world.a.retail_item_id])
    assert (mine["name"], mine["price_minor"], mine["org_id"]) == ("A Widget", 2500, world.a.org_id)
    assert {r["org_id"] for r in await world.db.query("SELECT org_id FROM items WHERE name = 'A Widget'")} == {world.a.org_id, world.b.org_id}
    assert len(await import_events(world, world.b)) == 1 and await import_events(world, world.a) == []


async def test_unknown_top_level_fields_and_non_object_rows_are_rejected(world):
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"rows": [row("x")], "dryrun": False})
    assert response.status_code == 422
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"rows": ["not an object"]})
    assert response.status_code == 422
