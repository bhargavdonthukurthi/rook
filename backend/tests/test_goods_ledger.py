"""Goods held for customers: receive, release, derived balances, edit/delete rules, roles, tenancy, modules."""
from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from app import goods_ledger

GOODS = "/goods-ledger"


@pytest_asyncio.fixture(autouse=True)
async def _no_seeded_goods(world):
    """The shared world seeds one holding per org; these tests count rows, so they start from an empty ledger."""
    await world.db.execute("DELETE FROM goods_ledger_entries")
    await world.db.execute("DELETE FROM events WHERE event_type LIKE 'goods.%'")


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def receive(world, *, qty=10_000, org=None, user=None, client_id=None, **extra):
    org = org or world.a
    body = {"client_id": client_id or org.client_id, "description": "Basmati rice sack", "quantity_milli": qty, "unit": "kg", **extra}
    return await world.request("POST", base(org) + GOODS + "/receipts", user or org.member_id, json=body)


async def release(world, entry_id, qty, *, org=None, user=None, **extra):
    org = org or world.a
    return await world.request(
        "POST", base(org) + f"{GOODS}/{entry_id}/releases", user or org.member_id, json={"quantity_milli": qty, **extra})


async def listing(world, org=None, user=None, **query):
    org = org or world.a
    qs = "&".join(f"{k}={v}" for k, v in query.items())
    return await world.request("GET", base(org) + GOODS + (f"?{qs}" if qs else ""), user or org.viewer_id)


async def events(world, event_type):
    return await world.db.query("SELECT * FROM events WHERE event_type = ? ORDER BY id", [event_type])


# ------------------------------------------------------------------ receive

async def test_receive_creates_a_held_holding(world):
    response = await receive(world, ticket_ref="T-1", note="Left at the counter", entry_date="2026-03-01")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["direction"] == "IN"
    assert body["client_id"] == world.a.client_id and body["client_name"] == "A Client"
    assert (body["description"], body["quantity_milli"], body["unit"]) == ("Basmati rice sack", 10_000, "kg")
    assert (body["ticket_ref"], body["note"], body["entry_date"]) == ("T-1", "Left at the counter", "2026-03-01")
    assert (body["released_milli"], body["held_milli"], body["status"], body["releases"]) == (0, 10_000, "held", [])
    assert [e["org_id"] for e in await events(world, "goods.received")] == [world.a.org_id]


async def test_receive_defaults_entry_date_to_today_and_trims_text(world):
    body = (await receive(world, description="  Tea  ", unit=" box ")).json()
    assert body["description"] == "Tea" and body["unit"] == "box"
    assert len(body["entry_date"]) == 10 and body["entry_date"][4] == "-"


# ------------------------------------------------------------------ release

async def test_partial_then_full_release_derives_balance_and_status(world):
    holding = (await receive(world, qty=10_000)).json()
    first = (await release(world, holding["id"], 4_000, entry_date="2026-03-02", note="half")).json()
    assert (first["released_milli"], first["held_milli"], first["status"]) == (4_000, 6_000, "partially_released")
    assert [(r["parent_entry_id"], r["quantity_milli"], r["entry_date"], r["note"]) for r in first["releases"]] == [
        (holding["id"], 4_000, "2026-03-02", "half")]
    second = (await release(world, holding["id"], 6_000)).json()
    assert (second["released_milli"], second["held_milli"], second["status"]) == (10_000, 0, "released")
    assert len(second["releases"]) == 2
    assert len(await events(world, "goods.released")) == 2


async def test_releasing_more_than_is_held_is_409_and_changes_nothing(world):
    holding = (await receive(world, qty=5_000)).json()
    response = await release(world, holding["id"], 5_001)
    assert response.status_code == 409
    assert (await events(world, "goods.released")) == []
    assert (await listing(world, status="all")).json()["data"][0]["held_milli"] == 5_000
    await release(world, holding["id"], 5_000)
    assert (await release(world, holding["id"], 1)).status_code == 409


async def test_two_releases_that_together_exceed_the_holding_cannot_both_succeed(world):
    holding = (await receive(world, qty=10_000)).json()
    first, second = await asyncio.gather(release(world, holding["id"], 6_000), release(world, holding["id"], 6_000))
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    after = (await listing(world, status="all")).json()["data"][0]
    assert after["released_milli"] == 6_000 and len(after["releases"]) == 1
    assert len(await events(world, "goods.released")) == 1


async def test_the_database_guard_stops_an_over_release_even_when_the_read_was_stale(world, monkeypatch):
    holding = (await receive(world, qty=10_000)).json()
    await release(world, holding["id"], 8_000)
    real = goods_ledger.get_holding
    calls = []

    async def stale_first_read(db, org_id, entry_id):
        calls.append(1)
        current = await real(db, org_id, entry_id)
        # Pretend the pre-check ran before the 8,000 release landed.
        return {**current, "held_milli": 10_000} if len(calls) == 1 else current

    monkeypatch.setattr(goods_ledger, "get_holding", stale_first_read)
    response = await release(world, holding["id"], 5_000)
    assert response.status_code == 409
    monkeypatch.undo()
    after = (await listing(world, status="all")).json()["data"][0]
    assert after["released_milli"] == 8_000 and len(after["releases"]) == 1
    assert len(await events(world, "goods.released")) == 1  # the refused release left no event behind


async def test_releases_cannot_target_a_release_row_or_unknown_ids(world):
    holding = (await receive(world, qty=1_000)).json()
    release_id = (await release(world, holding["id"], 100)).json()["releases"][0]["id"]
    assert (await release(world, release_id, 10)).status_code == 404
    assert (await release(world, 999_999, 10)).status_code == 404


# ------------------------------------------------------------------ list + summary

async def test_list_defaults_to_held_and_filters_by_status_client_and_search(world):
    rice = (await receive(world, qty=3_000, description="Rice", ticket_ref="R-77", entry_date="2026-03-01")).json()
    sugar = (await receive(world, qty=2_000, description="Sugar", entry_date="2026-03-05")).json()
    done = (await receive(world, qty=1_000, description="Salt", entry_date="2026-03-03")).json()
    await release(world, done["id"], 1_000)
    await release(world, rice["id"], 500)
    other_client = (await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Second"})).json()
    await receive(world, qty=700, description="Flour", client_id=other_client["id"], entry_date="2026-02-01")

    held = (await listing(world)).json()
    assert [r["description"] for r in held["data"]] == ["Sugar", "Rice", "Flour"]  # newest first, "Salt" is fully released
    assert held["total"] == 3 and held["limit"] == 50 and held["offset"] == 0
    assert [r["status"] for r in held["data"]] == ["held", "partially_released", "held"]

    assert [r["description"] for r in (await listing(world, status="released")).json()["data"]] == ["Salt"]
    assert (await listing(world, status="all")).json()["total"] == 4
    assert [r["description"] for r in (await listing(world, client_id=other_client["id"])).json()["data"]] == ["Flour"]
    assert [r["description"] for r in (await listing(world, q="r-77")).json()["data"]] == ["Rice"]
    assert [r["description"] for r in (await listing(world, q="second")).json()["data"]] == ["Flour"]
    assert (await listing(world, q="100%")).json()["total"] == 0  # LIKE wildcards are literal

    page = (await listing(world, status="all", limit=2, offset=1)).json()
    assert page["total"] == 4 and len(page["data"]) == 2 and page["limit"] == 2 and page["offset"] == 1


async def test_list_validates_its_query(world):
    assert (await listing(world, status="bogus")).status_code == 422
    assert (await listing(world, limit=0)).status_code == 422
    assert (await listing(world, limit=201)).status_code == 422
    assert (await listing(world, offset=-1)).status_code == 422


async def test_summary_counts_open_holdings_per_client(world):
    a = (await receive(world, qty=3_000, description="Rice", unit="kg")).json()
    await receive(world, qty=2_000, description="rice", unit="KG")
    gone = (await receive(world, qty=1_000, description="Salt", unit="kg")).json()
    await release(world, gone["id"], 1_000)
    await release(world, a["id"], 1_000)
    other = (await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Zed"})).json()
    await receive(world, qty=500, description="Flour", unit="bag", client_id=other["id"])

    body = (await world.request("GET", base(world.a) + GOODS + "/summary", world.a.viewer_id)).json()
    assert body["total_open_holdings"] == 3
    assert [(c["client_name"], c["open_holdings"]) for c in body["data"]] == [("A Client", 2), ("Zed", 1)]
    assert body["data"][0]["held_lines"] == [{"description": "Rice", "unit": "kg", "held_milli": 4_000}]
    assert body["data"][1]["held_lines"] == [{"description": "Flour", "unit": "bag", "held_milli": 500}]


# ------------------------------------------------------------------ update

async def test_update_edits_text_fields_freely_and_description_only_before_releases(world):
    holding = (await receive(world, qty=1_000)).json()
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    edited = await world.request("PUT", url, world.a.member_id, json={"description": "Brown rice", "unit": "bag", "ticket_ref": "X", "note": "n"})
    assert edited.status_code == 200, edited.text
    assert (edited.json()["description"], edited.json()["unit"], edited.json()["ticket_ref"], edited.json()["note"]) == ("Brown rice", "bag", "X", "n")
    await release(world, holding["id"], 100)
    assert (await world.request("PUT", url, world.a.member_id, json={"description": "Other"})).status_code == 409
    assert (await world.request("PUT", url, world.a.member_id, json={"unit": "crate"})).status_code == 409
    again = await world.request("PUT", url, world.a.member_id, json={"description": "Brown rice", "ticket_ref": "Y", "note": ""})
    assert again.status_code == 200 and again.json()["ticket_ref"] == "Y" and again.json()["description"] == "Brown rice"
    assert len(await events(world, "goods.updated")) == 2


async def test_update_rejects_empty_bodies_blank_descriptions_and_release_rows(world):
    holding = (await receive(world, qty=1_000)).json()
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    assert (await world.request("PUT", url, world.a.member_id, json={})).status_code == 422
    assert (await world.request("PUT", url, world.a.member_id, json={"description": "   "})).status_code == 422
    assert (await world.request("PUT", url, world.a.member_id, json={"quantity_milli": 5})).status_code == 422
    release_id = (await release(world, holding["id"], 10)).json()["releases"][0]["id"]
    assert (await world.request("PUT", base(world.a) + f"{GOODS}/{release_id}", world.a.member_id, json={"note": "x"})).status_code == 404


# ------------------------------------------------------------------ delete

async def test_a_release_can_always_be_deleted_and_restores_the_held_balance(world):
    holding = (await receive(world, qty=1_000)).json()
    done = (await release(world, holding["id"], 1_000)).json()
    assert done["status"] == "released"
    response = await world.request("DELETE", base(world.a) + f"{GOODS}/{done['releases'][0]['id']}", world.a.admin_id)
    assert response.status_code == 204
    after = (await listing(world, status="all")).json()["data"][0]
    assert (after["held_milli"], after["status"], after["releases"]) == (1_000, "held", [])
    assert len(await events(world, "goods.deleted")) == 1


async def test_a_holding_can_be_deleted_only_when_it_has_no_releases(world):
    holding = (await receive(world, qty=1_000)).json()
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    release_id = (await release(world, holding["id"], 10)).json()["releases"][0]["id"]
    assert (await world.request("DELETE", url, world.a.admin_id)).status_code == 409
    assert (await world.request("DELETE", base(world.a) + f"{GOODS}/{release_id}", world.a.admin_id)).status_code == 204
    assert (await world.request("DELETE", url, world.a.admin_id)).status_code == 204
    assert (await listing(world, status="all")).json()["total"] == 0
    assert (await world.request("DELETE", url, world.a.admin_id)).status_code == 404


# ------------------------------------------------------------------ validation

@pytest.mark.parametrize("body", [
    {"description": "x", "quantity_milli": 0},
    {"description": "x", "quantity_milli": -5},
    {"description": "x", "quantity_milli": 1.5},
    {"description": "x", "quantity_milli": "3"},
    {"description": "", "quantity_milli": 5},
    {"description": "x" * 301, "quantity_milli": 5},
    {"description": "x", "quantity_milli": 5, "entry_date": "03/01/2026"},
    {"description": "x", "quantity_milli": 5, "surprise": 1},
    {"quantity_milli": 5},
])
async def test_receipts_are_validated(world, body):
    response = await world.request("POST", base(world.a) + GOODS + "/receipts", world.a.member_id, json={"client_id": world.a.client_id, **body})
    assert response.status_code == 422, response.text


async def test_releases_are_validated(world):
    holding = (await receive(world, qty=1_000)).json()
    for body in ({"quantity_milli": 0}, {"quantity_milli": -1}, {"quantity_milli": 0.5}, {}, {"quantity_milli": 1, "entry_date": "x"},
                 {"quantity_milli": 1, "extra": True}):
        response = await world.request("POST", base(world.a) + f"{GOODS}/{holding['id']}/releases", world.a.member_id, json=body)
        assert response.status_code == 422, (body, response.text)


# ------------------------------------------------------------------ roles

async def test_viewers_can_read_but_not_write(world):
    holding = (await receive(world, qty=1_000)).json()
    release_row = (await release(world, holding["id"], 1)).json()["releases"][0]
    assert (await listing(world, user=world.a.viewer_id)).status_code == 200
    assert (await world.request("GET", base(world.a) + GOODS + "/summary", world.a.viewer_id)).status_code == 200
    assert (await receive(world, user=world.a.viewer_id)).status_code == 403
    assert (await release(world, holding["id"], 1, user=world.a.viewer_id)).status_code == 403
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    assert (await world.request("PUT", url, world.a.viewer_id, json={"note": "x"})).status_code == 403
    assert (await world.request("DELETE", base(world.a) + f"{GOODS}/{release_row['id']}", world.a.viewer_id)).status_code == 403


async def test_deleting_needs_manage_rights(world):
    holding = (await receive(world, qty=1_000)).json()
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    assert (await world.request("DELETE", url, world.a.member_id)).status_code == 403
    assert (await world.request("DELETE", url, world.a.admin_id)).status_code == 204


# ------------------------------------------------------------------ tenancy + modules

async def test_another_orgs_client_and_entries_are_never_reachable(world):
    mine = (await receive(world, org=world.a, qty=1_000)).json()
    theirs = (await receive(world, org=world.b, qty=2_000)).json()
    assert theirs["client_name"] == "B Client"

    # Org B's client id cannot be used to receive goods in org A.
    assert (await receive(world, org=world.a, client_id=world.b.client_id)).status_code == 404
    # Org B's entry ids are unreachable through org A's URLs (and the other way round).
    url = base(world.a) + f"{GOODS}/{theirs['id']}"
    assert (await release(world, theirs["id"], 1, org=world.a)).status_code == 404
    assert (await world.request("PUT", url, world.a.owner_id, json={"note": "x"})).status_code == 404
    assert (await world.request("DELETE", url, world.a.owner_id)).status_code == 404
    assert (await release(world, mine["id"], 1, org=world.b, user=world.b.owner_id)).status_code == 404

    # Lists and summaries only ever show the caller's own organization.
    listed = (await listing(world, org=world.a, status="all")).json()
    assert [r["id"] for r in listed["data"]] == [mine["id"]]
    assert (await listing(world, org=world.a, client_id=world.b.client_id)).json()["data"] == []
    summary = (await world.request("GET", base(world.a) + GOODS + "/summary", world.a.owner_id)).json()
    assert [c["client_name"] for c in summary["data"]] == ["A Client"]

    # Nothing of org B changed.
    still = (await listing(world, org=world.b, status="all")).json()["data"]
    assert [(r["id"], r["released_milli"]) for r in still] == [(theirs["id"], 0)]


async def test_the_module_must_be_enabled(world):
    holding = (await receive(world, qty=1_000)).json()
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'goods_ledger'", [world.a.org_id])
    assert (await listing(world, user=world.a.owner_id)).status_code == 403
    assert (await receive(world, user=world.a.owner_id)).status_code == 403
    assert (await release(world, holding["id"], 1, user=world.a.owner_id)).status_code == 403
    await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'goods_ledger'", [world.a.org_id])
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'clients'", [world.a.org_id])
    assert (await listing(world, user=world.a.owner_id)).status_code == 403


async def test_agents_cannot_use_the_goods_ledger(world):
    response = await world.request_with_key("GET", base(world.a) + GOODS, world.a.api_key)
    assert response.status_code == 403


# ------------------------------------------------------------------ transactional batches (production mode)

async def test_guarded_writes_leave_no_event_when_they_lose_under_transactional_batches(tx_world, monkeypatch):
    world = tx_world
    await world.db.execute("DELETE FROM goods_ledger_entries")
    await world.db.execute("DELETE FROM events WHERE event_type LIKE 'goods.%'")
    holding = (await receive(world, qty=10_000)).json()
    await release(world, holding["id"], 8_000)
    real = goods_ledger.get_holding
    calls = []

    async def stale_first_read(db, org_id, entry_id):
        calls.append(1)
        current = await real(db, org_id, entry_id)
        return {**current, "held_milli": 10_000, "releases": []} if len(calls) == 1 else current

    monkeypatch.setattr(goods_ledger, "get_holding", stale_first_read)
    assert (await release(world, holding["id"], 5_000)).status_code == 409
    calls.clear()
    url = base(world.a) + f"{GOODS}/{holding['id']}"
    assert (await world.request("PUT", url, world.a.member_id, json={"description": "Changed"})).status_code == 409
    calls.clear()
    assert (await world.request("DELETE", url, world.a.admin_id)).status_code == 409
    monkeypatch.undo()
    assert [e["event_type"] for e in await world.db.query("SELECT event_type FROM events WHERE event_type LIKE 'goods.%' ORDER BY id")] == [
        "goods.received", "goods.released"]
    after = (await listing(world, status="all")).json()["data"][0]
    assert after["description"] == "Basmati rice sack" and after["released_milli"] == 8_000
