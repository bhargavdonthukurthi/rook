"""Integer minor units in storage, payments, the API and migration 14 (ARCHITECTURE.md §10.3)."""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app import domain
from app.migrations import CURRENT_SCHEMA, migrate
from app.schemas import DocumentPayload, OrganizationPayload, PaymentPayload
from fake_turso import FakeTursoClient

USER_ID = 7


def _invoice(**overrides) -> DocumentPayload:
    base = {
        "kind": "invoice", "reference": "M-1", "status": "approved", "issue_date": "2026-01-01T00:00:00Z",
        "items": [{"description": "Widget", "quantity": 2, "unit_price": 100}],
        "tax_percent": 5, "discount_value": 3, "discount_is_percent": False, "shipping_charges": 4,
        "adjustment": 2, "round_off": 0.5, "retention_percent": 10,
    }
    return DocumentPayload.model_validate({**base, **overrides})


def _pay(amount: float) -> PaymentPayload:
    return PaymentPayload.model_validate({"amount": amount, "payment_date": "2026-01-03"})


@pytest.fixture
async def org_id(db) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')", [USER_ID])
    org = await domain.create_organization(
        db, {"id": USER_ID, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Acme", "currency": "₹"}))
    return org["id"]


# ---------------------------------------------------------------- dual write

async def test_every_minor_column_is_written_and_the_decimal_mirrors_agree(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    assert doc["currency"] == "INR"
    assert (doc["subtotal_minor"], doc["discount_amount_minor"], doc["tax_amount_minor"]) == (20000, 300, 985)
    assert (doc["shipping_charges_minor"], doc["adjustment_minor"], doc["round_off_minor"]) == (400, 200, 50)
    assert doc["total_minor"] == 19700 + 985 + 400 + 200 + 50 == 21335
    assert doc["retention_amount_minor"] == 2134 and doc["balance_due_minor"] == 19201
    # the decimal columns are derived from the minor ones, never the other way round
    assert doc["total"] == doc["total_minor"] / 100
    assert doc["retention_amount"] == doc["retention_amount_minor"] / 100
    assert doc["balance_due"] == doc["balance_due_minor"] / 100


async def test_an_update_rewrites_the_minor_columns(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft"))
    updated = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft", tax_percent=0, retention_percent=0), doc["id"])
    assert updated["tax_amount_minor"] == 0
    assert updated["total_minor"] == 19700 + 400 + 200 + 50
    assert updated["retention_amount_minor"] == 0 and updated["balance_due_minor"] == updated["total_minor"]


async def test_each_line_is_rounded_once_and_the_lines_are_summed(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(
        status="draft", tax_percent=0, discount_value=0, shipping_charges=0, adjustment=0, round_off=0, retention_percent=0,
        items=[{"description": "a", "quantity": 1, "unit_price": 0.145}] * 3))
    assert doc["subtotal_minor"] == 45          # three lines of 0.15, not round(0.435) == 0.44
    assert doc["total"] == 0.45


async def test_a_custom_table_is_summed_per_row(db, org_id):
    table = {"headers": ["Item", "Qty", "Rate", "Amount"], "rows": [["a", "1", "0.145", ""]] * 3,
             "quantity_column_index": 1, "rate_column_index": 2, "amount_column_index": 3}
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(
        status="draft", items=[], custom_table=table, tax_percent=0, discount_value=0, shipping_charges=0, adjustment=0,
        round_off=0, retention_percent=0))
    assert doc["subtotal_minor"] == 45


# ---------------------------------------------------------------- currency

@pytest.mark.parametrize("currency,expected_code,expected_total", [
    ("JPY", "JPY", 1000), ("¥", "JPY", 1000), ("KWD", "KWD", 1000000), ("$", "USD", 100000), ("aed", "AED", 100000)])
async def test_the_document_currency_sets_the_exponent(db, org_id, currency, expected_code, expected_total):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(
        status="draft", currency=currency, items=[{"description": "x", "quantity": 1, "unit_price": 1000}],
        tax_percent=0, discount_value=0, shipping_charges=0, adjustment=0, round_off=0, retention_percent=0))
    assert doc["currency"] == expected_code
    assert doc["total_minor"] == expected_total
    assert doc["total"] == 1000.0


async def test_the_currency_comes_from_meta_json_or_the_organization(db, org_id):
    from_meta = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft", meta_json={"currency": "€"}))
    from_org = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft", reference="M-2"))
    assert (from_meta["currency"], from_org["currency"]) == ("EUR", "INR")


async def test_a_draft_keeps_its_currency_on_edit_when_none_is_sent(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft", currency="GBP"))
    again = await domain.save_document(db, org_id, USER_ID, _invoice(status="draft", notes="x"), doc["id"])
    assert again["currency"] == "GBP"


async def test_an_issued_invoice_cannot_change_currency(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(currency="GBP"))
    with pytest.raises(HTTPException) as exc:
        await domain.save_document(db, org_id, USER_ID, _invoice(currency="USD"), doc["id"])
    assert exc.value.status_code == 422 and "currency" in exc.value.detail


async def test_an_issued_invoice_can_still_be_edited_when_its_currency_is_unchanged(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(currency="GBP"))
    same = await domain.save_document(db, org_id, USER_ID, _invoice(currency="GBP", notes="thanks"), doc["id"])
    implied = await domain.save_document(db, org_id, USER_ID, _invoice(notes="again"), doc["id"])     # no currency sent: keeps GBP
    assert same["notes"] == "thanks" and implied["notes"] == "again" and implied["currency"] == "GBP"


# ---------------------------------------------------------------- payments

async def test_payments_are_exact_where_floats_are_not(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(
        items=[{"description": "x", "quantity": 1, "unit_price": 0.30}], tax_percent=0, discount_value=0, shipping_charges=0,
        adjustment=0, round_off=0, retention_percent=0))
    for _ in range(3):
        await domain.add_payment(db, org_id, doc["id"], _pay(0.1))       # 0.1 + 0.1 + 0.1 != 0.3 as doubles
    settled = await domain.verify_child(db, org_id, "documents", doc["id"])
    assert settled["status"] == "paid" and settled["balance_due_minor"] == 0
    payments = await db.query("SELECT amount, amount_minor FROM invoice_payments WHERE invoice_id = ?", [doc["id"]])
    assert [p["amount_minor"] for p in payments] == [10, 10, 10]


async def test_a_payment_one_minor_unit_over_the_balance_is_rejected(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(retention_percent=0))
    balance = doc["balance_due_minor"] / 100
    with pytest.raises(HTTPException) as exc:
        await domain.add_payment(db, org_id, doc["id"], _pay(balance + 0.01))
    assert exc.value.status_code == 422
    await domain.add_payment(db, org_id, doc["id"], _pay(balance))       # exactly the balance is fine


async def test_one_minor_unit_outstanding_is_not_settled(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(retention_percent=0))
    await domain.add_payment(db, org_id, doc["id"], _pay((doc["total_minor"] - 1) / 100))
    left = await domain.verify_child(db, org_id, "documents", doc["id"])
    assert left["status"] == "partially_paid" and left["balance_due_minor"] == 1


async def test_a_payment_below_one_minor_unit_is_rejected(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(currency="JPY", items=[{"description": "x", "quantity": 1, "unit_price": 5000}]))
    with pytest.raises(HTTPException) as exc:
        await domain.add_payment(db, org_id, doc["id"], _pay(0.4))       # rounds to 0 yen
    assert exc.value.status_code == 422


async def test_partial_payment_and_delete_keep_both_forms_in_step(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(retention_percent=0))
    payment = await domain.add_payment(db, org_id, doc["id"], _pay(100.5))
    partial = await domain.verify_child(db, org_id, "documents", doc["id"])
    assert partial["status"] == "partially_paid"
    assert partial["balance_due_minor"] == doc["total_minor"] - 10050 and partial["balance_due"] == partial["balance_due_minor"] / 100
    assert payment["amount_minor"] == 10050
    await domain.delete_payment(db, org_id, payment["id"])
    restored = await domain.verify_child(db, org_id, "documents", doc["id"])
    assert restored["status"] == "approved" and restored["balance_due_minor"] == doc["total_minor"]


async def test_payments_in_a_zero_decimal_currency_store_whole_units(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice(
        currency="JPY", items=[{"description": "x", "quantity": 1, "unit_price": 5000}], tax_percent=0, discount_value=0,
        shipping_charges=0, adjustment=0, round_off=0, retention_percent=0))
    payment = await domain.add_payment(db, org_id, doc["id"], _pay(1200))
    assert payment["amount_minor"] == 1200
    assert (await domain.verify_child(db, org_id, "documents", doc["id"]))["balance_due_minor"] == 3800


async def test_voiding_zeroes_both_balances(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    await domain.set_document_status(db, org_id, doc["id"], "void")
    voided = await domain.verify_child(db, org_id, "documents", doc["id"])
    assert voided["balance_due"] == 0 and voided["balance_due_minor"] == 0


async def test_events_carry_the_minor_total_and_currency(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    event = await db.one("SELECT payload_json FROM events WHERE event_type = 'document.created' AND entity_id = ?", [doc["id"]])
    facts = json.loads(event["payload_json"])
    assert facts["total_minor"] == 21335 and facts["currency"] == "INR"


# ---------------------------------------------------------------- API surface and reporting

async def test_the_api_returns_both_forms(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    created = await world.request("POST", base + "/documents", world.a.owner_id, json={
        "kind": "invoice", "status": "draft", "issue_date": "2026-01-01T00:00:00Z", "currency": "€",
        "items": [{"description": "x", "quantity": 3, "unit_price": 19.99}]})
    assert created.status_code in (200, 201), created.text
    body = created.json()
    assert body["currency"] == "EUR" and body["total_minor"] == 5997 and body["total"] == 59.97
    fetched = (await world.request("GET", base + f"/documents/{body['id']}", world.a.owner_id)).json()
    assert fetched["total_minor"] == 5997 and fetched["balance_due_minor"] == 5997
    payments = (await world.request("GET", base + "/payments", world.a.owner_id)).json()
    assert all("amount_minor" in p and "currency" in p for p in payments)


async def test_the_dashboard_reports_each_currency_separately(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    await world.request("POST", base + "/documents", world.a.owner_id, json={
        "kind": "invoice", "status": "approved", "issue_date": "2026-01-01T00:00:00Z", "currency": "JPY",
        "items": [{"description": "x", "quantity": 1, "unit_price": 5000}]})
    dashboard = (await world.request("GET", base + "/dashboard", world.a.owner_id)).json()
    by_currency = {row["currency"]: row for row in dashboard["by_currency"]}
    assert by_currency["JPY"]["total_invoiced_minor"] == 5000
    assert by_currency["INR"]["total_invoiced_minor"] == 100000          # the world's seeded 1000.00 invoice
    assert set(by_currency) == {"INR", "JPY"}


# ---------------------------------------------------------------- migration 14 backfill

@pytest.fixture
async def legacy_db():
    """A fully migrated database whose money rows look like they did before migration 14."""
    client = FakeTursoClient()
    await migrate(client)
    await client.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    await client.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'acme', 'Acme', '₹')")
    await client.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (2, 'gulf', 'Gulf', 'AED')")
    yield client
    await client.close()


async def _legacy_doc(db, org_id: int, kind: str, total: float, balance: float, meta: str = "{}", **extra) -> int:
    result = await db.execute(
        "INSERT INTO documents (org_id, kind, reference, status, issue_date, total, balance_due, retention_amount, shipping_charges, "
        "adjustment, round_off, items_json, meta_json) VALUES (?, ?, 'L', 'approved', '2026-01-01', ?, ?, ?, ?, ?, ?, '[]', ?)",
        [org_id, kind, total, balance, extra.get("retention", 0), extra.get("shipping", 0), extra.get("adjustment", 0),
         extra.get("round_off", 0), meta])
    return int(result.last_insert_id)


async def _rerun_migration_14(db) -> None:
    await db.execute("DELETE FROM schema_migrations WHERE version = 14")
    await migrate(db)


async def test_migration_14_backfills_currency_and_minor_units(legacy_db):
    inr = await _legacy_doc(legacy_db, 1, "invoice", 213.35, 192.01, retention=21.34, shipping=4, adjustment=2, round_off=0.5)
    usd = await _legacy_doc(legacy_db, 1, "invoice", 10.1, 10.1, meta=json.dumps({"currency": "$"}))
    jpy = await _legacy_doc(legacy_db, 1, "invoice", 1500, 1500, meta=json.dumps({"currency": "JPY"}))
    kwd = await _legacy_doc(legacy_db, 1, "quote", 1.234, 1.234, meta=json.dumps({"currency": "KWD"}))
    aed = await _legacy_doc(legacy_db, 2, "invoice", 99.99, 99.99)
    broken = await _legacy_doc(legacy_db, 1, "invoice", 7.5, 7.5, meta="not json")
    payment = await legacy_db.execute(
        "INSERT INTO invoice_payments (org_id, invoice_id, amount, payment_date) VALUES (1, ?, 20.05, '2026-01-02')", [inr])
    orphan = await legacy_db.execute(
        "INSERT INTO invoice_payments (org_id, invoice_id, amount, payment_date) VALUES (1, 9999, 3.33, '2026-01-02')")
    await _rerun_migration_14(legacy_db)

    async def row(doc_id):
        return await legacy_db.one("SELECT * FROM documents WHERE id = ?", [doc_id])
    r = await row(inr)
    assert (r["currency"], r["total_minor"], r["balance_due_minor"], r["retention_amount_minor"]) == ("INR", 21335, 19201, 2134)
    assert (r["shipping_charges_minor"], r["adjustment_minor"], r["round_off_minor"]) == (400, 200, 50)
    assert (await row(usd))["currency"] == "USD" and (await row(usd))["total_minor"] == 1010
    assert (await row(jpy))["currency"] == "JPY" and (await row(jpy))["total_minor"] == 1500
    assert (await row(kwd))["currency"] == "KWD" and (await row(kwd))["total_minor"] == 1234
    assert (await row(aed))["currency"] == "AED" and (await row(aed))["total_minor"] == 9999
    assert (await row(broken))["currency"] == "INR" and (await row(broken))["total_minor"] == 750
    assert (await legacy_db.one("SELECT amount_minor FROM invoice_payments WHERE id = ?", [payment.last_insert_id]))["amount_minor"] == 2005
    assert (await legacy_db.one("SELECT amount_minor FROM invoice_payments WHERE id = ?", [orphan.last_insert_id]))["amount_minor"] == 333


async def test_migration_14_leaves_derived_breakdown_columns_null_for_legacy_rows(legacy_db):
    doc = await _legacy_doc(legacy_db, 1, "invoice", 100, 100)
    await legacy_db.execute("UPDATE documents SET subtotal_minor = NULL, discount_amount_minor = NULL, tax_amount_minor = NULL WHERE id = ?", [doc])
    await _rerun_migration_14(legacy_db)
    r = await legacy_db.one("SELECT subtotal_minor, discount_amount_minor, tax_amount_minor FROM documents WHERE id = ?", [doc])
    assert tuple(r.values()) == (None, None, None)


async def test_migration_14_is_safe_to_run_twice(legacy_db):
    doc = await _legacy_doc(legacy_db, 1, "invoice", 12.34, 12.34)
    await _rerun_migration_14(legacy_db)
    await _rerun_migration_14(legacy_db)
    assert (await legacy_db.one("SELECT total_minor FROM documents WHERE id = ?", [doc]))["total_minor"] == 1234
    assert len(await legacy_db.query("SELECT 1 FROM schema_migrations WHERE version = 14")) == 1


async def test_migration_14_runs_on_the_oldest_schema_too():
    client = FakeTursoClient()
    for statement in CURRENT_SCHEMA:
        await client.execute(statement)
    await migrate(client)
    columns = {row["name"] for row in await client.query("PRAGMA table_info(documents)")}
    assert {"currency", "total_minor", "balance_due_minor", "retention_amount_minor"} <= columns
    await client.close()
