import pytest
from pydantic import ValidationError

from app.schemas import (
    META_JSON_MAX_BYTES,
    LetterPayload,
    OrganizationPayload,
    PaymentApplicationLineItemPayload,
    PaymentApplicationPayload,
)


def test_meta_json_within_cap_is_accepted():
    payload = OrganizationPayload.model_validate({"name": "Acme", "meta_json": {"tag": "urgent"}})
    assert payload.meta_json == {"tag": "urgent"}


def test_meta_json_over_cap_is_rejected():
    oversized = {"blob": "x" * (META_JSON_MAX_BYTES + 100)}
    with pytest.raises(ValidationError):
        OrganizationPayload.model_validate({"name": "Acme", "meta_json": oversized})


def test_meta_json_cap_applies_retroactively_to_letter_payload():
    # §5.3's rule isn't new-fields-only -- LetterPayload had an uncapped
    # meta_json before this phase; confirm it's capped now too.
    oversized = {"blob": "x" * (META_JSON_MAX_BYTES + 100)}
    with pytest.raises(ValidationError):
        LetterPayload.model_validate({
            "letter_type": "offer", "issue_date": "2026-01-01T00:00:00Z", "meta_json": oversized,
        })


def test_organization_payload_defaults_business_type_to_custom():
    payload = OrganizationPayload.model_validate({"name": "Acme"})
    assert payload.business_type == "custom"
    assert payload.enabled_modules is None


def test_organization_payload_rejects_unknown_business_type():
    with pytest.raises(ValidationError):
        OrganizationPayload.model_validate({"name": "Acme", "business_type": "not-a-real-archetype"})


def test_organization_payload_rejects_client_supplied_plan_id():
    # plan_id is deliberately not a field on this schema -- extra="forbid"
    # must reject it, not silently ignore it (a client-writable plan_id
    # would let an org self-upgrade its own entitlement).
    with pytest.raises(ValidationError):
        OrganizationPayload.model_validate({"name": "Acme", "plan_id": "enterprise"})


def test_organization_payload_accepts_the_flutter_wizard_shape():
    # The exact three fields the already-shipped onboarding wizard sends
    # unconditionally today (business_type, meta_json, enabled_modules) --
    # this is the request that 422s in production without this schema change.
    payload = OrganizationPayload.model_validate({
        "name": "Acme",
        "business_type": "subcontractor",
        "meta_json": {},
        "enabled_modules": ["dashboard", "projects", "clients"],
    })
    assert payload.business_type == "subcontractor"
    assert payload.enabled_modules == ["dashboard", "projects", "clients"]


def test_payment_application_payload_validation():
    valid = PaymentApplicationPayload.model_validate({
        "project_id": 1,
        "contract_id": 10,
        "application_number": 1,
        "reference": "NNT/2026/008",
        "issue_date": "2026-09-25",
        "subject": "ELECTRICAL SUBCONTRACT WORK",
        "client_name": "M/S M.A.G. international electromechanical",
        "project_name": "MAG G+15 AL FURJON",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "lines": [
            {
                "item_number": "1",
                "description": "ELECTRICAL ROOM (10th - 15th) Floor",
                "quantity": 6.0,
                "unit_price_minor": 340000,
                "total_amount_minor": 2040000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 1020000,
                "cumulative_amount_minor": 1020000,
            }
        ]
    })
    assert valid.reference == "NNT/2026/008"
    assert valid.retention_percent == 10.0
    assert len(valid.lines) == 1
    assert valid.lines[0].current_amount_minor == 1020000

    # Reject retention percent > 100
    with pytest.raises(ValidationError):
        PaymentApplicationPayload.model_validate({
            "project_id": 1,
            "reference": "NNT/2026/008",
            "issue_date": "2026-09-25",
            "client_name": "Client",
            "project_name": "Project",
            "retention_percent": 105.0,
        })

    # Reject line progress > 100
    with pytest.raises(ValidationError):
        PaymentApplicationLineItemPayload.model_validate({
            "description": "Invalid line",
            "current_progress_percent": 150.0,
        })
