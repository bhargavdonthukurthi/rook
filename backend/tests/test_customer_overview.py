"""Retail dashboard overview (GET /customer-accounts/overview): totals, trend, top debtors, recent entries, roles and tenancy."""
from __future__ import annotations

import pytest

from app import customer_accounts

TODAY = "2026-03-15"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def overview(world, org, query: str = "", user: int | None = None) -> dict:
    response = await get(world, org, f"/customer-accounts/overview{query}", user)
    assert response.status_code == 200, response.text
    return response.json()


async def new_client(world, org, name: str = "Ravi", **meta) -> int:
    response = await post(world, org, "/clients", {"name": name, "meta_json": meta})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int, day: str = TODAY, **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()["sale"]


async def pay(world, org, client_id: int, amount: int, day: str = TODAY) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/payments", {"entry_date": day, "amount_minor": amount, "method": "cash"})
    assert response.status_code == 200, response.text
    return response.json()


async def void(world, org, entry_id: int):
    response = await post(world, org, f"/customer-accounts/entries/{entry_id}/void", {"reason": "mistake"})
    assert response.status_code == 200, response.text


async def clear_ledger(world, org) -> None:
    """The world seeds one old credit sale per org; tests that need an empty ledger remove it."""
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


def zero_totals() -> dict:
    return {"owed_minor": 0, "overdue_minor": 0, "customers_owing": 0, "sales_today_minor": 0, "sales_month_minor": 0,
            "sales_count_month": 0, "received_today_minor": 0, "received_month_minor": 0, "payments_count_month": 0}


# --------------------------------------------------------------------------------------------------------------- empty

async def test_an_org_with_no_entries_gets_zeros_and_a_full_length_zero_trend(world):
    a = world.a
    await clear_ledger(world, a)
    body = await overview(world, a)
    assert body["as_of"] == TODAY and body["currency"]
    assert body["totals"] == zero_totals()
    assert body["top_debtors"] == [] and body["recent"] == []
    assert len(body["trend"]) == 30
    assert body["trend"][0]["date"] == "2026-02-14" and body["trend"][-1]["date"] == TODAY
    assert all(row["sales_minor"] == 0 and row["received_minor"] == 0 for row in body["trend"])
    assert set(body) == {"currency", "as_of", "totals", "trend", "top_debtors", "recent"}


# ------------------------------------------------------------------------------------------------------------- totals

async def test_sales_and_receipts_are_counted_for_today_this_month_and_not_the_previous_month(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 700, "2026-02-28")                     # previous month: not in month totals
    await pay(world, a, client, 100, "2026-02-27")
    await sale(world, a, client, 1000, "2026-03-03")                    # earlier this month
    await pay(world, a, client, 300, "2026-03-04")
    await sale(world, a, client, 2000, TODAY)                           # today
    await pay(world, a, client, 150, TODAY)
    totals = (await overview(world, a))["totals"]
    assert (totals["sales_today_minor"], totals["sales_month_minor"], totals["sales_count_month"]) == (2000, 3000, 2)
    assert (totals["received_today_minor"], totals["received_month_minor"], totals["payments_count_month"]) == (150, 450, 2)


async def test_a_cash_sale_counts_as_a_sale_and_as_received_money(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 2500, TODAY, paid_now_minor=2500, method="upi")
    body = await overview(world, a)
    totals = body["totals"]
    assert (totals["sales_today_minor"], totals["sales_count_month"]) == (2500, 1)
    assert (totals["received_today_minor"], totals["payments_count_month"]) == (2500, 1)
    assert totals["owed_minor"] == 0 and totals["customers_owing"] == 0
    assert body["trend"][-1] == {"date": TODAY, "sales_minor": 2500, "received_minor": 2500}


async def test_returns_refunds_openings_and_adjustments_are_not_sales_or_receipts(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, TODAY)
    for path, body in (("returns", {"entry_date": TODAY, "amount_minor": 100}),
                       ("refunds", {"entry_date": TODAY, "amount_minor": 50, "method": "cash"}),
                       ("adjustments", {"entry_date": TODAY, "direction": "CREDIT", "amount_minor": 20, "note": "x"}),
                       ("opening-balance", {"entry_date": TODAY, "amount_minor": 400})):
        assert (await post(world, a, f"/customer-accounts/{client}/{path}", body)).status_code == 200, path
    totals = (await overview(world, a))["totals"]
    assert (totals["sales_today_minor"], totals["sales_count_month"]) == (1000, 1)
    assert (totals["received_today_minor"], totals["payments_count_month"]) == (0, 0)


async def test_voided_entries_are_left_out_of_totals_and_trend_but_shown_in_recent(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    kept = await sale(world, a, client, 1000, TODAY)
    voided = await sale(world, a, client, 4000, TODAY)
    paid = (await pay(world, a, client, 500, TODAY))
    await void(world, a, voided["id"])
    await void(world, a, paid["id"])
    body = await overview(world, a)
    totals = body["totals"]
    assert (totals["sales_today_minor"], totals["sales_month_minor"], totals["sales_count_month"]) == (1000, 1000, 1)
    assert (totals["received_today_minor"], totals["payments_count_month"]) == (0, 0)
    assert totals["owed_minor"] == 1000
    assert body["trend"][-1] == {"date": TODAY, "sales_minor": 1000, "received_minor": 0}
    statuses = {r["id"]: r["status"] for r in body["recent"]}
    assert statuses == {kept["id"]: "active", voided["id"]: "void", paid["id"]: "void"}


async def test_a_voided_cash_sale_disappears_from_both_sales_and_receipts(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    cash = await sale(world, a, client, 900, TODAY, paid_now_minor=900)
    await void(world, a, cash["id"])
    body = await overview(world, a)
    assert body["totals"] == zero_totals()
    assert {r["status"] for r in body["recent"]} == {"void"} and len(body["recent"]) == 2


async def test_owed_overdue_and_customers_owing_equal_the_list_summary(world):
    a = world.a
    ravi, mina, zoya = [await new_client(world, a, n) for n in ("Ravi", "Mina", "Zoya")]
    walk_in = (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"]
    await sale(world, a, ravi, 1000, "2026-01-01", due_date="2026-01-15")
    await pay(world, a, ravi, 250, "2026-01-20")
    await sale(world, a, mina, 3000, "2026-03-10", due_date="2026-03-30")
    await sale(world, a, zoya, 500, "2026-01-01", due_date="2026-01-10")
    await pay(world, a, zoya, 700, "2026-01-12")                         # zoya is in credit: not netted against what others owe
    await sale(world, a, walk_in, 450, TODAY, paid_now_minor=450)
    summary = (await get(world, a, "/customer-accounts")).json()["summary"]
    totals = (await overview(world, a))["totals"]
    assert summary["total_owed_minor"] >= 3750 and summary["overdue_minor"] >= 750      # the world's seeded customer adds to both
    assert totals["owed_minor"] == summary["total_owed_minor"]
    assert totals["overdue_minor"] == summary["overdue_minor"]
    assert totals["customers_owing"] == summary["customers_owing"]


# --------------------------------------------------------------------------------------------------------------- trend

async def test_the_trend_has_one_row_per_day_oldest_first_with_zeros_included(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-03-09")
    await sale(world, a, client, 250, "2026-03-09")
    await pay(world, a, client, 400, "2026-03-11")
    await sale(world, a, client, 77, "2026-03-08")                       # a 7-day window ending 2026-03-15 starts on 03-09
    body = await overview(world, a, "?days=7")
    assert [row["date"] for row in body["trend"]] == [f"2026-03-{day:02d}" for day in range(9, 16)]
    by_date = {row["date"]: row for row in body["trend"]}
    assert by_date["2026-03-09"] == {"date": "2026-03-09", "sales_minor": 1250, "received_minor": 0}
    assert by_date["2026-03-11"] == {"date": "2026-03-11", "sales_minor": 0, "received_minor": 400}
    assert by_date["2026-03-10"] == {"date": "2026-03-10", "sales_minor": 0, "received_minor": 0}
    assert sum(row["sales_minor"] for row in body["trend"]) == 1250       # the 03-08 sale is outside the window
    assert body["totals"]["sales_month_minor"] == 1327                    # but it is still in the month


async def test_the_trend_window_can_span_months_and_the_month_total_stays_the_calendar_month(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 600, "2026-02-20")
    await sale(world, a, client, 900, "2026-03-02")
    body = await overview(world, a, "?days=90")
    assert len(body["trend"]) == 90 and body["trend"][0]["date"] == "2025-12-16" and body["trend"][-1]["date"] == TODAY
    assert sum(row["sales_minor"] for row in body["trend"]) == 1500
    assert body["totals"]["sales_month_minor"] == 900                     # the month is the calendar month, not the window


async def test_days_must_be_between_7_and_90(world):
    a = world.a
    for bad in ("6", "0", "-1", "91", "abc", "7.5"):
        assert (await get(world, a, f"/customer-accounts/overview?days={bad}")).status_code == 422, bad
    for good, expected in (("7", 7), ("90", 90), ("45", 45)):
        assert len((await overview(world, a, f"?days={good}"))["trend"]) == expected
    assert len((await overview(world, a))["trend"]) == 30


# ---------------------------------------------------------------------------------------------------------- top debtors

async def test_top_debtors_are_the_five_largest_positive_balances_without_the_walk_in(world):
    a = world.a
    await clear_ledger(world, a)
    names = ["C1", "C2", "C3", "C4", "C5", "C6", "Credit", "Settled"]
    ids = {n: await new_client(world, a, n) for n in names}
    for index, name in enumerate(names[:6], start=1):
        await sale(world, a, ids[name], index * 1000, TODAY)
    await sale(world, a, ids["Credit"], 100, TODAY)
    await pay(world, a, ids["Credit"], 900, TODAY)                        # negative balance: never listed
    await sale(world, a, ids["Settled"], 300, TODAY)
    await pay(world, a, ids["Settled"], 300, TODAY)
    walk_in = (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"]
    await sale(world, a, walk_in, 99999, TODAY)                           # an unpaid walk-in sale is owed, but never listed as a debtor
    body = await overview(world, a)
    debtors = body["top_debtors"]
    assert [d["name"] for d in debtors] == ["C6", "C5", "C4", "C3", "C2"]
    assert [d["balance_minor"] for d in debtors] == [6000, 5000, 4000, 3000, 2000]
    assert debtors[0]["client_id"] == ids["C6"] and set(debtors[0]) == {"client_id", "name", "balance_minor", "overdue_minor", "oldest_overdue_days"}
    # C1..C6 (C1 is the one cut from the list) plus the walk-in customer's unpaid sale: owed totals count every receivable.
    assert body["totals"]["customers_owing"] == 7
    assert body["totals"]["owed_minor"] == 21000 + 99999


async def test_top_debtors_carry_their_overdue_amount_and_oldest_overdue_days(world):
    a = world.a
    await clear_ledger(world, a)
    late = await new_client(world, a, "Late")
    fine = await new_client(world, a, "Fine")
    await sale(world, a, late, 1000, "2026-03-01", due_date="2026-03-05")             # 10 days overdue on 2026-03-15
    await sale(world, a, late, 500, "2026-03-02", due_date="2026-03-12")              # 3 days overdue
    await sale(world, a, late, 200, "2026-03-10", due_date="2026-03-31")              # not due yet
    await sale(world, a, fine, 5000, "2026-03-10", due_date="2026-03-31")
    debtors = {d["name"]: d for d in (await overview(world, a))["top_debtors"]}
    assert debtors["Late"]["balance_minor"] == 1700 and debtors["Late"]["overdue_minor"] == 1500
    assert debtors["Late"]["oldest_overdue_days"] == 10
    assert debtors["Fine"]["overdue_minor"] == 0 and debtors["Fine"]["oldest_overdue_days"] is None
    assert (await overview(world, a))["totals"]["overdue_minor"] == 1500


# ------------------------------------------------------------------------------------------------------------------ recent

async def test_recent_is_the_latest_eight_entries_by_date_then_id_with_client_names(world):
    a = world.a
    await clear_ledger(world, a)
    ravi, mina = await new_client(world, a, "Ravi"), await new_client(world, a, "Mina")
    created = []
    for index in range(7):
        created.append((await sale(world, a, ravi, 100 + index, f"2026-03-{index + 1:02d}"))["id"])
    backdated = (await sale(world, a, mina, 999, "2026-03-02"))["id"]                # newest id, but an older date than most
    latest_payment = (await pay(world, a, mina, 50, "2026-03-14"))["id"]
    body = await overview(world, a)
    recent = body["recent"]
    assert len(recent) == 8
    assert [r["id"] for r in recent] == [latest_payment, created[6], created[5], created[4], created[3], created[2], backdated, created[1]]
    first = recent[0]
    assert first == {"id": latest_payment, "client_id": mina, "client_name": "Mina", "entry_type": "PAYMENT", "direction": "CREDIT",
                     "amount_minor": 50, "entry_date": "2026-03-14", "reference_no": "R-000001", "status": "active"}
    assert recent[1]["client_name"] == "Ravi" and recent[1]["entry_type"] == "SALE" and recent[1]["direction"] == "DEBIT"
    assert recent[-1]["id"] == created[1]


# ------------------------------------------------------------------------------------------------------ roles and tenancy

async def test_a_viewer_can_read_the_overview(world):
    a = world.a
    assert (await get(world, a, "/customer-accounts/overview", a.viewer_id)).status_code == 200


async def test_the_overview_is_a_static_route_not_a_client_id(world):
    a = world.a
    response = await get(world, a, "/customer-accounts/overview")
    assert response.status_code == 200 and "totals" in response.json()


async def test_another_orgs_data_never_appears_in_the_overview(world):
    a, b = world.a, world.b
    await clear_ledger(world, a)
    await clear_ledger(world, b)
    mine = await new_client(world, a, "Mine")
    theirs = await new_client(world, b, "Only In B")
    await sale(world, a, mine, 1000, TODAY)
    await sale(world, b, theirs, 7777, TODAY, paid_now_minor=1000)
    await pay(world, b, theirs, 11, TODAY)
    body = await overview(world, a)
    assert body["totals"]["sales_today_minor"] == 1000 and body["totals"]["received_today_minor"] == 0
    assert body["totals"]["owed_minor"] == 1000 and body["totals"]["customers_owing"] == 1
    assert [d["name"] for d in body["top_debtors"]] == ["Mine"]
    assert {r["client_name"] for r in body["recent"]} == {"Mine"}
    assert "Only In B" not in str(body) and "7777" not in str(body)
    theirs_body = await overview(world, b)
    assert theirs_body["totals"]["sales_today_minor"] == 7777 and [d["name"] for d in theirs_body["top_debtors"]] == ["Only In B"]


async def test_a_disabled_customer_accounts_module_blocks_the_overview(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'customer_accounts'", [a.org_id])
    assert (await get(world, a, "/customer-accounts/overview")).status_code in (403, 404)
