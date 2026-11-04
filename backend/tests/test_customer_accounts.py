"""Customer accounts API: sales, payments, returns, opening balances, voids, statements, walk-in, roles and tenancy."""
from __future__ import annotations

import pytest

from app import customer_accounts, retail_stock

TODAY = "2026-03-01"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def new_client(world, org, name: str = "Ravi", **meta) -> int:
    response = await post(world, org, "/clients", {"name": name, "meta_json": meta})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int, day: str = "2026-01-01", **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()["sale"]


async def pay(world, org, client_id: int, amount: int, day: str = "2026-01-10", method: str = "cash") -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/payments", {"entry_date": day, "amount_minor": amount, "method": method})
    assert response.status_code == 200, response.text
    return response.json()


async def statement(world, org, client_id: int, query: str = "") -> dict:
    response = await get(world, org, f"/customer-accounts/{client_id}/statement{query}")
    assert response.status_code == 200, response.text
    return response.json()


async def void(world, org, entry_id: int, reason: str = "entered by mistake", user: int | None = None):
    return await post(world, org, f"/customer-accounts/entries/{entry_id}/void", {"reason": reason}, user)


async def events_since(world, before: int) -> list[str]:
    rows = await world.db.query("SELECT event_type FROM events WHERE id > ? ORDER BY id", [before])
    return [r["event_type"] for r in rows]


async def last_event_id(world) -> int:
    return (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]


# ------------------------------------------------------------------------------------------------------------- sales

async def test_a_credit_sale_with_lines_adds_up_and_defaults_the_due_date_from_the_org(world):
    a = world.a
    await world.db.execute("UPDATE orgs SET default_due_days = 15 WHERE id = ?", [a.org_id])
    client = await new_client(world, a)
    response = await post(world, a, f"/customer-accounts/{client}/sales", {
        "entry_date": "2026-02-01", "note": "rice and oil",
        "lines": [{"description": "Rice", "quantity": 2.5, "unit_price_minor": 399}, {"description": "Oil", "quantity": 1, "unit_price_minor": 12000}]})
    assert response.status_code == 200, response.text
    body = response.json()
    entry = body["sale"]
    assert body["payment"] is None
    assert entry["amount_minor"] == 998 + 12000                       # 2.5 x 399 = 997.5 rounds half up
    assert [l["amount_minor"] for l in entry["lines"]] == [998, 12000]
    assert entry["lines"][0]["quantity"] == 2.5 and entry["lines"][0]["coverage"] == "open"
    assert entry["due_date"] == "2026-02-16" and entry["entry_type"] == "SALE" and entry["direction"] == "DEBIT"
    assert entry["reference_no"] == "S-000002" and entry["currency"] and entry["status"] == "active"
    assert (entry["settled_minor"], entry["remaining_minor"], entry["settlement"], entry["overdue"]) == (0, 12998, "open", True)
    assert entry["running_balance_minor"] == 12998 and entry["created_by_user_id"] == a.owner_id


async def test_the_customers_credit_days_override_the_org_default_due_days(world):
    a = world.a
    await world.db.execute("UPDATE orgs SET default_due_days = 15 WHERE id = ?", [a.org_id])
    client = await new_client(world, a, credit_days=45)
    entry = await sale(world, a, client, 1000, "2026-02-01")
    assert entry["due_date"] == "2026-03-18"
    explicit = await sale(world, a, client, 1000, "2026-02-01", due_date="2026-02-05")
    assert explicit["due_date"] == "2026-02-05" and explicit["overdue"] is True


async def test_zero_credit_days_means_due_on_the_sale_date(world):
    a = world.a
    client = await new_client(world, a, credit_days=0)
    assert (await sale(world, a, client, 500, "2026-02-01"))["due_date"] == "2026-02-01"


async def test_a_cash_sale_creates_a_linked_payment_and_leaves_a_zero_balance(world):
    a = world.a
    client = await new_client(world, a)
    before = await last_event_id(world)
    response = await post(world, a, f"/customer-accounts/{client}/sales", {
        "entry_date": "2026-03-01", "amount_minor": 2500, "paid_now_minor": 2500, "method": "upi"})
    assert response.status_code == 200, response.text
    sale_entry, payment = response.json()["sale"], response.json()["payment"]
    assert payment["entry_type"] == "PAYMENT" and payment["direction"] == "CREDIT" and payment["amount_minor"] == 2500
    assert payment["method"] == "upi" and payment["reference_no"] == "R-000001" and sale_entry["reference_no"] == "S-000002"
    assert sale_entry["related_entry_id"] == payment["id"] and payment["related_entry_id"] == sale_entry["id"]
    assert sale_entry["settlement"] == "settled" and sale_entry["remaining_minor"] == 0
    assert payment["settles"] == [{"entry_id": sale_entry["id"], "reference_no": "S-000002", "entry_date": "2026-03-01", "amount_minor": 2500}]
    assert payment["running_balance_minor"] == 0
    assert (await statement(world, a, client))["closing_balance_minor"] == 0
    recorded = await events_since(world, before)
    assert "account.sale_recorded" in recorded and "account.payment_recorded" in recorded


async def test_a_part_paid_cash_sale_leaves_the_rest_owing(world):
    a = world.a
    client = await new_client(world, a)
    body = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-03-01", "amount_minor": 1000, "paid_now_minor": 400})).json()
    assert body["payment"]["method"] == "cash" and body["sale"]["remaining_minor"] == 600
    assert (await statement(world, a, client))["closing_balance_minor"] == 600


@pytest.mark.parametrize("body", [
    {"entry_date": "2026-01-01"},                                                                      # neither lines nor total
    {"entry_date": "2026-01-01", "lines": []},
    {"entry_date": "2026-01-01", "amount_minor": 0},
    {"entry_date": "2026-01-01", "amount_minor": -5},
    {"entry_date": "2026-01-01", "amount_minor": 100, "lines": [{"description": "x", "quantity": 1, "unit_price_minor": 100}]},   # both
    {"entry_date": "2026-01-01", "lines": [{"description": "x", "quantity": 1.0005, "unit_price_minor": 100}]},   # 4 decimals
    {"entry_date": "2026-01-01", "lines": [{"description": "x", "quantity": 0, "unit_price_minor": 100}]},
    {"entry_date": "2026-01-01", "lines": [{"description": "x", "quantity": 1, "unit_price_minor": -1}]},
    {"entry_date": "2026-01-01", "lines": [{"description": " ", "quantity": 1, "unit_price_minor": 5}]},
    {"entry_date": "2026-01-01", "lines": [{"description": "free", "quantity": 1, "unit_price_minor": 0}]},      # sums to zero
    {"entry_date": "2026-01-01", "amount_minor": 100, "paid_now_minor": 101},
    {"entry_date": "2026-13-01", "amount_minor": 100},
    {"entry_date": "01/02/2026", "amount_minor": 100},
    {"entry_date": "2026-01-10", "amount_minor": 100, "due_date": "2026-01-09"},
    {"entry_date": "2026-01-01", "amount_minor": 100, "method": "cheque"},
    {"entry_date": "2026-01-01", "amount_minor": 100, "surprise": True},
    {"amount_minor": 100},
])
async def test_invalid_sales_are_rejected(world, body):
    a = world.a
    client = await new_client(world, a)
    response = await post(world, a, f"/customer-accounts/{client}/sales", body)
    assert response.status_code == 422, response.text
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ? AND client_id = ?", [a.org_id, client]))["n"] == 0


async def test_a_sale_line_cannot_reference_another_orgs_item(world):
    a, b = world.a, world.b
    foreign = await world.db.execute(
        "INSERT INTO items (org_id, name, price_minor) VALUES (?, 'B item', 100)", [b.org_id])
    client = await new_client(world, a)
    response = await post(world, a, f"/customer-accounts/{client}/sales", {
        "entry_date": "2026-01-01", "lines": [{"description": "x", "quantity": 1, "unit_price_minor": 100, "item_id": foreign.last_insert_id}]})
    assert response.status_code == 404


async def test_reference_numbers_run_in_sequence_per_org_and_explicit_ones_must_be_unique(world):
    a, b = world.a, world.b
    client = await new_client(world, a)
    other = await new_client(world, b)
    refs = [(await sale(world, a, client, 100))["reference_no"] for _ in range(3)]
    assert refs == ["S-000002", "S-000003", "S-000004"]                  # S-000001 is the sale seeded by the world fixture
    first = await sale(world, a, client, 100, reference_no="BILL-77")
    assert first["reference_no"] == "BILL-77"
    duplicate = await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-01-01", "amount_minor": 5, "reference_no": "BILL-77"})
    assert duplicate.status_code == 409
    assert (await sale(world, a, client, 100))["reference_no"] == "S-000005"        # an explicit number does not disturb the sequence
    # another org counts from its own sequence
    assert (await sale(world, b, other, 100))["reference_no"] == "S-000002"
    receipt = await pay(world, a, client, 10)
    assert receipt["reference_no"] == "R-000001"


async def test_a_lost_numbering_race_is_retried_with_a_fresh_number(world, monkeypatch):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 100)                                    # S-000001 (or next) exists
    real = customer_accounts._next_reference
    stale = {"used": False}

    async def racing(db, org_id, prefix):
        if prefix == "S-" and not stale["used"]:
            stale["used"] = True
            row = await db.one("SELECT reference_no FROM account_entries WHERE org_id = ? AND reference_no LIKE 'S-%' ORDER BY id LIMIT 1", [org_id])
            return row["reference_no"]                                  # already taken: the unique index rejects it
        return await real(db, org_id, prefix)

    monkeypatch.setattr(customer_accounts, "_next_reference", racing)
    entry = await sale(world, a, client, 200)
    assert stale["used"]
    refs = [r["reference_no"] for r in await world.db.query("SELECT reference_no FROM account_entries WHERE org_id = ? AND entry_type = 'SALE'", [a.org_id])]
    assert len(refs) == len(set(refs)) and entry["reference_no"] in refs


# --------------------------------------------------------------------------------------------------------- payments

async def test_a_payment_settles_the_oldest_sales_first_and_says_which(world):
    a = world.a
    client = await new_client(world, a)
    s1 = await sale(world, a, client, 1000, "2026-01-01")
    s2 = await sale(world, a, client, 500, "2026-01-02")
    s3 = await sale(world, a, client, 800, "2026-01-03")
    before = await last_event_id(world)
    payment = await pay(world, a, client, 1700, "2026-01-05", "bank")
    assert payment["entry_type"] == "PAYMENT" and payment["method"] == "bank" and payment["reference_no"].startswith("R-")
    assert [(s["entry_id"], s["amount_minor"]) for s in payment["settles"]] == [(s1["id"], 1000), (s2["id"], 500), (s3["id"], 200)]
    assert "account.payment_recorded" in await events_since(world, before)
    stmt = await statement(world, a, client)
    by_id = {e["id"]: e for e in stmt["entries"]}
    assert [by_id[s["id"]]["settlement"] for s in (s1, s2, s3)] == ["settled", "settled", "partly_settled"]
    assert stmt["summary"]["balance_due_minor"] == 600 and stmt["summary"]["total_received_minor"] == 1700


async def test_the_preview_matches_what_the_payment_then_settles(world):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01")
    await sale(world, a, client, 500, "2026-01-02")
    await pay(world, a, client, 300, "2026-01-03")
    preview = (await get(world, a, f"/customer-accounts/{client}/settlement-preview?amount_minor=900")).json()
    assert preview["amount_minor"] == 900 and preview["credit_left_minor"] == 0
    assert [(s["amount_minor"], s["remaining_after_minor"]) for s in preview["settles"]] == [(700, 0), (200, 300)]
    # read-only: nothing was written
    assert len((await statement(world, a, client))["entries"]) == 3
    payment = await pay(world, a, client, 900, TODAY)
    assert [(s["entry_id"], s["amount_minor"]) for s in payment["settles"]] == [(s["entry_id"], s["amount_minor"]) for s in preview["settles"]]
    over = (await get(world, a, f"/customer-accounts/{client}/settlement-preview?amount_minor=5000")).json()
    assert [s["amount_minor"] for s in over["settles"]] == [300] and over["credit_left_minor"] == 4700


@pytest.mark.parametrize("query", ["", "?amount_minor=0", "?amount_minor=-3", "?amount_minor=abc", "?amount_minor=5&entry_date=nope"])
async def test_a_preview_needs_a_positive_amount(world, query):
    a = world.a
    client = await new_client(world, a)
    assert (await get(world, a, f"/customer-accounts/{client}/settlement-preview{query}")).status_code == 422


async def test_an_advance_payment_settles_the_sale_recorded_afterwards(world):
    a = world.a
    client = await new_client(world, a)
    payment = await pay(world, a, client, 400, "2026-01-01")
    assert payment["settles"] == [] and payment["running_balance_minor"] == -400
    assert (await statement(world, a, client))["summary"]["credit_balance_minor"] == 400
    credit_sale = await sale(world, a, client, 1000, "2026-01-02")
    assert (credit_sale["settled_minor"], credit_sale["remaining_minor"], credit_sale["settlement"]) == (400, 600, "partly_settled")
    assert (await statement(world, a, client))["closing_balance_minor"] == 600


async def test_overpayment_leaves_a_credit_balance(world):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 1000)
    await pay(world, a, client, 1500)
    summary = (await statement(world, a, client))["summary"]
    assert summary["credit_balance_minor"] == 500 and summary["balance_due_minor"] == 0
    listed = (await get(world, a, "/customer-accounts")).json()["data"]
    assert next(r for r in listed if r["client_id"] == client)["balance_minor"] == -500


@pytest.mark.parametrize("body", [
    {"entry_date": "2026-01-01", "amount_minor": 0, "method": "cash"},
    {"entry_date": "2026-01-01", "amount_minor": -1, "method": "cash"},
    {"entry_date": "2026-01-01", "amount_minor": 5},                                    # method required
    {"entry_date": "2026-01-01", "amount_minor": 5, "method": "barter"},
    {"entry_date": "2026-02-30", "amount_minor": 5, "method": "cash"},
    {"entry_date": "2026-01-01", "amount_minor": 5, "method": "cash", "bogus": 1},
])
async def test_invalid_payments_are_rejected(world, body):
    a = world.a
    client = await new_client(world, a)
    assert (await post(world, a, f"/customer-accounts/{client}/payments", body)).status_code == 422


# ---------------------------------------------------------------------------------------------------------- voiding

async def test_voiding_a_payment_reopens_the_sales_it_had_settled(world):
    a = world.a
    client = await new_client(world, a)
    s1 = await sale(world, a, client, 1000, "2026-01-01")
    s2 = await sale(world, a, client, 1000, "2026-01-02")
    p1 = await pay(world, a, client, 1000, "2026-01-05")
    await pay(world, a, client, 500, "2026-01-06")
    before = await last_event_id(world)
    response = await void(world, a, p1["id"], "wrong customer")
    assert response.status_code == 200, response.text
    voided = response.json()
    assert voided["status"] == "void" and voided["void_reason"] == "wrong customer" and voided["voided_at"] and voided["settles"] == []
    assert "account.entry_voided" in await events_since(world, before)
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert (by_id[s1["id"]]["settled_minor"], by_id[s2["id"]]["settled_minor"]) == (500, 0)
    assert (await statement(world, a, client))["closing_balance_minor"] == 1500


async def test_voiding_a_sale_frees_the_money_for_later_sales(world):
    a = world.a
    client = await new_client(world, a)
    s1 = await sale(world, a, client, 1000, "2026-01-01")
    s2 = await sale(world, a, client, 600, "2026-01-02")
    await pay(world, a, client, 1000, "2026-01-05")
    assert (await void(world, a, s1["id"])).status_code == 200
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[s2["id"]]["settlement"] == "settled" and by_id[s1["id"]]["status"] == "void" and by_id[s1["id"]]["remaining_minor"] == 0
    stmt = await statement(world, a, client)
    assert stmt["summary"]["credit_balance_minor"] == 400 and stmt["summary"]["total_sales_minor"] == 600


async def test_voiding_a_cash_sale_voids_its_payment_too(world):
    a = world.a
    client = await new_client(world, a)
    body = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-03-01", "amount_minor": 900, "paid_now_minor": 900})).json()
    assert (await void(world, a, body["sale"]["id"])).status_code == 200
    stmt = await statement(world, a, client)
    assert {e["status"] for e in stmt["entries"]} == {"void"} and stmt["closing_balance_minor"] == 0
    assert stmt["summary"]["total_sales_minor"] == 0 and stmt["summary"]["total_received_minor"] == 0


async def test_voiding_only_the_payment_of_a_cash_sale_leaves_the_sale_open(world):
    a = world.a
    client = await new_client(world, a)
    body = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-03-01", "amount_minor": 900, "paid_now_minor": 900})).json()
    assert (await void(world, a, body["payment"]["id"])).status_code == 200
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[body["sale"]["id"]]["status"] == "active" and by_id[body["sale"]["id"]]["settlement"] == "open"
    assert (await void(world, a, body["sale"]["id"])).status_code == 200      # voiding the already-void payment is not an error


async def cash_sale(world, org, client_id: int, amount: int, day: str, paid: int | None = None) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {
        "entry_date": day, "amount_minor": amount, "paid_now_minor": amount if paid is None else paid})
    assert response.status_code == 200, response.text
    return response.json()


async def test_a_cash_sale_settles_itself_and_leaves_older_debts_open(world):
    a = world.a
    client = await new_client(world, a)
    opening = (await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-01", "amount_minor": 5000})).json()
    older = await sale(world, a, client, 800, "2026-01-05")
    body = await cash_sale(world, a, client, 1250, "2026-02-01")
    assert body["sale"]["settlement"] == "settled" and body["sale"]["remaining_minor"] == 0 and body["sale"]["settled_minor"] == 1250
    assert body["payment"]["settles"] == [{"entry_id": body["sale"]["id"], "reference_no": body["sale"]["reference_no"],
                                           "entry_date": "2026-02-01", "amount_minor": 1250}]
    stmt = await statement(world, a, client)
    by_id = {e["id"]: e for e in stmt["entries"]}
    assert (by_id[opening["id"]]["settlement"], by_id[opening["id"]]["remaining_minor"]) == ("open", 5000)
    assert (by_id[older["id"]]["settlement"], by_id[older["id"]]["remaining_minor"]) == ("open", 800)
    assert by_id[body["sale"]["id"]]["settlement"] == "settled"
    assert stmt["closing_balance_minor"] == 5800 and by_id[body["payment"]["id"]]["running_balance_minor"] == 5800


async def test_an_ordinary_payment_after_a_cash_sale_still_settles_oldest_first_and_voiding_the_cash_sale_reopens_nothing(world):
    a = world.a
    client = await new_client(world, a)
    opening = (await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-01", "amount_minor": 5000})).json()
    older = await sale(world, a, client, 800, "2026-01-05")
    body = await cash_sale(world, a, client, 1250, "2026-02-01")
    payment = await pay(world, a, client, 5500, "2026-02-20")
    assert [(s["entry_id"], s["amount_minor"]) for s in payment["settles"]] == [(opening["id"], 5000), (older["id"], 500)]
    assert (await void(world, a, body["sale"]["id"])).status_code == 200
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[opening["id"]]["settlement"] == "settled" and (by_id[older["id"]]["settled_minor"], by_id[older["id"]]["remaining_minor"]) == (500, 300)
    assert by_id[body["sale"]["id"]]["status"] == by_id[body["payment"]["id"]]["status"] == "void"


async def test_a_part_paid_cash_sale_and_the_preview_agree_with_recording(world):
    a = world.a
    client = await new_client(world, a)
    opening = (await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-01", "amount_minor": 700})).json()
    body = await cash_sale(world, a, client, 1000, "2026-02-01", paid=400)
    assert (body["sale"]["settled_minor"], body["sale"]["remaining_minor"], body["sale"]["settlement"]) == (400, 600, "partly_settled")
    preview = (await get(world, a, f"/customer-accounts/{client}/settlement-preview?amount_minor=1000")).json()
    assert [(s["entry_id"], s["amount_minor"], s["remaining_after_minor"]) for s in preview["settles"]] == \
           [(opening["id"], 700, 0), (body["sale"]["id"], 300, 300)]
    payment = await pay(world, a, client, 1000, TODAY)
    assert [(s["entry_id"], s["amount_minor"]) for s in payment["settles"]] == [(s["entry_id"], s["amount_minor"]) for s in preview["settles"]]
    stmt = await statement(world, a, client)
    assert stmt["closing_balance_minor"] == 300 and stmt["summary"]["total_received_minor"] == 1400


async def test_voiding_only_a_cash_sales_payment_reopens_the_sale_and_changes_nothing_else(world):
    a = world.a
    client = await new_client(world, a)
    opening = (await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-01", "amount_minor": 500})).json()
    body = await cash_sale(world, a, client, 300, "2026-02-01")
    assert (await void(world, a, body["payment"]["id"])).status_code == 200     # voiding only the payment leaves the sale open
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[body["sale"]["id"]]["settlement"] == "open" and by_id[opening["id"]]["settlement"] == "open"


async def test_voiding_needs_a_reason_and_works_once(world):
    a = world.a
    client = await new_client(world, a)
    entry = await sale(world, a, client, 100)
    for body in ({}, {"reason": ""}, {"reason": "   "}):
        assert (await post(world, a, f"/customer-accounts/entries/{entry['id']}/void", body)).status_code == 422
    assert (await void(world, a, entry["id"])).status_code == 200
    assert (await void(world, a, entry["id"])).status_code == 409
    assert (await post(world, a, "/customer-accounts/entries/999999/void", {"reason": "x"})).status_code == 404


async def test_voiding_a_sale_or_return_asks_the_stock_module_to_restore_it(world, monkeypatch):
    a = world.a
    client = await new_client(world, a)
    restored = []

    async def spy_restore(uow, db, org_id, *, reference, movement_date, user_id, **_):
        restored.append((org_id, reference.type, reference.id))

    monkeypatch.setattr(retail_stock, "stage_void_restore", spy_restore)
    entry = await sale(world, a, client, 100)
    ret = (await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-01-02", "amount_minor": 50})).json()["return"]
    paid = await pay(world, a, client, 10)
    for e in (entry, ret, paid):
        assert (await void(world, a, e["id"])).status_code == 200
    assert restored == [(a.org_id, "account_entry", entry["id"]), (a.org_id, "account_entry", ret["id"])]


# ----------------------------------------------------------------------------------------------------------- returns

async def test_a_return_settles_like_a_credit_and_can_refund_at_once(world):
    a = world.a
    client = await new_client(world, a)
    s = await sale(world, a, client, 1000, "2026-01-01")
    plain = await post(world, a, f"/customer-accounts/{client}/returns", {
        "entry_date": "2026-01-03", "lines": [{"description": "Rice", "quantity": 2, "unit_price_minor": 150}], "note": "torn bag"})
    assert plain.status_code == 200, plain.text
    ret = plain.json()["return"]
    assert plain.json()["refund"] is None and ret["entry_type"] == "RETURN" and ret["direction"] == "CREDIT" and ret["amount_minor"] == 300
    assert ret["settles"][0]["entry_id"] == s["id"] and ret["lines"][0]["coverage"] == "covered" and ret["reference_no"].startswith("RT-")
    assert (await statement(world, a, client))["closing_balance_minor"] == 700
    await pay(world, a, client, 700, "2026-01-04")                                  # the bill is now fully paid
    before = await last_event_id(world)
    both = await post(world, a, f"/customer-accounts/{client}/returns", {
        "entry_date": "2026-01-05", "amount_minor": 200, "refund_now": True, "refund_method": "upi"})
    assert both.status_code == 200, both.text
    ret2, refund = both.json()["return"], both.json()["refund"]
    assert refund["entry_type"] == "REFUND" and refund["direction"] == "DEBIT" and refund["amount_minor"] == 200 and refund["method"] == "upi"
    assert ret2["related_entry_id"] == refund["id"] and refund["related_entry_id"] == ret2["id"]
    assert refund["settlement"] == "settled" and refund["due_date"] is None and refund["overdue"] is False
    assert ret2["settles"][0]["entry_id"] == refund["id"]                            # the refund nets its return to zero
    assert (await statement(world, a, client))["closing_balance_minor"] == 0
    recorded = await events_since(world, before)
    assert "account.return_recorded" in recorded and "account.refund_recorded" in recorded


async def test_voiding_a_return_voids_the_refund_that_was_paid_with_it(world):
    a = world.a
    client = await new_client(world, a)
    both = (await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-01-04", "amount_minor": 200, "refund_now": True})).json()
    assert (await void(world, a, both["return"]["id"])).status_code == 200
    stmt = await statement(world, a, client)
    assert {e["status"] for e in stmt["entries"]} == {"void"} and stmt["closing_balance_minor"] == 0


async def test_a_manual_refund_is_not_voided_with_the_return_it_points_at(world):
    a = world.a
    client = await new_client(world, a)
    ret = (await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-01-04", "amount_minor": 200})).json()["return"]
    refund = await post(world, a, f"/customer-accounts/{client}/refunds", {"entry_date": "2026-01-05", "amount_minor": 200, "method": "cash", "related_entry_id": ret["id"]})
    assert refund.status_code == 200, refund.text
    assert refund.json()["related_entry_id"] == ret["id"] and refund.json()["reference_no"].startswith("RF-")
    assert (await void(world, a, ret["id"])).status_code == 200
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[refund.json()["id"]]["status"] == "active"


async def test_a_refund_cannot_point_at_another_customers_entry(world):
    a = world.a
    c1, c2 = await new_client(world, a, "One"), await new_client(world, a, "Two")
    other = await sale(world, a, c2, 100)
    response = await post(world, a, f"/customer-accounts/{c1}/refunds", {"entry_date": "2026-01-05", "amount_minor": 5, "method": "cash", "related_entry_id": other["id"]})
    assert response.status_code == 422
    foreign = await post(world, a, f"/customer-accounts/{c1}/refunds", {"entry_date": "2026-01-05", "amount_minor": 5, "method": "cash", "related_entry_id": world.b.account_entry_id})
    assert foreign.status_code == 404


async def test_return_lines_use_the_stock_hook_but_only_for_priced_items(world, monkeypatch):
    a = world.a
    client = await new_client(world, a)
    item = (await world.db.execute("INSERT INTO items (org_id, name, price_minor, track_stock) VALUES (?, 'Rice', 100, 1)", [a.org_id])).last_insert_id
    calls = {"sale": [], "return": []}

    async def spy_sale(uow, db, org_id, *, reference, lines, movement_date, user_id):
        calls["sale"].append((reference.type, reference.lookup, lines, movement_date))

    async def spy_return(uow, db, org_id, *, reference, lines, movement_date, user_id):
        calls["return"].append((reference.lookup, lines))

    monkeypatch.setattr(retail_stock, "stage_sale_deduction", spy_sale)
    monkeypatch.setattr(retail_stock, "stage_return_restock", spy_return)
    entry = await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-01-02", "lines": [
        {"description": "Rice", "quantity": 1.5, "unit_price_minor": 100, "item_id": item}, {"description": "Loose", "quantity": 1, "unit_price_minor": 5}]})
    assert entry.status_code == 200, entry.text
    ref = entry.json()["sale"]["reference_no"]
    assert calls["sale"] == [("account_entry", ("account_entries", "reference_no", ref), [{"item_id": item, "quantity": 1.5}], "2026-01-02")]
    await sale(world, a, client, 100)                                               # a plain total never calls the hook
    assert len(calls["sale"]) == 1
    ret = await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-01-03", "lines": [
        {"description": "Rice", "quantity": 1, "unit_price_minor": 100, "item_id": item}]})
    assert ret.status_code == 200
    assert calls["return"] == [(("account_entries", "reference_no", ret.json()["return"]["reference_no"]), [{"item_id": item, "quantity": 1.0}])]


# ---------------------------------------------------------------------------------------------------- opening balance

async def test_an_opening_balance_settles_first_and_only_one_may_be_active(world):
    a = world.a
    client = await new_client(world, a)
    s = await sale(world, a, client, 1000, "2026-01-01")
    before = await last_event_id(world)
    response = await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-31", "amount_minor": 700, "note": "from the old register"})
    assert response.status_code == 200, response.text
    opening = response.json()
    assert opening["entry_type"] == "OPENING" and opening["direction"] == "DEBIT" and opening["due_date"] and opening["reference_no"].startswith("OB-")
    assert "account.opening_balance_set" in await events_since(world, before)
    await pay(world, a, client, 900, "2026-01-05")
    by_id = {e["id"]: e for e in (await statement(world, a, client))["entries"]}
    assert by_id[opening["id"]]["settlement"] == "settled" and by_id[s["id"]]["settled_minor"] == 200
    again = await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-31", "amount_minor": 5})
    assert again.status_code == 409
    assert (await void(world, a, opening["id"])).status_code == 200
    replacement = await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-31", "amount_minor": 650})
    assert replacement.status_code == 200 and replacement.json()["amount_minor"] == 650


async def test_an_opening_balance_for_another_customer_is_independent(world):
    a = world.a
    c1, c2 = await new_client(world, a, "One"), await new_client(world, a, "Two")
    for client in (c1, c2):
        assert (await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2025-12-31", "amount_minor": 100})).status_code == 200


async def test_opening_balance_validation(world):
    a = world.a
    client = await new_client(world, a)
    for body in ({"entry_date": "2025-12-31", "amount_minor": 0}, {"entry_date": "2025-12-31"}, {"amount_minor": 5},
                 {"entry_date": "2025-12-31", "amount_minor": 5, "due_date": "bad"}):
        assert (await post(world, a, f"/customer-accounts/{client}/opening-balance", body)).status_code == 422


# ----------------------------------------------------------------------------------------------------------- adjustments

async def test_adjustments_need_a_note_and_follow_their_direction(world):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 1000)
    before = await last_event_id(world)
    credit = await post(world, a, f"/customer-accounts/{client}/adjustments", {"entry_date": "2026-01-02", "direction": "CREDIT", "amount_minor": 150, "note": "goodwill discount"}, a.admin_id)
    debit = await post(world, a, f"/customer-accounts/{client}/adjustments", {"entry_date": "2026-01-03", "direction": "DEBIT", "amount_minor": 50, "note": "late fee"})
    assert credit.status_code == 200 and debit.status_code == 200, credit.text + debit.text
    assert credit.json()["direction"] == "CREDIT" and debit.json()["direction"] == "DEBIT" and credit.json()["entry_type"] == "ADJUSTMENT"
    assert credit.json()["settles"][0]["amount_minor"] == 150 and credit.json()["note"] == "goodwill discount"
    assert await events_since(world, before) == ["account.adjusted", "account.adjusted"]
    assert (await statement(world, a, client))["closing_balance_minor"] == 900
    for body in ({"entry_date": "2026-01-02", "direction": "CREDIT", "amount_minor": 5},
                 {"entry_date": "2026-01-02", "direction": "CREDIT", "amount_minor": 5, "note": " "},
                 {"entry_date": "2026-01-02", "direction": "SIDEWAYS", "amount_minor": 5, "note": "x"},
                 {"entry_date": "2026-01-02", "direction": "CREDIT", "amount_minor": 0, "note": "x"}):
        assert (await post(world, a, f"/customer-accounts/{client}/adjustments", body)).status_code == 422


# ------------------------------------------------------------------------------------------------------------- roles

async def test_only_managers_adjust_refund_and_void_while_members_record(world):
    a = world.a
    client = await new_client(world, a)
    entry = await sale(world, a, client, 500)
    adjust = {"entry_date": "2026-01-02", "direction": "CREDIT", "amount_minor": 5, "note": "x"}
    refund = {"entry_date": "2026-01-02", "amount_minor": 5, "method": "cash"}
    for user in (a.member_id, a.viewer_id):
        assert (await post(world, a, f"/customer-accounts/{client}/adjustments", adjust, user)).status_code == 403
        assert (await post(world, a, f"/customer-accounts/{client}/refunds", refund, user)).status_code == 403
        assert (await void(world, a, entry["id"], user=user)).status_code == 403
    assert (await post(world, a, f"/customer-accounts/{client}/payments", {"entry_date": "2026-01-02", "amount_minor": 5, "method": "cash"}, a.member_id)).status_code == 200
    assert (await post(world, a, f"/customer-accounts/{client}/adjustments", adjust, a.admin_id)).status_code == 200
    assert (await post(world, a, f"/customer-accounts/{client}/refunds", refund, a.admin_id)).status_code == 200
    assert (await void(world, a, entry["id"], user=a.admin_id)).status_code == 200


async def test_a_viewer_can_read_but_not_write(world):
    a = world.a
    client = await new_client(world, a)
    assert (await get(world, a, "/customer-accounts", a.viewer_id)).status_code == 200
    assert (await get(world, a, f"/customer-accounts/{client}/statement", a.viewer_id)).status_code == 200
    assert (await get(world, a, f"/customer-accounts/{client}/settlement-preview?amount_minor=5", a.viewer_id)).status_code == 200
    writes = [(f"/customer-accounts/{client}/sales", {"entry_date": "2026-01-01", "amount_minor": 5}),
              (f"/customer-accounts/{client}/payments", {"entry_date": "2026-01-01", "amount_minor": 5, "method": "cash"}),
              (f"/customer-accounts/{client}/returns", {"entry_date": "2026-01-01", "amount_minor": 5}),
              (f"/customer-accounts/{client}/opening-balance", {"entry_date": "2026-01-01", "amount_minor": 5}),
              ("/customer-accounts/walk-in", {})]
    for path, body in writes:
        assert (await post(world, a, path, body, a.viewer_id)).status_code == 403, path


# ------------------------------------------------------------------------------------------------------------- statement

async def test_a_statement_range_starts_from_the_balance_before_it(world):
    a = world.a
    client = await new_client(world, a)
    s1 = await sale(world, a, client, 1000, "2026-01-05")
    p1 = await pay(world, a, client, 400, "2026-01-20")
    s2 = await sale(world, a, client, 300, "2026-02-10")
    await pay(world, a, client, 100, "2026-03-01")
    stmt = await statement(world, a, client, "?from=2026-02-01&to=2026-02-28")
    assert stmt["from"] == "2026-02-01" and stmt["to"] == "2026-02-28" and stmt["currency"]
    assert stmt["opening_balance_minor"] == 600 and stmt["closing_balance_minor"] == 900
    assert [e["id"] for e in stmt["entries"]] == [s2["id"]] and stmt["entries"][0]["running_balance_minor"] == 900
    assert stmt["client"]["id"] == client and stmt["client"]["name"] == "Ravi"
    # settlement is computed from the whole history, not just the range
    assert stmt["entries"][0]["settled_minor"] == 0
    # the summary covers the account up to `to`
    assert stmt["summary"]["total_sales_minor"] == 1300 and stmt["summary"]["total_received_minor"] == 400
    assert stmt["summary"]["balance_due_minor"] == 900 and stmt["summary"]["last_payment_date"] == "2026-01-20"
    full = await statement(world, a, client)
    assert full["from"] is None and full["opening_balance_minor"] == 0 and full["closing_balance_minor"] == 800
    assert [e["id"] for e in full["entries"]] == [s1["id"], p1["id"], s2["id"], full["entries"][3]["id"]]
    only_from = await statement(world, a, client, "?from=2026-03-01")
    assert only_from["opening_balance_minor"] == 900 and only_from["closing_balance_minor"] == 800 and len(only_from["entries"]) == 1
    empty = await statement(world, a, client, "?from=2025-01-01&to=2025-12-31")
    assert empty["entries"] == [] and empty["opening_balance_minor"] == 0 and empty["closing_balance_minor"] == 0


async def test_statement_summary_reports_overdue_and_credit_balances(world):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01", due_date="2026-01-31")
    await sale(world, a, client, 500, "2026-02-25", due_date="2026-03-25")
    await pay(world, a, client, 300, "2026-02-01")
    summary = (await statement(world, a, client))["summary"]
    assert summary["overdue_minor"] == 700 and summary["oldest_overdue_days"] == 29 and summary["balance_due_minor"] == 1200


async def test_statement_rejects_bad_ranges(world):
    a = world.a
    client = await new_client(world, a)
    for query in ("?from=2026-02-01&to=2026-01-01", "?from=nope", "?to=2026-13-01"):
        assert (await get(world, a, f"/customer-accounts/{client}/statement{query}")).status_code == 422


async def test_a_statement_never_mixes_currencies(world):
    a = world.a
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01")
    await world.db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no) "
        "VALUES (?, ?, 'SALE', 'DEBIT', 777, 'ZZZ', '2026-01-02', '2026-01-02', 'OLD-1')", [a.org_id, client])
    stmt = await statement(world, a, client)
    assert stmt["closing_balance_minor"] == 1000 and stmt["summary"]["balance_due_minor"] == 1000
    assert stmt["balances_by_currency"][stmt["currency"]] == 1000 and stmt["balances_by_currency"]["ZZZ"] == 777
    await pay(world, a, client, 1000)                                # settles only the sale in the org currency
    stmt = await statement(world, a, client)
    old = next(e for e in stmt["entries"] if e["reference_no"] == "OLD-1")
    assert old["settlement"] == "open" and stmt["closing_balance_minor"] == 0


# --------------------------------------------------------------------------------------------------------------- list

async def test_the_customer_list_has_balances_a_summary_and_filters(world):
    a = world.a
    ravi, mina, zoya, idle = [await new_client(world, a, n) for n in ("Ravi", "Mina", "Zoya", "Idle")]
    await world.db.execute("UPDATE clients SET phone = '98765' WHERE id = ?", [mina])
    await sale(world, a, ravi, 1000, "2026-01-01", due_date="2026-01-15")                      # overdue 1000
    await sale(world, a, mina, 3000, "2026-02-27", due_date="2026-03-20")                      # owes, not overdue
    await sale(world, a, zoya, 500, "2026-01-01", due_date="2026-01-10")
    await pay(world, a, zoya, 500, "2026-01-12")                                               # settled
    await pay(world, a, ravi, 250, "2026-01-20")
    seeded = await world.db.one("SELECT COUNT(*) AS n FROM clients WHERE org_id = ?", [a.org_id])
    listing = (await get(world, a, "/customer-accounts")).json()
    assert listing["total"] == seeded["n"] and listing["limit"] == 50 and listing["offset"] == 0
    rows = {r["name"]: r for r in listing["data"]}
    assert [r["balance_minor"] for r in listing["data"]] == sorted((r["balance_minor"] for r in listing["data"]), reverse=True)
    assert listing["data"][0]["name"] == "Mina"
    assert rows["Ravi"]["balance_minor"] == 750 and rows["Ravi"]["overdue_minor"] == 750 and rows["Ravi"]["oldest_overdue_days"] == 45
    assert rows["Ravi"]["last_payment_date"] == "2026-01-20" and rows["Ravi"]["last_entry_date"] == "2026-01-20"
    assert rows["Mina"]["phone"] == "98765" and rows["Mina"]["overdue_minor"] == 0 and rows["Mina"]["last_payment_date"] is None
    assert rows["Zoya"]["balance_minor"] == 0 and rows["Idle"]["last_entry_date"] is None
    assert listing["summary"]["total_owed_minor"] >= 3750 and listing["summary"]["customers_owing"] >= 2 and listing["summary"]["overdue_minor"] >= 750
    owing = (await get(world, a, "/customer-accounts?only_owing=true")).json()
    assert {"Ravi", "Mina"} <= {r["name"] for r in owing["data"]} and all(r["balance_minor"] > 0 for r in owing["data"])
    late = (await get(world, a, "/customer-accounts?overdue=true")).json()
    assert "Ravi" in {r["name"] for r in late["data"]} and "Mina" not in {r["name"] for r in late["data"]}
    assert all(r["overdue_minor"] > 0 for r in late["data"])
    assert [r["name"] for r in (await get(world, a, "/customer-accounts?q=9876")).json()["data"]] == ["Mina"]
    assert [r["name"] for r in (await get(world, a, "/customer-accounts?q=zoy")).json()["data"]] == ["Zoya"]
    paged = (await get(world, a, "/customer-accounts?limit=1&offset=1")).json()
    assert len(paged["data"]) == 1 and paged["total"] == listing["total"] and paged["limit"] == 1 and paged["offset"] == 1
    assert (await get(world, a, "/customer-accounts?limit=500")).status_code == 422
    assert (await get(world, a, "/customer-accounts?offset=-1")).status_code == 422


async def test_the_list_only_includes_the_callers_org(world):
    a, b = world.a, world.b
    await new_client(world, b, "Only In B")
    names = {r["name"] for r in (await get(world, a, "/customer-accounts")).json()["data"]}
    assert "Only In B" not in names and "A Client" in names


# ---------------------------------------------------------------------------------------------------------------- walk-in

async def test_the_walk_in_customer_is_created_once_and_hidden_from_the_list(world):
    a = world.a
    before = await last_event_id(world)
    first = await post(world, a, "/customer-accounts/walk-in", {})
    assert first.status_code == 200, first.text
    again = await post(world, a, "/customer-accounts/walk-in", {})
    assert again.json() == first.json() and first.json()["name"] == "Walk-in customer"
    assert (await events_since(world, before)).count("client.created") == 1
    flagged = await world.db.query("SELECT id FROM clients WHERE org_id = ? AND json_extract(meta_json, '$.walk_in') = 1", [a.org_id])
    assert [r["id"] for r in flagged] == [first.json()["client_id"]]
    walk_in = first.json()["client_id"]
    body = (await post(world, a, f"/customer-accounts/{walk_in}/sales", {"entry_date": "2026-03-01", "amount_minor": 450, "paid_now_minor": 450})).json()
    assert body["sale"]["settlement"] == "settled"
    assert walk_in not in {r["client_id"] for r in (await get(world, a, "/customer-accounts")).json()["data"]}
    assert walk_in in {r["client_id"] for r in (await get(world, a, "/customer-accounts?include_walk_in=true")).json()["data"]}
    other = await post(world, world.b, "/customer-accounts/walk-in", {})
    assert other.json()["client_id"] != walk_in


# ---------------------------------------------------------------------------------------------- tenancy and modules

async def test_another_orgs_client_and_entry_ids_are_never_reachable(world):
    a, b = world.a, world.b
    foreign_client, foreign_entry = b.client_id, b.account_entry_id
    paths = [("GET", f"/customer-accounts/{foreign_client}/statement", None),
             ("GET", f"/customer-accounts/{foreign_client}/settlement-preview?amount_minor=5", None),
             ("POST", f"/customer-accounts/{foreign_client}/sales", {"entry_date": "2026-01-01", "amount_minor": 5}),
             ("POST", f"/customer-accounts/{foreign_client}/payments", {"entry_date": "2026-01-01", "amount_minor": 5, "method": "cash"}),
             ("POST", f"/customer-accounts/{foreign_client}/returns", {"entry_date": "2026-01-01", "amount_minor": 5}),
             ("POST", f"/customer-accounts/{foreign_client}/opening-balance", {"entry_date": "2026-01-01", "amount_minor": 5}),
             ("POST", f"/customer-accounts/{foreign_client}/adjustments", {"entry_date": "2026-01-01", "direction": "DEBIT", "amount_minor": 5, "note": "x"}),
             ("POST", f"/customer-accounts/{foreign_client}/refunds", {"entry_date": "2026-01-01", "amount_minor": 5, "method": "cash"}),
             ("POST", f"/customer-accounts/entries/{foreign_entry}/void", {"reason": "x"})]
    for method, path, body in paths:
        response = await world.request(method, base(a) + path, a.owner_id, **({"json": body} if body is not None else {}))
        assert response.status_code == 404, f"{method} {path}: {response.status_code} {response.text}"
    assert (await world.db.one("SELECT status FROM account_entries WHERE id = ?", [foreign_entry]))["status"] == "active"
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [b.org_id]))["n"] == 1


async def test_the_module_works_with_invoices_projects_price_book_and_inventory_off(world):
    a = world.a
    await world.db.execute(
        "UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id IN ('invoices', 'projects', 'price_book', 'inventory', 'quotes', 'payments')", [a.org_id])
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01")
    payment = await pay(world, a, client, 400)
    assert payment["settles"][0]["amount_minor"] == 400
    assert (await statement(world, a, client))["closing_balance_minor"] == 600
    assert (await get(world, a, "/customer-accounts")).status_code == 200


@pytest.mark.parametrize("module_id", ["customer_accounts", "clients"])
async def test_turning_the_module_or_clients_off_blocks_the_routes(world, module_id):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [a.org_id, module_id])
    response = await get(world, a, "/customer-accounts")
    assert response.status_code == 403 and module_id in response.text


async def test_cash_sales_work_when_batches_are_transactional(tx_world):
    world = tx_world
    a = world.a
    client = await new_client(world, a)
    body = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-03-01", "amount_minor": 800, "paid_now_minor": 800})).json()
    assert body["sale"]["related_entry_id"] == body["payment"]["id"] and body["payment"]["related_entry_id"] == body["sale"]["id"]
    both = (await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-01", "amount_minor": 100, "refund_now": True})).json()
    assert both["refund"]["related_entry_id"] == both["return"]["id"]
    assert (await void(world, a, body["sale"]["id"])).status_code == 200
    assert (await statement(world, a, client))["closing_balance_minor"] == 0


async def test_sales_returns_and_voids_move_stock_when_inventory_is_on(world):
    a = world.a
    client = await new_client(world, a)
    item = a.stock_item_id                                           # tracked item with 1.000 on hand (opening movement)

    async def on_hand() -> int:
        return (await world.db.one("SELECT COALESCE(SUM(quantity_milli), 0) AS n FROM stock_movements WHERE org_id = ? AND item_id = ?", [a.org_id, item]))["n"]

    line = {"description": "Widget", "quantity": 0.25, "unit_price_minor": 400, "item_id": item}
    body = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-03-01", "lines": [line]})).json()
    assert await on_hand() == 750
    ret = (await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-02", "lines": [{**line, "quantity": 0.1}]})).json()["return"]
    assert await on_hand() == 850
    assert (await void(world, a, body["sale"]["id"])).status_code == 200
    assert await on_hand() == 1100
    assert (await void(world, a, ret["id"])).status_code == 200
    assert await on_hand() == 1000
