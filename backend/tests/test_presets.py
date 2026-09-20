import pytest
from fastapi import HTTPException

from app import domain
from app.schemas import DocumentPayload, OrganizationPayload


# ---- Pure, no DB: resolve_module_selection / entitled_modules ----

def test_entitled_modules_fails_closed_on_unknown_plan():
    assert domain.entitled_modules("does-not-exist") == set()


def test_resolve_module_selection_accepts_a_valid_subset():
    result = domain.resolve_module_selection(["dashboard", "clients"], "trial")
    assert result == {"dashboard", "clients"}


def test_resolve_module_selection_rejects_unknown_module_id():
    with pytest.raises(HTTPException) as exc_info:
        domain.resolve_module_selection(["dashboard", "not-a-real-module"], "trial")
    assert exc_info.value.status_code == 422


def test_resolve_module_selection_rejects_module_outside_plan():
    with pytest.raises(HTTPException) as exc_info:
        domain.resolve_module_selection(["dashboard"], "does-not-exist")
    assert exc_info.value.status_code == 403


# ---- Pure, no DB: resolve_preset for each archetype (§4 / §9 "Preset Defaults") ----

@pytest.mark.parametrize("business_type,expected_due_days,expected_retention", [
    ("subcontractor", 30, 5.0),
    ("agency", 15, 0.0),
    ("professional", 14, 0.0),
    ("retail", 0, 0.0),
    ("custom", 15, 0.0),
])
def test_resolve_preset_matches_architecture_doc_defaults(business_type, expected_due_days, expected_retention):
    resolved = domain.resolve_preset(business_type, plan_id="trial")
    assert resolved.due_days == expected_due_days
    assert resolved.meta_json["default_retention_percent"] == expected_retention
    assert resolved.modules == set(domain.BUSINESS_TYPE_PRESETS[business_type].modules)


def test_resolve_preset_honors_a_client_edited_module_list_instead_of_the_raw_preset():
    # Simulates the onboarding wizard's Step 2: user starts from "subcontractor"
    # but manually adds "employees" before submitting. The server must not
    # silently discard that edit and reseed the raw preset (§6.3).
    resolved = domain.resolve_preset(
        "subcontractor", plan_id="trial",
        requested_modules=[*domain.BUSINESS_TYPE_PRESETS["subcontractor"].modules, "employees"])
    assert "employees" in resolved.modules


def test_resolve_preset_override_wins_over_preset_default():
    resolved = domain.resolve_preset("retail", plan_id="trial", due_days_override=45, payment_terms_override="Net 45")
    assert resolved.due_days == 45
    assert resolved.payment_terms == "Net 45"


# ---- Fake-DB-backed: create_organization end-to-end ----

async def test_create_organization_seeds_modules_and_defaults_from_business_type(db):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({
        "name": "Acme Construction", "business_type": "subcontractor",
    }))
    assert org["business_type"] == "subcontractor"
    assert org["default_due_days"] == 30
    assert org["default_payment_terms"] == "Net 30 Days. 5% Retention withheld until practical completion."
    enabled = set(await domain.list_org_modules(db, org["id"]))
    assert enabled == set(domain.BUSINESS_TYPE_PRESETS["subcontractor"].modules)


async def test_create_organization_assigns_a_random_non_sequential_id(db):
    # AUTOINCREMENT would land these at 1 and 2 -- confirm org ids are drawn
    # from a large random space instead, so a tenant id can't be enumerated.
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org_a = await domain.create_organization(db, user, OrganizationPayload.model_validate({"name": "Acme A"}))
    org_b = await domain.create_organization(db, user, OrganizationPayload.model_validate({"name": "Acme B"}))
    assert org_a["id"] > 1000
    assert org_b["id"] > 1000
    assert abs(org_a["id"] - org_b["id"]) != 1


async def test_create_organization_honors_wizard_edited_module_list(db):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({
        "name": "Acme Hybrid", "business_type": "subcontractor",
        "enabled_modules": [*domain.BUSINESS_TYPE_PRESETS["subcontractor"].modules, "employees"],
    }))
    enabled = set(await domain.list_org_modules(db, org["id"]))
    assert "employees" in enabled


async def test_create_organization_minimal_payload_still_gets_correct_preset_defaults(db):
    # No enabled_modules, no default_due_days, no default_payment_terms sent
    # at all -- confirms model_fields_set correctly detects omission so a
    # minimal caller (e.g. a future AI tool call) still gets real defaults,
    # not the schema's generic due_days=15/payment_terms="" fallback.
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({
        "name": "Minimal Co", "business_type": "retail",
    }))
    assert org["default_due_days"] == 0
    assert org["default_payment_terms"] == "Due upon receipt."


# ---- Fake-DB-backed: update_org_modules / entitlement enforcement ----

async def test_update_org_modules_persists_a_valid_subset(db):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({"name": "Acme"}))
    result = await domain.update_org_modules(db, org["id"], ["dashboard", "clients"])
    assert set(result) == {"dashboard", "clients"}
    # re-fetch independently to confirm it's actually persisted, not just echoed back
    assert set(await domain.list_org_modules(db, org["id"])) == {"dashboard", "clients"}


async def test_update_org_modules_rejects_module_outside_plan(db):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({"name": "Acme"}))
    await db.execute("UPDATE orgs SET plan_id = 'does-not-exist' WHERE id = ?", [org["id"]])
    with pytest.raises(HTTPException) as exc_info:
        await domain.update_org_modules(db, org["id"], ["dashboard"])
    assert exc_info.value.status_code == 403


async def test_update_org_modules_is_reusable_for_reseeding_an_existing_org(db):
    # Confirms seed_org_modules's ON CONFLICT DO UPDATE actually flips
    # `enabled` on rows that already exist, not just inserts for new ones --
    # this is the exact primitive a future re-apply-preset action reuses.
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({
        "name": "Acme", "business_type": "custom",
    }))
    assert len(await domain.list_org_modules(db, org["id"])) == 10  # custom = everything on
    await domain.update_org_modules(db, org["id"], ["dashboard"])
    await domain.update_org_modules(db, org["id"], ["dashboard", "clients", "invoices"])
    assert set(await domain.list_org_modules(db, org["id"])) == {"dashboard", "clients", "invoices"}


# ---- Fake-DB-backed: §9 "Preset Reapplication" -- re-seeding never mutates existing documents ----

async def test_reseeding_modules_does_not_touch_existing_documents(db):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, user, OrganizationPayload.model_validate({
        "name": "Acme", "business_type": "subcontractor",
    }))
    doc = await domain.save_document(db, org["id"], 1, DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "retention_percent": 5,
    }))
    await domain.update_org_modules(db, org["id"], ["dashboard"])  # simulates a later re-apply/re-toggle
    unchanged = await domain.verify_child(db, org["id"], "documents", doc["id"])
    assert unchanged["retention_percent"] == 5
