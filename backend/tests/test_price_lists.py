"""Price lists: CRUD, roles, name uniqueness, per-list prices with fallback to the base price, atomic bulk upsert, price resolution on
GET /items, customer default lists, delete guards, events, tenancy and module gating."""
from __future__ import annotations

import json

import pytest
import pytest_asyncio

from app import price_lists as price_lists_module

NAME_TAKEN = "A price list with this name already exists"
ARCHIVED_READONLY = "This price list is archived; restore it to change its prices"
NOT_ASSIGNABLE = "An archived price list cannot be assigned to a customer"
IN_USE = "This price list is assigned to customers; unassign them or archive it instead"


async def _trim(world):
    """The shared world also seeds a stock-tracked item per org; keep each org to its plain price-book item (`retail_item_id`, base
    price 2500, SKU `A-SKU-1`) so item counts in these tests are exact. The seeded list ("<tag> Wholesale") prices it at 2000."""
    for org in (world.a, world.b):
        await world.db.execute("DELETE FROM stock_movements WHERE org_id = ?", [org.org_id])
        await world.db.execute("DELETE FROM items WHERE org_id = ? AND id <> ?", [org.org_id, org.retail_item_id])
    return world


@pytest_asyncio.fixture
async def world(world):                                            # same name as the shared fixture: wraps it
    return await _trim(world)


@pytest_asyncio.fixture
async def tx_world(tx_world):
    return await _trim(tx_world)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


def lists_url(org) -> str:
    return base(org) + "/price-lists"


async def make_list(world, org=None, name="Staff", **fields) -> dict:
    org = org or world.a
    response = await world.request("POST", lists_url(org), org.owner_id, json={"name": name, **fields})
    assert response.status_code == 200, response.text
    return response.json()


async def make_item(world, org=None, **fields) -> dict:
    org = org or world.a
    response = await world.request("POST", base(org) + "/items", org.owner_id, json={"name": "Thing", "price_minor": 100, **fields})
    assert response.status_code == 200, response.text
    return response.json()


async def put_prices(world, list_id, rows, *, org=None, dry_run=False, user=None):
    org = org or world.a
    return await world.request("PUT", f"{lists_url(org)}/{list_id}/items", user or org.owner_id, json={"rows": rows, "dry_run": dry_run})


async def list_rows(world, list_id, org=None, **query) -> dict:
    org = org or world.a
    response = await world.request("GET", f"{lists_url(org)}/{list_id}/items", org.viewer_id, params=query)
    assert response.status_code == 200, response.text
    return response.json()


async def assign(world, client_id, price_list_id, *, org=None, user=None):
    org = org or world.a
    return await world.request("PUT", f"{base(org)}/customer-accounts/{client_id}/price-list", user or org.owner_id,
                               json={"price_list_id": price_list_id})


async def set_module(world, org, module_id, enabled):
    await world.db.execute("UPDATE org_modules SET enabled = ? WHERE org_id = ? AND module_id = ?", [1 if enabled else 0, org.org_id, module_id])


async def count(world, table, org=None) -> int:
    org = org or world.a
    return int((await world.db.one(f"SELECT COUNT(*) AS n FROM {table} WHERE org_id = ?", [org.org_id]))["n"])


async def events_since(world, before):
    return await world.db.query("SELECT event_type, entity_type, entity_id, payload_json FROM events WHERE id > ? ORDER BY id", [before])


async def last_event_id(world) -> int:
    return int((await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"])


# ---------------------------------------------------------------- CRUD

async def test_create_returns_the_contract_shape(world):
    created = await make_list(world, name="  Staff  ", description="  For staff  ")
    assert set(created) == {"id", "name", "description", "archived_at", "item_count", "assigned_customer_count", "meta_json", "created_at", "updated_at"}
    assert created["name"] == "Staff" and created["description"] == "For staff"
    assert created["archived_at"] is None and created["item_count"] == 0 and created["assigned_customer_count"] == 0
    assert created["meta_json"] == {}
    got = await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.viewer_id)
    assert got.status_code == 200 and got.json() == created


async def test_the_seeded_list_has_its_counts(world):
    got = (await world.request("GET", f"{lists_url(world.a)}/{world.a.price_list_id}", world.a.viewer_id)).json()
    assert got["name"] == "A Wholesale" and got["item_count"] == 1 and got["assigned_customer_count"] == 0


async def test_update_renames_and_replaces_description_and_meta(world):
    created = await make_list(world, name="Staff", description="old", meta_json={"a": 1})
    response = await world.request("PUT", f"{lists_url(world.a)}/{created['id']}", world.a.admin_id,
                                   json={"name": "Employees", "description": "new"})
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["name"] == "Employees" and updated["description"] == "new" and updated["meta_json"] == {}
    assert updated["id"] == created["id"]


async def test_missing_list_is_404_everywhere(world):
    url = lists_url(world.a) + "/999999"
    for method, suffix, body in (("GET", "", None), ("PUT", "", {"name": "x"}), ("POST", "/archive", None), ("POST", "/restore", None),
                                 ("DELETE", "", None), ("GET", "/items", None), ("PUT", "/items", {"rows": [{"item_id": 1, "price_minor": 1}]})):
        response = await world.request(method, url + suffix, world.a.owner_id, **({"json": body} if body is not None else {}))
        assert response.status_code == 404, (method, suffix, response.text)
        assert response.json()["detail"] == "Resource not found"


@pytest.mark.parametrize("body", [
    {},
    {"name": ""},
    {"name": "   "},
    {"name": "x" * 101},
    {"name": "A", "description": "d" * 501},
    {"name": "A", "surprise": True},
])
async def test_invalid_payloads_are_422(world, body):
    before = await count(world, "price_lists")
    response = await world.request("POST", lists_url(world.a), world.a.owner_id, json=body)
    assert response.status_code == 422, response.text
    assert await count(world, "price_lists") == before


async def test_list_is_paged_filtered_and_hides_archived_by_default(world):
    for name in ("Retail", "Staff", "Zeta"):
        await make_list(world, name=name)
    staff = (await world.request("GET", lists_url(world.a), world.a.viewer_id, params={"q": "sta"})).json()
    assert [r["name"] for r in staff["data"]] == ["Staff"] and staff["total"] == 1
    page = (await world.request("GET", lists_url(world.a), world.a.viewer_id, params={"limit": 2, "offset": 1})).json()
    assert page["total"] == 4 and page["limit"] == 2 and page["offset"] == 1
    assert [r["name"] for r in page["data"]] == ["Retail", "Staff"]                      # A Wholesale, Retail, Staff, Zeta by name
    retail = next(r for r in (await world.request("GET", lists_url(world.a), world.a.viewer_id)).json()["data"] if r["name"] == "Retail")
    await world.request("POST", f"{lists_url(world.a)}/{retail['id']}/archive", world.a.admin_id)
    active = (await world.request("GET", lists_url(world.a), world.a.viewer_id)).json()
    everything = (await world.request("GET", lists_url(world.a), world.a.viewer_id, params={"include_archived": "true"})).json()
    assert active["total"] == 3 and "Retail" not in [r["name"] for r in active["data"]]
    assert everything["total"] == 4 and everything["data"][-1]["name"] == "Retail"          # archived sort last
    assert everything["data"][-1]["archived_at"] is not None


async def test_lists_of_one_org_are_invisible_to_another(world):
    mine = (await world.request("GET", lists_url(world.b), world.b.owner_id)).json()
    assert [r["name"] for r in mine["data"]] == ["B Wholesale"]


# ---------------------------------------------------------------- roles

async def test_viewer_reads_member_edits_prices_only_admin_manages_lists(world):
    created = await make_list(world, name="Staff")
    lid = created["id"]
    viewer, member, admin = world.a.viewer_id, world.a.member_id, world.a.admin_id
    for path in ("", f"/{lid}", f"/{lid}/items", "/assignments"):
        assert (await world.request("GET", lists_url(world.a) + path, viewer)).status_code == 200, path
    row = [{"item_id": world.a.retail_item_id, "price_minor": 1900}]
    assert (await put_prices(world, lid, row, user=viewer)).status_code == 403
    assert (await put_prices(world, lid, row, user=member)).status_code == 200
    for method, path, body in (("POST", "", {"name": "Nope"}), ("PUT", f"/{lid}", {"name": "Nope"}), ("POST", f"/{lid}/archive", None),
                               ("POST", f"/{lid}/restore", None), ("DELETE", f"/{lid}", None)):
        for who in (viewer, member):
            response = await world.request(method, lists_url(world.a) + path, who, **({"json": body} if body else {}))
            assert response.status_code == 403, (method, path, who, response.text)
    assert (await world.request("POST", f"{lists_url(world.a)}/{lid}/archive", admin)).status_code == 200
    assert (await world.request("DELETE", f"{lists_url(world.a)}/{lid}", admin)).status_code == 204


async def test_price_lists_are_not_reachable_with_an_api_key(world):
    response = await world.request_with_key("GET", lists_url(world.a), world.a.api_key)
    assert response.status_code == 403


# ---------------------------------------------------------------- uniqueness

async def test_name_is_unique_per_org_case_insensitively(world):
    await make_list(world, name="Staff")
    response = await world.request("POST", lists_url(world.a), world.a.owner_id, json={"name": " sTAFF "})
    assert response.status_code == 409 and response.json()["detail"] == NAME_TAKEN
    other_org = await world.request("POST", lists_url(world.b), world.b.owner_id, json={"name": "staff"})
    assert other_org.status_code == 200                                                    # another org may reuse the name


async def test_renaming_into_an_existing_name_is_409_but_to_itself_is_fine(world):
    one = await make_list(world, name="One")
    await make_list(world, name="Two")
    clash = await world.request("PUT", f"{lists_url(world.a)}/{one['id']}", world.a.owner_id, json={"name": "TWO"})
    assert clash.status_code == 409 and clash.json()["detail"] == NAME_TAKEN
    same = await world.request("PUT", f"{lists_url(world.a)}/{one['id']}", world.a.owner_id, json={"name": "ONE", "description": "x"})
    assert same.status_code == 200 and same.json()["name"] == "ONE"


async def test_an_archived_lists_name_is_free_but_restore_rechecks_it(world):
    first = await make_list(world, name="Staff")
    await world.request("POST", f"{lists_url(world.a)}/{first['id']}/archive", world.a.owner_id)
    second = await make_list(world, name="staff")                                          # name of an archived list is reusable
    restore = await world.request("POST", f"{lists_url(world.a)}/{first['id']}/restore", world.a.owner_id)
    assert restore.status_code == 409 and restore.json()["detail"] == NAME_TAKEN
    await world.request("PUT", f"{lists_url(world.a)}/{second['id']}", world.a.owner_id, json={"name": "Staff 2"})
    restore = await world.request("POST", f"{lists_url(world.a)}/{first['id']}/restore", world.a.owner_id)
    assert restore.status_code == 200 and restore.json()["archived_at"] is None


async def test_archive_and_restore_are_idempotent(world):
    created = await make_list(world)
    url = f"{lists_url(world.a)}/{created['id']}"
    first = (await world.request("POST", url + "/archive", world.a.owner_id)).json()
    again = (await world.request("POST", url + "/archive", world.a.owner_id)).json()
    assert first["archived_at"] is not None and again["archived_at"] == first["archived_at"]
    restored = (await world.request("POST", url + "/restore", world.a.owner_id)).json()
    assert restored["archived_at"] is None
    assert (await world.request("POST", url + "/restore", world.a.owner_id)).status_code == 200


# ---------------------------------------------------------------- prices and fallback

async def test_list_items_show_the_base_price_until_a_price_is_set(world):
    created = await make_list(world)
    other = await make_item(world, name="Banana", sku="BAN-1", price_minor=300, category="Fruit")
    rows = await list_rows(world, created["id"])
    assert rows["total"] == 2 and rows["limit"] == 50 and rows["offset"] == 0
    widget, banana = rows["data"]                                                          # ordered by name
    assert set(banana) == {"item_id", "name", "sku", "barcode", "unit", "category", "archived_at", "base_price_minor", "price_minor",
                           "effective_price_minor", "source"}
    assert banana["item_id"] == other["id"] and banana["base_price_minor"] == 300 and banana["price_minor"] is None
    assert banana["effective_price_minor"] == 300 and banana["source"] == "base"
    assert widget["item_id"] == world.a.retail_item_id and widget["source"] == "base" and widget["effective_price_minor"] == 2500


async def test_override_then_remove_returns_to_the_base_price(world):
    created = await make_list(world)
    item = world.a.retail_item_id
    assert (await put_prices(world, created["id"], [{"item_id": item, "price_minor": 2100}])).status_code == 200
    row = (await list_rows(world, created["id"]))["data"][0]
    assert (row["price_minor"], row["effective_price_minor"], row["source"], row["base_price_minor"]) == (2100, 2100, "list", 2500)
    assert (await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.viewer_id)).json()["item_count"] == 1
    assert (await put_prices(world, created["id"], [{"item_id": item, "price_minor": None}])).status_code == 200
    row = (await list_rows(world, created["id"]))["data"][0]
    assert (row["price_minor"], row["effective_price_minor"], row["source"]) == (None, 2500, "base")
    assert await count(world, "price_list_items") == 1                                     # only the seeded list's row remains
    assert (await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.viewer_id)).json()["item_count"] == 0


async def test_a_price_may_be_zero_and_may_differ_from_the_base_either_way(world):
    created = await make_list(world)
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 0}])
    row = (await list_rows(world, created["id"]))["data"][0]
    assert row["price_minor"] == 0 and row["effective_price_minor"] == 0 and row["source"] == "list"   # 0 is a price, not "unset"
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 9000}])
    assert (await list_rows(world, created["id"]))["data"][0]["effective_price_minor"] == 9000


async def test_a_base_price_change_flows_through_to_items_without_an_override(world):
    created = await make_list(world)
    other = await make_item(world, name="Banana", price_minor=300)
    await world.request("PUT", f"{base(world.a)}/items/{other['id']}", world.a.owner_id, json={"name": "Banana", "price_minor": 350})
    row = next(r for r in (await list_rows(world, created["id"]))["data"] if r["item_id"] == other["id"])
    assert row["effective_price_minor"] == 350 and row["source"] == "base"


async def test_list_items_filters_and_paging(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea", sku="TEA-1", barcode="111", category="Drinks")
    await make_item(world, name="Coffee", sku="COF-1", category="Drinks")
    await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": 90}])
    assert (await list_rows(world, created["id"], q="tea"))["total"] == 1
    assert (await list_rows(world, created["id"], q="111"))["data"][0]["item_id"] == tea["id"]
    assert (await list_rows(world, created["id"], category="Drinks"))["total"] == 2
    only = await list_rows(world, created["id"], only_overridden="true")
    assert only["total"] == 1 and only["data"][0]["item_id"] == tea["id"]
    page = await list_rows(world, created["id"], limit=1, offset=1)
    assert page["total"] == 3 and len(page["data"]) == 1 and page["data"][0]["name"] == "Coffee"
    assert (await world.request("GET", f"{lists_url(world.a)}/{created['id']}/items", world.a.viewer_id, params={"limit": 0})).status_code == 422


async def test_archived_items_are_hidden_but_keep_their_price(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea")
    await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": 90}])
    await world.request("POST", f"{base(world.a)}/items/{tea['id']}/archive", world.a.owner_id)
    assert [r["item_id"] for r in (await list_rows(world, created["id"]))["data"]] == [world.a.retail_item_id]
    archived = await list_rows(world, created["id"], archived="true")
    assert archived["total"] == 1 and archived["data"][0]["price_minor"] == 90
    assert (await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.viewer_id)).json()["item_count"] == 0   # active items only
    await world.request("POST", f"{base(world.a)}/items/{tea['id']}/restore", world.a.owner_id)
    assert (await list_rows(world, created["id"], only_overridden="true"))["data"][0]["price_minor"] == 90


async def test_deleting_an_item_removes_its_prices_but_a_refused_delete_keeps_them(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea")
    stocked = await make_item(world, name="Stocked", track_stock=True)
    await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": 90}, {"item_id": stocked["id"], "price_minor": 80}])
    await world.db.execute(
        "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, 1000, 'opening', '2026-01-01')",
        [world.a.org_id, stocked["id"]])
    assert (await world.request("DELETE", f"{base(world.a)}/items/{stocked['id']}", world.a.owner_id)).status_code == 409
    assert await count(world, "price_list_items") == 3                                     # seeded + tea + stocked: nothing went
    assert (await world.request("DELETE", f"{base(world.a)}/items/{tea['id']}", world.a.owner_id)).status_code == 204
    left = await world.db.query("SELECT item_id FROM price_list_items WHERE org_id = ? AND price_list_id = ?", [world.a.org_id, created["id"]])
    assert [r["item_id"] for r in left] == [stocked["id"]]


async def test_item_edits_never_touch_list_prices(world):
    item = world.a.retail_item_id
    await world.request("PUT", f"{base(world.a)}/items/{item}", world.a.owner_id, json={"name": "Widget", "price_minor": 2700})
    row = (await list_rows(world, world.a.price_list_id))["data"][0]
    assert row["price_minor"] == 2000 and row["base_price_minor"] == 2700


# ---------------------------------------------------------------- bulk upsert

async def test_bulk_upsert_reports_every_action_and_commits(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea", sku="TEA-1", price_minor=100)
    coffee = await make_item(world, name="Coffee", sku="COF-1", price_minor=200)
    cocoa = await make_item(world, name="Cocoa", sku="COC-1", price_minor=300)
    await put_prices(world, created["id"], [{"item_id": coffee["id"], "price_minor": 150}, {"item_id": cocoa["id"], "price_minor": 250}])
    rows = [
        {"item_id": tea["id"], "price_minor": 90},          # create
        {"sku": "cof-1", "price_minor": 140},               # update, SKU matched case-insensitively
        {"item_id": cocoa["id"], "price_minor": None},      # remove
        {"item_id": world.a.retail_item_id, "price_minor": None},   # nothing to remove
    ]
    response = await put_prices(world, created["id"], rows)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is False and (report["created"], report["updated"], report["removed"], report["unchanged"]) == (1, 1, 1, 1)
    assert report["errors"] == []
    assert [(r["index"], r["action"], r["item_id"]) for r in report["results"]] == [
        (0, "create", tea["id"]), (1, "update", coffee["id"]), (2, "remove", cocoa["id"]), (3, "unchanged", world.a.retail_item_id)]
    prices = {r["item_id"]: r["price_minor"] for r in (await list_rows(world, created["id"], only_overridden="true"))["data"]}
    assert prices == {tea["id"]: 90, coffee["id"]: 140}
    again = (await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": 90}])).json()
    assert (again["created"], again["updated"], again["removed"], again["unchanged"]) == (0, 0, 0, 1)


async def test_sku_matching_is_case_insensitive_and_trimmed(world):
    created = await make_list(world)
    response = await put_prices(world, created["id"], [{"sku": "  a-sku-1 ", "price_minor": 1234}])
    assert response.status_code == 200, response.text
    assert response.json()["results"][0]["item_id"] == world.a.retail_item_id
    assert (await list_rows(world, created["id"]))["data"][0]["price_minor"] == 1234


async def test_dry_run_validates_but_writes_nothing(world):
    created = await make_list(world)
    before_prices, before_events = await count(world, "price_list_items"), await last_event_id(world)
    updated_at = (await world.db.one("SELECT updated_at FROM price_lists WHERE id = ?", [created["id"]]))["updated_at"]
    response = await put_prices(world, created["id"], [
        {"item_id": world.a.retail_item_id, "price_minor": 1}, {"sku": "NOPE", "price_minor": 1}, {"item_id": 999999, "price_minor": 1},
        {"item_id": world.a.retail_item_id, "price_minor": 2}], dry_run=True)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is True and (report["created"], report["updated"], report["removed"], report["unchanged"]) == (1, 0, 0, 0)
    assert [(e["index"], e["field"], e["message"]) for e in report["errors"]] == [
        (1, "sku", "Unknown SKU"), (2, "item_id", "Unknown item"), (3, "item_id", "Duplicate row for this item (also row 0)")]
    assert [r["action"] for r in report["results"]] == ["create", "error", "error", "error"]
    assert await count(world, "price_list_items") == before_prices
    assert await events_since(world, before_events) == []
    assert (await world.db.one("SELECT updated_at FROM price_lists WHERE id = ?", [created["id"]]))["updated_at"] == updated_at


async def test_dry_run_is_the_default(world):
    created = await make_list(world)
    response = await world.request("PUT", f"{lists_url(world.a)}/{created['id']}/items", world.a.owner_id,
                                   json={"rows": [{"item_id": world.a.retail_item_id, "price_minor": 5}]})
    assert response.status_code == 200 and response.json()["dry_run"] is True and response.json()["created"] == 1
    assert (await list_rows(world, created["id"], only_overridden="true"))["total"] == 0


async def test_one_bad_row_rejects_the_whole_batch_and_nothing_is_written(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea", sku="TEA-1")
    before_events = await last_event_id(world)
    response = await put_prices(world, created["id"], [
        {"item_id": world.a.retail_item_id, "price_minor": 100},
        {"item_id": tea["id"], "price_minor": -5},
        {"sku": "MISSING", "price_minor": 1},
        {"item_id": tea["id"], "sku": "TEA-1", "price_minor": 1},
        {"price_minor": 1},
        {"item_id": tea["id"]},
        {"item_id": tea["id"], "price_minor": 1.5},
        {"item_id": tea["id"], "price_minor": 1, "colour": "red"},
    ])
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["dry_run"] is False and detail["created"] == 1                       # the valid row is reported, not written
    by_index = {}
    for error in detail["errors"]:
        by_index.setdefault(error["index"], []).append(error["field"])
    assert sorted(by_index) == [1, 2, 3, 4, 5, 6, 7]
    assert by_index[1] == ["price_minor"] and by_index[2] == ["sku"] and by_index[3] == ["sku"]
    assert by_index[4] == ["item_id"] and by_index[5] == ["price_minor"] and by_index[6] == ["price_minor"]
    assert [r["action"] for r in detail["results"]][0] == "create" and detail["results"][1]["action"] == "error"
    assert (await list_rows(world, created["id"], only_overridden="true"))["total"] == 0
    assert await events_since(world, before_events) == []


async def test_row_errors_for_an_archived_item_and_for_missing_or_both_identifiers(world):
    created = await make_list(world)
    tea = await make_item(world, name="Tea", sku="TEA-1")
    await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": 90}])
    await world.request("POST", f"{base(world.a)}/items/{tea['id']}/archive", world.a.owner_id)
    report = (await put_prices(world, created["id"], [
        {"item_id": tea["id"], "price_minor": 95},                      # setting a price on an archived item
        {"item_id": tea["id"], "price_minor": None},                    # (duplicate of row 0)
        {"sku": "A-SKU-1", "item_id": world.a.retail_item_id, "price_minor": 1},
        {"price_minor": None},
    ], dry_run=True)).json()
    messages = {e["index"]: e["message"] for e in report["errors"]}
    assert messages[0] == "Item is archived" and messages[1].startswith("Duplicate row for this item")
    assert messages[2] == "Give either item_id or sku, not both" and messages[3] == "Give an item_id or a sku"
    removal = await put_prices(world, created["id"], [{"item_id": tea["id"], "price_minor": None}])      # clean-up of an archived item is allowed
    assert removal.status_code == 200 and removal.json()["removed"] == 1


async def test_ids_of_another_org_are_unknown_items(world):
    created = await make_list(world)
    foreign = await world.db.one("SELECT id, sku FROM items WHERE org_id = ? AND id <> ?", [world.b.org_id, world.b.retail_item_id])
    other = world.b.retail_item_id
    report = (await put_prices(world, created["id"], [{"item_id": other, "price_minor": 1}, {"sku": "B-SKU-1", "price_minor": 1}], dry_run=True)).json()
    assert [(e["index"], e["message"]) for e in report["errors"]] == [(0, "Unknown item"), (1, "Unknown SKU")]
    assert foreign is None


async def test_the_row_cap_is_500(world):
    created = await make_list(world)
    too_many = [{"sku": f"X-{i}", "price_minor": 1} for i in range(501)]
    assert (await put_prices(world, created["id"], too_many)).status_code == 422
    exactly = (await put_prices(world, created["id"], too_many[:500], dry_run=True)).json()
    assert len(exactly["errors"]) == 500 and len(exactly["results"]) == 500                # accepted, every row unknown
    assert (await put_prices(world, created["id"], [])).status_code == 422


async def test_five_hundred_prices_commit_in_one_batch(world):
    created = await make_list(world)
    await world.db.execute("DELETE FROM price_list_items WHERE org_id = ?", [world.a.org_id])
    for start in range(0, 500, 100):
        await world.db.batch([("INSERT INTO items (org_id, name, sku, price_minor) VALUES (?, ?, ?, 1000)", [world.a.org_id, f"Bulk {i}", f"BULK-{i}"])
                              for i in range(start, start + 100)])
    rows = [{"sku": f"bulk-{i}", "price_minor": 500 + i} for i in range(500)]
    response = await put_prices(world, created["id"], rows)
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 500
    assert await count(world, "price_list_items") == 500
    again = (await put_prices(world, created["id"], [{**r, "price_minor": r["price_minor"] + 1} for r in rows])).json()
    assert again["updated"] == 500 and again["created"] == 0
    assert await count(world, "price_list_items") == 500


async def test_bulk_upsert_commits_in_a_transactional_database(tx_world):
    world = tx_world
    created = await make_list(world)
    response = await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 7}])
    assert response.status_code == 200, response.text
    assert (await list_rows(world, created["id"]))["data"][0]["price_minor"] == 7


async def test_an_archived_list_cannot_be_priced_until_restored(world):
    created = await make_list(world)
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1900}])
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/archive", world.a.owner_id)
    row = [{"item_id": world.a.retail_item_id, "price_minor": 1800}]
    for dry_run in (True, False):
        response = await put_prices(world, created["id"], row, dry_run=dry_run)
        assert response.status_code == 409 and response.json()["detail"] == ARCHIVED_READONLY
    assert (await list_rows(world, created["id"]))["data"][0]["price_minor"] == 1900            # still readable, unchanged
    renamed = await world.request("PUT", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id, json={"name": "Staff (old)"})
    assert renamed.status_code == 200
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/restore", world.a.owner_id)
    assert (await put_prices(world, created["id"], row)).status_code == 200


async def test_a_price_update_touches_the_lists_updated_at_and_nothing_else_does_not(world):
    created = await make_list(world)
    await world.db.execute("UPDATE price_lists SET updated_at = '2000-01-01 00:00:00' WHERE id = ?", [created["id"]])
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": None}])      # nothing to change
    assert (await world.db.one("SELECT updated_at FROM price_lists WHERE id = ?", [created["id"]]))["updated_at"] == "2000-01-01 00:00:00"
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 5}])
    assert (await world.db.one("SELECT updated_at FROM price_lists WHERE id = ?", [created["id"]]))["updated_at"] != "2000-01-01 00:00:00"


# ---------------------------------------------------------------- price resolution on GET /items

WIDGET = {"name": "A Widget", "sku": "A-SKU-1", "barcode": "A-BAR-1", "unit": "each", "category": "Goods", "price_minor": 2500,
          "cost_price_minor": None, "tax_rate": None, "track_stock": False, "reorder_level_milli": None, "archived_at": None,
          "stock_on_hand_milli": None, "meta_json": {}}


async def test_get_items_without_price_params_is_exactly_the_old_shape(world):
    first = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id)).json()
    (item,) = first["data"]
    stamps = {k: item[k] for k in ("id", "created_at", "updated_at")}
    assert item == {**WIDGET, **stamps}                                            # no effective_price_minor / price_source / price_list_id
    assert {k: first[k] for k in ("total", "limit", "offset")} == {"total": 1, "limit": 50, "offset": 0}
    # creating lists, prices and assignments changes nothing about a plain response
    created = await make_list(world)
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1}])
    await assign(world, world.a.client_id, created["id"])
    assert (await world.request("GET", base(world.a) + "/items", world.a.viewer_id)).json() == first
    single = (await world.request("GET", f"{base(world.a)}/items/{world.a.retail_item_id}", world.a.viewer_id)).json()
    assert single == {**WIDGET, **stamps}


async def test_resolution_by_price_list_id(world):
    other = await make_item(world, name="Banana", sku="BAN-1", price_minor=300)
    page = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={"price_list_id": world.a.price_list_id})).json()
    by_name = {i["name"]: i for i in page["data"]}
    widget, banana = by_name["A Widget"], by_name["Banana"]
    assert (widget["price_minor"], widget["effective_price_minor"], widget["price_source"], widget["price_list_id"]) == (2500, 2000, "list", world.a.price_list_id)
    assert (banana["price_minor"], banana["effective_price_minor"], banana["price_source"], banana["price_list_id"]) == (300, 300, "base", world.a.price_list_id)
    assert banana["id"] == other["id"]
    assert set(widget) == set(WIDGET) | {"id", "created_at", "updated_at", "effective_price_minor", "price_source", "price_list_id"}


async def test_resolution_by_customer_uses_the_customers_default_list(world):
    await assign(world, world.a.client_id, world.a.price_list_id)
    page = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={"client_id": world.a.client_id})).json()
    (item,) = page["data"]
    assert (item["effective_price_minor"], item["price_source"], item["price_list_id"]) == (2000, "list", world.a.price_list_id)


async def test_a_customer_without_a_list_resolves_to_base_prices(world):
    (item,) = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={"client_id": world.a.client_id})).json()["data"]
    assert (item["effective_price_minor"], item["price_source"], item["price_list_id"]) == (2500, "base", None)


async def test_an_explicit_list_overrides_the_customers_list(world):
    mine = await make_list(world, name="Staff")
    await put_prices(world, mine["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1500}])
    await assign(world, world.a.client_id, world.a.price_list_id)
    params = {"client_id": world.a.client_id, "price_list_id": mine["id"]}
    (item,) = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params=params)).json()["data"]
    assert (item["effective_price_minor"], item["price_list_id"]) == (1500, mine["id"])


async def test_an_archived_list_is_ignored_for_resolution(world):
    await assign(world, world.a.client_id, world.a.price_list_id)
    await world.request("POST", f"{lists_url(world.a)}/{world.a.price_list_id}/archive", world.a.owner_id)
    for params in ({"price_list_id": world.a.price_list_id}, {"client_id": world.a.client_id}):
        (item,) = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params=params)).json()["data"]
        assert (item["effective_price_minor"], item["price_source"], item["price_list_id"]) == (2500, "base", None), params
    assignment = (await world.request("GET", lists_url(world.a) + "/assignments", world.a.viewer_id, params={"client_id": world.a.client_id})).json()
    assert assignment["data"][0]["price_list_id"] == world.a.price_list_id               # the customer keeps the id ...
    assert assignment["data"][0]["price_list_archived"] is True                          # ... which now resolves to base
    await world.request("POST", f"{lists_url(world.a)}/{world.a.price_list_id}/restore", world.a.owner_id)
    (item,) = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={"client_id": world.a.client_id})).json()["data"]
    assert item["effective_price_minor"] == 2000


async def test_the_exact_sku_and_barcode_lookups_resolve_too(world):
    for lookup in ({"sku": "a-sku-1"}, {"barcode": "A-BAR-1"}):
        page = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={**lookup, "price_list_id": world.a.price_list_id})).json()
        assert page["total"] == 1 and page["data"][0]["effective_price_minor"] == 2000, lookup


async def test_a_single_item_resolves_too(world):
    url = f"{base(world.a)}/items/{world.a.retail_item_id}"
    item = (await world.request("GET", url, world.a.viewer_id, params={"price_list_id": world.a.price_list_id})).json()
    assert (item["effective_price_minor"], item["price_source"]) == (2000, "list")
    assert (await world.request("GET", url, world.a.viewer_id, params={"price_list_id": world.b.price_list_id})).status_code == 404


async def test_resolution_ids_of_another_org_or_missing_are_404(world):
    items = base(world.a) + "/items"
    for params in ({"price_list_id": world.b.price_list_id}, {"client_id": world.b.client_id}, {"price_list_id": 999999}, {"client_id": 999999}):
        response = await world.request("GET", items, world.a.viewer_id, params=params)
        assert response.status_code == 404 and response.json()["detail"] == "Resource not found", params
    assert (await world.request("GET", items, world.a.viewer_id, params={"price_list_id": 0})).status_code == 422


async def test_resolution_covers_a_whole_page_of_items(world):
    created = await make_list(world)
    await world.db.batch([("INSERT INTO items (org_id, name, sku, price_minor) VALUES (?, ?, ?, 1000)", [world.a.org_id, f"Bulk {i:03d}", f"B-{i}"])
                          for i in range(250)])
    await put_prices(world, created["id"], [{"sku": f"B-{i}", "price_minor": 10 + i} for i in range(0, 250, 2)])
    page = (await world.request("GET", base(world.a) + "/items", world.a.viewer_id, params={"price_list_id": created["id"], "limit": 200})).json()
    assert len(page["data"]) == 200
    for item in page["data"]:
        if item["sku"] and item["sku"].startswith("B-") and int(item["sku"][2:]) % 2 == 0:
            assert item["price_source"] == "list" and item["effective_price_minor"] == 10 + int(item["sku"][2:])
        else:
            assert item["price_source"] == "base" and item["effective_price_minor"] == item["price_minor"]


# ---------------------------------------------------------------- customers

async def test_assign_and_clear_a_customers_default_list(world):
    response = await assign(world, world.a.client_id, world.a.price_list_id, user=world.a.member_id)
    assert response.status_code == 200, response.text
    assert response.json() == {"client_id": world.a.client_id, "client_name": "A Client", "price_list_id": world.a.price_list_id,
                               "price_list_name": "A Wholesale", "price_list_archived": False}
    got = (await world.request("GET", f"{lists_url(world.a)}/{world.a.price_list_id}", world.a.viewer_id)).json()
    assert got["assigned_customer_count"] == 1
    cleared = await assign(world, world.a.client_id, None)
    assert cleared.status_code == 200
    assert cleared.json() == {"client_id": world.a.client_id, "client_name": "A Client", "price_list_id": None,
                              "price_list_name": None, "price_list_archived": False}
    assert (await world.request("GET", f"{lists_url(world.a)}/{world.a.price_list_id}", world.a.viewer_id)).json()["assigned_customer_count"] == 0


async def test_a_viewer_cannot_assign_and_the_key_is_required(world):
    assert (await assign(world, world.a.client_id, world.a.price_list_id, user=world.a.viewer_id)).status_code == 403
    url = f"{base(world.a)}/customer-accounts/{world.a.client_id}/price-list"
    for body in ({}, {"price_list_id": 0}, {"price_list_id": "x"}, {"price_list_id": 1, "extra": 1}):
        assert (await world.request("PUT", url, world.a.owner_id, json=body)).status_code == 422, body


async def test_assignment_validates_both_ids_against_the_org(world):
    other_list = await assign(world, world.a.client_id, world.b.price_list_id)
    other_client = await assign(world, world.b.client_id, world.a.price_list_id)
    missing_client = await assign(world, 999999, world.a.price_list_id)
    missing_list = await assign(world, world.a.client_id, 999999)
    assert [r.status_code for r in (other_list, other_client, missing_client, missing_list)] == [404, 404, 404, 404]
    assert (await world.db.one("SELECT price_list_id FROM clients WHERE id = ?", [world.a.client_id]))["price_list_id"] is None
    assert (await world.db.one("SELECT price_list_id FROM clients WHERE id = ?", [world.b.client_id]))["price_list_id"] is None


async def test_an_archived_list_cannot_be_assigned_but_can_be_cleared(world):
    created = await make_list(world)
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/archive", world.a.owner_id)
    response = await assign(world, world.a.client_id, created["id"])
    assert response.status_code == 409 and response.json()["detail"] == NOT_ASSIGNABLE
    await assign(world, world.a.client_id, world.a.price_list_id)
    await world.request("POST", f"{lists_url(world.a)}/{world.a.price_list_id}/archive", world.a.owner_id)
    assert (await assign(world, world.a.client_id, None)).status_code == 200


async def test_assignments_listing_filters_and_pages(world):
    other = await make_list(world, name="Staff")
    second = (await world.request("POST", base(world.a) + "/clients", world.a.owner_id, json={"name": "Zed Stores"})).json()
    third = (await world.request("POST", base(world.a) + "/clients", world.a.owner_id, json={"name": "Bob Cafe"})).json()
    await assign(world, world.a.client_id, world.a.price_list_id)
    await assign(world, second["id"], other["id"])
    url = lists_url(world.a) + "/assignments"
    everyone = (await world.request("GET", url, world.a.viewer_id)).json()
    assert [r["client_name"] for r in everyone["data"]] == ["A Client", "Zed Stores"] and everyone["total"] == 2   # customers without a list are left out
    assert everyone["limit"] == 50 and everyone["offset"] == 0
    only = (await world.request("GET", url, world.a.viewer_id, params={"price_list_id": other["id"]})).json()
    assert [r["client_id"] for r in only["data"]] == [second["id"]]
    searched = (await world.request("GET", url, world.a.viewer_id, params={"q": "zed"})).json()
    assert searched["total"] == 1
    single = (await world.request("GET", url, world.a.viewer_id, params={"client_id": third["id"]})).json()     # one customer, even with no list
    assert single["total"] == 1 and single["data"][0]["price_list_id"] is None and single["data"][0]["price_list_name"] is None
    page = (await world.request("GET", url, world.a.viewer_id, params={"limit": 1, "offset": 1})).json()
    assert page["total"] == 2 and [r["client_name"] for r in page["data"]] == ["Zed Stores"]
    for params in ({"client_id": world.b.client_id}, {"price_list_id": world.b.price_list_id}, {"client_id": 999999}):
        assert (await world.request("GET", url, world.a.viewer_id, params=params)).status_code == 404, params


async def test_the_assignment_survives_a_client_edit(world):
    """PUT /clients replaces meta_json wholesale, which is why the list lives in its own column."""
    await assign(world, world.a.client_id, world.a.price_list_id)
    edited = await world.request("PUT", f"{base(world.a)}/clients/{world.a.client_id}", world.a.owner_id,
                                 json={"name": "Renamed Client", "meta_json": {"anything": True}})
    assert edited.status_code == 200, edited.text
    assignment = (await world.request("GET", lists_url(world.a) + "/assignments", world.a.viewer_id, params={"client_id": world.a.client_id})).json()
    assert assignment["data"][0]["price_list_id"] == world.a.price_list_id and assignment["data"][0]["client_name"] == "Renamed Client"


# ---------------------------------------------------------------- delete

async def test_delete_is_refused_while_a_customer_uses_the_list(world):
    await assign(world, world.a.client_id, world.a.price_list_id)
    before_events = await last_event_id(world)
    response = await world.request("DELETE", f"{lists_url(world.a)}/{world.a.price_list_id}", world.a.owner_id)
    assert response.status_code == 409 and response.json()["detail"] == IN_USE
    assert await count(world, "price_lists") == 1 and await count(world, "price_list_items") == 1       # the list and its price stay
    assert await events_since(world, before_events) == []
    await assign(world, world.a.client_id, None)
    assert (await world.request("DELETE", f"{lists_url(world.a)}/{world.a.price_list_id}", world.a.owner_id)).status_code == 204


async def test_delete_removes_the_list_and_its_prices_only(world):
    created = await make_list(world)
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1}])
    other_org_rows = await count(world, "price_list_items", world.b)
    before_events = await last_event_id(world)
    assert (await world.request("DELETE", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id)).status_code == 204
    assert (await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id)).status_code == 404
    left = await world.db.query("SELECT price_list_id FROM price_list_items WHERE org_id = ?", [world.a.org_id])
    assert [r["price_list_id"] for r in left] == [world.a.price_list_id]
    assert await count(world, "price_list_items", world.b) == other_org_rows
    (event,) = await events_since(world, before_events)
    assert event["event_type"] == "price_list.deleted" and event["entity_id"] == created["id"]
    assert json.loads(event["payload_json"]) == {"name": "Staff", "prices": 1}
    assert (await world.request("DELETE", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id)).status_code == 404


async def test_an_archived_list_may_be_deleted_when_nobody_uses_it(world):
    created = await make_list(world)
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/archive", world.a.owner_id)
    assert (await world.request("DELETE", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id)).status_code == 204


async def test_deleting_a_customer_leaves_the_list_intact(world):
    created = await make_list(world)
    fresh = (await world.request("POST", base(world.a) + "/clients", world.a.owner_id, json={"name": "Temp"})).json()
    await assign(world, fresh["id"], created["id"])
    assert (await world.request("DELETE", f"{base(world.a)}/clients/{fresh['id']}", world.a.owner_id)).status_code in (204, 200)
    got = (await world.request("GET", f"{lists_url(world.a)}/{created['id']}", world.a.viewer_id)).json()
    assert got["assigned_customer_count"] == 0


# ---------------------------------------------------------------- events

async def test_every_write_records_its_event_with_counts_only(world):
    before = await last_event_id(world)
    created = await make_list(world, name="Staff")
    await world.request("PUT", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id, json={"name": "Staff 2"})
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1}, {"sku": "A-SKU-1", "price_minor": 1}], dry_run=True)
    await put_prices(world, created["id"], [{"item_id": world.a.retail_item_id, "price_minor": 1}])
    await assign(world, world.a.client_id, created["id"])
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/archive", world.a.owner_id)
    await world.request("POST", f"{lists_url(world.a)}/{created['id']}/restore", world.a.owner_id)
    await assign(world, world.a.client_id, None)
    await world.request("DELETE", f"{lists_url(world.a)}/{created['id']}", world.a.owner_id)
    events = await events_since(world, before)
    assert [e["event_type"] for e in events] == [
        "price_list.created", "price_list.updated", "price_list.items_updated", "price_list.customer_assigned",
        "price_list.archived", "price_list.restored", "price_list.customer_assigned", "price_list.deleted"]
    payloads = [json.loads(e["payload_json"]) for e in events]
    assert payloads[2] == {"created": 1, "updated": 0, "removed": 0, "unchanged": 0, "rows": 1}
    assert payloads[3] == {"price_list_id": created["id"], "previous_price_list_id": None}
    assert payloads[6] == {"price_list_id": None, "previous_price_list_id": created["id"]}
    assert (events[3]["entity_type"], events[3]["entity_id"]) == ("clients", world.a.client_id)
    assert (events[0]["entity_type"], events[0]["entity_id"]) == ("price_lists", created["id"])


async def test_failed_writes_leave_no_event(world):
    await make_list(world, name="Staff")
    before = await last_event_id(world)
    await world.request("POST", lists_url(world.a), world.a.owner_id, json={"name": "staff"})
    await world.request("DELETE", lists_url(world.a) + "/999999", world.a.owner_id)
    await assign(world, world.a.client_id, 999999)
    assert await events_since(world, before) == []


# ---------------------------------------------------------------- modules and tenancy

async def test_the_price_book_module_gates_every_route(world):
    await set_module(world, world.a, "price_book", False)
    created_urls = [("GET", lists_url(world.a)), ("GET", f"{lists_url(world.a)}/{world.a.price_list_id}/items"),
                    ("GET", lists_url(world.a) + "/assignments"), ("GET", base(world.a) + "/items")]
    for method, url in created_urls:
        response = await world.request(method, url, world.a.owner_id)
        assert response.status_code == 403 and "price_book" in response.text, url
    response = await assign(world, world.a.client_id, world.a.price_list_id)
    assert response.status_code == 403 and "price_book" in response.text


async def test_assigning_also_needs_the_customer_modules(world):
    for module_id in ("customer_accounts", "clients"):
        await set_module(world, world.a, module_id, False)
        response = await assign(world, world.a.client_id, world.a.price_list_id)
        assert response.status_code == 403 and module_id in response.text, module_id
        assert (await world.request("GET", lists_url(world.a), world.a.owner_id)).status_code == 200      # the lists themselves do not
        assert (await world.request("GET", base(world.a) + "/items", world.a.owner_id,
                                    params={"price_list_id": world.a.price_list_id})).status_code == 200
        await set_module(world, world.a, module_id, True)


async def test_another_orgs_owner_cannot_touch_this_orgs_lists(world):
    url = f"{lists_url(world.a)}/{world.a.price_list_id}"
    for method, suffix, body in (("GET", "", None), ("PUT", "", {"name": "x"}), ("POST", "/archive", None), ("DELETE", "", None),
                                 ("GET", "/items", None), ("PUT", "/items", {"rows": [{"item_id": 1, "price_minor": 1}]})):
        response = await world.request(method, url + suffix, world.b.owner_id, **({"json": body} if body else {}))
        assert response.status_code in (403, 404), (method, suffix)
        assert "A Wholesale" not in response.text
    assert (await world.request("GET", f"{lists_url(world.b)}/{world.a.price_list_id}", world.b.owner_id)).status_code == 404


async def test_the_org_export_and_purge_include_price_lists(world):
    export = (await world.request("GET", base(world.a) + "/export", world.a.owner_id)).json()
    assert [r["name"] for r in export["price_lists"]] == ["A Wholesale"] and len(export["price_list_items"]) == 1
    assert "B Wholesale" not in json.dumps(export)
    from app import tenant
    assert {"price_lists", "price_list_items"} <= set(tenant.ORG_TABLES)


async def test_migration_32_is_re_runnable_and_adds_the_customer_column(db):
    from app.migrations import migrate
    await db.execute("DELETE FROM schema_migrations WHERE version = 32")
    await migrate(db)                                           # the duplicate-column ALTER must be tolerated
    columns = {r["name"] for r in await db.query("PRAGMA table_info(clients)")}
    assert "price_list_id" in columns
    assert {r["name"] for r in await db.query("PRAGMA table_info(price_lists)")} >= {
        "id", "org_id", "name", "description", "archived_at", "meta_json", "created_at", "updated_at"}
    assert {r["name"] for r in await db.query("PRAGMA table_info(price_list_items)")} >= {
        "id", "org_id", "price_list_id", "item_id", "price_minor", "created_at", "updated_at"}
    assert (await db.one("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 32"))["n"] == 1


def test_the_module_is_importable_without_side_effects():
    assert price_lists_module.ITEMS_MAX_ROWS == 500
