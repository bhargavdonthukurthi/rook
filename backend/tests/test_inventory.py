"""Inventory routes: stock movements and the stock summary (docs/retail-api-contract.md, module `inventory`)."""
from __future__ import annotations

import pytest

BASE = "/api/v1/organizations/{org_id}"


@pytest.fixture(autouse=True)
async def _empty_shops(world):
    """The shared world seeds one stocked item and one movement per org; these tests start from empty stock."""
    await world.db.execute("DELETE FROM stock_movements")
    await world.db.execute("UPDATE items SET track_stock = 0")


def _url(org, suffix: str) -> str:
    return BASE.format(org_id=org.org_id) + suffix


async def _item(db, org_id: int, name: str, *, track: int = 1, cost: int | None = None, reorder: int | None = None,
                archived: bool = False) -> int:
    result = await db.execute(
        "INSERT INTO items (org_id, name, track_stock, cost_price_minor, reorder_level_milli, archived_at) VALUES (?, ?, ?, ?, ?, ?)",
        [org_id, name, track, cost, reorder, "2026-01-01 00:00:00" if archived else None])
    return int(result.last_insert_id)


async def _on_hand(db, org_id: int, item_id: int) -> int:
    row = await db.one("SELECT COALESCE(SUM(quantity_milli), 0) AS n FROM stock_movements WHERE org_id = ? AND item_id = ?", [org_id, item_id])
    return int(row["n"])


async def _post(world, org, user_id, **body):
    return await world.request("POST", _url(org, "/stock-movements"), user_id, json=body)


# ---------------------------------------------------------------- recording

async def test_a_member_records_a_movement_and_gets_it_back(world):
    item = await _item(world.db, world.a.org_id, "Rice 5kg")
    response = await _post(world, world.a, world.a.member_id, item_id=item, quantity_milli=12500, reason="purchase",
                           unit_cost_minor=4200, note="  First delivery ", movement_date="2026-03-01")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["item_id"] == item and body["item_name"] == "Rice 5kg"
    assert body["quantity_milli"] == 12500 and body["reason"] == "purchase"
    assert body["unit_cost_minor"] == 4200 and body["note"] == "First delivery" and body["movement_date"] == "2026-03-01"
    assert body["reference_type"] is None and body["reference_id"] is None
    assert body["created_by_user_id"] == world.a.member_id and body["created_at"]
    assert await _on_hand(world.db, world.a.org_id, item) == 12500


async def test_movement_date_defaults_to_today(world):
    item = await _item(world.db, world.a.org_id, "Oil")
    body = (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=1000, reason="opening")).json()
    today = (await world.db.one("SELECT date('now') AS d"))["d"]
    assert body["movement_date"] == today


@pytest.mark.parametrize("reason", ["opening", "purchase", "return"])
async def test_stock_adding_reasons_take_a_positive_quantity_only(world, reason):
    item = await _item(world.db, world.a.org_id, f"Item {reason}")
    assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=2000, reason=reason)).status_code == 200
    negative = await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=-500, reason=reason)
    assert negative.status_code == 422 and "adjustment" in negative.text
    assert await _on_hand(world.db, world.a.org_id, item) == 2000


async def test_an_adjustment_may_add_or_remove_stock(world):
    item = await _item(world.db, world.a.org_id, "Item adjustment")
    assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=2000, reason="adjustment")).status_code == 200
    assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=-500, reason="adjustment")).status_code == 200
    assert await _on_hand(world.db, world.a.org_id, item) == 1500


@pytest.mark.parametrize("reason", ["sale", "void_restore", "damaged", ""])
async def test_system_and_unknown_reasons_cannot_be_recorded_by_hand(world, reason):
    item = await _item(world.db, world.a.org_id, "Guarded")
    response = await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=1000, reason=reason)
    assert response.status_code == 422
    assert await _on_hand(world.db, world.a.org_id, item) == 0


@pytest.mark.parametrize("body", [
    {"quantity_milli": 0, "reason": "adjustment"},
    {"quantity_milli": 1.5, "reason": "adjustment"},
    {"quantity_milli": "ten", "reason": "adjustment"},
    {"quantity_milli": 10 ** 15, "reason": "adjustment"},
    {"quantity_milli": 1000, "reason": "adjustment", "unit_cost_minor": -1},
    {"quantity_milli": 1000, "reason": "adjustment", "movement_date": "01/03/2026"},
    {"quantity_milli": 1000, "reason": "adjustment", "movement_date": "2026-02-30"},
    {"quantity_milli": 1000, "reason": "adjustment", "note": "x" * 501},
    {"quantity_milli": 1000, "reason": "adjustment", "surprise": True},
    {"reason": "adjustment"},
])
async def test_invalid_movement_bodies_are_rejected(world, body):
    item = await _item(world.db, world.a.org_id, "Validated")
    response = await _post(world, world.a, world.a.owner_id, item_id=item, **body)
    assert response.status_code == 422, response.text
    assert await _on_hand(world.db, world.a.org_id, item) == 0


async def test_an_untracked_item_cannot_take_a_movement(world):
    item = await _item(world.db, world.a.org_id, "Service", track=0)
    response = await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=1000, reason="purchase")
    assert response.status_code == 422 and "track" in response.json()["detail"]


async def test_an_unknown_item_is_a_404(world):
    response = await _post(world, world.a, world.a.owner_id, item_id=987654, quantity_milli=1000, reason="purchase")
    assert response.status_code == 404


async def test_another_orgs_item_is_a_404_and_nothing_is_written(world):
    foreign = await _item(world.db, world.a.org_id, "Org A only")
    response = await _post(world, world.b, world.b.owner_id, item_id=foreign, quantity_milli=1000, reason="purchase")
    assert response.status_code == 404
    assert "Org A only" not in response.text
    assert await world.db.one("SELECT 1 AS x FROM stock_movements WHERE item_id = ?", [foreign]) is None


async def test_negative_stock_is_allowed(world):
    item = await _item(world.db, world.a.org_id, "Oversold")
    response = await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=-3000, reason="adjustment")
    assert response.status_code == 200 and response.json()["quantity_milli"] == -3000
    assert await _on_hand(world.db, world.a.org_id, item) == -3000


async def test_fractional_quantities_sum_exactly(world):
    item = await _item(world.db, world.a.org_id, "Cloth (m)")
    for quantity in (1250, 2500, -750, 1, -1, 333):
        assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=quantity, reason="adjustment")).status_code == 200
    assert await _on_hand(world.db, world.a.org_id, item) == 3333


async def test_recording_a_movement_writes_a_stock_adjusted_event(world):
    item = await _item(world.db, world.a.org_id, "Evented")
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    movement = (await _post(world, world.a, world.a.member_id, item_id=item, quantity_milli=4000, reason="opening")).json()
    events = await world.db.query("SELECT * FROM events WHERE id > ?", [before])
    assert [e["event_type"] for e in events] == ["stock.adjusted"]
    assert events[0]["org_id"] == world.a.org_id and events[0]["entity_type"] == "stock_movements"
    assert events[0]["entity_id"] == movement["id"] and events[0]["actor_id"] == world.a.member_id


# ---------------------------------------------------------------- roles, modules, tenancy

async def test_a_viewer_can_read_but_not_record(world):
    item = await _item(world.db, world.a.org_id, "Viewed")
    assert (await _post(world, world.a, world.a.viewer_id, item_id=item, quantity_milli=1000, reason="opening")).status_code == 403
    assert (await world.request("GET", _url(world.a, "/stock-movements"), world.a.viewer_id)).status_code == 200
    assert (await world.request("GET", _url(world.a, "/stock/summary"), world.a.viewer_id)).status_code == 200


@pytest.mark.parametrize("module_id", ["inventory", "price_book"])
async def test_a_disabled_module_blocks_every_stock_route(world, module_id):
    item = await _item(world.db, world.a.org_id, "Blocked")
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module_id])
    calls = [("GET", "/stock-movements", None), ("GET", "/stock/summary", None),
             ("POST", "/stock-movements", {"item_id": item, "quantity_milli": 1000, "reason": "opening"})]
    for method, suffix, body in calls:
        response = await world.request(method, _url(world.a, suffix), world.a.owner_id, **({"json": body} if body else {}))
        assert response.status_code == 403 and module_id in response.text, (method, suffix, response.text)
    assert await _on_hand(world.db, world.a.org_id, item) == 0


async def test_lists_and_summary_never_leak_another_org(world):
    mine = await _item(world.db, world.a.org_id, "A rice", cost=100)
    theirs = await _item(world.db, world.b.org_id, "B rice", cost=100)
    await _post(world, world.a, world.a.owner_id, item_id=mine, quantity_milli=1000, reason="opening")
    await _post(world, world.b, world.b.owner_id, item_id=theirs, quantity_milli=9000, reason="opening")
    listing = (await world.request("GET", _url(world.a, "/stock-movements"), world.a.owner_id)).json()
    assert [row["item_name"] for row in listing["data"]] == ["A rice"] and listing["total"] == 1
    summary = (await world.request("GET", _url(world.a, "/stock/summary"), world.a.owner_id)).json()
    assert summary["tracked_items"] == 1 and summary["stock_value_minor"] == 100
    # the other org's owner cannot reach org A's routes at all
    assert (await world.request("GET", _url(world.a, "/stock-movements"), world.b.owner_id)).status_code in (403, 404)
    # and asking for another org's item as a filter finds nothing
    filtered = (await world.request("GET", _url(world.a, f"/stock-movements?item_id={theirs}"), world.a.owner_id)).json()
    assert filtered["data"] == [] and filtered["total"] == 0


# ---------------------------------------------------------------- listing

async def _seed_movements(world) -> tuple[int, int]:
    one = await _item(world.db, world.a.org_id, "Alpha")
    two = await _item(world.db, world.a.org_id, "Beta")
    rows = [(one, 5000, "opening", "2026-01-10"), (one, -1000, "adjustment", "2026-02-10"), (two, 2000, "purchase", "2026-02-15"),
            (one, 300, "return", "2026-03-01"), (two, -500, "adjustment", "2026-03-05")]
    for item, quantity, reason, day in rows:
        assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=quantity, reason=reason,
                            movement_date=day)).status_code == 200
    return one, two


async def test_listing_is_paged_and_newest_first(world):
    await _seed_movements(world)
    page = (await world.request("GET", _url(world.a, "/stock-movements"), world.a.owner_id)).json()
    assert set(page) == {"data", "total", "limit", "offset"} and page["total"] == 5 and page["limit"] == 50 and page["offset"] == 0
    assert [row["movement_date"] for row in page["data"]] == ["2026-03-05", "2026-03-01", "2026-02-15", "2026-02-10", "2026-01-10"]
    second = (await world.request("GET", _url(world.a, "/stock-movements?limit=2&offset=2"), world.a.owner_id)).json()
    assert second["total"] == 5 and second["limit"] == 2 and second["offset"] == 2
    assert [row["movement_date"] for row in second["data"]] == ["2026-02-15", "2026-02-10"]


async def test_listing_filters(world):
    one, two = await _seed_movements(world)

    async def ask(query: str):
        response = await world.request("GET", _url(world.a, "/stock-movements" + query), world.a.owner_id)
        assert response.status_code == 200, response.text
        return response.json()

    assert (await ask(f"?item_id={two}"))["total"] == 2
    assert (await ask("?reason=adjustment"))["total"] == 2
    assert (await ask("?date_from=2026-02-10&date_to=2026-03-01"))["total"] == 3
    assert (await ask(f"?item_id={one}&reason=adjustment&date_from=2026-02-01"))["total"] == 1
    assert (await ask("?reason=sale"))["total"] == 0


@pytest.mark.parametrize("query", ["?reason=bogus", "?date_from=yesterday", "?date_to=2026-13-01", "?limit=0", "?limit=201", "?offset=-1"])
async def test_listing_rejects_bad_filters(world, query):
    assert (await world.request("GET", _url(world.a, "/stock-movements" + query), world.a.owner_id)).status_code == 422


# ---------------------------------------------------------------- summary

async def test_summary_numbers(world):
    db, org_id = world.db, world.a.org_id
    low = await _item(world.db, org_id, "Low", cost=250, reorder=5000)           # on hand 3.000, value 750
    exact = await _item(world.db, org_id, "At level", cost=100, reorder=2000)    # on hand 2.000 == level: low, value 200
    plenty = await _item(world.db, org_id, "Plenty", cost=1999, reorder=1000)    # on hand 10.500, value 20989.5 -> 20990
    negative = await _item(world.db, org_id, "Negative", cost=500, reorder=1000)  # on hand -2.000: low and negative, no value
    no_cost = await _item(world.db, org_id, "No cost")                           # on hand 1.000, no value
    untracked = await _item(world.db, org_id, "Untracked", track=0, cost=999)
    archived = await _item(world.db, org_id, "Archived", cost=999, archived=True)
    for item, quantity in ((low, 3000), (exact, 2000), (plenty, 10500), (negative, -2000), (no_cost, 1000)):
        reason = "opening" if quantity > 0 else "adjustment"
        assert (await _post(world, world.a, world.a.owner_id, item_id=item, quantity_milli=quantity, reason=reason)).status_code == 200
    await db.execute("INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, 5000, 'opening', '2026-01-01')",
                     [org_id, archived])
    body = (await world.request("GET", _url(world.a, "/stock/summary"), world.a.owner_id)).json()
    # The archived item's 5.000 x 999 = 4995 is stock the shop still holds: it is in the value, shown separately too; the counts stay active-only.
    assert body == {"tracked_items": 5, "low_stock_count": 3, "negative_count": 1, "stock_value_minor": 750 + 200 + 20990 + 4995,
                    "archived_stock_value_minor": 4995, "archived_items_with_stock": 1}
    assert untracked  # excluded from every figure


async def test_summary_of_an_empty_shop_is_all_zero(world):
    body = (await world.request("GET", _url(world.a, "/stock/summary"), world.a.owner_id)).json()
    assert body == {"tracked_items": 0, "low_stock_count": 0, "negative_count": 0, "stock_value_minor": 0,
                    "archived_stock_value_minor": 0, "archived_items_with_stock": 0}
