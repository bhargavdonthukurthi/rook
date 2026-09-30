import json

import pytest
from fastapi import HTTPException

from app import domain
from app.schemas import DocumentPayload, OrganizationPayload

# save_document builds INSERT and UPDATE values by positional slicing of one
# list (`values[:15]`, `values[3:16]`, ...). A column-order slip there once
# silently swapped created_by_user_id and project on every invoice. Every
# field below carries a distinct value so any misplaced column fails loudly.

USER_ID = 7


def _payload(**overrides) -> DocumentPayload:
    base = {
        "kind": "invoice",
        "reference": "REF-1",
        "recipient": "Recipient Co",
        "client_email": "bill@example.com",
        "client_address": "1 Main St",
        "status": "open",
        "issue_date": "2026-01-01T00:00:00Z",
        "due_date": "2026-02-01T00:00:00Z",
        "notes": "first note",
        "tax_percent": 5,
        "items": [{"description": "Widget", "quantity": 2, "unit_price": 100}],
        "project": "Tower A",
        "payment_terms": "Net 45",
        "bank_details": "IBAN-111",
        "pdf_layout": "plain",
        "retention_percent": 10,
        "retention_release_date": "2027-01-01T00:00:00Z",
        "retention_status": "held",
        "discount_value": 3,
        "discount_is_percent": False,
        "shipping_charges": 4,
        "adjustment": 2,
        "round_off": 0.5,
        "meta_json": {"k": "v"},
    }
    return DocumentPayload.model_validate({**base, **overrides})


@pytest.fixture
async def org_id(db) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')", [USER_ID])
    org = await domain.create_organization(
        db, {"id": USER_ID, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Acme"}))
    return org["id"]


async def test_save_document_insert_puts_every_field_in_its_own_column(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _payload())

    assert doc["org_id"] == org_id
    assert doc["created_by_user_id"] == USER_ID
    assert doc["kind"] == "invoice"
    assert doc["reference"] == "REF-1"
    assert doc["recipient"] == "Recipient Co"
    assert doc["client_email"] == "bill@example.com"
    assert doc["client_address"] == "1 Main St"
    assert doc["status"] == "open"
    assert doc["issue_date"] == "2026-01-01T00:00:00Z"
    assert doc["due_date"] == "2026-02-01T00:00:00Z"
    assert doc["notes"] == "first note"
    assert doc["tax_percent"] == 5
    assert doc["project"] == "Tower A"
    assert doc["payment_terms"] == "Net 45"
    assert doc["bank_details"] == "IBAN-111"
    assert doc["pdf_layout"] == "plain"
    assert doc["retention_percent"] == 10
    assert doc["retention_release_date"] == "2027-01-01T00:00:00Z"
    assert doc["retention_status"] == "held"
    assert doc["discount_value"] == 3
    assert doc["discount_is_percent"] == 0
    assert doc["shipping_charges"] == 4
    assert doc["adjustment"] == 2
    assert doc["round_off"] == 0.5
    assert json.loads(doc["meta_json"]) == {"k": "v"}
    # subtotal 200 - flat discount 3 = 197; + 5% tax + 4 + 2 + 0.5
    assert doc["total"] == 213.35
    assert doc["retention_amount"] == 21.34  # 10% of 213.35 = 21.335, stored rounded to 2dp
    assert doc["balance_due"] == 192.01


async def test_save_document_update_puts_every_field_in_its_own_column(db, org_id):
    created = await domain.save_document(db, org_id, USER_ID, _payload())

    updated = await domain.save_document(db, org_id, USER_ID, _payload(
        reference="REF-2",
        recipient="Other Co",
        client_email="other@example.com",
        client_address="2 Side St",
        status="pending_approval",
        issue_date="2026-03-01T00:00:00Z",
        due_date="2026-04-01T00:00:00Z",
        notes="second note",
        tax_percent=7,
        project="Tower B",
        payment_terms="Net 15",
        bank_details="IBAN-222",
        pdf_layout="letterhead",
        retention_percent=20,
        retention_release_date="2028-01-01T00:00:00Z",
        discount_value=1,
        shipping_charges=9,
        adjustment=8,
        round_off=0.25,
        meta_json={"k": "changed"},
    ), document_id=created["id"])

    assert updated["id"] == created["id"]
    assert updated["org_id"] == org_id
    assert updated["kind"] == "invoice"
    assert updated["created_by_user_id"] == USER_ID
    assert updated["reference"] == "REF-2"
    assert updated["recipient"] == "Other Co"
    assert updated["client_email"] == "other@example.com"
    assert updated["client_address"] == "2 Side St"
    assert updated["issue_date"] == "2026-03-01T00:00:00Z"
    assert updated["due_date"] == "2026-04-01T00:00:00Z"
    assert updated["notes"] == "second note"
    assert updated["tax_percent"] == 7
    assert updated["project"] == "Tower B"
    assert updated["payment_terms"] == "Net 15"
    assert updated["bank_details"] == "IBAN-222"
    assert updated["pdf_layout"] == "letterhead"
    assert updated["retention_percent"] == 20
    assert updated["retention_release_date"] == "2028-01-01T00:00:00Z"
    assert updated["discount_value"] == 1
    assert updated["shipping_charges"] == 9
    assert updated["adjustment"] == 8
    assert updated["round_off"] == 0.25
    assert json.loads(updated["meta_json"]) == {"k": "changed"}


async def test_save_document_quote_insert_maps_columns_too(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _payload(kind="quote", status="draft"))
    assert doc["kind"] == "quote"
    assert doc["created_by_user_id"] == USER_ID
    assert doc["project"] == "Tower A"
    assert doc["round_off"] == 0.5
    assert json.loads(doc["meta_json"]) == {"k": "v"}


async def test_update_without_a_version_token_behaves_as_before(db, org_id):
    created = await domain.save_document(db, org_id, USER_ID, _payload())
    await db.execute("UPDATE documents SET updated_at = '2030-01-01 00:00:00' WHERE id = ?", [created["id"]])
    updated = await domain.save_document(db, org_id, USER_ID, _payload(reference="NO-TOKEN"), document_id=created["id"])
    assert updated["reference"] == "NO-TOKEN"


async def test_update_with_a_matching_version_token_succeeds(db, org_id):
    created = await domain.save_document(db, org_id, USER_ID, _payload())
    await db.execute("UPDATE documents SET updated_at = '2030-01-01 00:00:00' WHERE id = ?", [created["id"]])
    updated = await domain.save_document(
        db, org_id, USER_ID, _payload(reference="FRESH", expected_updated_at="2030-01-01 00:00:00"), document_id=created["id"])
    assert updated["reference"] == "FRESH"


async def test_update_with_a_stale_version_token_is_rejected_with_409(db, org_id):
    created = await domain.save_document(db, org_id, USER_ID, _payload())
    await db.execute("UPDATE documents SET updated_at = '2030-01-01 00:00:00' WHERE id = ?", [created["id"]])
    with pytest.raises(HTTPException) as exc_info:
        await domain.save_document(
            db, org_id, USER_ID, _payload(reference="STALE", expected_updated_at="2029-12-31 23:59:59"), document_id=created["id"])
    assert exc_info.value.status_code == 409
    unchanged = await domain.verify_child(db, org_id, "documents", created["id"])
    assert unchanged["reference"] == "REF-1"


async def test_never_updated_document_uses_created_at_as_its_version(db, org_id):
    created = await domain.save_document(db, org_id, USER_ID, _payload())
    assert created["updated_at"] is None
    updated = await domain.save_document(
        db, org_id, USER_ID, _payload(reference="FIRST-EDIT", expected_updated_at=created["created_at"]), document_id=created["id"])
    assert updated["reference"] == "FIRST-EDIT"
