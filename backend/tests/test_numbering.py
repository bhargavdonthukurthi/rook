"""Server-allocated document numbers (prefix + counter from the organization's settings)."""
from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException

from app import domain
from app.schemas import DocumentPayload, OrganizationPayload

USER_ID = 7


def _doc(kind: str = "invoice", **overrides) -> DocumentPayload:
    return DocumentPayload.model_validate({"kind": kind, "issue_date": "2026-01-01T00:00:00Z", "items": [], **overrides})


@pytest.fixture
async def org_id(db) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')", [USER_ID])
    org = await domain.create_organization(db, {"id": USER_ID, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Acme"}))
    return org["id"]


async def test_blank_numbers_are_allocated_in_sequence_from_the_org_settings(db, org_id):
    await db.execute("UPDATE orgs SET invoice_number_prefix = 'AC-', next_invoice_number = 41 WHERE id = ?", [org_id])
    numbers = [(await domain.save_document(db, org_id, USER_ID, _doc()))["reference"] for _ in range(3)]
    assert numbers == ["AC-0041", "AC-0042", "AC-0043"]
    assert (await db.one("SELECT next_invoice_number AS n FROM orgs WHERE id = ?", [org_id]))["n"] == 44


async def test_quotes_and_invoices_have_separate_counters(db, org_id):
    invoice = await domain.save_document(db, org_id, USER_ID, _doc("invoice"))
    quote = await domain.save_document(db, org_id, USER_ID, _doc("quote"))
    assert invoice["reference"] == "INV-0001" and quote["reference"] == "Q-0001"


async def test_two_requests_at_once_never_get_the_same_number(db, org_id):
    created = await asyncio.gather(*[domain.save_document(db, org_id, USER_ID, _doc()) for _ in range(8)])
    numbers = [d["reference"] for d in created]
    assert len(set(numbers)) == 8


async def test_deleting_or_voiding_never_reuses_a_number(db, org_id):
    first = await domain.save_document(db, org_id, USER_ID, _doc())
    await db.execute("DELETE FROM documents WHERE id = ?", [first["id"]])
    second = await domain.save_document(db, org_id, USER_ID, _doc())
    assert first["reference"] == "INV-0001" and second["reference"] == "INV-0002"


async def test_the_allocator_skips_numbers_that_are_already_taken(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _doc(reference="INV-0001"))        # typed by hand
    assert (await domain.save_document(db, org_id, USER_ID, _doc()))["reference"] == "INV-0002"


async def test_a_number_chosen_by_hand_cannot_repeat(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _doc(reference="MINE-1"))
    with pytest.raises(HTTPException) as exc:
        await domain.save_document(db, org_id, USER_ID, _doc(reference="MINE-1"))
    assert exc.value.status_code == 409
    await domain.save_document(db, org_id, USER_ID, _doc("quote", reference="MINE-1"))     # another kind may reuse it


async def test_numbers_are_per_organization(db, org_id):
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (8, 'o2', 'x')")
    other = (await domain.create_organization(db, {"id": 8, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Other"})))["id"]
    await domain.save_document(db, org_id, USER_ID, _doc(reference="SHARED"))
    await domain.save_document(db, other, 8, _doc(reference="SHARED"))                      # same text, different org: fine
    assert (await domain.save_document(db, other, 8, _doc()))["reference"] == "INV-0001"


async def test_editing_keeps_the_number_even_if_the_form_sends_none(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _doc(status="draft"))
    edited = await domain.save_document(db, org_id, USER_ID, _doc(status="draft", notes="changed"), doc["id"])
    assert edited["reference"] == doc["reference"] == "INV-0001"
