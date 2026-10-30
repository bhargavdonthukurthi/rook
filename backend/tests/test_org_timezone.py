"""Per-organization timezone: the retail "today" is the organization's local day (docs/retail-api-contract.md, "Timezone").

The clock is `org_time.utc_now`; every test pins it, so no test depends on the real date. The default zone is UTC, so organizations
that never set one behave exactly as before (the rest of the suite runs on that default).
"""
from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app import domain, org_time
from app.migrations import CURRENT_SCHEMA, migrate
from app.schemas import OrganizationPayload
from fake_turso import FakeTursoClient


def at(monkeypatch, iso_utc: str) -> None:
    """Pin the clock to an UTC instant, e.g. "2026-03-14T19:30:00"."""
    moment = datetime.fromisoformat(iso_utc).replace(tzinfo=UTC)
    monkeypatch.setattr(org_time, "utc_now", lambda: moment)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def set_zone(world, org, zone: str) -> None:
    await world.db.execute("UPDATE orgs SET timezone = ? WHERE id = ?", [zone, org.org_id])


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await world.request("POST", base(org) + "/clients", org.owner_id, json={"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int, day: str, **extra) -> dict:
    response = await world.request(
        "POST", base(org) + f"/customer-accounts/{client_id}/sales", org.owner_id, json={"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()["sale"]


async def get_json(world, org, path: str, user: int | None = None) -> dict:
    response = await world.request("GET", base(org) + path, user or org.owner_id)
    assert response.status_code == 200, response.text
    return response.json()


# ------------------------------------------------------------------------------------------------------------- the helper

def test_org_today_is_the_local_calendar_day(monkeypatch):
    at(monkeypatch, "2026-03-14T19:30:00")
    assert org_time.org_today("UTC").isoformat() == "2026-03-14"
    assert org_time.org_today("Asia/Kolkata").isoformat() == "2026-03-15"          # UTC+05:30, 01:00 local
    assert org_time.org_today(None).isoformat() == "2026-03-14"                    # no zone = UTC
    assert org_time.org_now("Asia/Kolkata").hour == 1 and org_time.org_now("Asia/Kolkata").minute == 0


def test_extreme_offsets(monkeypatch):
    at(monkeypatch, "2026-03-14T10:30:00")
    assert org_time.org_today("Pacific/Kiritimati").isoformat() == "2026-03-15"     # UTC+14, 00:30 local
    at(monkeypatch, "2026-03-15T06:30:00")
    assert org_time.org_today("America/Los_Angeles").isoformat() == "2026-03-14"    # PDT (UTC-7) since March 8: 23:30 local
    assert org_time.org_today("UTC").isoformat() == "2026-03-15"
    at(monkeypatch, "2026-03-15T11:30:00")
    assert org_time.org_today("Etc/GMT+12").isoformat() == "2026-03-14"             # UTC-12, the last zone to reach a new day


def test_a_daylight_saving_change_moves_the_midnight(monkeypatch):
    # New York falls back on 2026-11-01: the night of the 1st -> 2nd is in standard time (UTC-5), so local midnight is 05:00 UTC.
    at(monkeypatch, "2026-11-02T04:59:00")
    assert org_time.org_today("America/New_York").isoformat() == "2026-11-01"
    at(monkeypatch, "2026-11-02T05:00:00")
    assert org_time.org_today("America/New_York").isoformat() == "2026-11-02"
    # The spring change (2026-03-08, UTC-5 -> UTC-4) moves it the other way: local midnight of the 9th is 04:00 UTC.
    at(monkeypatch, "2026-03-09T03:59:00")
    assert org_time.org_today("America/New_York").isoformat() == "2026-03-08"
    at(monkeypatch, "2026-03-09T04:00:00")
    assert org_time.org_today("America/New_York").isoformat() == "2026-03-09"


def test_an_unusable_stored_zone_falls_back_to_utc(monkeypatch):
    at(monkeypatch, "2026-03-14T19:30:00")
    for broken in ("Not/AZone", "", "../etc/passwd", "IST"):
        assert org_time.org_today(broken).isoformat() == "2026-03-14"


@pytest.mark.parametrize("name", ["Asia/Kolkata", "UTC", "America/New_York", "Pacific/Kiritimati", "Europe/London"])
def test_real_iana_names_are_valid(name):
    assert org_time.validate_timezone(name) == name


@pytest.mark.parametrize("name", ["", " ", "IST", "UTC+5", "+05:30", "Mars/Olympus", "../etc/passwd", "Asia/Kolkata ", "x" * 200])
def test_anything_else_is_refused_with_a_plain_message(name):
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as caught:
        org_time.validate_timezone(name)
    assert caught.value.status_code == 422 and caught.value.detail == org_time.INVALID_TIMEZONE


# ----------------------------------------------------------------------------------------------- setting it on the organization

async def test_a_new_organization_is_utc_and_shows_it(world):
    org = await get_json(world, world.a, "")
    assert org["timezone"] == "UTC"


async def test_an_owner_sets_the_timezone_and_a_later_update_without_it_keeps_it(world):
    a = world.a
    response = await world.request("PUT", base(a), a.owner_id, json={"name": "Org A", "timezone": "Asia/Kolkata"})
    assert response.status_code == 200, response.text
    assert response.json()["timezone"] == "Asia/Kolkata"
    # The other settings screens do not send it: the stored zone must survive their PUT.
    again = await world.request("PUT", base(a), a.admin_id, json={"name": "Org A renamed"})
    assert again.status_code == 200, again.text
    assert again.json()["timezone"] == "Asia/Kolkata" and again.json()["name"] == "Org A renamed"
    assert (await get_json(world, a, ""))["timezone"] == "Asia/Kolkata"


@pytest.mark.parametrize("bad", ["IST", "Mars/Olympus", "UTC+5", "", "../etc/passwd"])
async def test_an_unknown_timezone_is_refused_and_nothing_changes(world, bad):
    a = world.a
    response = await world.request("PUT", base(a), a.owner_id, json={"name": "Org A", "timezone": bad})
    assert response.status_code == 422
    assert response.json()["detail"] == org_time.INVALID_TIMEZONE
    assert (await get_json(world, a, ""))["timezone"] == "UTC"


@pytest.mark.parametrize("role", ["member", "viewer", "cashier"])
async def test_only_owners_and_admins_can_set_the_timezone(world, role):
    a = world.a
    response = await world.request("PUT", base(a), a.user_for(role), json={"name": "Org A", "timezone": "Asia/Kolkata"})
    assert response.status_code == 403
    assert (await get_json(world, a, ""))["timezone"] == "UTC"


async def test_the_timezone_cannot_be_set_on_another_organization(world):
    response = await world.request("PUT", base(world.b), world.a.owner_id, json={"name": "Org B", "timezone": "Asia/Kolkata"})
    assert response.status_code in (403, 404)
    assert (await get_json(world, world.b, ""))["timezone"] == "UTC"


async def test_setting_the_timezone_is_audited_as_a_settings_change(world):
    a = world.a
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    response = await world.request("PUT", base(a), a.owner_id, json={"name": "Org A", "timezone": "Asia/Kolkata"})
    assert response.status_code == 200
    recorded = await world.db.query("SELECT event_type FROM events WHERE id > ? AND org_id = ?", [before, a.org_id])
    assert "org.settings_changed" in {e["event_type"] for e in recorded}


async def test_creating_an_organization_with_a_timezone(world):
    created = await world.request("POST", "/api/v1/organizations", world.nobody_id, json={"name": "Kolkata Shop", "timezone": "Asia/Kolkata"})
    assert created.status_code == 200, created.text
    assert created.json()["timezone"] == "Asia/Kolkata"
    plain = await world.request("POST", "/api/v1/organizations", world.nobody_id, json={"name": "Plain Shop"})
    assert plain.status_code == 200 and plain.json()["timezone"] == "UTC"
    bad = await world.request("POST", "/api/v1/organizations", world.nobody_id, json={"name": "Bad Shop", "timezone": "IST"})
    assert bad.status_code == 422 and bad.json()["detail"] == org_time.INVALID_TIMEZONE
    assert await world.db.one("SELECT 1 AS x FROM orgs WHERE name = 'Bad Shop'") is None      # nothing half created


async def test_domain_create_rejects_an_unknown_zone_before_writing(db):
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')")
    from fastapi import HTTPException
    with pytest.raises(HTTPException):
        await domain.create_organization(db, {"id": 1, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "X", "timezone": "Nope/Nope"}))
    assert await db.one("SELECT 1 AS x FROM orgs") is None


# ------------------------------------------------------------------------------------------------------ the retail "today"

async def test_a_sale_at_1am_local_is_todays_sale_and_not_a_future_entry(world, monkeypatch):
    """Asia/Kolkata 01:00 on 15 March is still 14 March in UTC. A shop opening for the day records a sale dated 15 March."""
    a = world.a
    at(monkeypatch, "2026-03-14T19:30:00")
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await set_zone(world, a, "Asia/Kolkata")
    bill = await sale(world, a, client, 2000, "2026-03-15", paid_now_minor=500, method="cash")
    assert bill["entry_date"] == "2026-03-15"

    overview = await get_json(world, a, "/customer-accounts/overview")
    assert overview["as_of"] == "2026-03-15"
    assert overview["totals"]["sales_today_minor"] == 2000 and overview["totals"]["received_today_minor"] == 500
    assert overview["trend"][-1] == {"date": "2026-03-15", "sales_minor": 2000, "received_minor": 500}
    assert overview["totals"]["sales_month_minor"] == 2000

    summary = await get_json(world, a, "/sales/summary")
    assert summary["as_of"] == "2026-03-15" and summary["date_to"] == "2026-03-15" and summary["date_from"] == "2026-03-01"
    assert summary["today"] == {"date": "2026-03-15", "sales_count": 1, "sales_total_minor": 2000}
    assert summary["sales_total_minor"] == 2000


async def test_the_same_instant_is_still_yesterday_for_a_utc_organization(world, monkeypatch):
    a = world.a
    at(monkeypatch, "2026-03-14T19:30:00")
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 2000, "2026-03-15")
    overview = await get_json(world, a, "/customer-accounts/overview")
    assert overview["as_of"] == "2026-03-14"
    assert overview["totals"]["sales_today_minor"] == 0                     # dated tomorrow from where the UTC clock stands
    summary = await get_json(world, a, "/sales/summary")
    assert summary["as_of"] == "2026-03-14" and summary["today"]["sales_count"] == 0


async def _overdue_flag(world, org, client_id: int) -> tuple[bool, int]:
    statement = await get_json(world, org, f"/customer-accounts/{client_id}/statement")
    (entry,) = statement["entries"]
    return entry["overdue"], statement["summary"]["overdue_minor"]


async def test_overdue_turns_over_at_local_midnight(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await set_zone(world, a, "Asia/Kolkata")
    await sale(world, a, client, 1000, "2026-03-10", due_date="2026-03-14")
    at(monkeypatch, "2026-03-14T18:29:00")                      # 23:59 on the 14th in Kolkata: due today, not yet overdue
    assert await _overdue_flag(world, a, client) == (False, 0)
    at(monkeypatch, "2026-03-14T18:30:00")                      # 00:00 on the 15th in Kolkata
    assert await _overdue_flag(world, a, client) == (True, 1000)
    # The customer list and the overview use the same day.
    listing = await get_json(world, a, "/customer-accounts?overdue=true")
    assert listing["total"] == 1 and listing["summary"]["overdue_minor"] == 1000
    assert (await get_json(world, a, "/customer-accounts/overview"))["totals"]["overdue_minor"] == 1000


async def test_a_utc_organization_turns_overdue_at_utc_midnight(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-03-10", due_date="2026-03-14")
    at(monkeypatch, "2026-03-14T18:30:00")
    assert await _overdue_flag(world, a, client) == (False, 0)
    at(monkeypatch, "2026-03-15T00:00:00")
    assert await _overdue_flag(world, a, client) == (True, 1000)


async def test_the_far_east_and_far_west_see_different_days_at_one_instant(world, monkeypatch):
    a, b = world.a, world.b
    at(monkeypatch, "2026-03-14T10:30:00")                       # 14 March 10:30 UTC
    await set_zone(world, a, "Pacific/Kiritimati")               # 00:30 on the 15th
    await set_zone(world, b, "Etc/GMT+12")                       # 22:30 on the 13th
    assert (await get_json(world, a, "/customer-accounts/overview"))["as_of"] == "2026-03-15"
    assert (await get_json(world, b, "/customer-accounts/overview"))["as_of"] == "2026-03-13"
    at(monkeypatch, "2026-03-15T06:30:00")
    await set_zone(world, a, "America/Los_Angeles")              # 23:30 on the 14th (PDT)
    assert (await get_json(world, a, "/customer-accounts/overview"))["as_of"] == "2026-03-14"


async def test_a_daylight_saving_zone_in_the_overview(world, monkeypatch):
    a = world.a
    await set_zone(world, a, "America/New_York")
    at(monkeypatch, "2026-11-02T04:59:00")
    assert (await get_json(world, a, "/customer-accounts/overview"))["as_of"] == "2026-11-01"
    at(monkeypatch, "2026-11-02T05:00:00")
    assert (await get_json(world, a, "/customer-accounts/overview"))["as_of"] == "2026-11-02"


async def test_the_default_sales_range_is_the_local_month(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await set_zone(world, a, "Asia/Kolkata")
    at(monkeypatch, "2026-03-31T20:00:00")                       # 01:30 on 1 April in Kolkata
    await sale(world, a, client, 700, "2026-04-01")
    await sale(world, a, client, 300, "2026-03-31")
    summary = await get_json(world, a, "/sales/summary")
    assert (summary["date_from"], summary["date_to"]) == ("2026-04-01", "2026-04-01")
    assert summary["sales_total_minor"] == 700
    assert summary["month_to_date"] == {"date_from": "2026-04-01", "date_to": "2026-04-01", "sales_count": 1, "sales_total_minor": 700}


async def test_settlement_in_sales_and_payments_uses_the_local_day(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await set_zone(world, a, "Asia/Kolkata")
    bill = await sale(world, a, client, 1000, "2026-03-10", due_date="2026-03-14")
    at(monkeypatch, "2026-03-14T18:30:00")                       # the 15th in Kolkata: overdue; the 14th in UTC: not
    register = await get_json(world, a, "/sales?overdue=true")
    assert [row["id"] for row in register["data"]] == [bill["id"]]
    assert (await get_json(world, a, f"/sales/{bill['id']}"))["overdue"] is True
    receipt = await world.request("POST", base(a) + f"/customer-accounts/{client}/payments", a.owner_id,
                                  json={"entry_date": "2026-03-15", "amount_minor": 400, "method": "upi"})
    assert receipt.status_code == 200, receipt.text
    payments = await get_json(world, a, "/customer-accounts/payments")
    assert payments["data"][0]["settles"][0]["amount_minor"] == 400


async def test_goods_and_stock_default_dates_are_the_local_day(world, monkeypatch):
    a = world.a
    await set_zone(world, a, "Asia/Kolkata")
    at(monkeypatch, "2026-03-14T19:30:00")
    received = await world.request("POST", base(a) + "/goods-ledger/receipts", a.owner_id,
                                   json={"client_id": a.client_id, "description": "Sacks", "quantity_milli": 5000, "unit": "kg"})
    assert received.status_code == 200, received.text
    assert received.json()["entry_date"] == "2026-03-15"
    released = await world.request("POST", base(a) + f"/goods-ledger/{received.json()['id']}/releases", a.owner_id, json={"quantity_milli": 1000})
    assert released.status_code == 200, released.text
    out = await world.db.one("SELECT entry_date FROM goods_ledger_entries WHERE org_id = ? AND direction = 'OUT' ORDER BY id DESC", [a.org_id])
    assert out["entry_date"] == "2026-03-15"
    movement = await world.request("POST", base(a) + "/stock-movements", a.owner_id,
                                   json={"item_id": a.stock_item_id, "quantity_milli": 1000, "reason": "purchase"})
    assert movement.status_code == 200, movement.text
    assert movement.json()["movement_date"] == "2026-03-15"


async def test_voiding_a_sale_dates_its_stock_restore_with_the_local_day(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    await world.db.execute("DELETE FROM stock_movements WHERE org_id = ? AND reference_type = 'account_entry'", [a.org_id])
    client = await new_client(world, a)
    await set_zone(world, a, "Asia/Kolkata")
    at(monkeypatch, "2026-03-14T19:30:00")
    bill = await world.request(
        "POST", base(a) + f"/customer-accounts/{client}/sales", a.owner_id,
        json={"entry_date": "2026-03-15", "lines": [{"description": "Stocked", "quantity": 1, "unit_price_minor": 500, "item_id": a.stock_item_id}]})
    assert bill.status_code == 200, bill.text
    voided = await world.request("POST", base(a) + f"/customer-accounts/entries/{bill.json()['sale']['id']}/void", a.owner_id, json={"reason": "oops"})
    assert voided.status_code == 200, voided.text
    restore = await world.db.one(
        "SELECT movement_date FROM stock_movements WHERE org_id = ? AND reason = 'void_restore' AND item_id = ?", [a.org_id, a.stock_item_id])
    assert restore is not None and restore["movement_date"] == "2026-03-15"


async def test_one_organizations_zone_never_moves_anothers_day(world, monkeypatch):
    at(monkeypatch, "2026-03-14T19:30:00")
    await set_zone(world, world.a, "Asia/Kolkata")
    assert (await get_json(world, world.a, "/customer-accounts/overview"))["as_of"] == "2026-03-15"
    assert (await get_json(world, world.b, "/customer-accounts/overview"))["as_of"] == "2026-03-14"


# --------------------------------------------------------------------------------------------------------------- migration 34

async def test_migration_34_adds_the_column_with_utc_for_existing_orgs():
    client = FakeTursoClient()
    for statement in CURRENT_SCHEMA:
        await client.execute(statement)
    await client.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    await client.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'acme', 'Acme', '₹')")
    await migrate(client)
    assert (await client.one("SELECT timezone FROM orgs WHERE id = 1"))["timezone"] == "UTC"
    await client.close()
