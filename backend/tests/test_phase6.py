import json

import pytest
from fastapi import HTTPException

from app import domain
from app.migrations import migrate
from app.schemas import ApplyPresetPayload, ExpensePayload, MilestonePayload, OrganizationPayload, ProjectPayload


async def _make_org(db, **payload):
    user = {"id": 1, "is_super_admin": 0}
    await db.execute("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    return await domain.create_organization(db, user, OrganizationPayload.model_validate({"name": "Acme", **payload}))


# ---- base module: team is always on ----

def test_resolve_module_selection_always_includes_the_base_team_module():
    assert domain.resolve_module_selection([], "trial") == {"team"}
    assert domain.resolve_module_selection(["clients"], "trial") == {"clients", "team"}


def test_base_module_is_not_subject_to_plan_entitlement():
    # An unknown plan grants no optional modules, but the base module still holds.
    assert domain.resolve_module_selection([], "does-not-exist") == {"team"}


@pytest.mark.parametrize("business_type", ["subcontractor", "agency", "professional", "retail", "custom"])
async def test_every_preset_keeps_team_enabled(db, business_type):
    org = await _make_org(db, business_type=business_type)
    assert "team" in await domain.list_org_modules(db, org["id"])


async def test_toggling_modules_off_cannot_hide_team(db):
    org = await _make_org(db)
    result = await domain.update_org_modules(db, org["id"], ["dashboard"])
    assert set(result) == {"dashboard", "team"}


# ---- feature flags ----

@pytest.mark.parametrize("business_type,expected", [
    ("subcontractor", {"milestone_billing": True, "seal_stamping": False}),
    ("professional", {"milestone_billing": False, "seal_stamping": True}),
    ("agency", {"milestone_billing": False, "seal_stamping": False}),
    ("retail", {"milestone_billing": False, "seal_stamping": False}),
    ("custom", {"milestone_billing": False, "seal_stamping": False}),
])
async def test_create_organization_writes_preset_feature_flags(db, business_type, expected):
    org = await _make_org(db, business_type=business_type)
    assert json.loads(org["meta_json"])["features"] == expected


async def test_client_supplied_feature_value_wins_on_create(db):
    org = await _make_org(db, business_type="subcontractor", meta_json={"features": {"milestone_billing": False}})
    assert json.loads(org["meta_json"])["features"]["milestone_billing"] is False


def test_org_feature_reads_flags_from_a_row_and_treats_missing_as_false():
    row = {"meta_json": json.dumps({"features": {"milestone_billing": True}})}
    assert domain.org_feature(row, "milestone_billing") is True
    assert domain.org_feature(row, "seal_stamping") is False
    assert domain.org_feature({"meta_json": "not json"}, "milestone_billing") is False
    assert domain.org_feature({}, "milestone_billing") is False


async def test_apply_preset_resets_known_flags_but_keeps_custom_feature_keys(db):
    org = await _make_org(db, business_type="subcontractor", meta_json={"features": {"my_flag": True}})
    result = await domain.apply_preset(db, org["id"], "professional")
    features = json.loads(result["meta_json"])["features"]
    assert features == {"my_flag": True, "milestone_billing": False, "seal_stamping": True}


# ---- dry run ----

async def test_apply_preset_dry_run_reports_the_diff_and_writes_nothing(db):
    org = await _make_org(db, business_type="subcontractor")
    before = await db.one("SELECT * FROM orgs WHERE id = ?", [org["id"]])
    modules_before = set(await domain.list_org_modules(db, org["id"]))

    preview = await domain.apply_preset(db, org["id"], "retail", dry_run=True)

    assert preview["dry_run"] is True
    assert preview["business_type"] == "retail"
    assert set(preview["modules_disabled"]) == modules_before - set(domain.BUSINESS_TYPE_PRESETS["retail"].modules)
    # The retail preset also brings the price book, customer accounts and sales, which a subcontractor org does not have on.
    assert set(preview["modules_enabled"]) == set(domain.BUSINESS_TYPE_PRESETS["retail"].modules) - modules_before
    assert set(preview["modules_enabled"]) == {"price_book", "customer_accounts", "sales"}
    assert preview["defaults_changed"]["default_due_days"] == {"from": 30, "to": 0}
    assert preview["defaults_changed"]["business_type"] == {"from": "subcontractor", "to": "retail"}
    assert preview["defaults_changed"]["default_retention_percent"] == {"from": 5.0, "to": 0.0}
    assert preview["features_changed"] == {"milestone_billing": {"from": True, "to": False}}
    # nothing was written
    assert await db.one("SELECT * FROM orgs WHERE id = ?", [org["id"]]) == before
    assert set(await domain.list_org_modules(db, org["id"])) == modules_before


async def test_apply_preset_real_apply_returns_the_same_changes(db):
    org = await _make_org(db, business_type="subcontractor")
    preview = await domain.apply_preset(db, org["id"], "retail", dry_run=True)
    applied = await domain.apply_preset(db, org["id"], "retail")
    assert applied["changes"] == {k: preview[k] for k in ("modules_enabled", "modules_disabled", "defaults_changed", "features_changed")}
    assert applied["business_type"] == "retail"


async def test_reapplying_the_same_preset_reports_no_changes(db):
    org = await _make_org(db, business_type="agency")
    preview = await domain.apply_preset(db, org["id"], "agency", dry_run=True)
    assert preview["modules_enabled"] == [] and preview["modules_disabled"] == []
    assert preview["defaults_changed"] == {} and preview["features_changed"] == {}


async def test_dry_run_still_validates_module_ids(db):
    org = await _make_org(db)
    with pytest.raises(HTTPException) as exc_info:
        await domain.apply_preset(db, org["id"], "agency", ["nope"], dry_run=True)
    assert exc_info.value.status_code == 422


def test_apply_preset_payload_defaults_dry_run_to_false():
    assert ApplyPresetPayload.model_validate({"business_type": "retail"}).dry_run is False


# ---- meta_json on milestones / expenses / attachments (migration 11) ----

async def test_milestone_and_expense_round_trip_meta_json(db):
    org = await _make_org(db)
    project = await domain.save_project(
        db, org["id"], ProjectPayload.model_validate({"name": "Tower", "start_date": "2026-01-01"}))
    milestone = await domain.save_milestone(
        db, org["id"], project["id"], MilestonePayload.model_validate({"title": "Rough-in", "meta_json": {"gc_ref": "WO-9"}}))
    assert json.loads(milestone["meta_json"]) == {"gc_ref": "WO-9"}
    updated = await domain.save_milestone(
        db, org["id"], project["id"], MilestonePayload.model_validate({"title": "Rough-in", "meta_json": {"gc_ref": "WO-10"}}), milestone["id"])
    assert json.loads(updated["meta_json"]) == {"gc_ref": "WO-10"}

    expense = await domain.save_expense(
        db, org["id"], project["id"],
        ExpensePayload.model_validate({"date_logged": "2026-01-01", "amount": 10, "meta_json": {"receipt": "R-1"}}))
    assert json.loads(expense["meta_json"]) == {"receipt": "R-1"}


async def test_migration_11_adds_meta_json_to_the_three_tables_idempotently(db):
    for table in ("project_milestones", "project_expenses", "attachments"):
        columns = {row["name"] for row in await db.query(f"PRAGMA table_info({table})")}
        assert "meta_json" in columns, table
    await migrate(db)  # already current: must be a no-op
    assert len(await db.query("SELECT version FROM schema_migrations WHERE version = 11")) == 1
