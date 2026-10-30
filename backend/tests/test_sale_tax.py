"""Optional sales tax (GST / VAT) on customer-account sales: the math and its rounding edges, rate precedence, plain totals, cash sales,
returns, voids, statement / list / detail / summary fields, the organization settings (validation, roles, events), and the promise that
an organization that never enables it sees no change at all (docs/retail-api-contract.md, section "Sales tax")."""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app import customer_accounts, sale_tax
from app.migrations import migrate
from app.schemas import OrganizationPayload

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


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await post(world, org, "/clients", {"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def enable(world, org, *, inclusive: bool = False, rate: float | None = 18.0, label: str = "Tax", tax_id: str = "GSTIN-123") -> None:
    await world.db.execute(
        "UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_prices_include_tax = ?, account_sales_tax_rate = ?, "
        "account_sales_tax_label = ?, tax_id = ? WHERE id = ?", [1 if inclusive else 0, rate, label, tax_id, org.org_id])


async def disable(world, org) -> None:
    await world.db.execute("UPDATE orgs SET account_sales_tax_enabled = 0 WHERE id = ?", [org.org_id])


async def sale_response(world, org, client_id: int, day: str = "2026-03-01", amount: int | None = None, **extra):
    body = {"entry_date": day, **extra}
    if amount is not None:
        body["amount_minor"] = amount
    return await post(world, org, f"/customer-accounts/{client_id}/sales", body)


async def sale(world, org, client_id: int, day: str = "2026-03-01", amount: int | None = None, **extra) -> dict:
    response = await sale_response(world, org, client_id, day, amount, **extra)
    assert response.status_code == 200, response.text
    return response.json()


async def statement(world, org, client_id: int) -> dict:
    response = await get(world, org, f"/customer-accounts/{client_id}/statement")
    assert response.status_code == 200, response.text
    return response.json()


async def sales_list(world, org, query: str = "") -> dict:
    response = await get(world, org, f"/sales{query}")
    assert response.status_code == 200, response.text
    return response.json()


async def sales_summary(world, org) -> dict:
    response = await get(world, org, "/sales/summary")
    assert response.status_code == 200, response.text
    return response.json()


async def new_item(world, org, name: str, *, cost: int | None = None, tax_rate: float | None = None) -> int:
    result = await world.db.execute(
        "INSERT INTO items (org_id, name, sku, price_minor, cost_price_minor, tax_rate) VALUES (?, ?, ?, 500, ?, ?)",
        [org.org_id, name, f"SKU-{name}", cost, tax_rate])
    return int(result.last_insert_id)


def mixed_lines() -> list[dict]:
    """1000 at the org default rate, 333 at 5 %, 3 (0.5 x 5 = 2.5 rounds half up) at 0 %."""
    return [{"description": "A", "quantity": 2, "unit_price_minor": 500},
            {"description": "B", "quantity": 1, "unit_price_minor": 333, "tax_rate": 5},
            {"description": "C", "quantity": 0.5, "unit_price_minor": 5, "tax_rate": 0}]


# ----------------------------------------------------------------------------------------------------------- the math itself

@pytest.mark.parametrize("amount, rate, inclusive, expected", [
    (1000, 18, False, 180),
    (333, 18, False, 60),            # 59.94
    (5, 10, False, 1),               # 0.5 rounds half up
    (200, 0.25, False, 1),           # 0.5 again, with a fractional percent
    (1000, 0.125, False, 1),         # 1.25
    (333, 100, False, 333),
    (1000, 0, False, 0),
    (0, 18, False, 0),
    (1000, 18, True, 153),           # 1000 / 1.18 = 847.46 -> 847
    (118, 18, True, 18),             # exact
    (5, 10, True, 0),                # 5 / 1.1 = 4.545 -> 5, nothing left over
    (333, 100, True, 166),           # 333 / 2 = 166.5 -> 167
    (333, 5, True, 16),              # 317.14 -> 317
    (1000, 0, True, 0),
    (12345678901, 7.5, False, 925925918),
    (12345678901, 7.5, True, 861326435),
])
def test_tax_of_rounds_half_up_in_integer_math(amount, rate, inclusive, expected):
    assert sale_tax.tax_of(amount, rate, inclusive) == expected


def test_a_tax_added_on_top_and_a_tax_contained_always_split_the_amount_exactly():
    for amount in range(0, 400):
        for rate in (0, 5, 7.5, 12.5, 18, 28):
            contained = sale_tax.tax_of(amount, rate, True)
            assert 0 <= contained <= amount
            assert sale_tax.tax_of(amount, rate, False) >= 0


@pytest.mark.parametrize("value, ok", [(0, True), (7.5, True), (100, True), (100.0001, False), (-0.001, False), (float("nan"), False),
                                       (float("inf"), False), ("abc", False)])
def test_clean_rate_accepts_zero_to_one_hundred_percent(value, ok):
    if ok:
        assert 0 <= sale_tax.clean_rate(value) <= 100
    else:
        with pytest.raises(HTTPException) as caught:
            sale_tax.clean_rate(value)
        assert caught.value.status_code == 422 and caught.value.detail == sale_tax.RATE_OUT_OF_RANGE


def test_a_rate_keeps_three_decimals_of_a_percent():
    assert sale_tax.clean_rate(7.5004) == 7.5 and sale_tax.clean_rate(7.5006) == 7.501


# ------------------------------------------------------------------------------------------------------- disabled: no change

async def test_disabled_every_stored_value_and_response_is_exactly_as_before(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    lines = [{"description": "Rice", "quantity": 2, "unit_price_minor": 500}, {"description": "Oil", "quantity": 0.5, "unit_price_minor": 333}]
    plain = await sale(world, a, client, lines=lines)
    # tax_rate on the payload is ignored while tax is off, whatever it holds
    ignored = await sale(world, a, client, lines=[{**lines[0], "tax_rate": 18}, {**lines[1], "tax_rate": 500}])
    totals = await sale(world, a, client, amount=700, tax_rate=999)
    assert plain["sale"]["amount_minor"] == ignored["sale"]["amount_minor"] == 1167 and totals["sale"]["amount_minor"] == 700
    for body in (plain, ignored, totals):
        assert "tax" not in json.dumps(body).lower()
    rows = await world.db.query("SELECT amount_minor, items_json, meta_json, tax_minor FROM account_entries WHERE org_id = ? ORDER BY id", [a.org_id])
    assert [r["tax_minor"] for r in rows] == [0, 0, 0] and [r["meta_json"] for r in rows] == ["{}"] * 3
    stored = json.dumps([{"description": "Rice", "quantity": 2.0, "unitPriceMinor": 500, "amountMinor": 1000},
                         {"description": "Oil", "quantity": 0.5, "unitPriceMinor": 333, "amountMinor": 167}])
    assert rows[0]["items_json"] == rows[1]["items_json"] == stored and rows[2]["items_json"] == "[]"
    full = await statement(world, a, client)
    assert "tax" not in json.dumps(full["entries"]).lower() and "tax" not in full and "total_tax_minor" not in full["summary"]
    listing = await sales_list(world, a)
    assert all("tax_minor" not in row and "subtotal_minor" not in row for row in listing["data"])
    detail = (await get(world, a, f"/sales/{plain['sale']['id']}")).json()
    assert "tax" not in json.dumps(detail).lower()
    summary = await sales_summary(world, a)
    assert summary["tax_total_minor"] == 0 and summary["by_tax_rate"] == []


async def test_the_organization_response_carries_the_settings_off_by_default(world):
    org = (await get(world, world.a, "")).json()
    assert org["account_sales_tax_enabled"] is False and org["account_sales_prices_include_tax"] is False
    assert org["account_sales_tax_rate"] is None and org["account_sales_tax_label"] == "Tax"
    assert org["account_sales_default_tax_rate"] is None       # no default row in tax_rates (the world's 5 % VAT is not the default)


# ------------------------------------------------------------------------------------------------------------- exclusive

async def test_exclusive_tax_is_added_on_top_line_by_line(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    body = await sale(world, a, client, lines=mixed_lines())
    entry = body["sale"]
    assert (entry["amount_minor"], entry["tax_minor"], entry["subtotal_minor"]) == (1533, 197, 1336)
    assert entry["prices_include_tax"] is False and entry["tax_rate"] is None
    assert [(l["amount_minor"], l["tax_rate"], l["tax_minor"], l["total_minor"]) for l in entry["lines"]] == [
        (1000, 18.0, 180, 1180), (333, 5.0, 17, 350), (3, 0.0, 0, 3)]
    assert entry["tax_breakdown"] == [{"rate": 0.0, "taxable_minor": 3, "tax_minor": 0}, {"rate": 5.0, "taxable_minor": 333, "tax_minor": 17},
                                      {"rate": 18.0, "taxable_minor": 1000, "tax_minor": 180}]
    row = await world.db.one("SELECT amount_minor, tax_minor, meta_json, items_json FROM account_entries WHERE id = ?", [entry["id"]])
    assert (row["amount_minor"], row["tax_minor"]) == (1533, 197) and json.loads(row["meta_json"]) == {"tax": {"inclusive": False}}
    assert json.loads(row["items_json"])[1] == {"description": "B", "quantity": 1.0, "unitPriceMinor": 333, "amountMinor": 333,
                                                "taxRate": 5.0, "taxMinor": 17}


async def test_everything_that_settles_uses_the_total_owed_including_tax(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=mixed_lines()))["sale"]
    full = await statement(world, a, client)
    assert full["closing_balance_minor"] == 1533 and full["summary"]["balance_due_minor"] == 1533
    assert full["summary"]["total_sales_minor"] == 1533 and full["summary"]["total_tax_minor"] == 197
    accounts = (await get(world, a, "/customer-accounts")).json()
    assert [r["balance_minor"] for r in accounts["data"] if r["client_id"] == client] == [1533]
    overview = (await get(world, a, "/customer-accounts/overview")).json()
    assert overview["totals"]["owed_minor"] >= 1533
    listed = (await sales_list(world, a))["data"][0]
    assert (listed["amount_minor"], listed["tax_minor"], listed["subtotal_minor"], listed["remaining_minor"]) == (1533, 197, 1336, 1533)
    assert listed["id"] == entry["id"]


async def test_line_coverage_walks_what_is_owed_for_each_line_tax_included(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, rate=10)
    client = await new_client(world, a)
    await sale(world, a, client, lines=[{"description": "A", "quantity": 1, "unit_price_minor": 1000},
                                        {"description": "B", "quantity": 1, "unit_price_minor": 1000}])     # 1100 + 1100
    paid = await post(world, a, f"/customer-accounts/{client}/payments", {"entry_date": "2026-03-02", "amount_minor": 1000, "method": "cash"})
    assert paid.status_code == 200
    lines = (await statement(world, a, client))["entries"][0]["lines"]
    assert [(l["coverage"], l["covered_minor"]) for l in lines] == [("partial", 1000), ("open", 0)]
    await post(world, a, f"/customer-accounts/{client}/payments", {"entry_date": "2026-03-03", "amount_minor": 100, "method": "cash"})
    lines = (await statement(world, a, client))["entries"][0]["lines"]
    assert [(l["coverage"], l["covered_minor"]) for l in lines] == [("covered", 1100), ("open", 0)]


async def test_the_sale_detail_carries_the_receipt_data(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, label="GST", tax_id="29ABCDE1234F1Z5")
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=mixed_lines()))["sale"]
    detail = (await get(world, a, f"/sales/{entry['id']}")).json()
    assert (detail["amount_minor"], detail["tax_minor"], detail["subtotal_minor"]) == (1533, 197, 1336)
    assert detail["prices_include_tax"] is False and detail["tax_breakdown"] == entry["tax_breakdown"]
    assert detail["tax"] == {"enabled": True, "label": "GST", "registration_number": "29ABCDE1234F1Z5", "prices_include_tax": False,
                             "default_rate": 18.0}
    assert [(l["tax_rate"], l["tax_minor"], l["total_minor"]) for l in detail["lines"]] == [(18.0, 180, 1180), (5.0, 17, 350), (0.0, 0, 3)]
    full = await statement(world, a, client)
    assert full["tax"] == detail["tax"]


# ------------------------------------------------------------------------------------------------------------- inclusive

async def test_inclusive_prices_already_contain_the_tax(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, inclusive=True)
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=mixed_lines()))["sale"]
    assert (entry["amount_minor"], entry["tax_minor"], entry["subtotal_minor"]) == (1336, 169, 1167)      # the total does not grow
    assert entry["prices_include_tax"] is True
    assert [(l["amount_minor"], l["tax_minor"], l["total_minor"]) for l in entry["lines"]] == [(1000, 153, 1000), (333, 16, 333), (3, 0, 3)]
    assert entry["tax_breakdown"] == [{"rate": 0.0, "taxable_minor": 3, "tax_minor": 0}, {"rate": 5.0, "taxable_minor": 317, "tax_minor": 16},
                                      {"rate": 18.0, "taxable_minor": 847, "tax_minor": 153}]
    assert (await statement(world, a, client))["closing_balance_minor"] == 1336


async def test_a_three_decimal_currency_works_in_minor_units(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, rate=5)
    await world.db.execute("UPDATE orgs SET currency = 'KWD' WHERE id = ?", [a.org_id])
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=[{"description": "Tea", "quantity": 1, "unit_price_minor": 1234}]))["sale"]
    assert entry["currency"] == "KWD" and (entry["tax_minor"], entry["amount_minor"]) == (62, 1296)        # 1.234 KWD + 5 % = 61.7 fils -> 62
    await enable(world, a, inclusive=True, rate=5)
    entry = (await sale(world, a, client, lines=[{"description": "Tea", "quantity": 3, "unit_price_minor": 1234}]))["sale"]
    assert (entry["amount_minor"], entry["tax_minor"]) == (3702, 176)      # 3.702 KWD contains 3702 - round(3702 / 1.05 = 3525.7) = 176


async def test_three_decimal_quantities_round_the_line_before_the_tax(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, rate=12.5)
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=[{"description": "Cloth", "quantity": 1.333, "unit_price_minor": 799},
                                                  {"description": "Rope", "quantity": 0.001, "unit_price_minor": 5000}]))["sale"]
    # 1.333 x 799 = 1065.067 -> 1065, tax 133.125 -> 133; 0.001 x 5000 = 5, tax 0.625 -> 1
    assert [(l["amount_minor"], l["tax_minor"]) for l in entry["lines"]] == [(1065, 133), (5, 1)]
    assert (entry["tax_minor"], entry["amount_minor"]) == (134, 1204)


# ----------------------------------------------------------------------------------------------------------------- rates

async def test_a_line_rate_beats_the_item_rate_beats_the_org_rate_beats_the_default_tax_rate(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, rate=18)
    client = await new_client(world, a)
    taxed_item = await new_item(world, a, "Taxed", tax_rate=12)
    plain_item = await new_item(world, a, "Plain")

    async def rates(extra_lines: list[dict]) -> list[float]:
        entry = (await sale(world, a, client, lines=extra_lines))["sale"]
        return [l["tax_rate"] for l in entry["lines"]]

    line = {"description": "x", "quantity": 1, "unit_price_minor": 1000}
    assert await rates([{**line, "item_id": taxed_item, "tax_rate": 3}]) == [3.0]            # explicit wins
    assert await rates([{**line, "item_id": taxed_item, "tax_rate": 0}]) == [0.0]            # explicit zero is zero, not "missing"
    assert await rates([{**line, "item_id": taxed_item}]) == [12.0]                          # item default
    assert await rates([{**line, "item_id": plain_item}, line]) == [18.0, 18.0]              # org override
    # no override: the existing default row of tax_rates (Settings > Taxes & VAT)
    await world.db.execute("UPDATE orgs SET account_sales_tax_rate = NULL WHERE id = ?", [a.org_id])
    await world.db.execute("UPDATE tax_rates SET is_default = 1, percent = 5 WHERE org_id = ? AND id = ?", [a.org_id, a.tax_rate_id])
    assert await rates([{**line, "item_id": plain_item}]) == [5.0]
    assert (await get(world, a, "")).json()["account_sales_default_tax_rate"] == 5.0
    # nothing at all: untaxed (rate 0) but still recorded as a taxed-regime entry
    await world.db.execute("UPDATE tax_rates SET is_default = 0 WHERE org_id = ?", [a.org_id])
    assert await rates([{**line, "item_id": plain_item}]) == [0.0]


async def test_an_invalid_line_rate_is_a_plain_string_422_only_while_tax_is_enabled(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    line = {"description": "x", "quantity": 1, "unit_price_minor": 1000, "tax_rate": 101}
    assert (await sale_response(world, a, client, lines=[line])).status_code == 200            # disabled: ignored
    await enable(world, a)
    for bad in (101, -1, 1000):
        response = await sale_response(world, a, client, lines=[{**line, "tax_rate": bad}])
        assert response.status_code == 422 and response.json()["detail"] == sale_tax.RATE_OUT_OF_RANGE
    response = await sale_response(world, a, client, amount=500, tax_rate=100.5)
    assert response.status_code == 422 and response.json()["detail"] == "The tax rate must be between 0 and 100"
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [a.org_id]))["n"] == 1


async def test_another_organizations_item_is_not_found_and_its_rate_is_never_used(world):
    a, b = world.a, world.b
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    foreign = await new_item(world, b, "Foreign", tax_rate=50)
    response = await sale_response(world, a, client, lines=[{"description": "x", "quantity": 1, "unit_price_minor": 1000, "item_id": foreign}])
    assert response.status_code == 404
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [a.org_id]))["n"] == 0


# ---------------------------------------------------------------------------------------------------------------- plain total

@pytest.mark.parametrize("inclusive, rate, expected_amount, expected_tax", [
    (False, None, 696, 106),         # 590 + 18 % of 590 (106.2)
    (False, 0, 590, 0),
    (False, 5, 620, 30),             # 29.5 -> 30
    (True, None, 590, 90),           # 590 / 1.18 = 500 exactly
    (True, 5, 590, 28),              # 590 / 1.05 = 561.9 -> 562
])
async def test_a_plain_total_takes_an_optional_rate_with_the_same_rule(world, inclusive, rate, expected_amount, expected_tax):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, inclusive=inclusive)
    client = await new_client(world, a)
    extra = {} if rate is None else {"tax_rate": rate}
    entry = (await sale(world, a, client, amount=590, **extra))["sale"]
    assert (entry["amount_minor"], entry["tax_minor"], entry["subtotal_minor"]) == (expected_amount, expected_tax, expected_amount - expected_tax)
    assert entry["lines"] == [] and entry["tax_rate"] == (18.0 if rate is None else float(rate))
    assert entry["tax_breakdown"][0]["tax_minor"] == expected_tax


async def test_a_rate_sent_with_lines_at_the_top_level_is_ignored(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, rate=10)
    client = await new_client(world, a)
    entry = (await sale(world, a, client, tax_rate=99, lines=[{"description": "x", "quantity": 1, "unit_price_minor": 1000}]))["sale"]
    assert entry["tax_minor"] == 100 and entry["lines"][0]["tax_rate"] == 10.0


# ------------------------------------------------------------------------------------------- cash sales, returns and voids

async def test_a_cash_sale_settles_the_tax_inclusive_total(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    lines = [{"description": "x", "quantity": 1, "unit_price_minor": 1000}]
    body = await sale(world, a, client, lines=lines, paid_now_minor=1180, method="upi")
    assert body["sale"]["amount_minor"] == 1180 and body["sale"]["settlement"] == "settled" and body["sale"]["remaining_minor"] == 0
    assert body["payment"]["amount_minor"] == 1180 and body["payment"]["method"] == "upi"
    assert (await statement(world, a, client))["closing_balance_minor"] == 0
    over = await sale_response(world, a, client, lines=lines, paid_now_minor=1181)
    assert over.status_code == 422 and over.json()["detail"] == "paid_now_minor cannot be more than the sale total"
    short = await sale(world, a, client, lines=lines, paid_now_minor=1000)
    assert short["sale"]["remaining_minor"] == 180 and short["sale"]["settlement"] == "partly_settled"


async def test_a_return_made_from_lines_credits_its_tax_and_an_amount_only_return_is_as_given(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    original = (await sale(world, a, client, lines=[{"description": "x", "quantity": 2, "unit_price_minor": 500}]))["sale"]
    assert original["amount_minor"] == 1180
    ret = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-02", "lines": [
        {"description": "x", "quantity": 1, "unit_price_minor": 500}]})
    assert ret.status_code == 200, ret.text
    entry = ret.json()["return"]
    assert (entry["amount_minor"], entry["tax_minor"], entry["subtotal_minor"]) == (590, 90, 500)
    assert entry["lines"][0]["tax_rate"] == 18.0 and entry["lines"][0]["coverage"] == "covered" and entry["lines"][0]["covered_minor"] == 590
    plain = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-03", "amount_minor": 100})
    assert plain.status_code == 200
    plain_entry = plain.json()["return"]
    assert plain_entry["amount_minor"] == 100 and "tax_minor" not in plain_entry and plain_entry["lines"] == []
    full = await statement(world, a, client)
    assert full["closing_balance_minor"] == 1180 - 590 - 100
    assert full["summary"]["total_tax_minor"] == 180 - 90 and full["summary"]["total_returns_minor"] == 690
    # a return paid back at once refunds the tax-inclusive credit
    cash = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-04", "refund_now": True, "lines": [
        {"description": "x", "quantity": 1, "unit_price_minor": 500, "tax_rate": 0}]})
    assert cash.status_code == 200 and cash.json()["return"]["amount_minor"] == 500 and cash.json()["refund"]["amount_minor"] == 500


async def test_voiding_a_taxed_sale_removes_it_from_the_figures_and_changes_nothing_stored(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    entry = (await sale(world, a, client, lines=mixed_lines()))["sale"]
    kept = (await sale(world, a, client, amount=1000))["sale"]
    voided = await post(world, a, f"/customer-accounts/entries/{entry['id']}/void", {"reason": "mistake"})
    assert voided.status_code == 200 and voided.json()["tax_minor"] == 197 and voided.json()["status"] == "void"
    full = await statement(world, a, client)
    assert full["closing_balance_minor"] == kept["amount_minor"] == 1180 and full["summary"]["total_tax_minor"] == 180
    summary = await sales_summary(world, a)
    assert summary["tax_total_minor"] == 180 and summary["voided_count"] == 1
    assert summary["by_tax_rate"] == [{"rate": 18.0, "taxable_minor": 1000, "tax_minor": 180}]


async def test_stock_and_balances_are_unaffected_by_the_tax(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    item = a.stock_item_id

    async def on_hand() -> int:
        return (await world.db.one("SELECT COALESCE(SUM(quantity_milli), 0) AS n FROM stock_movements WHERE org_id = ? AND item_id = ?",
                                   [a.org_id, item]))["n"]

    start = await on_hand()
    line = {"description": "Widget", "quantity": 0.25, "unit_price_minor": 400, "item_id": item}
    body = (await sale(world, a, client, lines=[line]))["sale"]
    assert body["amount_minor"] == 118 and await on_hand() == start - 250
    ret = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-02", "lines": [{**line, "quantity": 0.1}]})
    assert await on_hand() == start - 150 and ret.json()["return"]["amount_minor"] == 47      # 40 + 18 % = 47.2
    await post(world, a, f"/customer-accounts/entries/{body['id']}/void", {"reason": "mistake"})
    assert await on_hand() == start + 100 - 0


# ---------------------------------------------------------------------------------------------------------------- summary

async def test_the_summary_groups_tax_by_rate_and_reports_margin_before_tax(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    first = (await sale(world, a, client, lines=mixed_lines()))["sale"]
    second = (await sale(world, a, client, amount=590))["sale"]
    dropped = (await sale(world, a, client, amount=400))["sale"]
    await post(world, a, f"/customer-accounts/entries/{dropped['id']}/void", {"reason": "mistake"})
    other = (await sale(world, a, client, amount=900))["sale"]
    await world.db.execute("UPDATE account_entries SET currency = 'USD' WHERE id = ?", [other["id"]])
    summary = await sales_summary(world, a)
    assert summary["sales_total_minor"] == first["amount_minor"] + second["amount_minor"] == 1533 + 696
    assert summary["tax_total_minor"] == 197 + 106
    assert summary["by_tax_rate"] == [{"rate": 0.0, "taxable_minor": 3, "tax_minor": 0}, {"rate": 5.0, "taxable_minor": 333, "tax_minor": 17},
                                      {"rate": 18.0, "taxable_minor": 1000 + 590, "tax_minor": 180 + 106}]


@pytest.mark.parametrize("inclusive, price", [(False, 500), (True, 590)])
async def test_margin_uses_revenue_before_tax(world, inclusive, price):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a, inclusive=inclusive)
    client = await new_client(world, a)
    item = await new_item(world, a, "Widget", cost=300)
    await sale(world, a, client, lines=[{"description": "Widget", "quantity": 2, "unit_price_minor": price, "item_id": item}])
    summary = await sales_summary(world, a)
    assert summary["margin"] == {"known_cost_revenue_minor": 1000, "known_cost_cogs_minor": 600, "margin_minor": 400, "coverage_percent": 100.0}
    assert summary["top_items"]["by_revenue"][0]["revenue_minor"] == 1000
    assert summary["sales_total_minor"] == 1180 and summary["tax_total_minor"] == 180


# ------------------------------------------------------------------------------------------ enabling and disabling later

async def test_enabling_later_leaves_old_entries_untouched_and_disabling_keeps_their_tax(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    old = (await sale(world, a, client, lines=[{"description": "x", "quantity": 1, "unit_price_minor": 1000}]))["sale"]
    await enable(world, a)
    new = (await sale(world, a, client, lines=[{"description": "x", "quantity": 1, "unit_price_minor": 1000}]))["sale"]
    full = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert full[old["id"]]["amount_minor"] == 1000 and "tax_minor" not in full[old["id"]] and "tax_minor" not in full[old["id"]]["lines"][0]
    assert full[new["id"]]["amount_minor"] == 1180 and full[new["id"]]["tax_minor"] == 180
    await disable(world, a)
    after = (await sale(world, a, client, lines=[{"description": "x", "quantity": 1, "unit_price_minor": 1000, "tax_rate": 18}]))["sale"]
    assert after["amount_minor"] == 1000 and "tax_minor" not in after
    full = await statement(world, a, client)
    taxed = {e["id"]: e for e in full["entries"]}[new["id"]]
    assert taxed["tax_minor"] == 180 and taxed["amount_minor"] == 1180
    assert full["tax"]["enabled"] is False and full["summary"]["total_tax_minor"] == 180      # old tax is still reported, label and number too
    assert full["closing_balance_minor"] == 1000 + 1180 + 1000


async def test_changing_the_mode_does_not_rewrite_entries_already_recorded(world):
    a = world.a
    await clear_ledger(world, a)
    await enable(world, a)
    client = await new_client(world, a)
    exclusive = (await sale(world, a, client, amount=1000))["sale"]
    await enable(world, a, inclusive=True)
    inclusive = (await sale(world, a, client, amount=1000))["sale"]
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert (by_id[exclusive["id"]]["amount_minor"], by_id[exclusive["id"]]["prices_include_tax"]) == (1180, False)
    assert (by_id[inclusive["id"]]["amount_minor"], by_id[inclusive["id"]]["prices_include_tax"]) == (1000, True)


# ------------------------------------------------------------------------------------------------------- settings and roles

async def put_org(world, org, user: int | None = None, **settings):
    """PUT /organizations/{id} with the organization's own current values plus the given tax settings."""
    current = (await get(world, org, "")).json()
    keep = {k: v for k, v in current.items() if k in OrganizationPayload.model_fields and v is not None and k != "meta_json"
            and not k.startswith("account_sales_")}
    return await world.request("PUT", base(org), user or org.owner_id, json={**keep, **settings})


async def test_an_owner_enables_the_tax_through_the_organization_update(world):
    a = world.a
    response = await put_org(world, a, account_sales_tax_enabled=True, account_sales_prices_include_tax=True, account_sales_tax_rate=7.5,
                             account_sales_tax_label="  VAT ")
    assert response.status_code == 200, response.text
    org = response.json()
    assert (org["account_sales_tax_enabled"], org["account_sales_prices_include_tax"], org["account_sales_tax_rate"],
            org["account_sales_tax_label"], org["account_sales_default_tax_rate"]) == (True, True, 7.5, "VAT", 7.5)
    # a later update that does not mention the settings leaves them alone
    again = (await put_org(world, a)).json()
    assert (again["account_sales_tax_enabled"], again["account_sales_tax_rate"], again["account_sales_tax_label"]) == (True, 7.5, "VAT")
    # null clears the override (the default tax rate applies again); a null flag or label changes nothing
    cleared = (await put_org(world, a, account_sales_tax_rate=None, account_sales_tax_enabled=None, account_sales_tax_label=None)).json()
    assert cleared["account_sales_tax_rate"] is None and cleared["account_sales_tax_enabled"] is True and cleared["account_sales_tax_label"] == "VAT"
    off = (await put_org(world, a, account_sales_tax_enabled=False)).json()
    assert off["account_sales_tax_enabled"] is False and off["account_sales_prices_include_tax"] is True
    blank = (await put_org(world, a, account_sales_tax_label="   ")).json()
    assert blank["account_sales_tax_label"] == "Tax"


async def test_the_settings_change_is_recorded_as_an_organization_event(world):
    a = world.a
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    assert (await put_org(world, a)).status_code == 200
    plain = await world.db.query("SELECT payload_json FROM events WHERE id > ? AND event_type = 'org.settings_changed'", [before])
    assert len(plain) == 1 and "sales_tax" not in (plain[0]["payload_json"] or "")
    assert (await put_org(world, a, account_sales_tax_enabled=True, account_sales_tax_rate=18)).status_code == 200
    rows = await world.db.query("SELECT payload_json FROM events WHERE id > ? AND event_type = 'org.settings_changed' ORDER BY id", [before])
    assert json.loads(rows[-1]["payload_json"]) == {"sales_tax": {"account_sales_tax_enabled": 1, "account_sales_tax_rate": 18.0}}


@pytest.mark.parametrize("settings, message", [
    ({"account_sales_tax_rate": 100.5}, "The tax rate must be between 0 and 100"),
    ({"account_sales_tax_rate": -1}, "The tax rate must be between 0 and 100"),
    ({"account_sales_tax_label": "x" * 21}, "The tax label must be at most 20 characters"),
])
async def test_invalid_settings_are_a_plain_string_422_and_change_nothing(world, settings, message):
    a = world.a
    response = await put_org(world, a, account_sales_tax_enabled=True, **settings)
    assert response.status_code == 422 and response.json()["detail"] == message
    assert (await get(world, a, "")).json()["account_sales_tax_enabled"] is False


@pytest.mark.parametrize("role, allowed", [("owner", True), ("admin", True), ("member", False), ("viewer", False), ("cashier", False)])
async def test_only_owners_and_admins_can_change_the_tax_settings(world, role, allowed):
    a = world.a
    response = await put_org(world, a, user=a.user_for(role), account_sales_tax_enabled=True)
    assert response.status_code == (200 if allowed else 403), response.text
    assert (await get(world, a, "")).json()["account_sales_tax_enabled"] is allowed


async def test_another_organizations_owner_cannot_change_the_settings(world):
    a, b = world.a, world.b
    response = await world.request("PUT", base(a), b.owner_id, json={"name": "x", "account_sales_tax_enabled": True})
    assert response.status_code in (403, 404)
    assert (await get(world, a, "")).json()["account_sales_tax_enabled"] is False


async def test_tax_settings_do_not_leak_between_organizations(world):
    a, b = world.a, world.b
    await clear_ledger(world, b)
    await enable(world, a)
    client = await new_client(world, b)
    entry = (await sale(world, b, client, amount=1000))["sale"]
    assert entry["amount_minor"] == 1000 and "tax_minor" not in entry


# -------------------------------------------------------------------------------------------------------------- migration 35

async def test_migration_35_adds_the_columns_with_off_defaults_and_is_idempotent(db):
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (905, 'tax-shop', 'Tax Shop')")
    org = await db.one("SELECT account_sales_tax_enabled, account_sales_prices_include_tax, account_sales_tax_rate, account_sales_tax_label FROM orgs WHERE id = 905")
    assert org == {"account_sales_tax_enabled": 0, "account_sales_prices_include_tax": 0, "account_sales_tax_rate": None, "account_sales_tax_label": "Tax"}
    await db.execute("INSERT INTO clients (id, org_id, name) VALUES (1, 905, 'C')")
    await db.execute("INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, entry_date) VALUES (905, 1, 'SALE', 'DEBIT', 500, '2026-01-01')")
    assert (await db.one("SELECT tax_minor FROM account_entries WHERE org_id = 905"))["tax_minor"] == 0
    await db.execute("UPDATE orgs SET account_sales_tax_enabled = 1 WHERE id = 905")
    await db.execute("DELETE FROM schema_migrations WHERE version = 35")
    await migrate(db)                       # the columns already exist: tolerated, nothing is reset
    assert len(await db.query("SELECT version FROM schema_migrations WHERE version = 35")) == 1
    assert (await db.one("SELECT account_sales_tax_enabled FROM orgs WHERE id = 905"))["account_sales_tax_enabled"] == 1
