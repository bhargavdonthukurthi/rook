"""Retail backend hardening: settlement parity (statement / list / overview), return refunds, role and data guards, export,
currency lock, references, migrations, events, quantity safety, stock movements, item delete guard, idempotency."""
from __future__ import annotations

import asyncio
import json

import pytest
from fastapi import HTTPException

from app import customer_accounts, domain, events, retail_items, retail_stock, tenant
from app.idempotency import _IN_FLIGHT_TIMEOUT
from app.migrations import migrate
from app.schemas import LineItemPayload
from fake_turso import FakeTursoClient

TODAY = "2026-03-01"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


async def put(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("PUT", base(org) + path, user or org.owner_id, json=body)


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def new_client(world, org, name: str = "Ravi", **meta) -> int:
    response = await post(world, org, "/clients", {"name": name, "meta_json": meta})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def sale(world, org, client_id: int, amount: int, day: str = "2026-01-01", **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()["sale"]


async def pay(world, org, client_id: int, amount: int, day: str = "2026-01-10") -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/payments", {"entry_date": day, "amount_minor": amount, "method": "cash"})
    assert response.status_code == 200, response.text
    return response.json()


async def make_return(world, org, client_id: int, amount: int, day: str, user: int | None = None, **extra):
    return await post(world, org, f"/customer-accounts/{client_id}/returns", {"entry_date": day, "amount_minor": amount, **extra}, user)


async def statement(world, org, client_id: int) -> dict:
    response = await get(world, org, f"/customer-accounts/{client_id}/statement")
    assert response.status_code == 200, response.text
    return response.json()


async def list_row(world, org, client_id: int) -> dict:
    body = (await get(world, org, "/customer-accounts?include_walk_in=true&limit=200")).json()
    return next(r for r in body["data"] if r["client_id"] == client_id)


async def overview(world, org) -> dict:
    response = await get(world, org, "/customer-accounts/overview")
    assert response.status_code == 200, response.text
    return response.json()


async def assert_parity(world, org, client_id: int) -> dict:
    """The statement, the customer list and the overview must tell the same story for a customer who is alone in the ledger."""
    st = await statement(world, org, client_id)
    row = await list_row(world, org, client_id)
    totals = (await overview(world, org))["totals"]
    summary = (await get(world, org, "/customer-accounts?include_walk_in=true")).json()["summary"]
    assert row["balance_minor"] == st["closing_balance_minor"], (row, st["summary"])
    assert row["overdue_minor"] == st["summary"]["overdue_minor"], (row, st["summary"])
    assert row["oldest_overdue_days"] == st["summary"]["oldest_overdue_days"]
    owed = max(0, st["closing_balance_minor"])
    assert totals["owed_minor"] == summary["total_owed_minor"] == owed
    assert totals["overdue_minor"] == summary["overdue_minor"] == st["summary"]["overdue_minor"]
    assert totals["customers_owing"] == summary["customers_owing"] == (1 if owed > 0 else 0)
    return st


# --------------------------------------------------------------------------- 1. parity with a cash sale (and 2. returns)

async def test_a_cash_sale_leaves_an_older_overdue_debt_overdue_in_the_list_and_the_overview(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01", due_date="2026-01-10")
    await sale(world, a, client, 200, "2026-02-20", paid_now_minor=200)
    st = await assert_parity(world, a, client)
    assert st["summary"]["overdue_minor"] == 1000 and st["closing_balance_minor"] == 1000
    assert (await list_row(world, a, client))["overdue_minor"] == 1000          # used to say 800


async def test_list_statement_and_overview_agree_with_sale_cash_sale_payment_return_and_refund(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 1000, "2026-01-01", due_date="2026-01-10")
    await sale(world, a, client, 200, "2026-02-20", paid_now_minor=200)
    await pay(world, a, client, 300, "2026-02-25")
    assert (await make_return(world, a, client, 100, "2026-02-26")).status_code == 200
    refund = await post(world, a, f"/customer-accounts/{client}/refunds", {"entry_date": "2026-02-27", "amount_minor": 50, "method": "cash"})
    assert refund.status_code == 200, refund.text
    st = await assert_parity(world, a, client)
    assert st["closing_balance_minor"] == 650 and st["summary"]["overdue_minor"] == 600
    by_ref = {e["reference_no"]: e for e in st["entries"]}
    assert by_ref["S-000002"]["settlement"] == "settled"                 # the cash sale is covered by its own payment
    assert by_ref["RF-000001"]["settlement"] == "open" and by_ref["RF-000001"]["overdue"] is False


async def test_a_return_refunded_in_cash_does_not_settle_an_older_sale_and_the_refund_is_not_an_open_debt(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    old = await sale(world, a, client, 300, "2026-01-01", due_date="2026-01-10")
    response = await make_return(world, a, client, 100, "2026-02-01", refund_now=True)
    assert response.status_code == 200, response.text
    ret, refund = response.json()["return"], response.json()["refund"]
    st = await assert_parity(world, a, client)
    entries = {e["id"]: e for e in st["entries"]}
    assert (entries[old["id"]]["settled_minor"], entries[old["id"]]["remaining_minor"]) == (0, 300)    # used to show 100 settled
    assert entries[refund["id"]]["settlement"] == "settled" and entries[refund["id"]]["remaining_minor"] == 0
    assert entries[refund["id"]]["overdue"] is False
    assert entries[ret["id"]]["settles"] == [{"entry_id": refund["id"], "reference_no": refund["reference_no"],
                                              "entry_date": "2026-02-01", "amount_minor": 100}]
    assert st["summary"]["overdue_minor"] == 300 and st["closing_balance_minor"] == 300           # the full sale is still overdue
    assert st["summary"]["total_returns_minor"] == 100 and st["summary"]["total_refunds_minor"] == 100


async def test_a_manual_refund_naming_a_return_nets_out_with_it_and_a_bigger_refund_keeps_the_rest_open(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    old = await sale(world, a, client, 500, "2026-01-01", due_date="2026-01-10")
    ret = (await make_return(world, a, client, 100, "2026-02-01")).json()["return"]
    manual = await post(world, a, f"/customer-accounts/{client}/refunds", {
        "entry_date": "2026-02-02", "amount_minor": 130, "method": "cash", "related_entry_id": ret["id"]})
    assert manual.status_code == 200, manual.text
    st = await assert_parity(world, a, client)
    entries = {e["id"]: e for e in st["entries"]}
    refund = entries[manual.json()["id"]]
    assert (refund["settled_minor"], refund["remaining_minor"]) == (100, 30)      # 100 nets with the return, 30 is a plain debit
    # the 30 is a debit with nothing to settle it but later money; the sale itself is not touched by the return
    assert entries[old["id"]]["settled_minor"] == 0
    assert st["closing_balance_minor"] == 530


async def test_a_void_refund_or_return_leaves_the_pair_ordinary_again(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    old = await sale(world, a, client, 300, "2026-01-01", due_date="2026-01-10")
    ret = (await make_return(world, a, client, 100, "2026-02-01", refund_now=True)).json()["return"]
    assert (await post(world, a, f"/customer-accounts/entries/{ret['id']}/void", {"reason": "mistake"})).status_code == 200
    st = await assert_parity(world, a, client)
    assert st["closing_balance_minor"] == 300
    assert {e["id"]: e for e in st["entries"]}[old["id"]]["settled_minor"] == 0


def test_the_pure_settlement_nets_a_refund_against_its_return():
    entries = [
        {"id": 1, "entry_type": "SALE", "amount_minor": 300, "entry_date": "2026-01-01", "due_date": "2026-01-10", "currency": "INR"},
        {"id": 2, "entry_type": "RETURN", "amount_minor": 100, "entry_date": "2026-02-01", "currency": "INR", "related_entry_id": 3},
        {"id": 3, "entry_type": "REFUND", "amount_minor": 100, "entry_date": "2026-02-01", "currency": "INR", "related_entry_id": 2},
    ]
    out = customer_accounts.compute_statement(entries, TODAY)
    by_id = {e["id"]: e for e in out["entries"]}
    assert by_id[1]["settled_minor"] == 0 and by_id[3]["settlement"] == "settled"
    assert out["currencies"]["INR"]["overdue_minor"] == 300 and out["currencies"]["INR"]["balance_minor"] == 300
    # a refund that names a sale (not a return) is an ordinary debit: the return settles the sale first-come, the refund stays open
    entries[2]["related_entry_id"] = 1
    again = {e["id"]: e for e in customer_accounts.compute_statement(entries, TODAY)["entries"]}
    assert again[1]["settled_minor"] == 100 and again[3]["settled_minor"] == 0 and again[3]["settlement"] == "open"


# --------------------------------------------------------------------------- 3. refund_now needs MANAGE

async def test_a_member_cannot_pay_out_money_through_a_return(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    client = await new_client(world, a)
    before = (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [a.org_id]))["n"]
    denied = await make_return(world, a, client, 100, "2026-02-01", user=a.member_id, refund_now=True)
    assert denied.status_code == 403 and denied.json()["detail"] == "Only an owner or admin can refund money with a return"
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [a.org_id]))["n"] == before
    plain = await make_return(world, a, client, 100, "2026-02-01", user=a.member_id)
    assert plain.status_code == 200 and plain.json()["refund"] is None
    for manager in (a.admin_id, a.owner_id):
        ok = await make_return(world, a, client, 100, "2026-02-02", user=manager, refund_now=True)
        assert ok.status_code == 200 and ok.json()["refund"]["entry_type"] == "REFUND"


async def test_while_stock_is_tracked_a_member_returns_by_lines_and_a_manager_may_return_by_amount(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    client = await new_client(world, a)
    by_amount = await make_return(world, a, client, 100, "2026-02-01", user=a.member_id)
    assert by_amount.status_code == 403 and "without lines" in by_amount.json()["detail"]
    lines = {"entry_date": "2026-02-01", "lines": [{"description": "Rice", "quantity": 1, "unit_price_minor": 100, "item_id": a.stock_item_id}]}
    assert (await post(world, a, f"/customer-accounts/{client}/returns", lines, a.member_id)).status_code == 200
    assert (await make_return(world, a, client, 100, "2026-02-01", user=a.admin_id)).status_code == 200
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    assert (await make_return(world, a, client, 100, "2026-02-01", user=a.member_id)).status_code == 200


# --------------------------------------------------------------------------- 4. client delete guard, 5. walk-in

async def test_a_customer_with_account_entries_cannot_be_deleted(world):
    a = world.a
    client = await new_client(world, a)
    entry = await sale(world, a, client, 100)
    blocked = await world.request("DELETE", base(a) + f"/clients/{client}", a.owner_id)
    assert blocked.status_code == 409 and blocked.json()["detail"] == domain.CLIENT_DELETE_HAS_ACCOUNT_ENTRIES
    assert (await post(world, a, f"/customer-accounts/entries/{entry['id']}/void", {"reason": "oops"})).status_code == 200
    again = await world.request("DELETE", base(a) + f"/clients/{client}", a.owner_id)      # a void entry is history too
    assert again.status_code == 409 and again.json()["detail"] == domain.CLIENT_DELETE_HAS_ACCOUNT_ENTRIES
    assert await world.db.one("SELECT 1 AS x FROM clients WHERE id = ?", [client])


async def test_a_customer_with_goods_cannot_be_deleted(world):
    a = world.a
    client = await new_client(world, a)
    received = await post(world, a, "/goods-ledger/receipts", {"client_id": client, "description": "Gold chain", "quantity_milli": 1000, "unit": "pc"})
    assert received.status_code == 200, received.text
    blocked = await world.request("DELETE", base(a) + f"/clients/{client}", a.owner_id)
    assert blocked.status_code == 409 and blocked.json()["detail"] == domain.CLIENT_DELETE_HAS_GOODS


async def test_a_customer_without_history_is_deleted_and_the_old_rules_still_hold(world):
    a = world.a
    client = await new_client(world, a)
    assert (await world.request("DELETE", base(a) + f"/clients/{client}", a.member_id)).status_code == 403
    assert (await world.request("DELETE", base(a) + f"/clients/{world.b.client_id}", a.owner_id)).status_code == 404
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    assert (await world.request("DELETE", base(a) + f"/clients/{client}", a.owner_id)).status_code == 204
    assert await world.db.one("SELECT 1 AS x FROM clients WHERE id = ?", [client]) is None
    assert "client.deleted" in [r["event_type"] for r in await world.db.query("SELECT event_type FROM events WHERE id > ?", [before])]
    assert (await world.request("DELETE", base(a) + f"/clients/{client}", a.owner_id)).status_code == 404


async def test_the_walk_in_customer_cannot_be_deleted_and_the_flag_cannot_be_written_through_the_client_routes(world):
    a = world.a
    walk_in = (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"]
    blocked = await world.request("DELETE", base(a) + f"/clients/{walk_in}", a.owner_id)
    assert blocked.status_code == 409 and blocked.json()["detail"] == domain.CLIENT_DELETE_WALK_IN

    # creating or editing an ordinary customer cannot flag it as a walk-in customer
    created = await post(world, a, "/clients", {"name": "Sneaky", "meta_json": {"walk_in": True, "credit_days": 7}})
    assert created.status_code == 200, created.text
    assert json.loads(created.json()["meta_json"]) == {"credit_days": 7}
    edited = await put(world, a, f"/clients/{created.json()['id']}", {"name": "Sneaky", "meta_json": {"walk_in": True}})
    assert edited.status_code == 200 and "walk_in" not in json.loads(edited.json()["meta_json"])
    flagged = await world.db.query("SELECT id FROM clients WHERE org_id = ? AND json_extract(meta_json, '$.walk_in') = 1", [a.org_id])
    assert [r["id"] for r in flagged] == [walk_in]

    # and the walk-in customer keeps its flag whatever an edit sends
    for meta in ({}, {"walk_in": False}, {"credit_days": 3}):
        renamed = await put(world, a, f"/clients/{walk_in}", {"name": "Counter sales", "meta_json": meta})
        assert renamed.status_code == 200, renamed.text
        assert json.loads(renamed.json()["meta_json"])["walk_in"] is True
    assert (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"] == walk_in


async def test_an_unpaid_walk_in_sale_is_owed_in_the_list_summary_and_the_overview_but_not_listed_as_a_debtor(world):
    a = world.a
    await clear_ledger(world, a)
    ravi = await new_client(world, a)
    await sale(world, a, ravi, 1000, "2026-02-01", due_date="2026-02-10")
    walk_in = (await post(world, a, "/customer-accounts/walk-in", {})).json()["client_id"]
    await sale(world, a, walk_in, 400, "2026-02-01", paid_now_minor=150, due_date="2026-02-05")      # 250 on credit, overdue
    body = await overview(world, a)
    assert body["totals"]["owed_minor"] == 1250 and body["totals"]["customers_owing"] == 2 and body["totals"]["overdue_minor"] == 1250
    assert [d["client_id"] for d in body["top_debtors"]] == [ravi]
    listing = (await get(world, a, "/customer-accounts?only_owing=true")).json()
    assert [r["client_id"] for r in listing["data"]] == [ravi]                      # the walk-in customer is not a row unless asked for
    assert walk_in in {r["client_id"] for r in (await get(world, a, "/customer-accounts?only_owing=true&include_walk_in=true")).json()["data"]}
    assert listing["summary"] == {"total_owed_minor": 1250, "customers_owing": 2, "overdue_minor": 1250}


# --------------------------------------------------------------------------- 6. export

async def test_the_org_export_carries_items_stock_account_entries_and_goods(world):
    a = world.a
    export = await tenant.export_org(world.db, a.org_id)
    for table in ("items", "stock_movements", "account_entries", "goods_ledger_entries"):
        rows = export[table]
        assert rows and export["row_counts"][table] == len(rows), table
        assert {r["org_id"] for r in rows} == {a.org_id}, table                      # never another tenant's rows
    assert a.retail_item_id in {r["id"] for r in export["items"]}
    assert a.account_entry_id in {r["id"] for r in export["account_entries"]}
    assert a.stock_movement_id in {r["id"] for r in export["stock_movements"]}
    assert a.goods_entry_id in {r["id"] for r in export["goods_ledger_entries"]}
    assert world.b.account_entry_id not in {r["id"] for r in export["account_entries"]}


def test_idempotency_secret_columns_name_real_columns():
    assert tenant.SECRET_COLUMNS["idempotency_keys"] == {"response_json", "request_hash"}


# --------------------------------------------------------------------------- 7. currency lock

async def org_payload(world, org, **changes) -> dict:
    current = (await get(world, org, "")).json()
    keep = ("name", "tagline", "industry", "address", "phone", "email", "website", "tax_id", "registration_number", "founded_year",
            "company_size", "logo_url", "stamp_url", "signature_url", "bank_details", "currency", "letterhead_url", "name_arabic",
            "brand_color", "default_pdf_template", "quote_number_prefix", "invoice_number_prefix", "next_quote_number",
            "next_invoice_number", "default_payment_terms", "default_due_days", "fiscal_year_start_month")
    return {**{k: current[k] for k in keep if k in current}, **changes}


async def test_the_currency_is_locked_once_the_org_has_account_entries_or_items(world):
    a = world.a
    body = await org_payload(world, a)
    same = await put(world, a, "", body)
    assert same.status_code == 200, same.text                                              # re-sending the same currency is fine
    changed = await put(world, a, "", {**body, "currency": "USD" if body["currency"] != "USD" else "EUR"})
    assert changed.status_code == 409 and changed.json()["detail"] == domain.CURRENCY_LOCKED
    assert (await get(world, a, "")).json()["currency"] == body["currency"]
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [a.org_id])
    still = await put(world, a, "", {**body, "currency": "EUR"})
    assert still.status_code == 409                                                        # the price-book item still locks it
    await world.db.execute("DELETE FROM stock_movements WHERE org_id = ?", [a.org_id])
    await world.db.execute("DELETE FROM items WHERE org_id = ?", [a.org_id])
    assert (await put(world, a, "", {**body, "currency": "EUR"})).status_code == 200
    assert (await get(world, a, "")).json()["currency"] == "EUR"


async def test_the_same_currency_written_as_a_symbol_is_not_a_change(world):
    a = world.a
    await world.db.execute("UPDATE orgs SET currency = 'INR' WHERE id = ?", [a.org_id])
    body = await org_payload(world, a)
    assert (await put(world, a, "", {**body, "currency": "₹"})).status_code == 200


# --------------------------------------------------------------------------- 8. reference numbers

async def test_the_next_reference_is_case_sensitive_and_uses_the_reference_index(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 100, reference_no="S-000041")
    await sale(world, a, client, 100, reference_no="s-000099")          # another spelling: LIKE used to count it, the range does not
    await sale(world, a, client, 100, reference_no="S-ABC")             # no number: counts as 0
    await pay(world, a, client, 10)
    assert await customer_accounts._next_reference(world.db, a.org_id, "S-") == "S-000042"
    assert await customer_accounts._next_reference(world.db, a.org_id, "R-") == "R-000002"
    assert await customer_accounts._next_reference(world.db, a.org_id, "RT-") == "RT-000001"      # R- never swallows RT-
    assert customer_accounts._prefix_range("S-") == ("S-", "S.")
    plan = await world.db.query(
        "EXPLAIN QUERY PLAN SELECT MAX(CAST(SUBSTR(reference_no, 3) AS INTEGER)) FROM account_entries "
        "WHERE org_id = ? AND reference_no >= ? AND reference_no < ?", [a.org_id, "S-", "S."])
    assert "idx_account_entries_ref" in " ".join(str(v) for row in plan for v in row.values()) or "uq_account_entries_ref" in str(plan)


# --------------------------------------------------------------------------- 9. migrations

async def _migrated_db() -> FakeTursoClient:
    db = FakeTursoClient()
    await migrate(db)
    return db


async def test_migration_31_adds_the_org_wide_account_index():
    db = await _migrated_db()
    try:
        assert (await db.one("SELECT 1 AS x FROM schema_migrations WHERE version = 31"))
        index = await db.one("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_account_entries_type_date'")
        assert index and "org_id, entry_type, status, entry_date" in index["sql"]
        plan = await db.query(
            "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM account_entries WHERE org_id = 1 AND entry_type = 'PAYMENT' AND status = 'active' "
            "AND entry_date >= '2026-01-01' AND entry_date < '2026-02-01'")
        assert "idx_account_entries_type_date" in " ".join(str(v) for row in plan for v in row.values())
    finally:
        await db.close()


async def test_migration_30_renumbers_duplicate_references_before_the_unique_index():
    db = await _migrated_db()
    try:
        await db.execute("DROP INDEX uq_account_entries_ref")
        await db.execute("DELETE FROM schema_migrations WHERE version IN (30, 31)")
        await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')")
        for org in (1, 2):
            await db.execute("INSERT INTO orgs (id, slug, name) VALUES (?, ?, ?)", [org, f"o{org}", f"Org {org}"])
            await db.execute("INSERT INTO clients (id, org_id, name) VALUES (?, ?, 'C')", [org, org])
        rows = [  # (org, type, reference)
            (1, "SALE", "S-000001"), (1, "SALE", "S-000001"), (1, "SALE", "S-000001"), (1, "PAYMENT", "R-000007"), (1, "PAYMENT", "R-000007"),
            (1, "SALE", "S-000004"), (1, "SALE", ""), (1, "SALE", ""), (2, "SALE", "S-000001"), (2, "SALE", "S-000001"),
        ]
        for org, entry_type, ref in rows:
            await db.execute(
                "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, entry_date, reference_no) "
                "VALUES (?, ?, ?, 'DEBIT', 10, '2026-01-01', ?)", [org, org, entry_type, ref])
        await migrate(db)
        after = await db.query("SELECT id, org_id, reference_no FROM account_entries ORDER BY id")
        by_row = [(r["org_id"], r["reference_no"]) for r in after]
        assert by_row == [(1, "S-000001"), (1, "S-000005"), (1, "S-000006"), (1, "R-000007"), (1, "R-000008"), (1, "S-000004"),
                          (1, ""), (1, ""), (2, "S-000001"), (2, "S-000002")]        # lowest id keeps it; the rest count up per org
        with pytest.raises(Exception, match="(?i)unique"):
            await db.execute("INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, entry_date, reference_no) "
                             "VALUES (1, 1, 'SALE', 'DEBIT', 1, '2026-01-01', 'S-000004')")
        assert {r["version"] for r in await db.query("SELECT version FROM schema_migrations WHERE version IN (30, 31)")} == {30, 31}
    finally:
        await db.close()


async def test_two_instances_racing_through_the_migrations_do_not_fail_on_the_version_row():
    db = await _migrated_db()
    try:
        # the other instance already recorded 29, 30 and 31 while this one was still working
        await db.execute("DELETE FROM schema_migrations WHERE version IN (29, 30, 31)")
        stale_view = await db.query("SELECT version FROM schema_migrations")          # what this instance read before the other one wrote
        original = db.query

        async def query(sql, args=()):
            if sql.startswith("SELECT version FROM schema_migrations"):
                return stale_view
            return await original(sql, args)

        db.query = query                     # type: ignore[method-assign]
        await db.execute("INSERT INTO schema_migrations (version) VALUES (29)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (30)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (31)")
        await migrate(db)                    # re-runs 29-31 against rows the "other instance" already wrote
        db.query = original                  # type: ignore[method-assign]
        assert len(await db.query("SELECT version FROM schema_migrations WHERE version IN (29, 30, 31)")) == 3
    finally:
        await db.close()


# --------------------------------------------------------------------------- 10. duplicate void events, scoped Latest

async def _events_after(world, before: int, event_type: str) -> int:
    return len(await world.db.query("SELECT id FROM events WHERE id > ? AND event_type = ?", [before, event_type]))


async def _last_event(world) -> int:
    return (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]


async def _lost_void_race(world, monkeypatch):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    client = await new_client(world, a)
    lines = [{"description": "Rice", "quantity": 2, "unit_price_minor": 100, "item_id": a.stock_item_id}]
    entry = (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-02-01", "lines": lines})).json()["sale"]
    stale = await world.db.one("SELECT * FROM account_entries WHERE org_id = ? AND id = ?", [a.org_id, entry["id"]])      # read before the void
    before = await _last_event(world)
    assert (await post(world, a, f"/customer-accounts/entries/{entry['id']}/void", {"reason": "first"})).status_code == 200
    assert await _events_after(world, before, "account.entry_voided") == 1
    assert await _events_after(world, before, "stock.restored") == 1
    movements = (await world.db.one("SELECT COUNT(*) AS n FROM stock_movements WHERE org_id = ?", [a.org_id]))["n"]

    original = domain.verify_child

    async def stale_verify(db, org_id, table, entity_id, **kw):          # the loser read the entry while it was still active
        row = await original(db, org_id, table, entity_id, **kw)
        return stale if table == "account_entries" and entity_id == entry["id"] else row

    monkeypatch.setattr(domain, "verify_child", stale_verify)
    real_query = world.db.query

    async def stale_query(sql, args=()):         # ...and it also read the movements before the winner's restore was written
        rows = await real_query(sql, args)
        if sql.startswith("SELECT item_id, reason, quantity_milli FROM stock_movements"):
            rows = [r for r in rows if r["reason"] != "void_restore"]
        return rows

    monkeypatch.setattr(world.db, "query", stale_query)
    mark = await _last_event(world)
    with pytest.raises(HTTPException) as lost:
        await customer_accounts.void_account_entry(world.db, a.org_id, a.owner_id, entry["id"], customer_accounts.AccountVoidPayload(reason="second"))
    assert lost.value.status_code == 409 and lost.value.detail == "This entry is already void"
    assert await _events_after(world, mark, "account.entry_voided") == 0
    assert await _events_after(world, mark, "stock.restored") == 0
    assert (await world.db.one("SELECT COUNT(*) AS n FROM stock_movements WHERE org_id = ?", [a.org_id]))["n"] == movements
    row = await world.db.one("SELECT void_reason FROM account_entries WHERE id = ?", [entry["id"]])
    assert row["void_reason"] == "first"


async def test_a_void_that_lost_the_race_writes_no_second_event_and_answers_409(world, monkeypatch):
    await _lost_void_race(world, monkeypatch)


async def test_a_void_that_lost_the_race_writes_no_second_event_on_transactional_batches(tx_world, monkeypatch):
    await _lost_void_race(tx_world, monkeypatch)


async def test_a_second_guarded_event_follows_the_first_and_an_unguarded_one_cannot_be_guarded_after(db):
    uow = events.UnitOfWork(db, None)
    uow.add("SELECT 1")
    uow.event("org.exported", only_if_last_step_changed=True)
    uow.event("org.exported", only_if_last_step_changed=True)          # chained guard: allowed
    plain = events.UnitOfWork(db, None)
    plain.add("SELECT 1")
    plain.event("org.exported")
    with pytest.raises(ValueError):
        plain.event("org.exported", only_if_last_step_changed=True)    # changes() would count the first event's own insert


async def test_the_latest_row_of_an_event_is_looked_up_inside_the_organization(world):
    a, b = world.a, world.b
    uow = events.UnitOfWork(world.db, a.org_id)
    uow.add("INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, 1, 'opening', '2026-01-01')",
            [a.org_id, a.stock_item_id])
    uow.add("INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) VALUES (?, ?, 1, 'opening', '2026-01-01')",
            [b.org_id, b.stock_item_id])                                    # another tenant's insert lands in between
    uow.event("stock.adjusted", entity_type="stock_movements", entity_id=events.Latest("stock_movements"))
    results = await uow.commit(atomic=True)
    named = await world.db.one("SELECT entity_id FROM events WHERE org_id = ? ORDER BY id DESC LIMIT 1", [a.org_id])
    assert int(named["entity_id"]) == int(results[0].last_insert_id) != int(results[1].last_insert_id)
    assert "WHERE org_id = ?" in events.event_statement(a.org_id, "stock.adjusted", entity_id=events.Latest("stock_movements"))[0]
    assert "WHERE org_id" not in events.event_statement(a.org_id, "client.created", entity_id=events.Latest("users"))[0]


# --------------------------------------------------------------------------- 11. quantity safety

@pytest.mark.parametrize("quantity,expected", [
    (999999999.999, 999_999_999_999), (123456789.123, 123_456_789_123), (1_000_000_000, 1_000_000_000_000), (0.001, 1), (2.5, 2500),
    (0.1 + 0.2, 300), ("7.125", 7125),
])
def test_quantity_to_milli_is_exact_for_large_quantities(quantity, expected):
    assert retail_stock.quantity_to_milli(quantity) == expected


@pytest.mark.parametrize("quantity", [float("nan"), float("inf"), float("-inf"), 1e12, 1_000_000_001, 0.0005, 1.0001, "abc", None, True])
def test_quantity_to_milli_rejects_non_finite_huge_and_four_decimal_quantities(quantity):
    with pytest.raises(HTTPException) as exc:
        retail_stock.quantity_to_milli(quantity)
    assert exc.value.status_code == 422


@pytest.mark.parametrize("line", [
    {"quantity": float("nan")}, {"quantity": float("inf")}, {"unit_price": float("nan")}, {"unit_price": float("-inf")},
    {"quantity": 1_000_000_001}, {"quantity": -1}, {"unit_price": 1e12}, {"quantity": 1e9, "unit_price": 1e9},
])
def test_invoice_lines_reject_non_finite_and_out_of_range_numbers(line):
    with pytest.raises(ValueError):
        LineItemPayload.model_validate({"description": "x", **line})


def test_invoice_lines_still_take_ordinary_numbers():
    line = LineItemPayload.model_validate({"description": "x", "quantity": 0, "unit_price": 23.76})
    assert (line.quantity, line.unit_price) == (0, 23.76)
    assert LineItemPayload.model_validate({"quantity": 1e9, "unit_price": 100}).unit_price == 100


async def test_an_invoice_with_a_nan_or_infinite_quantity_is_a_422_not_a_500(world):
    a = world.a
    for bad in ("NaN", "Infinity", "-Infinity"):
        raw = '{"kind": "invoice", "issue_date": "2026-03-01T00:00:00Z", "items": [{"description": "x", "quantity": %s, "unit_price": 5}]}' % bad
        response = await world.request("POST", base(a) + "/documents", a.owner_id, content=raw, headers={"content-type": "application/json"})
        assert response.status_code == 422, (bad, response.text)


async def test_a_large_tracked_quantity_with_three_decimals_is_sold_not_refused(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    client = await new_client(world, a)
    lines = [{"description": "Bulk", "quantity": 999999999.999, "unit_price_minor": 1, "item_id": a.stock_item_id}]
    response = await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-02-01", "lines": lines})
    assert response.status_code == 200, response.text
    moved = await world.db.one("SELECT quantity_milli FROM stock_movements WHERE org_id = ? AND item_id = ? AND reason = 'sale'",
                               [a.org_id, a.stock_item_id])
    assert moved["quantity_milli"] == -999_999_999_999


# --------------------------------------------------------------------------- 12. stock movements

async def _movement(world, org, user, **body):
    return await world.request("POST", base(org) + "/stock-movements", user, json={"item_id": org.stock_item_id, **body})


async def test_only_a_manager_posts_a_stock_adjustment(world):
    a = world.a
    denied = await _movement(world, a, a.member_id, quantity_milli=-1000, reason="adjustment")
    assert denied.status_code == 403 and denied.json()["detail"] == "Only an owner or admin can record a stock adjustment"
    for manager in (a.admin_id, a.owner_id):
        assert (await _movement(world, a, manager, quantity_milli=-1000, reason="adjustment")).status_code == 200
    for reason in ("opening", "purchase", "return"):                       # a member keeps posting stock-adding movements
        assert (await _movement(world, a, a.member_id, quantity_milli=1000, reason=reason)).status_code == 200


async def test_the_sign_of_a_manual_movement_must_match_its_reason_and_the_size_is_capped(world):
    a = world.a
    for reason in ("opening", "purchase", "return"):
        negative = await _movement(world, a, a.owner_id, quantity_milli=-1, reason=reason)
        assert negative.status_code == 422, reason
    assert (await _movement(world, a, a.owner_id, quantity_milli=-1, reason="adjustment")).status_code == 200
    for quantity in (10**12 + 1, -(10**12) - 1, 0):
        assert (await _movement(world, a, a.owner_id, quantity_milli=quantity, reason="adjustment")).status_code == 422
    assert (await _movement(world, a, a.owner_id, quantity_milli=10**12, reason="purchase")).status_code == 200
    for reason in ("sale", "void_restore"):
        assert (await _movement(world, a, a.owner_id, quantity_milli=1, reason=reason)).status_code == 422
    assert (await _movement(world, a, a.owner_id, quantity_milli=1, reason="purchase", unit_cost_minor=10**13 + 1)).status_code == 422


# --------------------------------------------------------------------------- 13. item delete guard

async def _bare_item(world, org, name: str) -> int:
    return int((await world.db.execute("INSERT INTO items (org_id, name, price_minor) VALUES (?, ?, 100)", [org.org_id, name])).last_insert_id)


async def test_an_item_used_on_a_sale_line_cannot_be_deleted_but_a_similar_id_does_not_block(world):
    a = world.a
    client = await new_client(world, a)
    item = await _bare_item(world, a, "Soap")
    lines = [{"description": "Soap", "quantity": 1, "unit_price_minor": 100, "item_id": item}]
    assert (await post(world, a, f"/customer-accounts/{client}/sales", {"entry_date": "2026-02-01", "lines": lines})).status_code == 200
    blocked = await world.request("DELETE", base(a) + f"/items/{item}", a.owner_id)
    assert blocked.status_code == 409 and blocked.json()["detail"] == retail_items.DELETE_IS_REFERENCED
    assert await world.db.one("SELECT 1 AS x FROM items WHERE id = ?", [item])
    # an entry naming id * 10 or id * 100 + 7 is not a reference to `other`: the number must end at `,` or `}`
    other = await _bare_item(world, a, "Shampoo")
    for ref in (other * 10, other * 100 + 7):
        stored = json.dumps([{"description": "x", "quantity": 1, "unitPriceMinor": 1, "amountMinor": 1, "itemId": ref, "note": "n"}])
        await world.db.execute("UPDATE account_entries SET items_json = ? WHERE org_id = ? AND id = (SELECT MAX(id) FROM account_entries WHERE org_id = ?)",
                               [stored, a.org_id, a.org_id])
        decoy = await world.db.one("SELECT items_json FROM account_entries WHERE org_id = ? ORDER BY id DESC LIMIT 1", [a.org_id])
        assert f'"itemId": {ref},' in decoy["items_json"]
    assert (await world.request("DELETE", base(a) + f"/items/{other}", a.owner_id)).status_code == 204


async def test_item_reference_patterns_are_boundary_safe():
    patterns = retail_items._item_reference_patterns(5)
    assert all(p.startswith('%"itemId"') and p.endswith(("5,%", "5}%")) for p in patterns)
    assert len(patterns) == 4


async def test_an_item_used_on_an_invoice_line_cannot_be_deleted(world):
    a = world.a
    item = await _bare_item(world, a, "Cable")
    doc = {"kind": "invoice", "issue_date": "2026-03-01T00:00:00Z", "client_id": a.client_id, "reference": "A-ITEM-1",
           "items": [{"description": "Cable", "quantity": 1, "unit_price": 10, "item_id": item}]}
    assert (await post(world, a, "/documents", doc)).status_code == 200
    blocked = await world.request("DELETE", base(a) + f"/items/{item}", a.owner_id)
    assert blocked.status_code == 409 and blocked.json()["detail"] == retail_items.DELETE_IS_REFERENCED
    # another organization's use of the same id never blocks this one
    lonely = await _bare_item(world, a, "Lonely")
    assert (await world.request("DELETE", base(a) + f"/items/{lonely}", a.owner_id)).status_code == 204


# --------------------------------------------------------------------------- 15. one inventory rule

async def test_inventory_enabled_needs_the_module_and_the_plan(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    assert await retail_stock.inventory_enabled(world.db, a.org_id) is True
    assert retail_stock.inventory_entitled("trial") is True
    await world.db.execute("UPDATE orgs SET plan_id = 'lapsed' WHERE id = ?", [a.org_id])      # an unknown plan fails closed
    assert await retail_stock.inventory_enabled(world.db, a.org_id) is False
    assert retail_stock.inventory_entitled("lapsed") is False
    await world.db.execute("UPDATE orgs SET plan_id = 'trial' WHERE id = ?", [a.org_id])
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    assert await retail_stock.inventory_enabled(world.db, a.org_id) is False


# --------------------------------------------------------------------------- 16. idempotency

async def test_a_stuck_in_flight_key_becomes_retryable_after_the_timeout(world):
    a = world.a
    headers = {"Idempotency-Key": "stuck-1"}
    body = {"name": "Stuck client"}
    first = await world.request("POST", base(a) + "/clients", a.member_id, json=body, headers=headers)
    assert first.status_code == 200
    await world.db.execute("UPDATE idempotency_keys SET status_code = NULL, response_json = NULL WHERE idem_key = 'stuck-1'")
    recent = await world.request("POST", base(a) + "/clients", a.member_id, json=body, headers=headers)
    assert recent.status_code == 409                                                       # still within the timeout
    await world.db.execute(f"UPDATE idempotency_keys SET created_at = datetime('now', '{_IN_FLIGHT_TIMEOUT}', '-1 minute') WHERE idem_key = 'stuck-1'")
    retried = await world.request("POST", base(a) + "/clients", a.member_id, json=body, headers=headers)
    assert retried.status_code == 200 and retried.json()["id"] != first.json()["id"]
    stored = await world.db.query("SELECT status_code FROM idempotency_keys WHERE idem_key = 'stuck-1'")
    assert [r["status_code"] for r in stored] == [200]
    again = await world.request("POST", base(a) + "/clients", a.member_id, json=body, headers=headers)
    assert again.headers.get("Idempotent-Replay") == "true" and again.json()["id"] == retried.json()["id"]


async def test_a_finished_key_is_never_dropped_by_the_timeout(world):
    a = world.a
    headers = {"Idempotency-Key": "done-1"}
    first = await world.request("POST", base(a) + "/clients", a.member_id, json={"name": "Done"}, headers=headers)
    await world.db.execute(f"UPDATE idempotency_keys SET created_at = datetime('now', '-1 day') WHERE idem_key = 'done-1'")
    again = await world.request("POST", base(a) + "/clients", a.member_id, json={"name": "Done"}, headers=headers)
    assert again.headers.get("Idempotent-Replay") == "true" and again.json()["id"] == first.json()["id"]
