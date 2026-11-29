"""Daily cash close and the day lock (docs/retail-api-contract.md, "Reports and day close"): the expected figures of a scripted day,
closing with a variance, the 409 on a second close, reopening, the lock on every account write and on void, roles (the cashier sees only
today's totals), the history, the organization timezone, events, export and tenant isolation."""
from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app import org_time

TODAY = "2026-03-15"
LOCKED = "This day is closed; ask an owner or admin to reopen it"
ROLE_DENIED = "Your organization role cannot perform this action"


def at(monkeypatch, iso_utc: str) -> None:
    moment = datetime.fromisoformat(iso_utc).replace(tzinfo=UTC)
    monkeypatch.setattr(org_time, "utc_now", lambda: moment)


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    at(monkeypatch, f"{TODAY}T10:00:00")


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def get_json(world, org, path: str, user: int | None = None) -> dict:
    response = await get(world, org, path, user)
    assert response.status_code == 200, response.text
    return response.json()


async def close(world, org, counted: dict | None = None, day: str = TODAY, user: int | None = None, **extra):
    body = {"date": day, "counted": counted if counted is not None else {"cash": 500}, **extra}
    return await post(world, org, "/reports/daily-close", body, user)


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await post(world, org, "/clients", {"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int, day: str = TODAY, **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def script_a_day(world, org) -> dict:
    """2026-03-15: cash sale 600 (cash), cash sale 400 (upi), credit sale 1000, UPI payment 250 and cash payment 100 on account, a return of
    200 refunded in cash, a voided sale of 300 and a voided cash sale of 150 (its payment goes with it)."""
    await clear_ledger(world, org)
    client = await new_client(world, org)
    await sale(world, org, client, 600, paid_now_minor=600, method="cash")
    await sale(world, org, client, 400, paid_now_minor=400, method="upi")
    credit = await sale(world, org, client, 1000)
    pay_upi = await post(world, org, f"/customer-accounts/{client}/payments", {"entry_date": TODAY, "amount_minor": 250, "method": "upi"})
    pay_cash = await post(world, org, f"/customer-accounts/{client}/payments", {"entry_date": TODAY, "amount_minor": 100, "method": "cash"})
    returned = await post(world, org, f"/customer-accounts/{client}/returns", {
        "entry_date": TODAY, "lines": [{"description": "Widget", "quantity": 1, "unit_price_minor": 200}], "refund_now": True, "refund_method": "cash"})
    assert returned.status_code == 200, returned.text
    gone = await sale(world, org, client, 300)
    await post(world, org, f"/customer-accounts/entries/{gone['sale']['id']}/void", {"reason": "mistake"})
    gone_cash = await sale(world, org, client, 150, paid_now_minor=150, method="cash")
    await post(world, org, f"/customer-accounts/entries/{gone_cash['sale']['id']}/void", {"reason": "mistake"})
    return {"client": client, "credit": credit["sale"]["id"], "pay_upi": pay_upi.json()["id"], "pay_cash": pay_cash.json()["id"],
            "return": returned.json()["return"]["id"]}


# ================================================================================================== expected figures

async def test_the_expected_figures_of_a_scripted_day(world):
    a = world.a
    await script_a_day(world, a)
    body = await get_json(world, a, "/reports/daily-close")
    assert body["date"] == TODAY and body["today"] == TODAY and body["is_today"] is True and body["currency"] == "INR"
    assert body["sales"] == {"count": 3, "total_minor": 2000, "cash_sales_minor": 1000, "credit_sales_minor": 1000}
    assert body["returns"] == {"count": 1, "total_minor": 200}
    assert body["voided"] == {"count": 2, "total_minor": 450}           # the cash sale's own payment is not counted a second time
    methods = {m["method"]: m for m in body["methods"]}
    assert [m["method"] for m in body["methods"]] == ["cash", "upi", "card", "bank"]
    assert (methods["cash"]["received_minor"], methods["cash"]["from_sales_minor"], methods["cash"]["from_payments_minor"]) == (700, 600, 100)
    assert (methods["cash"]["refunded_minor"], methods["cash"]["expected_minor"]) == (200, 500)
    assert (methods["upi"]["received_minor"], methods["upi"]["from_sales_minor"], methods["upi"]["from_payments_minor"], methods["upi"]["expected_minor"]) == (650, 400, 250, 650)
    assert methods["card"]["expected_minor"] == methods["bank"]["expected_minor"] == 0
    assert body["expected_cash_minor"] == 500
    assert body["totals"] == {"received_minor": 1350, "refunded_minor": 200, "expected_minor": 1150, "unclassified_minor": 0}
    assert body["unclassified_count"] == 0
    assert body["close"] is None and body["locked"] is False


async def test_a_return_that_is_only_credited_pays_nothing_out_and_other_days_are_not_counted(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 800, paid_now_minor=800, method="cash")
    await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": TODAY, "lines": [{"description": "W", "quantity": 1, "unit_price_minor": 100}]})
    await sale(world, a, client, 999, day="2026-03-14", paid_now_minor=999, method="cash")
    body = await get_json(world, a, "/reports/daily-close")
    assert body["expected_cash_minor"] == 800 and body["returns"]["total_minor"] == 100
    yesterday = await get_json(world, a, "/reports/daily-close?date=2026-03-14")
    assert yesterday["expected_cash_minor"] == 999 and yesterday["is_today"] is False and yesterday["date"] == "2026-03-14"


async def test_a_quiet_day_and_bad_dates(world):
    a = world.a
    await clear_ledger(world, a)
    body = await get_json(world, a, "/reports/daily-close?date=2026-03-01")
    assert body["sales"]["count"] == 0 and body["expected_cash_minor"] == 0 and body["totals"]["expected_minor"] == 0
    assert (await get(world, a, "/reports/daily-close?date=15-03-2026")).status_code == 422
    assert (await get(world, a, "/reports/daily-close?date=2026-02-31")).status_code == 422
    future = await get_json(world, a, "/reports/daily-close?date=2026-03-20")           # reading a future day is harmless
    assert future["is_future"] is True and future["expected_cash_minor"] == 0


async def test_other_currencies_are_not_counted_in_the_expected_cash(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await world.db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, method, reference_no, items_json) "
        "VALUES (?, ?, 'PAYMENT', 'CREDIT', 5000, 'USD', ?, 'cash', 'R-USD-1', '[]')", [a.org_id, client, TODAY])
    assert (await get_json(world, a, "/reports/daily-close"))["expected_cash_minor"] == 0


# ======================================================================================================== closing

async def test_closing_records_expected_counted_and_variance_per_method(world):
    a = world.a
    await script_a_day(world, a)
    response = await close(world, a, {"cash": 480, "upi": 650}, note="  Drawer was short  ")
    assert response.status_code == 200, response.text
    body = response.json()
    record = body["close"]
    assert record["status"] == "closed" and body["locked"] is True and record["close_date"] == TODAY
    assert record["expected"] == {"cash": 500, "upi": 650, "card": 0, "bank": 0}
    assert record["counted"] == {"cash": 480, "upi": 650}
    assert record["variance"] == {"cash": -20, "upi": 0} and record["variance_total_minor"] == -20
    assert record["note"] == "Drawer was short" and record["closed_by_user_id"] == a.owner_id and record["closed_by_name"] == "A owner"
    assert record["closed_at"] and record["reopened_at"] is None and record["reopen_reason"] == ""
    again = await get_json(world, a, "/reports/daily-close")
    assert again["close"] == record and again["locked"] is True


async def test_an_overage_is_positive_and_an_exact_count_is_zero(world):
    a = world.a
    await script_a_day(world, a)
    record = (await close(world, a, {"cash": 530, "upi": 650, "card": 0, "bank": 10})).json()["close"]
    assert record["variance"] == {"cash": 30, "upi": 0, "card": 0, "bank": 10}


async def test_a_day_cannot_be_closed_twice_nor_before_it_has_happened_nor_without_counting(world):
    a = world.a
    await script_a_day(world, a)
    assert (await close(world, a)).status_code == 200
    second = await close(world, a)
    assert second.status_code == 409 and second.json()["detail"] == "This day is already closed"
    future = await close(world, a, day="2026-03-16")
    assert future.status_code == 422 and future.json()["detail"] == "You can only close today or an earlier day"
    nothing = await close(world, a, {}, day="2026-03-14")
    assert nothing.status_code == 422 and nothing.json()["detail"] == "Enter the counted amount for at least one payment method"
    assert (await close(world, a, {"cash": -1}, day="2026-03-14")).status_code == 422
    assert (await close(world, a, {"gold": 5}, day="2026-03-14")).status_code == 422
    assert (await close(world, a, {"cash": 1.5}, day="2026-03-14")).status_code == 422
    assert (await close(world, a, day="2026-02-30")).status_code == 422
    assert (await close(world, a, day="2026-03-14")).status_code == 200            # a past day closes fine


async def test_only_an_owner_or_admin_closes_a_day(world):
    a = world.a
    for user in (a.member_id, a.viewer_id, a.cashier_id):
        response = await close(world, a, user=user)
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED
    assert (await close(world, a, user=a.admin_id)).status_code == 200
    assert (await get_json(world, a, "/reports/daily-close"))["close"]["closed_by_user_id"] == a.admin_id


# ========================================================================================================= the lock

async def test_a_closed_day_refuses_every_write_dated_that_day(world):
    a = world.a
    ids = await script_a_day(world, a)
    client = ids["client"]
    assert (await close(world, a)).status_code == 200
    writes = [
        ("sale", f"/customer-accounts/{client}/sales", {"entry_date": TODAY, "amount_minor": 100}),
        ("payment", f"/customer-accounts/{client}/payments", {"entry_date": TODAY, "amount_minor": 100, "method": "cash"}),
        ("return", f"/customer-accounts/{client}/returns", {"entry_date": TODAY, "lines": [{"description": "W", "quantity": 1, "unit_price_minor": 10}]}),
        ("opening balance", f"/customer-accounts/{client}/opening-balance", {"entry_date": TODAY, "amount_minor": 100}),
        ("adjustment", f"/customer-accounts/{client}/adjustments", {"entry_date": TODAY, "direction": "DEBIT", "amount_minor": 5, "note": "x"}),
        ("refund", f"/customer-accounts/{client}/refunds", {"entry_date": TODAY, "amount_minor": 5, "method": "cash"}),
    ]
    for name, path, body in writes:
        response = await post(world, a, path, body)
        assert response.status_code == 409 and response.json()["detail"] == LOCKED, f"{name}: {response.status_code} {response.text}"
    for name, entry_id in (("sale", ids["credit"]), ("payment", ids["pay_upi"]), ("return", ids["return"])):
        response = await post(world, a, f"/customer-accounts/entries/{entry_id}/void", {"reason": "oops"})
        assert response.status_code == 409 and response.json()["detail"] == LOCKED, f"void {name}: {response.status_code} {response.text}"
    # nothing changed: the same figures as before the refused writes
    body = await get_json(world, a, "/reports/daily-close")
    assert body["sales"]["count"] == 3 and body["expected_cash_minor"] == 500


async def test_the_lock_is_one_day_only_and_leaves_other_organizations_alone(world):
    a, b = world.a, world.b
    ids = await script_a_day(world, a)
    assert (await close(world, a)).status_code == 200
    ok = await post(world, a, f"/customer-accounts/{ids['client']}/sales", {"entry_date": "2026-03-14", "amount_minor": 100})
    assert ok.status_code == 200
    other = await post(world, b, f"/customer-accounts/{b.client_id}/sales", {"entry_date": TODAY, "amount_minor": 100})
    assert other.status_code == 200
    assert (await close(world, a, day="2026-03-14")).status_code == 200
    assert (await post(world, a, f"/customer-accounts/{ids['client']}/sales", {"entry_date": "2026-03-14", "amount_minor": 1})).json()["detail"] == LOCKED
    assert (await post(world, a, f"/customer-accounts/{ids['client']}/sales", {"entry_date": "2026-03-13", "amount_minor": 1})).status_code == 200


async def test_the_cashier_is_locked_out_of_a_closed_today(world):
    a = world.a
    ids = await script_a_day(world, a)
    assert (await close(world, a)).status_code == 200
    response = await post(world, a, f"/customer-accounts/{ids['client']}/sales", {"entry_date": TODAY, "amount_minor": 50}, a.cashier_id)
    assert response.status_code == 409 and response.json()["detail"] == LOCKED


async def test_reopening_lifts_the_lock_and_a_second_close_replaces_the_figures(world):
    a = world.a
    ids = await script_a_day(world, a)
    client = ids["client"]
    assert (await close(world, a, {"cash": 500})).status_code == 200
    reopened = await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "  Missed a sale  "})
    assert reopened.status_code == 200, reopened.text
    body = reopened.json()
    record = body["close"]
    assert record["status"] == "reopened" and body["locked"] is False and record["reopen_reason"] == "Missed a sale"
    assert record["reopened_by_user_id"] == a.owner_id and record["reopened_by_name"] == "A owner" and record["reopened_at"]
    assert record["expected"] == {"cash": 500, "upi": 650, "card": 0, "bank": 0}            # the earlier figures stay until it is closed again
    late = await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": TODAY, "amount_minor": 70, "paid_now_minor": 70, "method": "cash"})
    assert late.status_code == 200, late.text
    voided = await post(world, a, f"/customer-accounts/entries/{ids['credit']}/void", {"reason": "oops"})
    assert voided.status_code == 200
    closed_again = await close(world, a, {"cash": 570}, note="Second count")
    assert closed_again.status_code == 200, closed_again.text
    record = closed_again.json()["close"]
    assert record["status"] == "closed" and record["expected"]["cash"] == 570 and record["variance"] == {"cash": 0} and record["note"] == "Second count"
    assert record["reopen_reason"] == "Missed a sale"                      # the record remembers it was reopened
    assert closed_again.json()["locked"] is True
    assert (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": TODAY, "amount_minor": 1})).json()["detail"] == LOCKED
    count = await world.db.one("SELECT COUNT(*) AS n FROM day_closes WHERE org_id = ?", [a.org_id])
    assert count["n"] == 1                                                # one row per day, whatever happened to it


async def test_reopen_rules(world):
    a = world.a
    await script_a_day(world, a)
    missing = await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "x"})
    assert missing.status_code == 404
    assert (await close(world, a)).status_code == 200
    for user in (a.member_id, a.viewer_id, a.cashier_id):
        response = await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "x"}, user)
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED
    assert (await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "  "})).status_code == 422
    assert (await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {})).status_code == 422
    assert (await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "ok"}, a.admin_id)).status_code == 200
    again = await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "twice"})
    assert again.status_code == 409 and again.json()["detail"] == "This day is not closed"
    assert (await post(world, a, "/reports/daily-close/not-a-date/reopen", {"reason": "x"})).status_code == 422


# ================================================================================================ roles, history, tz

async def test_the_cashier_sees_only_todays_totals(world):
    a = world.a
    await script_a_day(world, a)
    body = await get_json(world, a, "/reports/daily-close", a.cashier_id)
    assert body["date"] == TODAY and body["expected_cash_minor"] == 500
    assert (await get_json(world, a, f"/reports/daily-close?date={TODAY}", a.cashier_id))["date"] == TODAY
    other_day = await get(world, a, "/reports/daily-close?date=2026-03-14", a.cashier_id)
    assert other_day.status_code == 403 and other_day.json()["detail"] == "A cashier can only see today's totals"
    for path in ("/reports/daily-close/history", "/reports/aging", "/reports/sales-by", "/reports/stock-valuation", "/reports/tax-summary"):
        response = await get(world, a, path, a.cashier_id)
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED, path


async def test_a_viewer_and_a_member_read_the_day_but_cannot_close_it(world):
    a = world.a
    await script_a_day(world, a)
    for user in (a.viewer_id, a.member_id):
        assert (await get_json(world, a, "/reports/daily-close", user))["expected_cash_minor"] == 500
        assert (await get(world, a, "/reports/daily-close/history", user)).status_code == 200


async def test_the_history_lists_closes_newest_day_first_and_pages(world):
    a = world.a
    await clear_ledger(world, a)
    for day in ("2026-03-10", "2026-03-12", "2026-03-11"):
        assert (await close(world, a, {"cash": 0}, day=day)).status_code == 200
    await post(world, a, "/reports/daily-close/2026-03-12/reopen", {"reason": "check"})
    body = await get_json(world, a, "/reports/daily-close/history")
    assert [(r["close_date"], r["status"]) for r in body["data"]] == [("2026-03-12", "reopened"), ("2026-03-11", "closed"), ("2026-03-10", "closed")]
    assert body["total"] == 3 and body["limit"] == 50 and body["offset"] == 0
    page = await get_json(world, a, "/reports/daily-close/history?limit=1&offset=1")
    assert [r["close_date"] for r in page["data"]] == ["2026-03-11"] and page["total"] == 3
    ranged = await get_json(world, a, "/reports/daily-close/history?date_from=2026-03-11&date_to=2026-03-11")
    assert [r["close_date"] for r in ranged["data"]] == ["2026-03-11"]
    assert (await get(world, a, "/reports/daily-close/history?date_from=2026-03-12&date_to=2026-03-01")).status_code == 422


async def test_the_default_day_is_the_organizations_local_day_at_1am_in_kolkata(world, monkeypatch):
    a = world.a
    await clear_ledger(world, a)
    await world.db.execute("UPDATE orgs SET timezone = 'Asia/Kolkata' WHERE id = ?", [a.org_id])
    at(monkeypatch, "2026-03-14T19:30:00")           # 01:00 on the 15th in Kolkata, still the 14th in UTC
    client = await new_client(world, a)
    assert (await sale(world, a, client, 300, day="2026-03-15", paid_now_minor=300, method="cash"))["payment"]
    body = await get_json(world, a, "/reports/daily-close")
    assert body["date"] == "2026-03-15" and body["today"] == "2026-03-15" and body["expected_cash_minor"] == 300
    assert (await get_json(world, a, "/reports/daily-close", a.cashier_id))["date"] == "2026-03-15"
    assert (await close(world, a, {"cash": 300})).status_code == 200                 # the 15th is "today" there, so it can be closed
    assert (await close(world, a, {"cash": 0}, day="2026-03-16")).status_code == 422
    # a UTC organization at the same instant is still on the 14th: it cannot close the 15th yet
    await world.db.execute("UPDATE orgs SET timezone = 'UTC' WHERE id = ?", [a.org_id])
    assert (await get_json(world, a, "/reports/daily-close"))["date"] == "2026-03-14"
    refused = await close(world, a, {"cash": 0}, day="2026-03-15")
    assert refused.status_code == 422 and refused.json()["detail"] == "You can only close today or an earlier day"


# ===================================================================================== events, export, tenancy

async def test_closing_and_reopening_are_audited(world):
    a = world.a
    await script_a_day(world, a)
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await close(world, a, {"cash": 480})
    await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "recount"}, a.admin_id)
    await close(world, a, {"cash": 500})
    events = await world.db.query("SELECT event_type, org_id, entity_type, entity_id, actor_id, payload_json FROM events WHERE id > ? ORDER BY id", [before])
    assert [e["event_type"] for e in events] == ["day.closed", "day.reopened", "day.closed"]
    row = await world.db.one("SELECT id FROM day_closes WHERE org_id = ?", [a.org_id])
    assert all(e["org_id"] == a.org_id and e["entity_type"] == "day_closes" and e["entity_id"] == row["id"] for e in events)
    assert events[1]["actor_id"] == a.admin_id and "recount" in events[1]["payload_json"]
    assert '"variance": {"cash": -20}' in events[0]["payload_json"]


async def test_a_refused_close_writes_no_event(world):
    a = world.a
    await script_a_day(world, a)
    await close(world, a)
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    assert (await close(world, a)).status_code == 409
    assert (await post(world, a, "/reports/daily-close/2026-03-01/reopen", {"reason": "x"})).status_code == 404
    assert (await world.db.one("SELECT COUNT(*) AS n FROM events WHERE id > ?", [before]))["n"] == 0


async def test_day_closes_are_in_the_organization_export_and_purge(world):
    from app import tenant
    a = world.a
    await script_a_day(world, a)
    await close(world, a)
    export = await world.request("GET", base(a) + "/export", a.owner_id)
    assert export.status_code == 200 and [r["close_date"] for r in export.json()["day_closes"]] == [TODAY]
    assert "day_closes" in tenant.ORG_TABLES


async def test_the_lock_helper_is_quiet_without_a_close_and_ignores_timestamps(world):
    from app import day_close
    a = world.a
    await day_close.ensure_day_open(world.db, a.org_id, TODAY)
    for empty in (None, ""):                                  # fails closed: a write that names no day must not slip past the lock
        with pytest.raises(ValueError):
            await day_close.ensure_day_open(world.db, a.org_id, empty)
    await close(world, a, {"cash": 0})
    with pytest.raises(Exception) as caught:
        await day_close.ensure_day_open(world.db, a.org_id, f"{TODAY} 23:59:59")
    assert getattr(caught.value, "detail", "") == LOCKED
    await day_close.ensure_day_open(world.db, world.b.org_id, TODAY)            # another organization is unaffected


async def test_closing_is_per_organization(world):
    a, b = world.a, world.b
    assert (await close(world, a, {"cash": 0})).status_code == 200
    assert (await close(world, b, {"cash": 0})).status_code == 200                 # the same date in another organization is its own close
    foreign = await post(world, a, "/reports/daily-close", {"date": TODAY, "counted": {"cash": 1}}, b.owner_id)
    assert foreign.status_code in (403, 404)
    assert (await get_json(world, b, "/reports/daily-close/history"))["total"] == 1


# ============================================================================================ review fixes (unclassified, race, cashier)

async def test_payments_and_refunds_with_a_legacy_method_are_reported_not_silently_dropped(world):
    a = world.a
    ids = await script_a_day(world, a)
    clean = await get_json(world, a, "/reports/daily-close")
    assert clean["totals"]["unclassified_minor"] == 0 and clean["unclassified_count"] == 0
    # legacy rows: the upi payment of 250 becomes 'cheque', the cash payment of 100 an empty method, the cash refund of 200 'voucher'
    await world.db.execute("UPDATE account_entries SET method = 'cheque' WHERE org_id = ? AND id = ?", [a.org_id, ids["pay_upi"]])
    await world.db.execute("UPDATE account_entries SET method = '' WHERE org_id = ? AND id = ?", [a.org_id, ids["pay_cash"]])
    await world.db.execute("UPDATE account_entries SET method = 'voucher' WHERE org_id = ? AND entry_type = 'REFUND'", [a.org_id])
    body = await get_json(world, a, "/reports/daily-close")
    assert [m["method"] for m in body["methods"]] == ["cash", "upi", "card", "bank"]            # the methods array stays the four
    assert body["totals"]["unclassified_minor"] == 250 + 100 - 200 and body["unclassified_count"] == 3
    methods = {m["method"]: m for m in body["methods"]}
    assert methods["cash"]["expected_minor"] == 600 and methods["upi"]["expected_minor"] == 400      # only the classified ones
    assert body["totals"]["expected_minor"] == 1000                                                   # classified only: unchanged meaning
    assert body["totals"]["received_minor"] == 1000 and body["totals"]["refunded_minor"] == 0
    await world.db.execute("UPDATE account_entries SET method = 'CASH' WHERE org_id = ? AND id = ?", [a.org_id, ids["pay_cash"]])
    assert (await get_json(world, a, "/reports/daily-close"))["unclassified_count"] == 2           # a case difference is still the method


async def test_a_partly_paid_sale_counts_as_one_sale_in_the_cash_bucket_as_documented(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, paid_now_minor=400, method="cash")
    await sale(world, a, client, 500)
    body = await get_json(world, a, "/reports/daily-close")
    # classified per sale (a sale with a payment linked to it is a cash sale, as in the Sales register), not split by amount;
    # the money actually taken is in the methods rows
    assert body["sales"] == {"count": 2, "total_minor": 1500, "cash_sales_minor": 1000, "credit_sales_minor": 500}
    assert {m["method"]: m["from_sales_minor"] for m in body["methods"]}["cash"] == 400


async def test_the_cashier_gets_the_totals_and_the_lock_but_never_the_close_record(world):
    a = world.a
    await script_a_day(world, a)
    assert (await close(world, a, {"cash": 480}, note="short")).status_code == 200
    seen = await get_json(world, a, "/reports/daily-close", a.cashier_id)
    assert seen["locked"] is True and seen["close"] is None
    assert seen["expected_cash_minor"] == 500 and seen["date"] == TODAY
    assert "short" not in str(seen) and "closed_by" not in str(seen)
    for user in (a.owner_id, a.admin_id, a.member_id, a.viewer_id):
        record = (await get_json(world, a, "/reports/daily-close", user))["close"]
        assert record["counted"] == {"cash": 480} and record["note"] == "short" and record["closed_by_name"] == "A owner"


async def test_a_sale_that_lands_while_the_figures_are_read_makes_the_close_refuse_and_a_second_close_works(world, monkeypatch):
    from app import day_close
    a = world.a
    ids = await script_a_day(world, a)
    real, calls = day_close.expected_figures, []

    async def racing(db, org_id, currency, day):
        figures = await real(db, org_id, currency, day)
        if not calls:
            calls.append(day)
            await sale(world, a, ids["client"], 90, paid_now_minor=90, method="cash")          # a sale dated the same day, after the read
        return figures

    monkeypatch.setattr(day_close, "expected_figures", racing)
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    refused = await close(world, a, {"cash": 500})
    assert refused.status_code == 409 and refused.json()["detail"] == day_close.FIGURES_CHANGED
    assert day_close.FIGURES_CHANGED == "A sale or payment for this day was just recorded or voided; review the totals and close the day again"
    assert (await world.db.one("SELECT COUNT(*) AS n FROM day_closes WHERE org_id = ?", [a.org_id]))["n"] == 0      # nothing recorded, not locked
    assert not any(e["event_type"] == "day.closed" for e in await world.db.query("SELECT event_type FROM events WHERE id > ?", [before]))
    assert (await get_json(world, a, "/reports/daily-close"))["locked"] is False
    again = await close(world, a, {"cash": 590})                                           # the second close recomputes and records the sale
    assert again.status_code == 200 and again.json()["close"]["expected"]["cash"] == 590 and again.json()["close"]["variance"] == {"cash": 0}


async def test_the_same_check_guards_closing_a_reopened_day_and_a_void_counts_as_a_change(world, monkeypatch):
    from app import day_close
    a = world.a
    ids = await script_a_day(world, a)
    assert (await close(world, a)).status_code == 200
    assert (await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "recount"})).status_code == 200
    real, calls = day_close.expected_figures, []

    async def racing(db, org_id, currency, day):
        figures = await real(db, org_id, currency, day)
        if not calls:
            calls.append(day)
            assert (await post(world, a, f"/customer-accounts/entries/{ids['credit']}/void", {"reason": "oops"})).status_code == 200
        return figures

    monkeypatch.setattr(day_close, "expected_figures", racing)
    refused = await close(world, a, {"cash": 500})
    assert refused.status_code == 409 and refused.json()["detail"] == day_close.FIGURES_CHANGED
    row = await world.db.one("SELECT status FROM day_closes WHERE org_id = ?", [a.org_id])
    assert row["status"] == "reopened"                                                     # still open for sales
    assert (await close(world, a, {"cash": 500})).status_code == 200


async def test_a_close_that_lost_a_race_to_another_close_says_already_closed_and_one_that_lost_to_a_reopen_retries(world, monkeypatch):
    from app import day_close
    a = world.a
    await script_a_day(world, a)
    real = day_close.expected_figures
    state = {"status": "closed", "done": False}

    async def racing(db, org_id, currency, day):
        figures = await real(db, org_id, currency, day)
        if not state["done"]:
            state["done"] = True
            await world.db.execute(
                "INSERT INTO day_closes (org_id, close_date, expected_json, counted_json, variance_json, status) VALUES (?, ?, '{}', '{}', '{}', ?)",
                [a.org_id, day, state["status"]])
        return figures

    monkeypatch.setattr(day_close, "expected_figures", racing)
    lost = await close(world, a, {"cash": 500})
    assert lost.status_code == 409 and lost.json()["detail"] == "This day is already closed"
    # the other writer's row is a reopened one by the time we look: not a conflict, the close is retried from that state and succeeds
    await world.db.execute("DELETE FROM day_closes WHERE org_id = ?", [a.org_id])
    state.update(status="reopened", done=False)
    retried = await close(world, a, {"cash": 500})
    assert retried.status_code == 200 and retried.json()["locked"] is True and retried.json()["close"]["expected"]["cash"] == 500
    assert (await world.db.one("SELECT COUNT(*) AS n FROM day_closes WHERE org_id = ?", [a.org_id]))["n"] == 1


async def test_the_reopen_reason_is_capped_at_500_characters(world):
    a = world.a
    await script_a_day(world, a)
    assert (await close(world, a)).status_code == 200
    too_long = await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "x" * 501})
    assert too_long.status_code == 422
    assert (await get_json(world, a, "/reports/daily-close"))["locked"] is True
    assert (await post(world, a, f"/reports/daily-close/{TODAY}/reopen", {"reason": "x" * 500})).status_code == 200
