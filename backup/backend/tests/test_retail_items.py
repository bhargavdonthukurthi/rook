"""Price book: item CRUD, uniqueness, archive/restore/delete, list filters, stock figures, roles, tenancy."""
from __future__ import annotations

import pytest
import pytest_asyncio


@pytest_asyncio.fixture(autouse=True)
async def only_the_plain_seeded_item(world):
    """The shared world also seeds a stock-tracked item per org (for the inventory tests); these tests count items and stock, so
    leave each org with just its plain price-book item (`retail_item_id`)."""
    for org in (world.a, world.b):
        await world.db.execute("DELETE FROM stock_movements WHERE org_id = ?", [org.org_id])
        await world.db.execute("DELETE FROM items WHERE org_id = ? AND id <> ?", [org.org_id, org.retail_item_id])


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/items"


async def make(world, org, **fields):
    body = {"name": "Thing", "price_minor": 100, **fields}
    response = await world.request("POST", base(org), org.owner_id, json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def move_stock(world, org, item_id, quantity_milli, reason="adjustment"):
    await world.db.execute(
        "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, ?, ?, '2026-01-01')",
        [org.org_id, item_id, quantity_milli, reason])


async def set_module(world, org, module_id, enabled):
    await world.db.execute("UPDATE org_modules SET enabled = ? WHERE org_id = ? AND module_id = ?", [1 if enabled else 0, org.org_id, module_id])


# ---------------------------------------------------------------- CRUD

async def test_create_returns_the_contract_shape_with_defaults(world):
    item = await make(world, world.a, name="  Tea  ", price_minor=2500)
    assert set(item) == {"id", "name", "sku", "barcode", "unit", "category", "price_minor", "cost_price_minor", "tax_rate", "track_stock",
                         "reorder_level_milli", "archived_at", "stock_on_hand_milli", "meta_json", "created_at", "updated_at"}
    assert item["name"] == "Tea" and item["unit"] == "each" and item["category"] == ""
    assert item["sku"] is None and item["barcode"] is None and item["cost_price_minor"] is None and item["tax_rate"] is None
    assert item["track_stock"] is False and item["archived_at"] is None and item["stock_on_hand_milli"] is None
    assert item["meta_json"] == {}


async def test_create_with_every_field_then_get_and_update(world):
    item = await make(world, world.a, name="Rice 5kg", sku=" RICE-5 ", barcode="8901234", unit=" bag ", category=" Grocery ", price_minor=45000,
                      cost_price_minor=38000, tax_rate=5.5, track_stock=True, reorder_level_milli=2000, meta_json={"shelf": "A1"})
    assert (item["sku"], item["barcode"], item["unit"], item["category"]) == ("RICE-5", "8901234", "bag", "Grocery")
    assert item["tax_rate"] == 5.5 and item["track_stock"] is True and item["reorder_level_milli"] == 2000
    # Read as a member: a viewer sees the same item without its cost price (null; see test_cashier.py).
    got = (await world.request("GET", f"{base(world.a)}/{item['id']}", world.a.member_id)).json()
    assert got == item
    viewer_view = (await world.request("GET", f"{base(world.a)}/{item['id']}", world.a.viewer_id)).json()
    assert viewer_view == {**item, "cost_price_minor": None}
    put = await world.request("PUT", f"{base(world.a)}/{item['id']}", world.a.member_id, json={
        "name": "Rice 10kg", "sku": "RICE-10", "price_minor": 80000, "category": "Grocery"})
    assert put.status_code == 200, put.text
    updated = put.json()
    assert updated["name"] == "Rice 10kg" and updated["sku"] == "RICE-10" and updated["barcode"] is None
    assert updated["track_stock"] is False and updated["price_minor"] == 80000   # PUT replaces the whole record
    assert updated["id"] == item["id"]


async def test_missing_item_is_404(world):
    for method, suffix in (("GET", "/999999"), ("DELETE", "/999999"), ("POST", "/999999/archive"), ("POST", "/999999/restore")):
        response = await world.request(method, base(world.a) + suffix, world.a.owner_id)
        assert response.status_code == 404, (method, suffix, response.text)
    response = await world.request("PUT", base(world.a) + "/999999", world.a.owner_id, json={"name": "x", "price_minor": 1})
    assert response.status_code == 404


# ---------------------------------------------------------------- validation

@pytest.mark.parametrize("body", [
    {"price_minor": 100},                                      # name required
    {"name": "", "price_minor": 100},
    {"name": "   ", "price_minor": 100},
    {"name": "x" * 201, "price_minor": 100},
    {"name": "A"},                                             # price required
    {"name": "A", "price_minor": -1},
    {"name": "A", "price_minor": 1.5},
    {"name": "A", "price_minor": 1, "cost_price_minor": -5},
    {"name": "A", "price_minor": 1, "tax_rate": -0.1},
    {"name": "A", "price_minor": 1, "tax_rate": 100.5},
    {"name": "A", "price_minor": 1, "reorder_level_milli": -1},
    {"name": "A", "price_minor": 1, "surprise": True},         # unknown fields are rejected
])
async def test_invalid_payloads_are_422(world, body):
    response = await world.request("POST", base(world.a), world.a.owner_id, json=body)
    assert response.status_code == 422, response.text
    count = await world.db.one("SELECT COUNT(*) AS n FROM items WHERE org_id = ?", [world.a.org_id])
    assert count["n"] == 1                                     # only the seeded item


async def test_boundary_values_are_accepted(world):
    item = await make(world, world.a, name="n" * 200, price_minor=0, tax_rate=100, cost_price_minor=0, reorder_level_milli=0)
    assert len(item["name"]) == 200 and item["price_minor"] == 0 and item["tax_rate"] == 100.0
    zero = await make(world, world.a, name="Zero tax", tax_rate=0)
    assert zero["tax_rate"] == 0.0


# ---------------------------------------------------------------- uniqueness

async def test_sku_is_unique_per_org_case_insensitively(world):
    await make(world, world.a, name="One", sku="Abc-1")
    response = await world.request("POST", base(world.a), world.a.owner_id, json={"name": "Two", "sku": "aBC-1", "price_minor": 1})
    assert response.status_code == 409 and "SKU" in response.json()["detail"]
    other_org = await world.request("POST", base(world.b), world.b.owner_id, json={"name": "Two", "sku": "abc-1", "price_minor": 1})
    assert other_org.status_code == 200                       # another org may reuse the SKU


async def test_barcode_is_unique_per_org(world):
    await make(world, world.a, name="One", barcode="5000")
    response = await world.request("POST", base(world.a), world.a.owner_id, json={"name": "Two", "barcode": "5000", "price_minor": 1})
    assert response.status_code == 409 and "arcode" in response.json()["detail"]
    other_org = await world.request("POST", base(world.b), world.b.owner_id, json={"name": "Two", "barcode": "5000", "price_minor": 1})
    assert other_org.status_code == 200


async def test_empty_sku_and_barcode_become_null_and_never_collide(world):
    first = await make(world, world.a, name="One", sku="", barcode="  ")
    second = await make(world, world.a, name="Two", sku="   ", barcode="")
    assert first["sku"] is None and first["barcode"] is None and second["sku"] is None and second["barcode"] is None
    rows = await world.db.query("SELECT sku, barcode FROM items WHERE id IN (?, ?)", [first["id"], second["id"]])
    assert all(r["sku"] is None and r["barcode"] is None for r in rows)


async def test_update_conflicts_but_keeping_own_sku_is_fine(world):
    one = await make(world, world.a, name="One", sku="S1", barcode="B1")
    two = await make(world, world.a, name="Two", sku="S2", barcode="B2")
    clash = await world.request("PUT", f"{base(world.a)}/{two['id']}", world.a.owner_id, json={"name": "Two", "sku": "s1", "price_minor": 1})
    assert clash.status_code == 409
    clash = await world.request("PUT", f"{base(world.a)}/{two['id']}", world.a.owner_id, json={"name": "Two", "barcode": "B1", "price_minor": 1})
    assert clash.status_code == 409
    same = await world.request("PUT", f"{base(world.a)}/{one['id']}", world.a.owner_id,
                               json={"name": "One!", "sku": "s1", "barcode": "B1", "price_minor": 7})
    assert same.status_code == 200 and same.json()["sku"] == "s1"
    assert (await world.request("GET", f"{base(world.a)}/{two['id']}", world.a.owner_id)).json()["sku"] == "S2"


async def test_archived_items_still_hold_their_sku(world):
    item = await make(world, world.a, name="Old", sku="OLD-1")
    await world.request("POST", f"{base(world.a)}/{item['id']}/archive", world.a.owner_id)
    response = await world.request("POST", base(world.a), world.a.owner_id, json={"name": "New", "sku": "OLD-1", "price_minor": 1})
    assert response.status_code == 409


# ---------------------------------------------------------------- archive / restore / delete

async def test_archive_hides_from_default_list_and_restore_brings_back(world):
    item = await make(world, world.a, name="Archivable")
    archived = await world.request("POST", f"{base(world.a)}/{item['id']}/archive", world.a.admin_id)
    assert archived.status_code == 200 and archived.json()["archived_at"]
    default = (await world.request("GET", base(world.a), world.a.viewer_id)).json()
    assert item["id"] not in [i["id"] for i in default["data"]]
    only_archived = (await world.request("GET", base(world.a) + "?archived=true", world.a.viewer_id)).json()
    assert [i["id"] for i in only_archived["data"]] == [item["id"]] and only_archived["total"] == 1
    again = await world.request("POST", f"{base(world.a)}/{item['id']}/archive", world.a.admin_id)
    assert again.status_code == 200 and again.json()["archived_at"] == archived.json()["archived_at"]
    restored = await world.request("POST", f"{base(world.a)}/{item['id']}/restore", world.a.admin_id)
    assert restored.status_code == 200 and restored.json()["archived_at"] is None
    default = (await world.request("GET", base(world.a), world.a.viewer_id)).json()
    assert item["id"] in [i["id"] for i in default["data"]]


async def test_delete_removes_the_item_and_records_an_event(world):
    item = await make(world, world.a, name="Disposable")
    response = await world.request("DELETE", f"{base(world.a)}/{item['id']}", world.a.admin_id)
    assert response.status_code == 204 and response.content == b""
    assert (await world.request("GET", f"{base(world.a)}/{item['id']}", world.a.owner_id)).status_code == 404
    event = await world.db.one("SELECT entity_id FROM events WHERE org_id = ? AND event_type = 'item.deleted'", [world.a.org_id])
    assert event["entity_id"] == item["id"]


async def test_delete_with_stock_movements_is_409_and_keeps_the_item(world):
    item = await make(world, world.a, name="Moved", track_stock=True)
    await move_stock(world, world.a, item["id"], 5000, "opening")
    response = await world.request("DELETE", f"{base(world.a)}/{item['id']}", world.a.owner_id)
    assert response.status_code == 409 and "archive" in response.json()["detail"].lower()
    assert (await world.request("GET", f"{base(world.a)}/{item['id']}", world.a.owner_id)).status_code == 200
    events = await world.db.query("SELECT 1 FROM events WHERE org_id = ? AND event_type = 'item.deleted'", [world.a.org_id])
    assert events == []
    archived = await world.request("POST", f"{base(world.a)}/{item['id']}/archive", world.a.owner_id)
    assert archived.status_code == 200


# ---------------------------------------------------------------- events

async def test_writes_record_events_for_the_right_org(world):
    item = await make(world, world.a, name="Evented", sku="EV-1")
    await world.request("PUT", f"{base(world.a)}/{item['id']}", world.a.owner_id, json={"name": "Evented 2", "price_minor": 1})
    await world.request("POST", f"{base(world.a)}/{item['id']}/archive", world.a.owner_id)
    await world.request("POST", f"{base(world.a)}/{item['id']}/restore", world.a.owner_id)
    rows = await world.db.query("SELECT event_type, org_id, entity_type, entity_id FROM events WHERE entity_type = 'items' AND entity_id = ? ORDER BY id",
                                [item["id"]])
    assert [r["event_type"] for r in rows] == ["item.created", "item.updated", "item.archived", "item.restored"]
    assert {r["org_id"] for r in rows} == {world.a.org_id}


# ---------------------------------------------------------------- list: paging, search, filters

async def seed_catalog(world, org):
    await make(world, org, name="banana", sku="FR-2", category="Fruit", barcode="111")
    await make(world, org, name="Apple", sku="FR-1", category="Fruit", barcode="222", track_stock=True)
    await make(world, org, name="Cherry_Pie", sku="BK-1", category="Bakery", barcode="333")
    await make(world, org, name="Bread 100%", sku="BK-2", category="Bakery")
    await make(world, org, name="Soap", category="")


async def names(response):
    assert response.status_code == 200, response.text
    return [i["name"] for i in response.json()["data"]]


async def test_list_is_ordered_by_name_case_insensitively_and_paged(world):
    await seed_catalog(world, world.a)
    full = await world.request("GET", base(world.a), world.a.viewer_id)
    body = full.json()
    assert set(body) == {"data", "total", "limit", "offset"}
    assert (body["total"], body["limit"], body["offset"]) == (6, 50, 0)
    assert [i["name"] for i in body["data"]] == ["A Widget", "Apple", "banana", "Bread 100%", "Cherry_Pie", "Soap"]   # seeded item + five
    page = await world.request("GET", base(world.a) + "?limit=2&offset=2", world.a.viewer_id)
    page_body = page.json()
    assert [i["name"] for i in page_body["data"]] == [i["name"] for i in body["data"]][2:4]
    assert (page_body["total"], page_body["limit"], page_body["offset"]) == (6, 2, 2)
    beyond = (await world.request("GET", base(world.a) + "?offset=100", world.a.viewer_id)).json()
    assert beyond["data"] == [] and beyond["total"] == 6


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1", "stock=weird"])
async def test_list_rejects_bad_paging_and_filters(world, query):
    response = await world.request("GET", base(world.a) + "?" + query, world.a.viewer_id)
    assert response.status_code == 422


async def test_search_matches_name_sku_barcode_and_category(world):
    await seed_catalog(world, world.a)
    get = lambda qs: world.request("GET", base(world.a) + "?" + qs, world.a.viewer_id)
    assert await names(await get("q=APPLE")) == ["Apple"]                     # case-insensitive name
    assert await names(await get("q=fr-")) == ["Apple", "banana"]              # sku
    assert await names(await get("q=333")) == ["Cherry_Pie"]                   # barcode
    assert await names(await get("q=bakery")) == ["Bread 100%", "Cherry_Pie"]  # category
    assert await names(await get("q=100%25")) == ["Bread 100%"]                # a literal percent sign, not a wildcard
    assert await names(await get("q=%25")) == ["Bread 100%"]                   # "%" alone is not a match-everything wildcard
    assert await names(await get("q=_")) == ["Cherry_Pie"]                     # nor is "_" a single-character wildcard
    assert await names(await get("q=zzz")) == []
    assert (await get("q=zzz")).json()["total"] == 0


async def test_search_short_query_and_relevance_ranking(world):
    # Default SKUs typically have prefix ITM-0001, ITM-0002.
    # Typing 'T' should match 'Thermocol' and should NOT match 'Fans' just because its SKU has 'T' in ITM.
    await make(world, world.a, name="Fans", sku="ITM-0001")
    await make(world, world.a, name="Thermocol", sku="ITM-0002")
    await make(world, world.a, name="White Thermocol", sku="ITM-0003")
    get = lambda qs: world.request("GET", base(world.a) + "?" + qs, world.a.viewer_id)

    # Short query "T": only prefix on SKU/category, substring on name.
    res_t = await names(await get("q=T"))
    assert "Fans" not in res_t
    assert "Thermocol" in res_t
    # "Thermocol" starts with T so it ranks before "White Thermocol"
    assert res_t.index("Thermocol") < res_t.index("White Thermocol")

    # Short query "Th":
    res_th = await names(await get("q=Th"))
    assert res_th == ["Thermocol", "White Thermocol"]


async def test_exact_sku_barcode_category_and_track_stock_filters(world):
    await seed_catalog(world, world.a)
    get = lambda qs: world.request("GET", base(world.a) + "?" + qs, world.a.viewer_id)
    assert await names(await get("sku=fr-1")) == ["Apple"]                     # exact, case-insensitive
    assert await names(await get("sku=FR")) == []                              # not a prefix match
    assert await names(await get("barcode=111")) == ["banana"]
    assert await names(await get("barcode=11")) == []
    assert await names(await get("category=Fruit")) == ["Apple", "banana"]
    assert await names(await get("category=")) == ["Soap"]                     # items with no category
    assert await names(await get("track_stock=true")) == ["Apple"]
    assert "Apple" not in await names(await get("track_stock=false"))


async def test_categories_are_distinct_non_empty_and_sorted(world):
    await seed_catalog(world, world.a)
    await make(world, world.b, name="Other org item", category="Hardware")
    response = await world.request("GET", base(world.a) + "/categories", world.a.viewer_id)
    assert response.status_code == 200
    assert response.json() == ["Bakery", "Fruit", "Goods"]                      # "Goods" comes from the seeded item; no empty string, no Hardware


# ---------------------------------------------------------------- stock figures

async def test_stock_on_hand_is_derived_only_for_tracked_items_when_inventory_is_on(world):
    tracked = await make(world, world.a, name="Tracked", track_stock=True, reorder_level_milli=3000)
    untracked = await make(world, world.a, name="Untracked")
    await move_stock(world, world.a, tracked["id"], 10000, "opening")
    await move_stock(world, world.a, tracked["id"], -2500, "sale")
    await move_stock(world, world.a, untracked["id"], 7000, "opening")
    listed = {i["name"]: i for i in (await world.request("GET", base(world.a), world.a.viewer_id)).json()["data"]}
    assert listed["Tracked"]["stock_on_hand_milli"] == 7500
    assert listed["Untracked"]["stock_on_hand_milli"] is None
    got = (await world.request("GET", f"{base(world.a)}/{tracked['id']}", world.a.viewer_id)).json()
    assert got["stock_on_hand_milli"] == 7500
    new = await make(world, world.a, name="Fresh", track_stock=True)
    assert new["stock_on_hand_milli"] == 0                                      # tracked with no movements yet


async def test_stock_on_hand_is_null_when_inventory_is_off(world):
    tracked = await make(world, world.a, name="Tracked", track_stock=True)
    await move_stock(world, world.a, tracked["id"], 10000, "opening")
    await set_module(world, world.a, "inventory", False)
    listed = (await world.request("GET", base(world.a), world.a.viewer_id)).json()["data"]
    assert all(i["stock_on_hand_milli"] is None for i in listed)
    got = (await world.request("GET", f"{base(world.a)}/{tracked['id']}", world.a.viewer_id)).json()
    assert got["stock_on_hand_milli"] is None
    put = await world.request("PUT", f"{base(world.a)}/{tracked['id']}", world.a.owner_id, json={"name": "Tracked", "price_minor": 1, "track_stock": True})
    assert put.status_code == 200 and put.json()["stock_on_hand_milli"] is None


async def test_stock_filter_low_and_negative_when_inventory_is_on(world):
    low = await make(world, world.a, name="Low", track_stock=True, reorder_level_milli=5000)
    at_level = await make(world, world.a, name="AtLevel", track_stock=True, reorder_level_milli=5000)
    plenty = await make(world, world.a, name="Plenty", track_stock=True, reorder_level_milli=5000)
    negative = await make(world, world.a, name="Negative", track_stock=True)
    no_level = await make(world, world.a, name="NoLevel", track_stock=True)
    untracked = await make(world, world.a, name="Untracked", reorder_level_milli=5000)
    await move_stock(world, world.a, low["id"], 1000)
    await move_stock(world, world.a, at_level["id"], 5000)
    await move_stock(world, world.a, plenty["id"], 9000)
    await move_stock(world, world.a, negative["id"], -300)
    await move_stock(world, world.a, no_level["id"], 1)
    await move_stock(world, world.a, untracked["id"], 1)
    get = lambda qs: world.request("GET", base(world.a) + "?" + qs, world.a.viewer_id)
    assert await names(await get("stock=low")) == ["AtLevel", "Low"]
    assert await names(await get("stock=negative")) == ["Negative"]
    low_body = (await get("stock=low")).json()
    assert low_body["total"] == 2
    assert await names(await get("stock=low&category=")) == ["AtLevel", "Low"]


async def test_stock_filter_needs_the_inventory_module(world):
    await set_module(world, world.a, "inventory", False)
    response = await world.request("GET", base(world.a) + "?stock=low", world.a.viewer_id)
    assert response.status_code == 422 and "inventory" in response.json()["detail"]


async def test_stock_is_never_summed_across_orgs(world):
    mine = await make(world, world.a, name="Mine", track_stock=True)
    theirs = await make(world, world.b, name="Theirs", track_stock=True)
    await move_stock(world, world.a, mine["id"], 1000)
    await move_stock(world, world.b, theirs["id"], 99000)
    got = (await world.request("GET", f"{base(world.a)}/{mine['id']}", world.a.viewer_id)).json()
    assert got["stock_on_hand_milli"] == 1000


# ---------------------------------------------------------------- roles, tenancy, modules

async def test_viewer_cannot_write_and_member_cannot_manage(world):
    item = await make(world, world.a, name="Guarded")
    path = f"{base(world.a)}/{item['id']}"
    body = {"name": "x", "price_minor": 1}
    import_body = {"rows": [body], "dry_run": False}
    assert (await world.request("POST", base(world.a), world.a.viewer_id, json=body)).status_code == 403
    assert (await world.request("PUT", path, world.a.viewer_id, json=body)).status_code == 403
    assert (await world.request("POST", base(world.a) + "/import", world.a.viewer_id, json=import_body)).status_code == 403
    for role_id in (world.a.viewer_id, world.a.member_id):
        assert (await world.request("POST", path + "/archive", role_id)).status_code == 403
        assert (await world.request("POST", path + "/restore", role_id)).status_code == 403
        assert (await world.request("DELETE", path, role_id)).status_code == 403
    assert (await world.request("GET", path, world.a.viewer_id)).status_code == 200
    assert (await world.request("POST", base(world.a), world.a.member_id, json=body)).status_code == 200
    assert (await world.request("PUT", path, world.a.member_id, json=body)).status_code == 200


async def test_another_orgs_items_are_never_visible_or_writable(world):
    mine = await make(world, world.a, name="Org A secret", sku="SECRET")
    path = f"{base(world.b)}/{mine['id']}"
    assert (await world.request("GET", path, world.b.owner_id)).status_code == 404
    assert (await world.request("PUT", path, world.b.owner_id, json={"name": "hijack", "price_minor": 1})).status_code == 404
    assert (await world.request("POST", path + "/archive", world.b.owner_id)).status_code == 404
    assert (await world.request("POST", path + "/restore", world.b.owner_id)).status_code == 404
    assert (await world.request("DELETE", path, world.b.owner_id)).status_code == 404
    listing = (await world.request("GET", base(world.b) + "?q=secret", world.b.owner_id)).json()
    assert listing["data"] == [] and "Org A secret" not in str(listing)
    assert "SECRET" not in str((await world.request("GET", base(world.b), world.b.owner_id)).json())
    untouched = await world.db.one("SELECT name, archived_at FROM items WHERE id = ?", [mine["id"]])
    assert untouched["name"] == "Org A secret" and untouched["archived_at"] is None
    assert (await world.request("GET", f"{base(world.a)}/{mine['id']}", world.b.owner_id)).status_code in (403, 404)


async def test_every_route_needs_the_price_book_module(world):
    item = await make(world, world.a, name="Gated")
    await set_module(world, world.a, "price_book", False)
    for method, suffix, body in (
        ("GET", "", None), ("GET", "/categories", None), ("GET", "/suggest-sku", None), ("POST", "", {"name": "x", "price_minor": 1}),
        ("POST", "/import", {"rows": [{"name": "x", "price_minor": 1}]}), ("GET", f"/{item['id']}", None),
        ("PUT", f"/{item['id']}", {"name": "x", "price_minor": 1}), ("POST", f"/{item['id']}/archive", None),
        ("POST", f"/{item['id']}/restore", None), ("DELETE", f"/{item['id']}", None),
    ):
        kwargs = {"json": body} if body is not None else {}
        response = await world.request(method, base(world.a) + suffix, world.a.owner_id, **kwargs)
        assert response.status_code == 403 and "price_book" in response.text, (method, suffix, response.status_code)


async def test_api_keys_cannot_use_the_item_routes_yet(world):
    response = await world.request_with_key("GET", base(world.a), world.a.api_key)
    assert response.status_code == 403


# ---------------------------------------------------------------- suggest-sku

async def suggest(world, org, role_id=None, **query):
    qs = "&".join(f"{k}={v}" for k, v in query.items())
    return await world.request("GET", base(org) + "/suggest-sku" + (f"?{qs}" if qs else ""), role_id or org.owner_id)


async def test_suggest_sku_prefix_comes_from_the_category(world):
    for category, prefix in (("Groceries", "GRO"), ("fruits %26 vegetables", "FRU"), ("  Ox", "OX"), ("12 Tools", "TOO"), ("Meat %26 Fish", "MEA")):
        response = await suggest(world, world.a, category=category)
        assert response.status_code == 200, response.text
        assert response.json() == {"sku": f"{prefix}-0001"}


async def test_suggest_sku_defaults_to_itm_without_a_usable_category(world):
    for query in ({}, {"category": ""}, {"category": "123"}, {"category": "%26%26"}, {"name": "Rice"}):
        response = await suggest(world, world.a, **query)
        assert response.status_code == 200, response.text
        assert response.json() == {"sku": "ITM-0001"}


async def test_suggest_sku_continues_after_the_highest_used_number_and_never_returns_an_existing_sku(world):
    await make(world, world.a, name="One", sku="GRO-0001")
    await make(world, world.a, name="Five", sku="gro-0005")                   # lower case still counts
    await make(world, world.a, name="Other prefix", sku="BEV-0099")
    await make(world, world.a, name="Not numeric", sku="GRO-ABC")
    await make(world, world.a, name="No dash", sku="GRO7")
    assert (await suggest(world, world.a, category="Groceries")).json() == {"sku": "GRO-0006"}
    assert (await suggest(world, world.a, category="Beverages")).json() == {"sku": "BEV-0100"}
    assert (await suggest(world, world.a, category="Dairy")).json() == {"sku": "DAI-0001"}
    # Archived items keep their SKU, so the number is not reused.
    archived = await make(world, world.a, name="Archived", sku="GRO-0010")
    assert (await world.request("POST", f"{base(world.a)}/{archived['id']}/archive", world.a.owner_id)).status_code == 200
    got = (await suggest(world, world.a, category="Groceries")).json()["sku"]
    assert got == "GRO-0011"
    # The suggestion is free: using it succeeds, and the next one moves on.
    await make(world, world.a, name="Uses suggestion", sku=got)
    assert (await suggest(world, world.a, category="Groceries")).json() == {"sku": "GRO-0012"}


async def test_suggest_sku_writes_nothing_and_ignores_another_orgs_skus(world):
    await make(world, world.b, name="Org B", sku="GRO-0042")
    before = await world.db.one("SELECT COUNT(*) AS n FROM items")
    events = await world.db.one("SELECT COUNT(*) AS n FROM events")
    assert (await suggest(world, world.a, category="Groceries")).json() == {"sku": "GRO-0001"}
    assert (await suggest(world, world.b, category="Groceries")).json() == {"sku": "GRO-0043"}
    assert (await world.db.one("SELECT COUNT(*) AS n FROM items"))["n"] == before["n"]
    assert (await world.db.one("SELECT COUNT(*) AS n FROM events"))["n"] == events["n"]


async def test_suggest_sku_is_readable_by_viewers_and_is_not_parsed_as_an_item_id(world):
    response = await suggest(world, world.a, world.a.viewer_id, category="Toys")
    assert response.status_code == 200 and response.json() == {"sku": "TOY-0001"}
    assert "id" not in response.json()
    assert (await suggest(world, world.a, world.a.viewer_id, category="x" * 101)).status_code == 422
