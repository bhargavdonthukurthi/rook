from __future__ import annotations

import pytest
from fastapi import HTTPException
from app import domain
from app.schemas import DocumentPayload


async def rates_quote(world):
    a = world.a
    await domain.set_document_status(world.db, a.org_id, a.quote_id, "approved")
    await world.db.execute("UPDATE documents SET meta_json=? WHERE org_id=? AND id=?", ['{"quote_pricing_mode":"rates_only"}', a.org_id, a.quote_id])
    return a


@pytest.mark.parametrize("operation", ["invoice", "project"])
async def test_rates_only_quote_cannot_quick_create_fixed_value_records(world, operation):
    a = await rates_quote(world)
    before = await world.db.query("SELECT id FROM events WHERE org_id=?", [a.org_id])
    with pytest.raises(HTTPException) as exc:
        if operation == "invoice":
            await domain.convert_quote_to_invoice(world.db, a.org_id, a.owner_id, a.quote_id,
                DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-10-27"}))
        else:
            await domain.create_project_from_quote(world.db, a.org_id, a.quote_id)
    assert exc.value.status_code == 422
    assert "rates-only" in str(exc.value.detail).lower()
    assert await world.db.query("SELECT id FROM events WHERE org_id=?", [a.org_id]) == before


async def test_reviewed_rates_invoice_requires_billed_quantities_and_preserves_source(world):
    a = await rates_quote(world)
    payload = {"kind": "invoice", "issue_date": "2026-10-27", "meta_json": {"source_rates_quote_id": a.quote_id},
               "items": [{"description": "Cable tray installed", "quantity": 0, "unit_price": 23.76}]}
    with pytest.raises(HTTPException) as exc:
        await domain.save_document(world.db, a.org_id, a.owner_id, DocumentPayload.model_validate(payload))
    assert exc.value.status_code == 422
    payload["items"][0]["quantity"] = 10
    invoice = await domain.save_document(world.db, a.org_id, a.owner_id, DocumentPayload.model_validate(payload))
    assert invoice["total_minor"] == 23760
    assert (await domain.verify_child(world.db, a.org_id, "documents", a.quote_id))["status"] == "approved"


async def test_rates_only_mode_is_quote_only(world):
    a = world.a
    with pytest.raises(HTTPException) as exc:
        await domain.save_document(world.db, a.org_id, a.owner_id, DocumentPayload.model_validate({
            "kind": "invoice", "issue_date": "2026-10-27", "meta_json": {"quote_pricing_mode": "rates_only"}}))
    assert exc.value.status_code == 422


async def test_rates_quote_persists_mode_without_rewriting_rates_or_money(world):
    a = world.a
    result = await domain.save_document(world.db, a.org_id, a.owner_id, DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-10-27", "currency": "AED",
        "meta_json": {"quote_pricing_mode": "rates_only", "unknown": {"keep": True}},
        "items": [{"description": "Cable tray", "quantity": 1000, "unit_price": 23.76}]}))
    import json
    assert json.loads(result["meta_json"]) == {"quote_pricing_mode": "rates_only", "unknown": {"keep": True}}
    assert result["total_minor"] == 2376000
    assert json.loads(result["items_json"])[0]["quantity"] == 1000


async def test_rates_invoice_cannot_reference_foreign_quote(world):
    a = await rates_quote(world)
    with pytest.raises(HTTPException) as exc:
        await domain.save_document(world.db, a.org_id, a.owner_id, DocumentPayload.model_validate({
            "kind": "invoice", "issue_date": "2026-10-27", "meta_json": {"source_rates_quote_id": world.b.quote_id},
            "items": [{"description": "Work", "quantity": 1, "unit_price": 10}]}))
    assert exc.value.status_code == 404
