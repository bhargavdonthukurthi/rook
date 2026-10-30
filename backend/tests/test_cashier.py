"""The cashier role: a counter person (docs/retail-api-contract.md, "Roles").

Can read customers, accounts, items, price lists, stock levels and the sales register; can record sales, payments, returns BY LINES and
goods in / out, dated today only; sees no cost, margin or stock value (neither does a viewer); changes nothing else. The per-route matrix
(who may call what) lives in test_tenancy_matrix.py; this file tests the behaviour behind it.
"""
from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app import customer_accounts, domain, org_time
from app.migrations import CURRENT_SCHEMA, migrate
from fake_turso import FakeTursoClient

TODAY = "2026-03-15"
ROLE_DENIED = "Your organization role cannot perform this action"


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    moment = datetime.fromisoformat(f"{TODAY}T10:00:00").replace(tzinfo=UTC)
    monkeypatch.setattr(org_time, "utc_now", lambda: moment)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def call(world, method: str, path: str, role: str, org=None, **kwargs):
    org = org or world.a
    return await world.request(method, base(org) + path, org.user_for(role), **kwargs)


async def costed_item(world, cost: int = 400) -> int:
    """The world's price-book item, with a cost price; and a stock movement that has a unit cost."""
    a = world.a
    await world.db.execute("UPDATE items SET cost_price_minor = ? WHERE org_id = ? AND id IN (?, ?)", [cost, a.org_id, a.retail_item_id, a.stock_item_id])
    await world.db.execute("UPDATE stock_movements SET unit_cost_minor = 350 WHERE org_id = ? AND id = ?", [a.org_id, a.stock_movement_id])
    return a.retail_item_id


async def a_sale(world, role: str = "owner", **extra):
    a = world.a
    body = {"entry_date": TODAY, "lines": [{"description": "Widget", "quantity": 2, "unit_price_minor": 500, "item_id": a.retail_item_id}], **extra}
    return await call(world, "POST", f"/customer-accounts/{a.client_id}/sales", role, json=body)


# ---------------------------------------------------------------------------------------------------- the helper

def test_can_see_cost_is_owner_admin_member_only():
    assert [role for role in ("owner", "admin", "member", "viewer", "cashier") if domain.can_see_cost(role)] == ["owner", "admin", "member"]
    assert domain.can_see_cost(None) is True            # a trusted internal call (no HTTP role)


def test_the_cashier_is_not_a_read_or_edit_role_so_every_other_route_stays_closed():
    assert domain.CASHIER_ROLE not in domain.READ_ROLES | domain.EDIT_ROLES | domain.MANAGE_ROLES
    assert domain.CASHIER_ROLE in domain.RETAIL_READ_ROLES and domain.CASHIER_ROLE in domain.COUNTER_ROLES
    assert domain.ROLE_RANK["viewer"] < domain.ROLE_RANK["cashier"] < domain.ROLE_RANK["member"]


# ------------------------------------------------------------------------------------------------------- reading

async def test_a_cashier_reads_what_the_counter_needs(world):
    a = world.a
    for path in ("", "/modules", "/clients", "/items", "/items/categories", f"/items/{a.retail_item_id}", "/price-lists",
                 f"/price-lists/{a.price_list_id}", f"/price-lists/{a.price_list_id}/items", "/customer-accounts",
                 "/customer-accounts/overview", "/customer-accounts/payments", f"/customer-accounts/{a.client_id}/statement",
                 "/sales", "/sales/summary", f"/sales/{a.account_entry_id}", "/stock-movements", "/stock/summary", "/goods-ledger",
                 "/goods-ledger/summary"):
        response = await call(world, "GET", path, "cashier")
        assert response.status_code == 200, f"{path}: {response.status_code} {response.text}"


async def test_effective_prices_are_visible_to_a_cashier(world):
    a = world.a
    response = await call(world, "GET", f"/items/{a.retail_item_id}?price_list_id={a.price_list_id}", "cashier")
    assert response.status_code == 200, response.text
    listing = (await call(world, "GET", f"/items?price_list_id={a.price_list_id}", "cashier")).json()
    row = next(item for item in listing["data"] if item["id"] == a.retail_item_id)
    assert 2000 in row.values()                                  # the list price (2000) resolved for the cashier


async def test_the_cashier_does_not_see_other_organizations_or_non_retail_data(world):
    a, b = world.a, world.b
    assert (await world.request("GET", base(b) + "/items", a.cashier_id)).status_code in (403, 404)
    for path in ("/members", "/projects", "/documents?kind=invoice", "/employees", "/dashboard", "/api-keys", "/events", "/tax-rates"):
        response = await call(world, "GET", path, "cashier")
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED, path


async def test_the_organization_list_shows_the_cashier_role(world):
    response = await world.request("GET", "/api/v1/organizations", world.a.cashier_id)
    assert response.status_code == 200
    assert [(o["id"], o["role"]) for o in response.json()] == [(world.a.org_id, "cashier")]


# ------------------------------------------------------------------------------------------- cost and margin are hidden

async def test_item_cost_is_null_for_a_cashier_and_a_viewer_but_visible_to_a_member(world):
    item = await costed_item(world, 400)
    for role, expected in (("cashier", None), ("viewer", None), ("member", 400), ("admin", 400), ("owner", 400)):
        one = (await call(world, "GET", f"/items/{item}", role)).json()
        assert "cost_price_minor" in one and one["cost_price_minor"] == expected, role
        page = (await call(world, "GET", "/items", role)).json()
        assert {row["cost_price_minor"] for row in page["data"] if row["id"] == item} == {expected}, role


async def test_cost_stays_hidden_through_every_item_lookup_and_the_price_list_resolution(world):
    a = world.a
    item = await costed_item(world, 400)
    sku = (await call(world, "GET", f"/items/{item}", "owner")).json()["sku"]
    for query in (f"?sku={sku}", "?q=a", f"?price_list_id={a.price_list_id}", f"?client_id={a.client_id}", "?archived=false&limit=200"):
        for role in ("cashier", "viewer"):
            page = (await call(world, "GET", "/items" + query, role)).json()
            assert page["data"], query
            assert all(row["cost_price_minor"] is None for row in page["data"]), (role, query)
    resolved = (await call(world, "GET", f"/items/{item}?price_list_id={a.price_list_id}", "cashier")).json()
    assert resolved["cost_price_minor"] is None
    rows = (await call(world, "GET", f"/price-lists/{a.price_list_id}/items", "cashier")).json()
    assert "cost_price_minor" not in str(rows)


async def test_stock_value_is_null_for_a_cashier_and_a_viewer_but_counts_still_show(world):
    await costed_item(world, 400)
    owner = (await call(world, "GET", "/stock/summary", "owner")).json()
    assert owner["stock_value_minor"] > 0
    for role in ("cashier", "viewer"):
        summary = (await call(world, "GET", "/stock/summary", role)).json()
        assert summary["stock_value_minor"] is None and summary["archived_stock_value_minor"] is None, role
        for key in ("tracked_items", "low_stock_count", "negative_count", "archived_items_with_stock"):
            assert summary[key] == owner[key], (role, key)
    member = (await call(world, "GET", "/stock/summary", "member")).json()
    assert member == owner


async def test_stock_movement_unit_cost_is_null_for_a_cashier_and_a_viewer(world):
    await costed_item(world)
    for role, expected in (("cashier", None), ("viewer", None), ("member", 350), ("owner", 350)):
        rows = (await call(world, "GET", "/stock-movements", role)).json()["data"]
        assert {row["unit_cost_minor"] for row in rows if row["id"] == world.a.stock_movement_id} == {expected}, role
        assert all("unit_cost_minor" in row for row in rows)


async def test_sales_margin_is_null_for_a_cashier_and_a_viewer_but_the_rest_of_the_summary_is_unchanged(world):
    a = world.a
    await costed_item(world, 400)
    bill = await a_sale(world)
    assert bill.status_code == 200, bill.text
    owner = (await call(world, "GET", "/sales/summary", "owner")).json()
    assert owner["margin"] is not None and owner["margin"]["known_cost_cogs_minor"] == 800
    member = (await call(world, "GET", "/sales/summary", "member")).json()
    assert member["margin"] == owner["margin"]
    for role in ("cashier", "viewer"):
        summary = (await call(world, "GET", "/sales/summary", role)).json()
        assert "margin" in summary and summary["margin"] is None, role
        assert {k: v for k, v in summary.items() if k != "margin"} == {k: v for k, v in owner.items() if k != "margin"}, role
    assert "known_cost" not in str((await call(world, "GET", f"/sales/{bill.json()['sale']['id']}", "cashier")).json())


# -------------------------------------------------------------------------------------------------------- what it can do

async def test_a_cashier_records_a_cash_sale_a_credit_sale_and_a_payment(world):
    a = world.a
    cash = await a_sale(world, "cashier", paid_now_minor=1000, method="upi")
    assert cash.status_code == 200, cash.text
    assert cash.json()["payment"]["amount_minor"] == 1000 and cash.json()["sale"]["created_by_user_id"] == a.cashier_id
    credit = await a_sale(world, "cashier")
    assert credit.status_code == 200, credit.text
    payment = await call(world, "POST", f"/customer-accounts/{a.client_id}/payments", "cashier",
                         json={"entry_date": TODAY, "amount_minor": 300, "method": "cash"})
    assert payment.status_code == 200, payment.text
    flat = await call(world, "POST", f"/customer-accounts/{a.client_id}/sales", "cashier", json={"entry_date": TODAY, "amount_minor": 250})
    assert flat.status_code == 200, flat.text                                      # a sale by amount alone is fine; only returns need lines


async def test_a_cashier_can_start_a_walk_in_sale(world):
    walk_in = await call(world, "POST", "/customer-accounts/walk-in", "cashier")
    assert walk_in.status_code == 200, walk_in.text
    sold = await call(world, "POST", f"/customer-accounts/{walk_in.json()['client_id']}/sales", "cashier",
                      json={"entry_date": TODAY, "amount_minor": 800, "paid_now_minor": 800, "method": "cash"})
    assert sold.status_code == 200, sold.text


async def test_a_cashier_records_a_return_by_lines(world):
    a = world.a
    response = await call(world, "POST", f"/customer-accounts/{a.client_id}/returns", "cashier", json={
        "entry_date": TODAY, "lines": [{"description": "Widget back", "quantity": 1, "unit_price_minor": 500, "item_id": a.retail_item_id}]})
    assert response.status_code == 200, response.text
    assert response.json()["return"]["amount_minor"] == 500 and response.json()["refund"] is None


async def test_a_cashier_receives_and_releases_goods_like_a_member(world):
    a = world.a
    received = await call(world, "POST", "/goods-ledger/receipts", "cashier",
                          json={"client_id": a.client_id, "description": "Sacks", "quantity_milli": 5000, "unit": "kg"})
    assert received.status_code == 200, received.text
    released = await call(world, "POST", f"/goods-ledger/{received.json()['id']}/releases", "cashier", json={"quantity_milli": 2000})
    assert released.status_code == 200, released.text
    edit = await call(world, "PUT", f"/goods-ledger/{received.json()['id']}", "cashier", json={"ticket_ref": "X"})
    assert edit.status_code == 403 and edit.json()["detail"] == ROLE_DENIED         # editing a holding is not a counter job


async def test_the_sale_event_names_the_cashier_as_the_actor(world):
    a = world.a
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    assert (await a_sale(world, "cashier")).status_code == 200
    events = await world.db.query("SELECT event_type, actor_id FROM events WHERE id > ?", [before])
    assert [e["actor_id"] for e in events if e["event_type"] == "account.sale_recorded"] == [a.cashier_id]


# -------------------------------------------------------------------------------------------------- back-dating refused

async def test_a_cashier_can_only_record_entries_dated_today(world):
    a = world.a
    for day in ("2026-03-14", "2026-03-16", "2025-12-31"):
        sold = await a_sale(world, "cashier", **{"entry_date": day})
        assert sold.status_code == 403 and sold.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY, (day, sold.text)
        paid = await call(world, "POST", f"/customer-accounts/{a.client_id}/payments", "cashier",
                          json={"entry_date": day, "amount_minor": 100, "method": "cash"})
        assert paid.status_code == 403 and paid.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY, day
        back = await call(world, "POST", f"/customer-accounts/{a.client_id}/returns", "cashier", json={
            "entry_date": day, "lines": [{"description": "R", "quantity": 1, "unit_price_minor": 100}]})
        assert back.status_code == 403 and back.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY, day
        goods = await call(world, "POST", "/goods-ledger/receipts", "cashier",
                           json={"client_id": a.client_id, "description": "G", "quantity_milli": 1000, "entry_date": day})
        assert goods.status_code == 403 and goods.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY, day
        release = await call(world, "POST", f"/goods-ledger/{a.goods_entry_id}/releases", "cashier", json={"quantity_milli": 100, "entry_date": day})
        assert release.status_code == 403 and release.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY, day
    count = await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ? AND created_by_user_id = ?", [a.org_id, a.cashier_id])
    assert count["n"] == 0                                                            # a refused entry leaves nothing behind


async def test_other_roles_may_still_back_date(world):
    for role in ("member", "admin", "owner"):
        sold = await a_sale(world, role, **{"entry_date": "2026-02-20"})
        assert sold.status_code == 200, (role, sold.text)


async def test_today_is_the_organizations_local_day_for_the_cashier(world, monkeypatch):
    a = world.a
    moment = datetime.fromisoformat("2026-03-14T19:30:00").replace(tzinfo=UTC)         # 01:00 on the 15th in Kolkata
    monkeypatch.setattr(org_time, "utc_now", lambda: moment)
    await world.db.execute("UPDATE orgs SET timezone = 'Asia/Kolkata' WHERE id = ?", [a.org_id])
    assert (await a_sale(world, "cashier", **{"entry_date": "2026-03-15"})).status_code == 200
    refused = await a_sale(world, "cashier", **{"entry_date": "2026-03-14"})           # the UTC date: yesterday where the shop is
    assert refused.status_code == 403 and refused.json()["detail"] == customer_accounts.CASHIER_ONLY_TODAY


# ------------------------------------------------------------------------------------------ money out and stock refused

async def test_a_cashier_cannot_refund_money_with_a_return(world):
    a = world.a
    response = await call(world, "POST", f"/customer-accounts/{a.client_id}/returns", "cashier", json={
        "entry_date": TODAY, "refund_now": True, "refund_method": "cash",
        "lines": [{"description": "Widget back", "quantity": 1, "unit_price_minor": 500}]})
    assert response.status_code == 403 and response.json()["detail"] == "Only an owner or admin can refund money with a return"
    refund = await call(world, "POST", f"/customer-accounts/{a.client_id}/refunds", "cashier",
                        json={"entry_date": TODAY, "amount_minor": 100, "method": "cash"})
    assert refund.status_code == 403 and refund.json()["detail"] == ROLE_DENIED


@pytest.mark.parametrize("inventory", [True, False])
async def test_a_cashier_cannot_record_a_return_by_amount_alone(world, inventory):
    a = world.a
    if not inventory:
        await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    response = await call(world, "POST", f"/customer-accounts/{a.client_id}/returns", "cashier", json={"entry_date": TODAY, "amount_minor": 300})
    assert response.status_code == 403 and response.json()["detail"] == customer_accounts.CASHIER_RETURN_BY_LINES
    # A member without inventory keeps the amount-only return it always had.
    ok = await call(world, "POST", f"/customer-accounts/{a.client_id}/returns", "member", json={"entry_date": TODAY, "amount_minor": 300})
    assert (ok.status_code == 200) is (not inventory)


async def test_a_cashier_changes_no_stock_directly(world):
    a = world.a
    for reason in ("opening", "purchase", "adjustment", "return"):
        response = await call(world, "POST", "/stock-movements", "cashier",
                              json={"item_id": a.stock_item_id, "quantity_milli": 1000, "reason": reason})
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED, reason
    count = await world.db.one("SELECT COUNT(*) AS n FROM stock_movements WHERE org_id = ? AND created_by_user_id = ?", [a.org_id, a.cashier_id])
    assert count["n"] == 0


async def test_a_cashier_cannot_touch_items_prices_balances_or_voids(world):
    a = world.a
    attempts = [
        ("POST", "/items", {"name": "New", "price_minor": 100}),
        ("PUT", f"/items/{a.retail_item_id}", {"name": "Cheaper", "price_minor": 1}),
        ("POST", "/items/import", {"dry_run": False, "rows": [{"name": "I", "price_minor": 1}]}),
        ("POST", f"/items/{a.retail_item_id}/archive", None),
        ("DELETE", f"/items/{a.retail_item_id}", None),
        ("POST", "/price-lists", {"name": "Mine"}),
        ("PUT", f"/price-lists/{a.price_list_id}/items", {"dry_run": False, "rows": [{"item_id": a.retail_item_id, "price_minor": 1}]}),
        ("PUT", f"/customer-accounts/{a.client_id}/price-list", {"price_list_id": a.price_list_id}),
        ("POST", f"/customer-accounts/{a.client_id}/opening-balance", {"entry_date": TODAY, "amount_minor": 500}),
        ("POST", f"/customer-accounts/{a.client_id}/adjustments", {"entry_date": TODAY, "direction": "CREDIT", "amount_minor": 5, "note": "x"}),
        ("POST", f"/customer-accounts/entries/{a.account_entry_id}/void", {"reason": "x"}),
        ("POST", "/clients", {"name": "New customer"}),
        ("PUT", f"/clients/{a.client_id}", {"name": "Renamed"}),
        ("DELETE", f"/clients/{a.client_id}", None),
        ("PUT", "", {"name": "Org A", "timezone": "Asia/Kolkata"}),
        ("POST", "/members", {"display_name": "X", "email": "x@example.com", "role": "member", "create_hr_employee": False}),
        ("PUT", "/modules", {"enabled_modules": ["dashboard"]}),
    ]
    for method, path, body in attempts:
        response = await call(world, method, path, "cashier", **({"json": body} if body is not None else {}))
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED, f"{method} {path}: {response.status_code} {response.text}"
    item = (await call(world, "GET", f"/items/{a.retail_item_id}", "owner")).json()
    assert item["name"] != "Cheaper" and item["price_minor"] != 1


# ----------------------------------------------------------------------------------------------------- team management

async def _invite(world, role: str, actor: str = "admin", email: str = "till.person@example.com"):
    return await call(world, "POST", "/members", actor,
                      json={"display_name": "Till Person", "email": email, "role": role, "create_hr_employee": False})


async def test_an_admin_adds_a_member_as_a_cashier_and_the_team_list_shows_it(world):
    a = world.a
    added = await _invite(world, "cashier")
    assert added.status_code == 200, added.text
    assert added.json()["role"] == "cashier"
    team = (await call(world, "GET", "/members", "viewer")).json()
    assert {m["email"]: m["role"] for m in team}["till.person@example.com"] == "cashier"
    stored = await world.db.one("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?", [a.org_id, added.json()["user_id"]])
    assert stored["role"] == "cashier"


async def test_an_owner_adds_a_cashier_and_the_new_cashier_can_work_the_counter(world):
    added = await _invite(world, "cashier", actor="owner")
    assert added.status_code == 200, added.text
    user_id = added.json()["user_id"]
    org = await world.request("GET", base(world.a), user_id)
    assert org.status_code == 200
    sold = await world.request("POST", base(world.a) + f"/customer-accounts/{world.a.client_id}/sales", user_id,
                               json={"entry_date": TODAY, "amount_minor": 100})
    assert sold.status_code == 200, sold.text
    assert (await world.request("GET", base(world.a) + "/members", user_id)).status_code == 403


async def test_a_role_can_be_changed_to_and_from_cashier(world):
    a = world.a
    to_cashier = await call(world, "PUT", f"/members/{a.member_id}/role", "admin", json={"role": "cashier"})
    assert to_cashier.status_code == 200 and to_cashier.json()["role"] == "cashier"
    assert (await call(world, "GET", "/items", "member")).status_code == 200            # still reads items...
    assert (await world.request("GET", base(a) + "/members", a.member_id)).status_code == 403   # ...but no longer the team list
    back = await call(world, "PUT", f"/members/{a.member_id}/role", "admin", json={"role": "member"})
    assert back.status_code == 200 and back.json()["role"] == "member"
    again = await call(world, "PUT", f"/members/{a.viewer_id}/role", "owner", json={"role": "cashier"})
    assert again.status_code == 200


async def test_an_unknown_role_is_still_refused(world):
    assert (await _invite(world, "bookkeeper")).status_code == 422
    assert (await call(world, "PUT", f"/members/{world.a.member_id}/role", "admin", json={"role": "teller"})).status_code == 422


async def test_a_cashier_cannot_manage_the_team_or_change_its_own_role(world):
    a = world.a
    for method, path, body in (("PUT", f"/members/{a.cashier_id}/role", {"role": "admin"}), ("DELETE", f"/members/{a.viewer_id}", None),
                               ("PUT", f"/members/{a.viewer_id}/password", {})):
        response = await call(world, method, path, "cashier", **({"json": body} if body is not None else {}))
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED
    assert (await world.db.one("SELECT role FROM org_members WHERE user_id = ?", [a.cashier_id]))["role"] == "cashier"


async def test_role_ranking_still_protects_higher_roles_from_an_admin(world):
    a = world.a
    # an admin may manage a cashier (below) but not another admin or the owner, and may not hand out admin
    assert (await call(world, "PUT", f"/members/{a.cashier_id}/role", "admin", json={"role": "viewer"})).status_code == 200
    assert (await call(world, "PUT", f"/members/{a.owner_id}/role", "admin", json={"role": "cashier"})).status_code == 403
    assert (await call(world, "PUT", f"/members/{a.cashier_id}/role", "admin", json={"role": "admin"})).status_code == 403
    assert (await call(world, "DELETE", f"/members/{a.cashier_id}", "admin")).status_code in (200, 204)


# ------------------------------------------------------------------------------------------------------------ agents

async def test_retail_routes_stay_unreachable_for_agent_keys(world):
    a = world.a
    for path in ("/items", "/customer-accounts", "/sales", "/stock/summary"):
        response = await world.request_with_key("GET", base(a) + path, a.api_key)
        assert response.status_code == 403, (path, response.text)


# -------------------------------------------------------------------------------------------------------- migration 34

async def _old_db(*members: tuple[int, int, str]) -> FakeTursoClient:
    client = FakeTursoClient()
    for statement in CURRENT_SCHEMA:
        await client.execute(statement)
    await client.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'o', 'x'), (2, 'v', 'x'), (3, 'c', 'x')")
    await client.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'acme', 'Acme', '₹')")
    for org_id, user_id, role in members:
        await client.execute("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, 1)", [org_id, user_id, role])
    return client


async def test_the_old_role_check_refuses_a_cashier_until_migration_34():
    client = await _old_db((1, 1, "owner"))
    with pytest.raises(Exception, match="CHECK"):
        await client.execute("INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'cashier')")
    await client.close()


async def test_migration_34_relaxes_the_role_check_and_keeps_every_member():
    client = await _old_db((1, 1, "owner"), (1, 2, "viewer"))
    before = await client.query("SELECT * FROM org_members ORDER BY id")
    await migrate(client)
    assert await client.query("SELECT * FROM org_members ORDER BY id") == before                     # same rows, ids and join dates
    await client.execute("INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'cashier')")
    assert (await client.one("SELECT role FROM org_members WHERE user_id = 3"))["role"] == "cashier"
    with pytest.raises(Exception, match="CHECK"):
        await client.execute("UPDATE org_members SET role = 'boss' WHERE user_id = 3")              # the check still guards the table
    with pytest.raises(Exception, match="UNIQUE"):
        await client.execute("INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'member')")
    index = await client.one("SELECT 1 AS x FROM sqlite_master WHERE type = 'index' AND name = 'idx_org_members_user'")
    assert index is not None
    assert await client.one("SELECT 1 AS x FROM sqlite_master WHERE name = 'org_members_v34'") is None  # no scratch table left
    await client.close()


async def test_migration_34_is_idempotent_and_a_fresh_database_allows_cashiers(db):
    from app.migrations import _allow_cashier_role
    await _allow_cashier_role(db)                  # already relaxed: a no-op
    await _allow_cashier_role(db)
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (7, 'c', 'x')")
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (9, 'z', 'Z')")
    await db.execute("INSERT INTO org_members (org_id, user_id, role) VALUES (9, 7, 'cashier')")
    assert (await db.one("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 34"))["n"] == 1


async def test_a_failed_rebuild_leaves_the_members_table_untouched():
    client = await _old_db((1, 1, "owner"), (1, 2, "viewer"))
    original = client.atomic_batch

    async def broken(statements):
        statements = list(statements)
        return await original(statements[:-2] + [("SELECT * FROM table_that_does_not_exist", [])])   # fails after the rename steps

    client.atomic_batch = broken
    with pytest.raises(Exception):
        await migrate(client)
    assert [(r["user_id"], r["role"]) for r in await client.query("SELECT user_id, role FROM org_members ORDER BY id")] == [(1, "owner"), (2, "viewer")]
    assert await client.one("SELECT version FROM schema_migrations WHERE version = 34") is None
    await client.close()
