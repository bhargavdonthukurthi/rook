"""Retail reports (docs/retail-api-contract.md, "Reports and day close"): customer aging (bucket boundaries, parity with the statement),
sales by item / customer / category / day / method (totals equal /sales/summary), stock valuation (parity with /stock/summary), the tax
summary, CSV downloads, roles, module gating and tenancy. The daily close has its own file (test_day_close.py)."""
from __future__ import annotations

import csv
import io
import json

import pytest

from app import customer_accounts

TODAY = "2026-03-15"
ROLE_DENIED = "Your organization role cannot perform this action"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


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


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await post(world, org, "/clients", {"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int | None = None, day: str = "2026-03-01", **extra) -> dict:
    body = {"entry_date": day, **extra}
    if amount is not None:
        body["amount_minor"] = amount
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", body)
    assert response.status_code == 200, response.text
    return response.json()


async def pay(world, org, client_id: int, amount: int, day: str = "2026-03-10", method: str = "cash") -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/payments", {"entry_date": day, "amount_minor": amount, "method": method})
    assert response.status_code == 200, response.text
    return response.json()


async def void(world, org, entry_id: int) -> None:
    response = await post(world, org, f"/customer-accounts/entries/{entry_id}/void", {"reason": "mistake"})
    assert response.status_code == 200, response.text


async def new_item(world, org, name: str, cost: int | None, category: str = "", price: int = 500) -> int:
    result = await world.db.execute(
        "INSERT INTO items (org_id, name, sku, price_minor, cost_price_minor, category) VALUES (?, ?, ?, ?, ?, ?)",
        [org.org_id, name, f"SKU-{name}", price, cost, category])
    return int(result.last_insert_id)


def line(description: str, quantity: float, price: int, item_id: int | None = None, **extra) -> dict:
    out = {"description": description, "quantity": quantity, "unit_price_minor": price, **extra}
    if item_id is not None:
        out["item_id"] = item_id
    return out


# ================================================================================================================ aging

# Days late on 2026-03-15 -> due date. Every sale is entered on 2025-11-01 with an explicit due date and nothing is paid.
DUE = {0: "2026-03-15", 1: "2026-03-14", 30: "2026-02-13", 31: "2026-02-12", 60: "2026-01-14", 61: "2026-01-13", 90: "2025-12-15", 91: "2025-12-14"}


async def aging(world, org, query: str = "", user: int | None = None) -> dict:
    return await get_json(world, org, f"/reports/aging{query}", user)


async def test_aging_buckets_follow_the_days_past_the_due_date(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    amounts = {0: 1, 1: 2, 30: 4, 31: 8, 60: 16, 61: 32, 90: 64, 91: 128}
    for late, amount in amounts.items():
        await sale(world, a, client, amount * 100, day="2025-11-01", due_date=DUE[late])
    body = await aging(world, a)
    assert body["as_of"] == TODAY and body["currency"] == "INR" and body["other_currency_count"] == 0
    (row,) = body["data"]
    assert row["buckets"] == {"not_due": 100, "days_1_30": 600, "days_31_60": 2400, "days_61_90": 9600, "over_90": 12800}
    assert row["total_minor"] == 25500 and row["oldest_days_past_due"] == 91
    assert body["totals"] == {**row["buckets"], "total_minor": 25500, "customers": 1}
    assert body["total"] == 1 and body["limit"] == 50 and body["offset"] == 0


async def test_an_entry_without_a_due_date_ages_from_its_entry_date(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    opening = await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2026-01-14", "amount_minor": 500, "due_date": "2026-01-14"})
    assert opening.status_code == 200
    # the stored due date is what counts; clearing it falls back to the entry date (60 days ago -> 31-60)
    await world.db.execute("UPDATE account_entries SET due_date = NULL WHERE org_id = ? AND client_id = ?", [a.org_id, client])
    (row,) = (await aging(world, a))["data"]
    assert row["buckets"]["days_31_60"] == 500 and row["total_minor"] == 500


async def test_as_of_moves_the_age_and_defaults_to_today_in_the_org_timezone(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, day="2026-03-01", due_date="2026-03-10")
    assert (await aging(world, a))["data"][0]["buckets"]["days_1_30"] == 1000
    early = await aging(world, a, "?as_of=2026-03-10")
    assert early["as_of"] == "2026-03-10" and early["data"][0]["buckets"]["not_due"] == 1000
    assert (await aging(world, a, "?as_of=2026-05-20"))["data"][0]["buckets"]["days_61_90"] == 1000      # 71 days after the due date
    assert (await aging(world, a, "?as_of=2026-06-10"))["data"][0]["buckets"]["over_90"] == 1000         # 92 days
    assert (await get(world, a, "/reports/aging?as_of=2026-02-31")).status_code == 422
    assert (await get(world, a, "/reports/aging?as_of=nope")).json()["detail"].startswith("as_of must be a date in YYYY-MM-DD format")


async def test_as_of_is_a_true_as_of_entries_dated_after_it_do_not_exist_yet(world):
    a = world.a
    await clear_ledger(world, a)
    client, later_only = await new_client(world, a), await new_client(world, a, "Later")
    await sale(world, a, client, 1000, day="2026-03-01", due_date="2026-03-05")
    await sale(world, a, client, 700, day="2026-03-12", due_date="2026-03-13")          # after as_of: ignored
    await pay(world, a, client, 400, day="2026-03-12")                                  # after as_of: ignored (the balance is not reduced)
    await sale(world, a, later_only, 500, day="2026-03-14")                             # a customer who owes nothing yet on as_of
    past = await aging(world, a, "?as_of=2026-03-10")
    assert [r["name"] for r in past["data"]] == ["Ravi"]
    (row,) = past["data"]
    assert row["buckets"] == {"not_due": 0, "days_1_30": 1000, "days_31_60": 0, "days_61_90": 0, "over_90": 0} and row["total_minor"] == 1000
    assert past["totals"]["total_minor"] == 1000 and past["total"] == 1
    # parity with the statement of the same day: the statement `to=as_of` shows the balance the aging reports
    to = (await get_json(world, a, f"/customer-accounts/{client}/statement?to=2026-03-10"))["summary"]
    assert row["total_minor"] == to["balance_due_minor"]
    # the aging of later days and of today (no as_of) is unchanged: it settles everything
    assert (await aging(world, a, "?as_of=2026-03-12"))["data"][0]["total_minor"] == 1300
    today = await aging(world, a)
    assert {r["name"]: r["total_minor"] for r in today["data"]} == {"Ravi": 1300, "Later": 500}
    assert (await aging(world, a, "?as_of=2026-03-15")) == {**today}                    # as_of=today is the default report


async def test_aging_matches_the_statement_for_cash_sales_returns_refunds_and_voids(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2026-01-02", "amount_minor": 700, "due_date": "2026-01-20"})
    first = await sale(world, a, client, 1000, day="2026-01-05", due_date="2026-02-05")
    await sale(world, a, client, 600, day="2026-03-14", due_date="2026-03-24", paid_now_minor=600, method="cash")      # settled cash sale
    await sale(world, a, client, 900, day="2026-03-02", due_date="2026-03-12", paid_now_minor=300, method="upi")       # part paid
    voided = await sale(world, a, client, 4000, day="2026-02-01", due_date="2026-02-11")
    await void(world, a, voided["sale"]["id"])
    await pay(world, a, client, 400, day="2026-03-10")
    returned = await post(world, a, f"/customer-accounts/{client}/returns", {
        "entry_date": "2026-03-11", "lines": [{"description": "Widget", "quantity": 1, "unit_price_minor": 250}], "refund_now": True})
    assert returned.status_code == 200, returned.text
    await post(world, a, f"/customer-accounts/{client}/adjustments", {"entry_date": "2026-03-12", "direction": "DEBIT", "amount_minor": 50, "note": "fee"})
    statement = (await get_json(world, a, f"/customer-accounts/{client}/statement"))["summary"]
    body = await aging(world, a)
    (row,) = body["data"]
    assert row["total_minor"] == statement["balance_due_minor"] > 0
    late = sum(row["buckets"][b] for b in ("days_1_30", "days_31_60", "days_61_90", "over_90"))
    # the statement flags only entries that HAVE a due date as overdue; the 50 adjustment has none, so the aging ages it from its entry date
    assert late == statement["overdue_minor"] + 50
    assert row["oldest_days_past_due"] == statement["oldest_overdue_days"]
    assert first["sale"]["id"]                       # sanity: the oldest sale exists
    # the dashboard's "owed" is the same total
    overview = await get_json(world, a, "/customer-accounts/overview")
    assert body["totals"]["total_minor"] == overview["totals"]["owed_minor"]


async def test_aging_filters_totals_and_paging(world):
    a = world.a
    await clear_ledger(world, a)
    ravi, mina, zed = await new_client(world, a, "Ravi"), await new_client(world, a, "Mina"), await new_client(world, a, "Zed")
    await sale(world, a, ravi, 5000, day="2025-11-01", due_date=DUE[91])
    await sale(world, a, mina, 3000, day="2025-11-01", due_date=DUE[30])
    await sale(world, a, zed, 100, day="2025-11-01", due_date=DUE[0])
    body = await aging(world, a)
    assert [r["name"] for r in body["data"]] == ["Ravi", "Mina", "Zed"] and body["totals"]["total_minor"] == 8100 and body["totals"]["customers"] == 3
    only_old = await aging(world, a, "?bucket=over_90")
    assert [r["name"] for r in only_old["data"]] == ["Ravi"] and only_old["totals"]["customers"] == 1 and only_old["totals"]["total_minor"] == 5000
    assert [r["name"] for r in (await aging(world, a, "?q=mi"))["data"]] == ["Mina"]
    assert [r["name"] for r in (await aging(world, a, "?min_balance=3000"))["data"]] == ["Ravi", "Mina"]
    page = await aging(world, a, "?limit=1&offset=1")
    assert [r["name"] for r in page["data"]] == ["Mina"] and page["total"] == 3 and page["totals"]["total_minor"] == 8100
    assert (await get(world, a, "/reports/aging?bucket=soon")).status_code == 422
    assert (await get(world, a, "/reports/aging?limit=0")).status_code == 422


async def test_fully_settled_and_credit_customers_are_not_listed_and_other_currencies_are_not_mixed(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    paid = await new_client(world, a, "Paid")
    await sale(world, a, paid, 400, day="2026-03-01", paid_now_minor=400, method="cash")
    await sale(world, a, client, 700, day="2025-11-01", due_date=DUE[30])
    await world.db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, items_json) "
        "VALUES (?, ?, 'SALE', 'DEBIT', 9999, 'USD', '2025-11-01', '2026-02-01', 'S-USD-1', '[]')", [a.org_id, client])
    body = await aging(world, a)
    assert [r["name"] for r in body["data"]] == ["Ravi"] and body["totals"]["total_minor"] == 700 and body["other_currency_count"] == 1


async def test_the_walk_in_customers_unpaid_sale_is_a_receivable_in_the_aging(world):
    a = world.a
    await clear_ledger(world, a)
    walk = (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"]
    await sale(world, a, walk, 250, day="2026-03-14", due_date="2026-03-14")
    body = await aging(world, a)
    assert [r["name"] for r in body["data"]] == ["Walk-in customer"] and body["data"][0]["buckets"]["days_1_30"] == 250


# ============================================================================================================== sales by

async def sales_by(world, org, group_by: str, query: str = "", user: int | None = None) -> dict:
    return await get_json(world, org, f"/reports/sales-by?group_by={group_by}&date_from=2026-03-01&date_to=2026-03-15{query}", user)


async def seed_sales(world, org) -> dict:
    """Two customers, three items in two categories (one uncategorised), a plain-total sale, a cash sale and a voided sale."""
    await clear_ledger(world, org)
    ravi, mina = await new_client(world, org, "Ravi"), await new_client(world, org, "Mina")
    soap = await new_item(world, org, "Soap", 300, "Grocery")
    rice = await new_item(world, org, "Rice", 40, "Grocery")
    gadget = await new_item(world, org, "Gadget", None, "")
    await sale(world, org, ravi, day="2026-03-01", lines=[line("Soap", 2, 500, soap), line("Rice", 3, 100, rice)])                        # 1300
    await sale(world, org, mina, day="2026-03-02", lines=[line("Gadget", 1, 900, gadget)], paid_now_minor=900, method="upi")               # 900 cash sale (upi)
    await sale(world, org, mina, day="2026-03-02", lines=[line("Loose sweets", 1, 250)])                                                  # 250 no item
    await sale(world, org, ravi, 700, day="2026-03-03")                                                                                  # plain total
    await sale(world, org, ravi, day="2026-03-04", lines=[line("Soap", 1, 500, soap)], paid_now_minor=500, method="cash")                 # 500 cash
    gone = await sale(world, org, mina, 5000, day="2026-03-05")
    await void(world, org, gone["sale"]["id"])
    return {"ravi": ravi, "mina": mina, "soap": soap, "rice": rice, "gadget": gadget}


async def test_every_grouping_adds_up_to_the_sales_summary(world):
    a = world.a
    await seed_sales(world, a)
    summary = await get_json(world, a, "/sales/summary?date_from=2026-03-01&date_to=2026-03-15")
    assert summary["sales_total_minor"] == 3650 and summary["voided_count"] == 1
    for group in ("item", "customer", "category", "day", "method"):
        body = await sales_by(world, a, group)
        assert body["group_by"] == group and body["currency"] == "INR" and body["date_from"] == "2026-03-01"
        assert sum(r["total_minor"] for r in body["data"]) == summary["sales_total_minor"], group
        assert sum(r["tax_minor"] for r in body["data"]) == summary["tax_total_minor"] == 0, group
        assert body["totals"]["count"] == summary["sales_count"] == 5 and body["totals"]["total_minor"] == summary["sales_total_minor"]
        assert body["totals"]["known_cost_revenue_minor"] == summary["margin"]["known_cost_revenue_minor"], group
        assert body["totals"]["margin_minor"] == summary["margin"]["margin_minor"], group
        assert round(sum(r["share_percent"] for r in body["data"]), 0) in (99.0, 100.0, 101.0), group


async def test_sales_by_item_groups_lines_and_has_a_row_for_sales_without_items(world):
    a = world.a
    ids = await seed_sales(world, a)
    body = await sales_by(world, a, "item")
    rows = {r["label"]: r for r in body["data"]}
    assert rows["Soap"]["key"] == str(ids["soap"]) and rows["Soap"]["quantity"] == 3.0 and rows["Soap"]["revenue_minor"] == 1500 and rows["Soap"]["count"] == 2
    assert rows["Rice"]["quantity"] == 3.0 and rows["Rice"]["revenue_minor"] == 300
    assert rows["Loose sweets"]["key"] == "d:loose sweets" and rows["Sales without items"]["revenue_minor"] == 700
    assert [r["label"] for r in body["data"]][:2] == ["Soap", "Gadget"]            # by revenue, descending
    assert rows["Soap"]["cost_minor"] == 900 and rows["Soap"]["margin_minor"] == 600 and rows["Soap"]["known_cost_revenue_minor"] == 1500
    assert rows["Gadget"]["cost_minor"] is None and rows["Gadget"]["margin_minor"] is None           # no cost on the item
    assert rows["Soap"]["share_percent"] == round(1500 / 3650 * 100, 1)


async def test_sales_by_category_has_an_uncategorised_bucket(world):
    a = world.a
    await seed_sales(world, a)
    body = await sales_by(world, a, "category")
    rows = {r["label"]: r for r in body["data"]}
    assert rows["Grocery"]["revenue_minor"] == 1800 and rows["Grocery"]["quantity"] is None
    assert rows["Uncategorised"]["key"] == "" and rows["Uncategorised"]["revenue_minor"] == 900 + 250 + 700


async def test_sales_by_customer_day_and_method(world):
    a = world.a
    await seed_sales(world, a)
    customers = {r["label"]: r for r in (await sales_by(world, a, "customer"))["data"]}
    assert customers["Ravi"]["revenue_minor"] == 2500 and customers["Ravi"]["count"] == 3 and customers["Mina"]["revenue_minor"] == 1150
    days = (await sales_by(world, a, "day"))["data"]
    assert len(days) == 15 and days[0]["key"] == "2026-03-01" and days[-1]["key"] == "2026-03-15"           # zeros included, oldest first
    assert {d["key"]: d["revenue_minor"] for d in days if d["revenue_minor"]} == {"2026-03-01": 1300, "2026-03-02": 1150, "2026-03-03": 700, "2026-03-04": 500}
    methods = {r["key"]: r for r in (await sales_by(world, a, "method"))["data"]}
    assert methods["upi"]["revenue_minor"] == 900 and methods["cash"]["revenue_minor"] == 500 and methods["credit"]["revenue_minor"] == 2250
    assert [r["key"] for r in (await sales_by(world, a, "method"))["data"]] == ["cash", "upi", "credit"]


async def test_sales_by_limit_cuts_the_rows_but_not_the_totals(world):
    a = world.a
    await seed_sales(world, a)
    body = await sales_by(world, a, "item", "&limit=2")
    assert len(body["data"]) == 2 and body["total"] == 5 and body["limit"] == 2 and body["totals"]["total_minor"] == 3650


async def test_sales_by_hides_cost_from_the_viewer_and_the_cashier_is_refused(world):
    a = world.a
    await seed_sales(world, a)
    for group in ("item", "customer"):
        for user in (a.owner_id, a.admin_id, a.member_id):
            assert (await sales_by(world, a, group, user=user))["totals"]["cost_minor"] is not None
        body = await sales_by(world, a, group, user=a.viewer_id)
        assert all(r["cost_minor"] is None and r["margin_minor"] is None for r in [*body["data"], body["totals"]])
        assert body["totals"]["total_minor"] == 3650            # everything else is unchanged
    refused = await get(world, a, "/reports/sales-by?group_by=item", a.cashier_id)
    assert refused.status_code == 403 and refused.json()["detail"] == ROLE_DENIED


async def test_sales_by_tax_before_and_after(world):
    a = world.a
    await clear_ledger(world, a)
    await world.db.execute("UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 10 WHERE id = ?", [a.org_id])
    client = await new_client(world, a)
    soap = await new_item(world, a, "Soap", 300, "Grocery")
    await sale(world, a, client, day="2026-03-01", lines=[line("Soap", 2, 500, soap)])          # 1000 + 100 tax
    await sale(world, a, client, 550, day="2026-03-02")                                          # plain total: 550 + 55 tax
    summary = await get_json(world, a, "/sales/summary?date_from=2026-03-01&date_to=2026-03-15")
    for group in ("item", "customer", "day", "method", "category"):
        body = await sales_by(world, a, group)
        assert body["totals"]["tax_minor"] == summary["tax_total_minor"] == 155, group
        assert sum(r["total_minor"] for r in body["data"]) == summary["sales_total_minor"] == 1705, group
        assert sum(r["revenue_minor"] for r in body["data"]) == 1550, group
    soap_row = next(r for r in (await sales_by(world, a, "item"))["data"] if r["label"] == "Soap")
    assert (soap_row["revenue_minor"], soap_row["tax_minor"], soap_row["total_minor"], soap_row["margin_minor"]) == (1000, 100, 1100, 400)


async def test_sales_by_range_rules_are_the_summarys(world, monkeypatch):
    from app import sales
    a = world.a
    await seed_sales(world, a)
    assert (await get(world, a, "/reports/sales-by?date_from=2025-01-01&date_to=2026-03-15")).json()["detail"] == "The date range cannot be longer than 366 days"
    assert (await get(world, a, "/reports/sales-by?date_from=2026-03-09&date_to=2026-03-01")).json()["detail"] == "from cannot be after to"
    monkeypatch.setattr(sales, "MAX_SCAN", 3)
    assert (await get(world, a, "/reports/sales-by?date_from=2026-03-01&date_to=2026-03-15")).json()["detail"] == "Too many sales in this range; choose a shorter date range"
    assert (await get(world, a, "/reports/sales-by?group_by=weekly")).status_code == 422


async def test_sales_by_defaults_to_this_month_so_far(world):
    a = world.a
    await seed_sales(world, a)
    body = await get_json(world, a, "/reports/sales-by?group_by=customer")
    assert (body["date_from"], body["date_to"]) == ("2026-03-01", TODAY) and body["totals"]["total_minor"] == 3650


# ================================================================================================================ stock

async def tracked_item(world, org, name: str, on_hand_milli: int, cost: int | None, category: str = "", archived: bool = False) -> int:
    result = await world.db.execute(
        "INSERT INTO items (org_id, name, sku, price_minor, cost_price_minor, track_stock, category, archived_at) VALUES (?, ?, ?, 900, ?, 1, ?, ?)",
        [org.org_id, name, f"T-{name}", cost, category, "2026-01-01 00:00:00" if archived else None])
    item_id = int(result.last_insert_id)
    if on_hand_milli:
        await world.db.execute(
            "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, ?, 'opening', '2026-01-02')",
            [org.org_id, item_id, on_hand_milli])
    return item_id


async def test_stock_valuation_matches_the_stock_summary(world):
    a = world.a
    await tracked_item(world, a, "Rice", 12_500, 40, "Grocery")             # 12.5 x 40 = 500
    await tracked_item(world, a, "Oil", 3_333, 99, "Grocery")               # 3.333 x 99 = 329.967 -> 330
    await tracked_item(world, a, "Gadget", 2_000, None, "")                 # no cost: counted, value null
    await tracked_item(world, a, "Negative", -4_000, 50, "Grocery")         # negative stock is zero value
    await tracked_item(world, a, "Old stock", 1_000, 200, "Retired", archived=True)         # archived but still holds stock: listed and flagged
    await tracked_item(world, a, "Old empty", 0, 200, "Retired", archived=True)             # archived and empty: not listed
    summary = await get_json(world, a, "/stock/summary")
    body = await get_json(world, a, "/reports/stock-valuation")
    assert body["totals"]["stock_value_minor"] == summary["stock_value_minor"]
    assert body["totals"]["archived_stock_value_minor"] == summary["archived_stock_value_minor"] == 200
    assert body["totals"]["archived_items_with_stock"] == summary["archived_items_with_stock"] == 1
    assert body["totals"]["tracked_items"] == summary["tracked_items"]
    assert sum(r["value_minor"] or 0 for r in body["data"]) == summary["stock_value_minor"]
    rows = {r["name"]: r for r in body["data"]}
    assert "Old empty" not in rows and rows["Old stock"]["archived"] is True and rows["Rice"]["archived"] is False
    assert rows["Rice"]["value_minor"] == 500 and rows["Rice"]["unit_cost_minor"] == 40 and rows["Rice"]["on_hand_milli"] == 12_500
    assert rows["Oil"]["value_minor"] == 330
    assert rows["Gadget"]["value_minor"] is None and body["totals"]["items_without_cost"] == 1
    assert rows["Negative"]["value_minor"] == 0
    values = [r["value_minor"] or 0 for r in body["data"]]
    assert values == sorted(values, reverse=True)           # biggest value first


async def test_stock_valuation_by_category_and_paging(world):
    a = world.a
    await tracked_item(world, a, "Rice", 12_500, 40, "Grocery")
    await tracked_item(world, a, "Oil", 3_333, 99, "Grocery")
    await tracked_item(world, a, "Gadget", 2_000, 100, "")
    body = await get_json(world, a, "/reports/stock-valuation?group_by=category")
    rows = {r["label"]: r for r in body["data"]}
    assert rows["Grocery"]["value_minor"] == 830 and rows["Grocery"]["item_count"] == 2 and rows["Uncategorised"]["value_minor"] == 200 + 1000      # + the world's stocked widget (1 unit at cost 1000)
    assert body["totals"]["stock_value_minor"] == (await get_json(world, a, "/stock/summary"))["stock_value_minor"]
    page = await get_json(world, a, "/reports/stock-valuation?limit=1&offset=1")
    assert len(page["data"]) == 1 and page["total"] >= 3 and page["limit"] == 1 and page["offset"] == 1


async def test_stock_valuation_hides_cost_and_value_from_the_viewer_and_the_cashier_is_refused(world):
    a = world.a
    await tracked_item(world, a, "Rice", 12_500, 40, "Grocery")
    body = await get_json(world, a, "/reports/stock-valuation", a.viewer_id)
    assert body["totals"]["stock_value_minor"] is None and body["totals"]["archived_stock_value_minor"] is None
    assert all(r["unit_cost_minor"] is None and r["value_minor"] is None for r in body["data"])
    assert {r["name"] for r in body["data"]} >= {"Rice"} and body["data"][0]["on_hand_milli"] is not None
    categories = await get_json(world, a, "/reports/stock-valuation?group_by=category", a.viewer_id)
    assert all(r["value_minor"] is None for r in categories["data"])
    assert (await get(world, a, "/reports/stock-valuation", a.cashier_id)).json()["detail"] == ROLE_DENIED


async def test_stock_valuation_needs_the_inventory_module(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    response = await get(world, a, "/reports/stock-valuation")
    assert response.status_code == 403 and "inventory" in response.json()["detail"]
    assert (await get(world, a, "/reports/sales-by")).status_code == 200            # the other reports do not


# ================================================================================================================== tax

async def test_the_tax_summary_nets_returns_and_matches_the_summary_and_the_statement(world):
    a = world.a
    await clear_ledger(world, a)
    await world.db.execute("UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 10, account_sales_tax_label = 'GST', tax_id = 'GSTIN-9' WHERE id = ?", [a.org_id])
    client = await new_client(world, a)
    await sale(world, a, client, day="2026-01-10", lines=[line("A", 1, 1000)])                                       # 1000 + 100 @10
    await sale(world, a, client, day="2026-02-10", lines=[line("B", 1, 2000, tax_rate=5), line("C", 1, 1000)])         # 2000 + 100 @5, 1000 + 100 @10
    await sale(world, a, client, day="2026-02-12", lines=[line("Z", 1, 400, tax_rate=0)])                              # zero-rated
    returned = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-02-20", "lines": [line("C", 1, 1000)]})
    assert returned.status_code == 200, returned.text
    await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-02-21", "amount_minor": 77})            # by amount: no tax
    gone = await sale(world, a, client, day="2026-02-14", lines=[line("V", 1, 1000)])
    await void(world, a, gone["sale"]["id"])
    body = await get_json(world, a, "/reports/tax-summary?date_from=2026-01-01&date_to=2026-03-15")
    assert body["tax"]["enabled"] is True and body["tax"]["label"] == "GST" and body["tax"]["registration_number"] == "GSTIN-9"
    totals = body["totals"]
    assert (totals["sales_taxable_minor"], totals["sales_tax_minor"]) == (4400, 300)
    assert (totals["returns_taxable_minor"], totals["returns_tax_minor"]) == (1000, 100)
    assert (totals["net_taxable_minor"], totals["net_tax_minor"]) == (3400, 200)
    assert body["sales_count"] == 3 and body["returns_count"] == 1
    assert [(r["rate"], r["sales_tax_minor"], r["returns_tax_minor"], r["net_tax_minor"]) for r in body["by_rate"]] == [(0.0, 0, 0, 0), (5.0, 100, 0, 100), (10.0, 200, 100, 100)]
    assert [(m["month"], m["sales_tax_minor"], m["returns_tax_minor"], m["net_tax_minor"]) for m in body["by_month"]] == [
        ("2026-01", 100, 0, 100), ("2026-02", 200, 100, 100)]
    summary = await get_json(world, a, "/sales/summary?date_from=2026-01-01&date_to=2026-03-15")
    assert totals["sales_tax_minor"] == summary["tax_total_minor"]
    statement = await get_json(world, a, f"/customer-accounts/{client}/statement")
    assert totals["net_tax_minor"] == statement["summary"]["total_tax_minor"]
    narrow = await get_json(world, a, "/reports/tax-summary?date_from=2026-02-01&date_to=2026-02-28")
    assert narrow["totals"]["net_tax_minor"] == 100 and [m["month"] for m in narrow["by_month"]] == ["2026-02"]


async def test_the_tax_summary_is_all_zeros_when_tax_is_off(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, day="2026-03-01")
    response = await get(world, a, "/reports/tax-summary")
    assert response.status_code == 200
    body = response.json()
    zero = {"sales_taxable_minor": 0, "sales_tax_minor": 0, "returns_taxable_minor": 0, "returns_tax_minor": 0, "net_taxable_minor": 0, "net_tax_minor": 0}
    assert body["totals"] == zero and body["by_rate"] == [] and body["by_month"] == []
    assert body["tax"]["enabled"] is False and body["tax"]["label"] == "Tax"
    assert (body["date_from"], body["date_to"], body["currency"]) == ("2026-03-01", TODAY, "INR")


async def test_the_tax_summary_range_rules_and_roles(world):
    a = world.a
    assert (await get(world, a, "/reports/tax-summary?date_from=2025-01-01&date_to=2026-03-15")).status_code == 422
    assert (await get(world, a, "/reports/tax-summary", a.viewer_id)).status_code == 200
    assert (await get(world, a, "/reports/tax-summary", a.cashier_id)).json()["detail"] == ROLE_DENIED


# ================================================================================================================== CSV

def rows_of(response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv") and "attachment" in response.headers["content-disposition"]
    return list(csv.reader(io.StringIO(response.text.lstrip("﻿"))))


async def test_every_report_downloads_as_csv(world):
    a = world.a
    ids = await seed_sales(world, a)
    await post(world, a, f"/customer-accounts/{ids['ravi']}/sales", {"entry_date": "2025-11-01", "due_date": DUE[30], "amount_minor": 1234})
    await tracked_item(world, a, "Rice", 12_500, 40, "Grocery")
    aging_rows = rows_of(await get(world, a, "/reports/aging?format=csv"))
    assert aging_rows[0][:2] == ["Customer", "Phone"] and aging_rows[-1][0] == "Total" and aging_rows[-1][-2] != ""
    assert any(r[0] == "Ravi" for r in aging_rows)
    by_rows = rows_of(await get(world, a, "/reports/sales-by?group_by=item&date_from=2026-03-01&date_to=2026-03-15&format=csv"))
    assert by_rows[0] == ["Item", "Sales", "Quantity", "Amount before tax", "Tax", "Total", "Cost", "Margin", "Share %"]
    soap = next(r for r in by_rows if r[0] == "Soap")
    assert soap[2] == "3" and soap[3] == "15.00" and soap[6] == "9.00" and by_rows[-1][0] == "Total" and by_rows[-1][5] == "36.50"
    stock_rows = rows_of(await get(world, a, "/reports/stock-valuation?format=csv"))
    assert stock_rows[0][-2:] == ["Unit cost", "Value"] and next(r for r in stock_rows if r[0] == "Rice")[-1] == "5.00" and stock_rows[-1][0] == "Total"
    tax_rows = rows_of(await get(world, a, "/reports/tax-summary?format=csv"))
    assert tax_rows[0][0] == "Section" and tax_rows[-1][0] == "Total"


async def test_csv_drops_the_cost_columns_for_a_viewer_and_refuses_the_cashier(world):
    a = world.a
    await seed_sales(world, a)
    await tracked_item(world, a, "Rice", 12_500, 40, "Grocery")
    by_rows = rows_of(await get(world, a, "/reports/sales-by?group_by=item&date_from=2026-03-01&date_to=2026-03-15&format=csv", a.viewer_id))
    assert "Cost" not in by_rows[0] and "Margin" not in by_rows[0]
    stock_rows = rows_of(await get(world, a, "/reports/stock-valuation?format=csv", a.viewer_id))
    assert "Value" not in stock_rows[0] and "Unit cost" not in stock_rows[0]
    for path in ("aging", "sales-by", "stock-valuation", "tax-summary"):
        response = await get(world, a, f"/reports/{path}?format=csv", a.cashier_id)
        assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED


async def test_a_csv_download_writes_one_data_exported_event_without_filter_values(world):
    a = world.a
    await seed_sales(world, a)
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    rows_of(await get(world, a, "/reports/sales-by?group_by=customer&date_from=2026-03-01&date_to=2026-03-15&format=csv"))
    events = await world.db.query("SELECT event_type, payload_json FROM events WHERE id > ?", [before])
    assert [e["event_type"] for e in events] == ["data.exported"]
    assert "Ravi" not in events[0]["payload_json"] and "2026-03" not in events[0]["payload_json"]


async def test_report_csv_events_record_the_names_of_the_filters_used_never_their_values(world):
    a = world.a
    await seed_sales(world, a)

    async def exported(path: str) -> dict:
        before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
        rows_of(await get(world, a, path))
        (event,) = await world.db.query("SELECT payload_json FROM events WHERE id > ? AND event_type = 'data.exported'", [before])
        return json.loads(event["payload_json"])

    assert (await exported("/reports/aging?format=csv"))["filters"] == []
    got = await exported("/reports/aging?format=csv&as_of=2026-03-10&q=ravi&min_balance=5&bucket=days_1_30")
    assert got["filters"] == ["as_of", "bucket", "min_balance", "q"] and "ravi" not in json.dumps(got) and "2026-03" not in json.dumps(got)
    got = await exported("/reports/sales-by?group_by=customer&date_from=2026-03-01&date_to=2026-03-15&format=csv")
    assert got["filters"] == ["date_from", "date_to", "group_by"]
    assert (await exported("/reports/sales-by?group_by=day&format=csv"))["filters"] == ["group_by"]
    assert (await exported("/reports/tax-summary?format=csv&date_from=2026-03-01"))["filters"] == ["date_from"]
    assert (await exported("/reports/stock-valuation?format=csv&group_by=category"))["filters"] == ["group_by"]


async def test_sales_by_pages_with_offset_and_echoes_it(world):
    a = world.a
    await seed_sales(world, a)
    full = await sales_by(world, a, "customer")
    assert full["offset"] == 0 and full["total"] >= 2 and full["limit"] == 50
    first = await sales_by(world, a, "customer", "&limit=1")
    second = await sales_by(world, a, "customer", "&limit=1&offset=1")
    assert [r["key"] for r in first["data"] + second["data"]] == [r["key"] for r in full["data"][:2]]
    assert (first["limit"], first["offset"], second["offset"], second["total"]) == (1, 0, 1, full["total"])
    assert (await sales_by(world, a, "customer", f"&limit=5&offset={full['total']}"))["data"] == []
    assert second["totals"] == first["totals"] == full["totals"]                     # the totals row is always the whole range
    # a day or method report is always whole: offset is not applied and echoes 0
    whole = await sales_by(world, a, "day", "&limit=1&offset=3")
    assert whole["offset"] == 0 and len(whole["data"]) == whole["total"]
    assert (await get(world, a, "/reports/sales-by?offset=-1")).status_code == 422


async def test_the_aging_csv_writes_an_international_phone_as_the_original_text(world):
    a = world.a
    await clear_ledger(world, a)
    ravi = (await post(world, a, "/clients", {"name": "Ravi", "phone": "+91 98765 43210"})).json()["id"]
    evil = (await post(world, a, "/clients", {"name": "Evil", "phone": "+1+cmd|' /C calc'!A0"})).json()["id"]
    await sale(world, a, ravi, 1000, day="2026-03-01")
    await sale(world, a, evil, 500, day="2026-03-01")
    rows = {r[0]: r[1] for r in rows_of(await get(world, a, "/reports/aging?format=csv"))}
    assert rows["Ravi"] == '="+91 98765 43210"'                                      # Excel shows: +91 98765 43210
    assert rows["Evil"] == "'+1+cmd|' /C calc'!A0"                                  # anything but a plain number stays neutralised


# ===================================================================================================== tenancy and gating

async def test_reports_never_mix_organizations(world):
    a, b = world.a, world.b
    await seed_sales(world, a)
    await clear_ledger(world, b)
    assert (await sales_by(world, b, "customer"))["data"] == []
    assert (await aging(world, b))["data"] == []
    assert (await get_json(world, b, "/reports/tax-summary"))["totals"]["sales_tax_minor"] == 0
    foreign = await get(world, a, "/reports/aging", b.owner_id)
    assert foreign.status_code in (403, 404)


@pytest.mark.parametrize("module", ["sales", "customer_accounts"])
async def test_a_module_that_is_off_blocks_every_report(world, module):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [a.org_id, module])
    for path in ("aging", "sales-by", "tax-summary", "daily-close", "daily-close/history"):
        response = await get(world, a, f"/reports/{path}")
        assert response.status_code == 403 and module in response.json()["detail"], path
