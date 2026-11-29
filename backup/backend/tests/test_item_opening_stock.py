"""Opening stock in the item import: an `opening` stock movement per new or still-empty tracked item, never doubled."""
from __future__ import annotations

import json

import pytest_asyncio

from app import retail_items

IGNORED = retail_items.OPENING_STOCK_IGNORED


@pytest_asyncio.fixture(autouse=True)
async def only_the_plain_seeded_item(world):
    """Leave each org with its plain price-book item (`retail_item_id`) and no stock movements (inventory is on in the world)."""
    for org in (world.a, world.b):
        await world.db.execute("DELETE FROM stock_movements WHERE org_id = ?", [org.org_id])
        await world.db.execute("DELETE FROM items WHERE org_id = ? AND id <> ?", [org.org_id, org.retail_item_id])


def url(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/items/import"


async def do_import(world, org, rows, *, user=None, **options):
    return await world.request("POST", url(org), user or org.owner_id, json={"rows": rows, **options})


def row(name, price=100, **fields):
    return {"name": name, "price_minor": price, **fields}


async def movements(world, org, item_id=None):
    sql, args = "SELECT * FROM stock_movements WHERE org_id = ?", [org.org_id]
    if item_id is not None:
        sql, args = sql + " AND item_id = ?", [*args, item_id]
    return await world.db.query(sql + " ORDER BY id", args)


async def item_named(world, org, name):
    return await world.db.one("SELECT * FROM items WHERE org_id = ? AND name = ?", [org.org_id, name])


async def import_events(world, org):
    return await world.db.query("SELECT payload_json FROM events WHERE org_id = ? AND event_type = 'items.imported'", [org.org_id])


# ---------------------------------------------------------------- unchanged when no row carries opening stock

async def test_without_opening_stock_the_report_and_event_are_exactly_as_before(world):
    report = (await do_import(world, world.a, [row("Plain")], dry_run=False)).json()
    assert set(report) == {"dry_run", "created", "updated", "skipped", "errors", "results"}
    assert await movements(world, world.a) == []
    (event,) = await import_events(world, world.a)
    assert json.loads(event["payload_json"]) == {"created": 1, "updated": 0, "skipped": 0, "rows": 1, "on_duplicate": "update"}


async def test_an_explicit_null_counts_as_not_carrying_a_quantity_but_still_reports_the_keys(world):
    report = (await do_import(world, world.a, [row("Nullish", opening_stock=None)], dry_run=False)).json()
    assert await movements(world, world.a) == [] and report["created"] == 1
    assert "opening_stock_set" not in report                                   # nothing carried a quantity


# ---------------------------------------------------------------- recording

async def test_dry_run_counts_and_writes_nothing(world):
    report = (await do_import(world, world.a, [row("Rice", opening_stock=12.5), row("Oil", opening_stock=0), row("Salt")])).json()
    assert report["dry_run"] is True and report["opening_stock_set"] == 1 and report["warnings"] == []
    assert (report["created"], report["errors"]) == (3, [])
    assert await movements(world, world.a) == [] and await item_named(world, world.a, "Rice") is None
    assert await import_events(world, world.a) == []


async def test_a_new_item_with_opening_stock_is_tracked_and_gets_one_opening_movement(world):
    rows = [row("Rice 5kg", opening_stock=12.5, unit="kg", cost_price_minor=4200), row("Dal", opening_stock="7.250"), row("Salt", opening_stock=3)]
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    assert (report["created"], report["opening_stock_set"], report["warnings"]) == (3, 3, [])
    ids = [r["item_id"] for r in report["results"]]
    today = (await world.db.one("SELECT date('now') AS d"))["d"]
    for item_id, milli in zip(ids, (12500, 7250, 3000), strict=True):
        (movement,) = await movements(world, world.a, item_id)
        assert (movement["reason"], movement["quantity_milli"], movement["org_id"], movement["movement_date"]) == ("opening", milli, world.a.org_id, today)
        assert (movement["reference_type"], movement["reference_id"], movement["note"]) == (None, None, retail_items.OPENING_STOCK_NOTE)
        assert movement["created_by_user_id"] == world.a.owner_id
        assert (await world.db.one("SELECT track_stock FROM items WHERE id = ?", [item_id]))["track_stock"] == 1
    assert (await movements(world, world.a, ids[0]))[0]["unit_cost_minor"] == 4200
    assert (await movements(world, world.a, ids[1]))[0]["unit_cost_minor"] is None
    got = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/items/{ids[0]}", world.a.owner_id)).json()
    assert got["track_stock"] is True and got["stock_on_hand_milli"] == 12500
    (event,) = await import_events(world, world.a)
    assert json.loads(event["payload_json"])["opening_stock_set"] == 3


async def test_an_existing_untracked_item_without_movements_becomes_tracked(world):
    report = (await do_import(world, world.a, [row("A Widget", price=2500, opening_stock=40)], dry_run=False)).json()
    assert (report["updated"], report["opening_stock_set"]) == (1, 1)
    item_id = world.a.retail_item_id
    assert (await world.db.one("SELECT track_stock FROM items WHERE id = ?", [item_id]))["track_stock"] == 1
    assert [m["quantity_milli"] for m in await movements(world, world.a, item_id)] == [40000]


async def test_a_zero_quantity_records_nothing_and_does_not_start_tracking(world):
    report = (await do_import(world, world.a, [row("Zero", opening_stock=0)], dry_run=False)).json()
    assert (report["created"], report["opening_stock_set"], report["warnings"]) == (1, 0, [])
    assert await movements(world, world.a) == []
    assert (await item_named(world, world.a, "Zero"))["track_stock"] == 0


async def test_the_row_can_say_the_item_is_not_tracked(world):
    report = (await do_import(world, world.a, [row("Untracked", opening_stock=5, track_stock=False)], dry_run=False)).json()
    assert report["opening_stock_set"] == 0 and report["warnings"] == [{"index": 0, "field": "opening_stock", "message": IGNORED["untracked"]}]
    assert await movements(world, world.a) == [] and (await item_named(world, world.a, "Untracked"))["track_stock"] == 0
    explicit = (await do_import(world, world.a, [row("Tracked", opening_stock=5, track_stock=True)], dry_run=False)).json()
    assert explicit["opening_stock_set"] == 1


# ---------------------------------------------------------------- never double counts

async def test_re_importing_the_same_file_never_doubles_the_stock(world):
    rows = [row("Rice", opening_stock=10, sku="R-1")]
    first = (await do_import(world, world.a, rows, dry_run=False)).json()
    again = (await do_import(world, world.a, rows, dry_run=False)).json()
    assert (first["opening_stock_set"], again["opening_stock_set"]) == (1, 0)
    assert again["warnings"] == [{"index": 0, "field": "opening_stock", "message": IGNORED["has_movements"]}]
    assert [m["quantity_milli"] for m in await movements(world, world.a, first["results"][0]["item_id"])] == [10000]


async def test_an_item_that_already_has_movements_keeps_its_stock(world):
    item = await world.db.execute("INSERT INTO items (org_id, name, price_minor, track_stock) VALUES (?, 'Stocked', 100, 1)", [world.a.org_id])
    await world.db.execute("INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, 500, 'purchase', '2026-01-01')",
                           [world.a.org_id, item.last_insert_id])
    report = (await do_import(world, world.a, [row("Stocked", opening_stock=99)], dry_run=False)).json()
    assert report["updated"] == 1 and report["opening_stock_set"] == 0
    assert report["warnings"][0]["message"] == IGNORED["has_movements"]
    assert [m["quantity_milli"] for m in await movements(world, world.a, item.last_insert_id)] == [500]


async def test_a_skipped_item_is_left_alone(world):
    report = (await do_import(world, world.a, [row("A Widget", opening_stock=5)], dry_run=False, on_duplicate="skip")).json()
    assert (report["skipped"], report["opening_stock_set"]) == (1, 0)
    assert report["warnings"] == [{"index": 0, "field": "opening_stock", "message": IGNORED["skipped"]}]
    assert await movements(world, world.a) == []
    assert (await world.db.one("SELECT track_stock FROM items WHERE id = ?", [world.a.retail_item_id]))["track_stock"] == 0


# ---------------------------------------------------------------- inventory off, validation, atomicity, tenancy

async def test_with_inventory_off_the_quantity_is_ignored_with_a_warning(world):
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [world.a.org_id])
    report = (await do_import(world, world.a, [row("No stock module", opening_stock=8)], dry_run=False)).json()
    assert (report["created"], report["opening_stock_set"]) == (1, 0)
    assert report["warnings"] == [{"index": 0, "field": "opening_stock", "message": IGNORED["inventory_off"]}]
    assert await movements(world, world.a) == [] and (await item_named(world, world.a, "No stock module"))["track_stock"] == 0


async def test_validation_messages(world):
    rows = [row("Good", opening_stock=1), row("Negative", opening_stock=-1), row("Four decimals", opening_stock=1.2345),
            row("Text", opening_stock="abc"), row("Huge", opening_stock=10**9)]
    report = (await do_import(world, world.a, rows)).json()
    assert [(e["index"], e["field"]) for e in report["errors"]] == [(1, "opening_stock"), (2, "opening_stock"), (3, "opening_stock"), (4, "opening_stock")]
    assert all(e["message"] for e in report["errors"])
    assert report["opening_stock_set"] == 1


async def test_a_bad_row_means_nothing_is_written_not_even_stock(world):
    response = await do_import(world, world.a, [row("Fine", opening_stock=5), row("Bad", opening_stock=-3)], dry_run=False)
    assert response.status_code == 422
    assert response.json()["detail"]["opening_stock_set"] == 1
    assert await movements(world, world.a) == [] and await item_named(world, world.a, "Fine") is None


async def test_the_role_and_module_rules_are_those_of_the_item_import(world):
    assert (await do_import(world, world.a, [row("v", opening_stock=1)], user=world.a.viewer_id, dry_run=False)).status_code == 403
    assert (await do_import(world, world.a, [row("c", opening_stock=1)], user=world.a.cashier_id, dry_run=False)).status_code == 403
    assert (await do_import(world, world.a, [row("m", opening_stock=1)], user=world.a.member_id, dry_run=False)).status_code == 200


async def test_stock_goes_only_to_this_orgs_items(world):
    report = (await do_import(world, world.b, [row("A Widget", price=1, opening_stock=9)], dry_run=False, user=world.b.owner_id)).json()
    assert (report["created"], report["opening_stock_set"]) == (1, 1)
    assert await movements(world, world.a) == [] and len(await movements(world, world.b)) == 1
    assert (await world.db.one("SELECT track_stock FROM items WHERE id = ?", [world.a.retail_item_id]))["track_stock"] == 0


# ---------------------------------------------------------------- the opening movement's unit cost

async def test_an_update_row_without_a_cost_column_values_the_opening_stock_at_the_items_own_cost(world):
    item_id = world.a.retail_item_id
    await world.db.execute("UPDATE items SET cost_price_minor = 1800 WHERE id = ?", [item_id])
    report = (await do_import(world, world.a, [row("A Widget", price=2500, opening_stock=4)], dry_run=False)).json()
    assert report["opening_stock_set"] == 1
    (movement,) = await movements(world, world.a, item_id)
    assert movement["unit_cost_minor"] == 1800                                  # not NULL: the row carried no cost, the item has one
    assert (await world.db.one("SELECT cost_price_minor FROM items WHERE id = ?", [item_id]))["cost_price_minor"] == 1800


async def test_a_cost_in_the_row_wins_and_an_item_with_no_cost_anywhere_stays_null(world):
    item_id = world.a.retail_item_id
    await world.db.execute("UPDATE items SET cost_price_minor = 1800 WHERE id = ?", [item_id])
    await do_import(world, world.a, [row("A Widget", price=2500, opening_stock=4, cost_price_minor=2000)], dry_run=False)
    assert [m["unit_cost_minor"] for m in await movements(world, world.a, item_id)] == [2000]
    assert (await world.db.one("SELECT cost_price_minor FROM items WHERE id = ?", [item_id]))["cost_price_minor"] == 2000
    other = (await do_import(world, world.a, [row("No cost anywhere", opening_stock=2)], dry_run=False)).json()
    assert [m["unit_cost_minor"] for m in await movements(world, world.a, other["results"][0]["item_id"])] == [None]


# ---------------------------------------------------------------- the documented row schema

async def test_openapi_documents_the_rows_as_one_named_object_not_an_allof(world):
    from app import main
    schemas = main.app.openapi()["components"]["schemas"]
    rows = schemas["ItemImportPayload"]["properties"]["rows"]
    assert rows["items"] == {"$ref": "#/components/schemas/ItemImportRow"} and (rows["minItems"], rows["maxItems"]) == (1, 500)
    row_schema = schemas["ItemImportRow"]
    assert row_schema["type"] == "object" and "allOf" not in row_schema and row_schema["additionalProperties"] is False
    assert {"name", "price_minor", "cost_price_minor", "opening_stock"} <= set(row_schema["properties"]) and row_schema["required"] == ["name", "price_minor"]


async def test_the_rows_are_still_checked_one_by_one_and_the_request_checks_are_unchanged(world):
    mixed = (await do_import(world, world.a, [row("Good"), {"name": "Bad"}, {"name": "Extra", "price_minor": 1, "nope": 1}])).json()
    assert [(e["index"], e["field"]) for e in mixed["errors"]] == [(1, "price_minor"), (2, "nope")] and mixed["created"] == 1
    for body, loc in (({"rows": []}, ["body", "rows"]), ({"rows": "x"}, ["body", "rows"]), ({"rows": [1]}, ["body", "rows", 0]),
                      ({"rows": [{"name": "x", "price_minor": 1}] * 501}, ["body", "rows"])):
        response = await world.request("POST", url(world.a), world.a.owner_id, json=body)
        assert response.status_code == 422 and response.json()["detail"][0]["loc"] == loc, body
