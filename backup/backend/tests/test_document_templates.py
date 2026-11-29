"""Saved document templates: CRUD, roles, name uniqueness per kind, one default per kind, optimistic versions, size and count limits,
events, tenancy, and the migration that moves `orgs.meta_json.document_templates` into the table."""
from __future__ import annotations

import json

from app import document_templates, migrations

CANVAS = {"version": 2, "kind": "quote", "pageConfig": {"isPreprintedLetterhead": False}, "brandConfig": {},
          "rows": [{"id": "r1", "visible": True, "columns": [{"id": "c1", "widthPct": 100, "block": {"id": "b1", "type": "text"}}]}]}


def url(org, suffix: str = "") -> str:
    return f"/api/v1/organizations/{org.org_id}/document-templates{suffix}"


async def make(world, org=None, name="Studio", kind="quote", **fields) -> dict:
    org = org or world.a
    response = await world.request("POST", url(org), org.owner_id, json={"kind": kind, "name": name, "schema": CANVAS, **fields})
    assert response.status_code == 200, response.text
    return response.json()


async def test_create_list_get_roundtrip_keeps_the_canvas(world):
    created = await make(world, name="  Studio  ", pdf_layout="letterhead")
    assert created["name"] == "Studio" and created["schema"] == CANVAS and created["pdf_layout"] == "letterhead"
    assert created["version"] == 1 and created["is_default"] is False and created["legacy"] is None
    listing = (await world.request("GET", url(world.a), world.a.viewer_id)).json()
    assert created["id"] in {t["id"] for t in listing["data"]} and listing["total"] == len(listing["data"])
    one = await world.request("GET", url(world.a, "/" + created["id"]), world.a.viewer_id)
    assert one.json()["schema"] == CANVAS


async def test_a_client_supplied_id_is_kept_and_cannot_repeat(world):
    created = await make(world, id="tpl-abc-123")
    assert created["id"] == "tpl-abc-123"
    again = await world.request("POST", url(world.a), world.a.owner_id, json={"id": "tpl-abc-123", "kind": "quote", "name": "Other", "schema": CANVAS})
    assert again.status_code == 409


async def test_members_and_viewers_read_but_only_owner_and_admin_write(world):
    created = await make(world)
    body = {"kind": "quote", "name": "Nope", "schema": CANVAS}
    for uid in (world.a.member_id, world.a.viewer_id, world.a.cashier_id):
        assert (await world.request("POST", url(world.a), uid, json=body)).status_code == 403
        assert (await world.request("DELETE", url(world.a, "/" + created["id"]), uid)).status_code == 403
    assert (await world.request("GET", url(world.a), world.a.member_id)).status_code == 200
    assert (await world.request("POST", url(world.a), world.a.admin_id, json=body)).status_code == 200


async def test_names_are_unique_per_kind_ignoring_case(world):
    await make(world, name="Classic")
    dup = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "CLASSIC", "schema": CANVAS})
    assert dup.status_code == 409 and document_templates.NAME_TAKEN in dup.text
    await make(world, name="Classic", kind="invoice")           # the same name is fine for the other kind


async def test_update_changes_name_and_canvas_and_bumps_the_version(world):
    created = await make(world, pdf_layout="letterhead")
    new_canvas = {**CANVAS, "rows": []}
    response = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id,
                                   json={"version": 1, "name": "Renamed", "schema": new_canvas, "pdf_layout": None})
    assert response.status_code == 200, response.text
    updated = response.json()
    assert (updated["name"], updated["schema"], updated["version"], updated["pdf_layout"]) == ("Renamed", new_canvas, 2, None)


async def test_a_stale_version_is_refused_and_leaves_the_row_alone(world):
    created = await make(world)
    first = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "name": "First"})
    assert first.status_code == 200
    stale = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "name": "Second"})
    assert stale.status_code == 409 and document_templates.STALE in stale.text
    assert (await world.request("GET", url(world.a, "/" + created["id"]), world.a.owner_id)).json()["name"] == "First"


async def test_one_default_per_kind_and_it_can_be_cleared(world):
    first, second = await make(world, name="One"), await make(world, name="Two")
    other_kind = await make(world, name="Inv", kind="invoice")
    set_one = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": first["id"]})
    assert set_one.status_code == 200
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": second["id"]})
    await world.request("PUT", url(world.a, "/defaults/invoice"), world.a.owner_id, json={"template_id": other_kind["id"]})
    rows = {t["id"]: t["is_default"] for t in (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"]}
    assert rows[first["id"]] is False and rows[second["id"]] is True and rows[other_kind["id"]] is True
    cleared = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": None})
    assert not any(t["is_default"] for t in cleared.json()["data"] if t["kind"] == "quote")


async def test_a_default_must_be_of_the_same_kind_and_exist(world):
    invoice = await make(world, kind="invoice")
    wrong = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": invoice["id"]})
    assert wrong.status_code == 422
    missing = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": "missing"})
    assert missing.status_code == 404


async def test_creating_as_default_replaces_the_previous_default(world):
    first = await make(world, name="One", is_default=True)
    second = await make(world, name="Two", is_default=True)
    rows = {t["id"]: t["is_default"] for t in (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"]}
    assert rows[first["id"]] is False and rows[second["id"]] is True


async def test_deleting_a_template_removes_it_and_its_default(world):
    created = await make(world, is_default=True)
    assert (await world.request("DELETE", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 204
    assert (await world.request("GET", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 404
    rows = (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"]
    assert not any(t["is_default"] and t["kind"] == "quote" for t in rows)


async def test_the_canvas_size_limit_is_64_kb_per_template(world):
    big = {**CANVAS, "blob": ["x" * 1500 for _ in range(document_templates.SCHEMA_MAX_BYTES // 1500 + 1)]}
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "Big", "schema": big})
    assert response.status_code == 422
    near = {**CANVAS, "blob": ["x" * 1500 for _ in range(document_templates.SCHEMA_MAX_BYTES // 1500 - 1)]}
    assert document_templates.SCHEMA_MAX_BYTES - 3000 < len(json.dumps(near, separators=(",", ":"))) < document_templates.SCHEMA_MAX_BYTES
    ok = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "Near", "schema": near})
    assert ok.status_code == 200


async def test_an_organization_keeps_at_most_100_templates(world):
    existing = (await world.db.one("SELECT COUNT(*) AS n FROM document_templates WHERE org_id = ?", [world.a.org_id]))["n"]
    for i in range(document_templates.MAX_TEMPLATES_PER_ORG - existing):
        await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (?, ?, 'quote', ?, '{}')",
                               [world.a.org_id, f"fill-{i}", f"Fill {i}"])
    over = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "One too many", "schema": CANVAS})
    assert over.status_code == 409 and "100" in over.text
    other = await world.request("POST", url(world.b), world.b.owner_id, json={"kind": "quote", "name": "Fine", "schema": CANVAS})
    assert other.status_code == 200


async def test_unknown_kind_and_unknown_fields_are_rejected(world):
    bad_kind = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "receipt", "name": "x", "schema": CANVAS})
    assert bad_kind.status_code == 422
    extra = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "x", "schema": CANVAS, "org_id": 9})
    assert extra.status_code == 422


async def test_every_change_records_an_event_with_the_org(world):
    created = await make(world)
    await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "name": "Again"})
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": created["id"]})
    await world.request("DELETE", url(world.a, "/" + created["id"]), world.a.owner_id)
    rows = await world.db.query("SELECT event_type, org_id FROM events WHERE event_type LIKE 'document_template.%' ORDER BY id")
    kinds = [r["event_type"] for r in rows if r["org_id"] == world.a.org_id]
    assert kinds[-4:] == ["document_template.created", "document_template.updated", "document_template.default_changed", "document_template.deleted"]


async def test_another_orgs_templates_are_invisible_and_untouchable(world):
    mine = await make(world, world.a, name="Mine")
    listing = (await world.request("GET", url(world.b), world.b.owner_id)).json()
    assert mine["id"] not in {t["id"] for t in listing["data"]}
    path = url(world.b, "/" + mine["id"])                       # org B's route with org A's template id
    assert (await world.request("GET", path, world.b.owner_id)).status_code == 404
    assert (await world.request("PUT", path, world.b.owner_id, json={"version": 1, "name": "Hijack"})).status_code == 404
    assert (await world.request("DELETE", path, world.b.owner_id)).status_code == 404
    steal = await world.request("PUT", url(world.b, "/defaults/quote"), world.b.owner_id, json={"template_id": mine["id"]})
    assert steal.status_code == 404
    still = (await world.request("GET", url(world.a, "/" + mine["id"]), world.a.owner_id)).json()
    assert still["name"] == "Mine" and still["version"] == 1
    # a member of A cannot reach B's collection at all
    assert (await world.request("GET", url(world.b), world.a.owner_id)).status_code in (403, 404)


async def test_the_same_template_id_can_exist_in_two_organizations(world):
    await make(world, world.a, id="shared-id", name="A one")
    await make(world, world.b, id="shared-id", name="B one")
    assert (await world.request("GET", url(world.b, "/shared-id"), world.b.owner_id)).json()["name"] == "B one"


# ---------------------------------------------------------------- migration 39 data move

async def _library(world, items, defaults=None, org=None):
    org = org or world.a
    meta = {"keep": "me", "document_templates": {"v": 1, "defaultByKind": defaults or {}, "items": items}}
    await world.db.execute("UPDATE orgs SET meta_json = ? WHERE id = ?", [json.dumps(meta), org.org_id])
    await world.db.execute("DELETE FROM document_templates WHERE org_id = ?", [org.org_id])
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 39")
    await migrations.migrate(world.db)


async def test_migration_moves_existing_library_items_unchanged(world):
    canvas_item = {"id": "t-1", "name": "Mine", "kind": "invoice", "layoutSchemaV2": CANVAS, "pdfLayout": "letterhead",
                   "updatedAt": "2026-10-01T00:00:00Z"}
    legacy_item = {"id": "t-2", "name": "Old", "kind": "quote", "basePreset": "classic_corporate", "overrides": {"accentColor": "#112233"}}
    await _library(world, [canvas_item, legacy_item, {"id": "", "name": "bad", "kind": "quote"}, {"id": "t-4", "name": "x", "kind": "memo"}],
                   defaults={"invoice": "t-1", "quote": "t-gone"})
    rows = {t["id"]: t for t in (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"]}
    assert set(rows) == {"t-1", "t-2"}
    assert rows["t-1"]["schema"] == CANVAS and rows["t-1"]["pdf_layout"] == "letterhead" and rows["t-1"]["is_default"] is True
    assert rows["t-1"]["updated_at"] == "2026-10-01T00:00:00Z"
    assert rows["t-2"]["schema"] == {} and rows["t-2"]["legacy"] == {"basePreset": "classic_corporate", "overrides": {"accentColor": "#112233"}}
    assert rows["t-2"]["is_default"] is False
    meta = json.loads((await world.db.one("SELECT meta_json FROM orgs WHERE id = ?", [world.a.org_id]))["meta_json"])
    assert meta["keep"] == "me" and len(meta["document_templates"]["items"]) == 4       # the old key stays readable


async def test_migration_is_idempotent_and_renames_clashing_names(world):
    items = [{"id": "a", "name": "Same", "kind": "quote", "layoutSchemaV2": CANVAS}, {"id": "b", "name": "same", "kind": "quote", "layoutSchemaV2": CANVAS}]
    await _library(world, items)
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 39")
    await migrations.migrate(world.db)                                                  # run again: nothing is duplicated
    names = sorted(t["name"] for t in (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"])
    assert names == ["Same", "same (2)"]


async def test_a_legacy_template_is_replaced_by_its_first_canvas_save(world):
    await _library(world, [{"id": "t-2", "name": "Old", "kind": "quote", "basePreset": "classic_corporate"}])
    saved = await world.request("PUT", url(world.a, "/t-2"), world.a.owner_id, json={"version": 1, "schema": CANVAS})
    assert saved.json()["schema"] == CANVAS and saved.json()["legacy"] is None


async def test_templates_are_in_the_organization_export_and_purge(world):
    from app import tenant
    await make(world, world.a, id="exp-1", name="Exported")
    export = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/export", world.a.owner_id)
    assert export.status_code == 200
    names = {t["name"] for t in export.json()["document_templates"]}
    assert "Exported" in names and not any(t["org_id"] != world.a.org_id for t in export.json()["document_templates"])
    assert "document_templates" in tenant.ORG_TABLES
