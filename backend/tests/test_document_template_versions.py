"""Document template version history, restore, delete-with-version, atomic default changes, plain conflict answers and the
server-side structure check (`template_validation.validate_template_schema`).

`tests/fixtures/template_designs.json` holds the schema of every built-in design the web app can start from (the frontend's
`DESIGN_DEFS` and `createDefaultTemplateSchema` for each canvas kind), written from the frontend code itself; every one must pass.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app import document_templates, migrations, tenant
from app.scopes import SCOPES
from app.template_validation import MAX_PROBLEMS, validate_template_schema
from test_agents import as_key, make_key
from test_document_templates import CANVAS, make, url

DESIGNS = json.loads((Path(__file__).parent / "fixtures" / "template_designs.json").read_text(encoding="utf-8"))


async def put(world, template, body, org=None, user=None):
    org = org or world.a
    return await world.request("PUT", url(org, "/" + template["id"]), user or org.owner_id, json=body)


async def versions_of(world, template_id, org=None) -> list[dict]:
    org = org or world.a
    return await world.db.query(
        "SELECT * FROM document_template_versions WHERE org_id = ? AND template_id = ? ORDER BY version_number", [org.org_id, template_id])


async def template_events(world, org=None) -> list[dict]:
    org = org or world.a
    rows = await world.db.query(
        "SELECT event_type, payload_json FROM events WHERE org_id = ? AND event_type LIKE 'document_template.%' ORDER BY id", [org.org_id])
    return [{"type": r["event_type"], "payload": json.loads(r["payload_json"])} for r in rows]


# ---------------------------------------------------------------- history is written with every save

async def test_create_and_update_each_write_a_version_row(world):
    created = await make(world, name="Studio", pdf_layout="letterhead")
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1]
    new_canvas = {**CANVAS, "rows": []}
    updated = (await put(world, created, {"version": 1, "name": "Renamed", "schema": new_canvas, "pdf_layout": None})).json()
    rows = await versions_of(world, created["id"])
    assert [r["version_number"] for r in rows] == [1, 2] and updated["version"] == 2
    first, second = rows
    assert (first["name"], json.loads(first["schema_json"]), first["pdf_layout"]) == ("Studio", CANVAS, "letterhead")
    assert (second["name"], json.loads(second["schema_json"]), second["pdf_layout"]) == ("Renamed", new_canvas, None)
    assert second["size_bytes"] == len(json.dumps(new_canvas, separators=(",", ":")).encode("utf-8"))
    assert first["created_by_user_id"] == world.a.owner_id and second["created_by_user_id"] == world.a.owner_id
    assert first["created_at"] and second["created_at"]


async def test_a_name_only_update_snapshots_the_unchanged_canvas(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Only the name"})
    rows = await versions_of(world, created["id"])
    assert [json.loads(r["schema_json"]) for r in rows] == [CANVAS, CANVAS] and rows[1]["name"] == "Only the name"


async def test_a_stale_update_leaves_no_history_row_and_no_event(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "First"})
    before = len(await template_events(world))
    stale = await put(world, created, {"version": 1, "name": "Second"})
    assert stale.status_code == 409 and document_templates.STALE in stale.text
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1, 2]
    assert len(await template_events(world)) == before


async def test_the_compare_and_set_loser_is_refused_inside_the_batch(world, monkeypatch):
    """Another admin saves between our read and our write: the UPDATE changes nothing, so no history row and no event follow it."""
    created = await make(world)
    real = world.db.atomic_batch

    async def someone_else_saves_first(statements):
        await world.db.execute("UPDATE document_templates SET name = 'Theirs', version = 2 WHERE org_id = ? AND id = ?",
                               [world.a.org_id, created["id"]])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", someone_else_saves_first)
    before = len(await template_events(world))
    lost = await put(world, created, {"version": 1, "name": "Mine"})
    assert lost.status_code == 409 and document_templates.STALE in lost.text
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1]       # no row for the loser, and no PK clash
    assert len(await template_events(world)) == before


async def test_events_carry_ids_and_numbers_but_never_the_canvas(world):
    created = await make(world, name="Evented")
    await put(world, created, {"version": 1, "schema": {**CANVAS, "rows": []}})
    await world.request("POST", url(world.a, f"/{created['id']}/versions/1/restore"), world.a.owner_id, json={"version": 2})
    events = [e for e in await template_events(world) if e["payload"]["template_id"] == created["id"]]
    assert [e["type"] for e in events] == ["document_template.created", "document_template.updated", "document_template.restored"]
    for number, event in enumerate(events, start=1):
        payload = event["payload"]
        assert payload["kind"] == "quote" and payload["name"] == "Evented" and payload["version"] == number
        assert isinstance(payload["size_bytes"], int) and payload["size_bytes"] > 0
        assert "schema" not in payload and "schema_json" not in payload and "rows" not in json.dumps(payload)
    assert events[2]["payload"]["restored_from_version"] == 1


# ---------------------------------------------------------------- the cap

async def test_history_is_capped_at_50_versions_and_the_oldest_are_pruned(world):
    created = await make(world)
    saves = document_templates.MAX_VERSIONS_PER_TEMPLATE + 5
    for number in range(1, saves + 1):
        response = await put(world, created, {"version": number, "name": f"Name {number}"})
        assert response.status_code == 200, response.text
    current = saves + 1
    rows = await versions_of(world, created["id"])
    assert len(rows) == document_templates.MAX_VERSIONS_PER_TEMPLATE == 50
    assert [r["version_number"] for r in rows] == list(range(current - 49, current + 1))
    listing = (await world.request("GET", url(world.a, f"/{created['id']}/versions"), world.a.owner_id)).json()
    assert listing["total"] == 50 and listing["data"][0]["version"] == current
    pruned = await world.request("GET", url(world.a, f"/{created['id']}/versions/1"), world.a.owner_id)
    assert pruned.status_code == 404
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/{current - 49}"), world.a.owner_id)).status_code == 200


async def test_pruning_one_template_never_touches_another(world):
    busy, quiet = await make(world, name="Busy"), await make(world, name="Quiet")
    for number in range(1, 56):
        await put(world, busy, {"version": number})
    assert len(await versions_of(world, busy["id"])) == 50 and len(await versions_of(world, quiet["id"])) == 1


# ---------------------------------------------------------------- list, get, restore

async def test_the_list_is_newest_first_without_canvases(world):
    created = await make(world, name="Studio", pdf_layout="letterhead")
    await put(world, created, {"version": 1, "name": "Second", "schema": {**CANVAS, "rows": []}})
    response = await world.request("GET", url(world.a, f"/{created['id']}/versions"), world.a.viewer_id)
    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2 and [v["version"] for v in body["data"]] == [2, 1]
    for item in body["data"]:
        assert set(item) == {"version", "name", "pdf_layout", "size_bytes", "created_at", "created_by_user_id"}
    assert [v["name"] for v in body["data"]] == ["Second", "Studio"] and body["data"][1]["pdf_layout"] == "letterhead"
    assert body["data"][0]["created_by_user_id"] == world.a.owner_id


async def test_one_version_has_the_shape_of_a_template_and_says_if_it_is_current(world):
    created = await make(world, name="Studio", pdf_layout="letterhead", is_default=True)
    await put(world, created, {"version": 1, "name": "Second", "schema": {**CANVAS, "rows": []}})
    old = (await world.request("GET", url(world.a, f"/{created['id']}/versions/1"), world.a.viewer_id)).json()
    assert old["id"] == created["id"] and old["kind"] == "quote" and old["name"] == "Studio" and old["schema"] == CANVAS
    assert old["version"] == 1 and old["is_current"] is False and old["pdf_layout"] == "letterhead" and old["legacy"] is None
    assert old["is_default"] is True and old["created_at"] and old["updated_at"]
    assert set(old) == {"id", "kind", "name", "schema", "legacy", "pdf_layout", "category", "is_default", "version", "created_at", "updated_at", "is_current"}
    current = (await world.request("GET", url(world.a, f"/{created['id']}/versions/2"), world.a.viewer_id)).json()
    assert current["is_current"] is True and current["name"] == "Second" and current["schema"] == {**CANVAS, "rows": []}


async def test_unknown_versions_and_templates_are_404_and_bad_numbers_422(world):
    created = await make(world)
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/9"), world.a.owner_id)).status_code == 404
    assert (await world.request("GET", url(world.a, "/missing/versions"), world.a.owner_id)).status_code == 404
    assert (await world.request("GET", url(world.a, "/missing/versions/1"), world.a.owner_id)).status_code == 404
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/0"), world.a.owner_id)).status_code == 422
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/abc"), world.a.owner_id)).status_code == 422
    missing = await world.request("POST", url(world.a, f"/{created['id']}/versions/9/restore"), world.a.owner_id, json={"version": 1})
    assert missing.status_code == 404


async def test_restore_saves_the_old_version_as_a_new_one_and_never_rewrites_history(world):
    created = await make(world, name="Original", pdf_layout="letterhead")
    await put(world, created, {"version": 1, "name": "Changed", "schema": {**CANVAS, "rows": []}, "pdf_layout": None})
    history_before = await versions_of(world, created["id"])
    restored = await world.request("POST", url(world.a, f"/{created['id']}/versions/1/restore"), world.a.owner_id, json={"version": 2})
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert (body["name"], body["schema"], body["pdf_layout"], body["version"]) == ("Original", CANVAS, "letterhead", 3)
    history_after = await versions_of(world, created["id"])
    assert history_after[:2] == history_before                                     # rows 1 and 2 are untouched
    assert [r["version_number"] for r in history_after] == [1, 2, 3]
    assert (history_after[2]["name"], json.loads(history_after[2]["schema_json"])) == ("Original", CANVAS)
    assert history_after[2]["created_by_user_id"] == world.a.owner_id
    assert (await world.request("GET", url(world.a, f"/{created['id']}"), world.a.owner_id)).json()["schema"] == CANVAS


async def test_restore_brings_back_a_legacy_starter_with_its_version(world):
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, legacy_json) VALUES (?, 'leg', 'quote', 'Old', '{}', ?)",
                           [world.a.org_id, json.dumps({"basePreset": "classic_corporate"})])
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 40")
    await migrations.migrate(world.db)                                             # the baseline row for the legacy template
    saved = await world.request("PUT", url(world.a, "/leg"), world.a.owner_id, json={"version": 1, "schema": CANVAS})
    assert saved.json()["legacy"] is None
    back = await world.request("POST", url(world.a, "/leg/versions/1/restore"), world.a.owner_id, json={"version": 2})
    assert back.json()["legacy"] == {"basePreset": "classic_corporate"} and back.json()["schema"] == {} and back.json()["version"] == 3


async def test_a_stale_restore_is_a_409_and_changes_nothing(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Second"})
    before = await versions_of(world, created["id"])
    stale = await world.request("POST", url(world.a, f"/{created['id']}/versions/1/restore"), world.a.owner_id, json={"version": 1})
    assert stale.status_code == 409 and document_templates.STALE in stale.text
    assert await versions_of(world, created["id"]) == before
    assert (await world.request("GET", url(world.a, f"/{created['id']}"), world.a.owner_id)).json()["name"] == "Second"


async def test_a_restore_that_loses_the_race_inside_the_batch_is_a_409(world, monkeypatch):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Second"})
    real = world.db.atomic_batch

    async def someone_else_saves_first(statements):
        await world.db.execute("UPDATE document_templates SET version = 3 WHERE org_id = ? AND id = ?", [world.a.org_id, created["id"]])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", someone_else_saves_first)
    lost = await world.request("POST", url(world.a, f"/{created['id']}/versions/1/restore"), world.a.owner_id, json={"version": 2})
    assert lost.status_code == 409 and document_templates.STALE in lost.text
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1, 2]


async def test_restoring_a_name_another_template_now_uses_is_refused(world):
    first = await make(world, name="Alpha")
    await put(world, first, {"version": 1, "name": "Beta"})
    await make(world, name="Alpha")                                                # the old name is taken by a new template
    clash = await world.request("POST", url(world.a, f"/{first['id']}/versions/1/restore"), world.a.owner_id, json={"version": 2})
    assert clash.status_code == 409 and document_templates.NAME_TAKEN in clash.text
    assert [r["version_number"] for r in await versions_of(world, first["id"])] == [1, 2]


async def test_the_restore_body_needs_the_current_version(world):
    created = await make(world)
    path = url(world.a, f"/{created['id']}/versions/1/restore")
    assert (await world.request("POST", path, world.a.owner_id, json={})).status_code == 422
    assert (await world.request("POST", path, world.a.owner_id, json={"version": 0})).status_code == 422
    assert (await world.request("POST", path, world.a.owner_id, json={"version": 1, "extra": 1})).status_code == 422


# ---------------------------------------------------------------- who may call it

async def test_viewers_and_members_read_versions_but_only_owner_and_admin_restore(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Second"})
    for uid in (world.a.viewer_id, world.a.member_id, world.a.admin_id, world.a.owner_id):
        assert (await world.request("GET", url(world.a, f"/{created['id']}/versions"), uid)).status_code == 200
        assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/1"), uid)).status_code == 200
    path = url(world.a, f"/{created['id']}/versions/1/restore")
    for uid in (world.a.viewer_id, world.a.member_id, world.a.cashier_id):
        assert (await world.request("POST", path, uid, json={"version": 2})).status_code == 403
    assert (await world.request("POST", path, world.a.admin_id, json={"version": 2})).status_code == 200


async def test_the_cashier_cannot_read_versions_like_the_other_template_routes(world):
    created = await make(world)
    assert (await world.request("GET", url(world.a), world.a.cashier_id)).status_code == 403          # the existing routes refuse a cashier
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions"), world.a.cashier_id)).status_code == 403
    assert (await world.request("GET", url(world.a, f"/{created['id']}/versions/1"), world.a.cashier_id)).status_code == 403


async def test_no_api_key_reaches_the_version_routes(world):
    created = await make(world)
    key = await make_key(world, sorted(SCOPES))
    base = f"/document-templates/{created['id']}/versions"
    for method, path, body in (("GET", base, None), ("GET", base + "/1", None), ("POST", base + "/1/restore", {"version": 1}),
                               ("DELETE", f"/document-templates/{created['id']}?version=1", None)):
        response = await as_key(world, method, path, key, **({"json": body} if body is not None else {}))
        assert response.status_code == 403, f"{method} {path}: {response.status_code}"
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1]


# ---------------------------------------------------------------- tenancy

async def test_another_organizations_history_is_invisible_and_untouchable(world):
    mine = await make(world, world.a, id="shared", name="A")
    theirs = await make(world, world.b, id="shared", name="B")
    await put(world, mine, {"version": 1, "name": "A two"})
    assert [r["name"] for r in await versions_of(world, "shared", world.a)] == ["A", "A two"]
    assert [r["name"] for r in await versions_of(world, "shared", world.b)] == ["B"]
    listing = (await world.request("GET", url(world.b, "/shared/versions"), world.b.owner_id)).json()
    assert [v["name"] for v in listing["data"]] == ["B"]
    only_a = await make(world, world.a, id="only-a", name="Only A")
    for method, path, body in (("GET", f"/{only_a['id']}/versions", None), ("GET", f"/{only_a['id']}/versions/1", None),
                               ("POST", f"/{only_a['id']}/versions/1/restore", {"version": 1})):
        response = await world.request(method, url(world.b, path), world.b.owner_id, **({"json": body} if body else {}))
        assert response.status_code == 404, path
    assert theirs["version"] == 1 and len(await versions_of(world, "only-a", world.a)) == 1


async def test_deleting_a_template_deletes_only_its_own_history(world):
    mine = await make(world, world.a, id="shared", name="A")
    await make(world, world.b, id="shared", name="B")
    await put(world, mine, {"version": 1, "name": "A two"})
    assert (await world.request("DELETE", url(world.a, "/shared"), world.a.owner_id)).status_code == 204
    assert await versions_of(world, "shared", world.a) == [] and len(await versions_of(world, "shared", world.b)) == 1


async def test_the_organization_export_and_purge_include_the_history(world):
    assert "document_template_versions" in tenant.ORG_TABLES
    created = await make(world, world.a, id="exp-1", name="Exported")
    await put(world, created, {"version": 1, "name": "Exported two"})
    await make(world, world.b, id="exp-b", name="Theirs")
    export = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/export", world.a.owner_id)
    assert export.status_code == 200
    rows = export.json()["document_template_versions"]
    assert [(r["template_id"], r["version_number"]) for r in rows if r["template_id"] == "exp-1"] == [("exp-1", 1), ("exp-1", 2)]
    assert rows and all(r["org_id"] == world.a.org_id for r in rows)
    assert export.json()["row_counts"]["document_template_versions"] == len(rows)
    await world.db.execute("UPDATE orgs SET status = 'pending_deletion' WHERE id = ?", [world.a.org_id])
    counts = await tenant.purge_org(world.db, None, world.a.org_id)
    assert counts["document_template_versions"] == len(rows)
    left = await world.db.query("SELECT DISTINCT org_id FROM document_template_versions")
    assert [r["org_id"] for r in left] == [world.b.org_id]


# ---------------------------------------------------------------- delete

async def test_delete_with_the_current_version_removes_template_and_history(world):
    created = await make(world, is_default=True)
    await put(world, created, {"version": 1, "name": "Two"})
    gone = await world.request("DELETE", url(world.a, f"/{created['id']}?version=2"), world.a.owner_id)
    assert gone.status_code == 204
    assert (await world.request("GET", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 404
    assert await versions_of(world, created["id"]) == []
    last = (await template_events(world))[-1]
    assert last["type"] == "document_template.deleted" and last["payload"]["version"] == 2 and last["payload"]["name"] == "Two"


async def test_delete_with_a_stale_version_is_a_409_and_keeps_everything(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Edited by someone else"})
    before = len(await template_events(world))
    refused = await world.request("DELETE", url(world.a, f"/{created['id']}?version=1"), world.a.owner_id)
    assert refused.status_code == 409 and document_templates.STALE in refused.text
    assert (await world.request("GET", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 200
    assert len(await versions_of(world, created["id"])) == 2 and len(await template_events(world)) == before


async def test_delete_without_a_version_behaves_as_before_and_a_bad_version_is_422(world):
    created = await make(world)
    await put(world, created, {"version": 1, "name": "Two"})
    assert (await world.request("DELETE", url(world.a, f"/{created['id']}?version=0"), world.a.owner_id)).status_code == 422
    assert (await world.request("DELETE", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 204
    assert await versions_of(world, created["id"]) == []
    assert (await world.request("DELETE", url(world.a, "/" + created["id"]), world.a.owner_id)).status_code == 404


async def test_a_delete_that_loses_the_race_keeps_the_history_and_writes_no_event(world, monkeypatch):
    created = await make(world)
    real = world.db.atomic_batch

    async def someone_else_saves_first(statements):
        await world.db.execute("UPDATE document_templates SET version = 2 WHERE org_id = ? AND id = ?", [world.a.org_id, created["id"]])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", someone_else_saves_first)
    before = len(await template_events(world))
    refused = await world.request("DELETE", url(world.a, f"/{created['id']}?version=1"), world.a.owner_id)
    assert refused.status_code == 409 and document_templates.STALE in refused.text
    assert len(await versions_of(world, created["id"])) == 1 and len(await template_events(world)) == before


# ---------------------------------------------------------------- atomic default changes

async def default_ids(world) -> set[str]:
    rows = await world.db.query("SELECT id FROM document_templates WHERE org_id = ? AND kind = 'quote' AND is_default = 1", [world.a.org_id])
    return {r["id"] for r in rows}


def fail_the_batch(world, monkeypatch, *, times: int | None = None, message: str = "disk I/O error"):
    """Make the first `times` atomic batches fail after running every statement (everything is rolled back), then behave normally."""
    real = world.db.atomic_batch
    calls = {"n": 0}

    async def flaky(statements):
        calls["n"] += 1
        if times is None or calls["n"] <= times:
            await world.db.execute("BEGIN")
            try:
                for sql, args in statements:
                    await world.db.execute(sql, args)
            finally:
                await world.db.execute("ROLLBACK")
            raise RuntimeError(message)
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", flaky)
    return calls


async def test_a_failed_default_switch_keeps_the_old_default(world, monkeypatch):
    first, second = await make(world, name="One", is_default=True), await make(world, name="Two")
    fail_the_batch(world, monkeypatch)
    with pytest.raises(RuntimeError):
        await document_templates.set_default(world.db, world.a.org_id, "quote", second["id"])
    assert await default_ids(world) == {first["id"]}
    with pytest.raises(RuntimeError):
        await document_templates.set_default(world.db, world.a.org_id, "quote", None)
    assert await default_ids(world) == {first["id"]}
    assert [e["type"] for e in await template_events(world)].count("document_template.default_changed") == 0


async def test_a_failed_create_as_default_keeps_the_old_default_and_adds_nothing(world, monkeypatch):
    first = await make(world, name="One", is_default=True)
    fail_the_batch(world, monkeypatch)
    payload = document_templates.DocumentTemplateCreatePayload.model_validate(
        {"id": "new-one", "kind": "quote", "name": "Two", "schema": CANVAS, "is_default": True})
    with pytest.raises(RuntimeError):
        await document_templates.create_template(world.db, world.a.org_id, payload)
    assert await default_ids(world) == {first["id"]}
    assert await world.db.one("SELECT id FROM document_templates WHERE org_id = ? AND id = 'new-one'", [world.a.org_id]) is None
    assert await versions_of(world, "new-one") == []


async def test_a_failed_update_changes_neither_template_nor_history(world, monkeypatch):
    created = await make(world)
    fail_the_batch(world, monkeypatch)
    with pytest.raises(RuntimeError):
        await document_templates.update_template(world.db, world.a.org_id, created["id"], document_templates.DocumentTemplateUpdatePayload(version=1, name="Nope"))
    row = await world.db.one("SELECT name, version FROM document_templates WHERE org_id = ? AND id = ?", [world.a.org_id, created["id"]])
    assert (row["name"], row["version"]) == (created["name"], 1) and len(await versions_of(world, created["id"])) == 1


async def test_setting_the_default_of_a_template_deleted_in_between_is_a_404_and_changes_nothing(world, monkeypatch):
    first, second = await make(world, name="One", is_default=True), await make(world, name="Two")
    real = world.db.atomic_batch

    async def deleted_meanwhile(statements):
        await world.db.execute("DELETE FROM document_templates WHERE org_id = ? AND id = ?", [world.a.org_id, second["id"]])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", deleted_meanwhile)
    before = len(await template_events(world))
    response = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": second["id"]})
    assert response.status_code == 404
    assert await default_ids(world) == {first["id"]}                                 # the old default was not cleared
    assert len(await template_events(world)) == before                               # and no default_changed event was written


# ---------------------------------------------------------------- conflicts answered plainly

async def test_losing_the_default_race_is_retried_once_then_answered_with_a_409(world, monkeypatch):
    first, second = await make(world, name="One", is_default=True), await make(world, name="Two")
    race = "UNIQUE constraint failed: document_templates.org_id, document_templates.kind"
    calls = fail_the_batch(world, monkeypatch, times=1, message=race)
    ok = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": second["id"]})
    assert ok.status_code == 200 and calls["n"] == 2                                 # lost once, won on the retry
    assert await default_ids(world) == {second["id"]}
    calls = fail_the_batch(world, monkeypatch, message=race)
    lost = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": first["id"]})
    assert lost.status_code == 409 and lost.json()["detail"] == document_templates.DEFAULT_RACE and calls["n"] == 2
    assert document_templates.DEFAULT_RACE == "Another template just became the default for this kind; reload and try again"
    assert await default_ids(world) == {second["id"]}


async def test_creating_as_default_loses_the_race_with_the_same_plain_answer(world, monkeypatch):
    race = "SQLite error: UNIQUE constraint failed: document_templates.org_id, document_templates.kind"
    calls = fail_the_batch(world, monkeypatch, message=race)
    response = await world.request("POST", url(world.a), world.a.owner_id,
                                   json={"kind": "quote", "name": "Raced", "schema": CANVAS, "is_default": True})
    assert response.status_code == 409 and response.json()["detail"] == document_templates.DEFAULT_RACE and calls["n"] == 2


async def test_a_name_taken_between_the_check_and_the_write_is_the_name_taken_answer(world, monkeypatch):
    real = world.db.atomic_batch

    async def taken_meanwhile(statements):
        await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (?, 'sneak', 'quote', 'RACED', '{}')",
                               [world.a.org_id])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", taken_meanwhile)
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "Raced", "schema": CANVAS})
    assert response.status_code == 409 and response.json()["detail"] == document_templates.NAME_TAKEN


async def test_an_id_taken_between_the_check_and_the_write_is_the_id_exists_answer(world, monkeypatch):
    real = world.db.atomic_batch

    async def taken_meanwhile(statements):
        await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (?, 'same-id', 'quote', 'Sneaky', '{}')",
                               [world.a.org_id])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", taken_meanwhile)
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"id": "same-id", "kind": "quote", "name": "Mine", "schema": CANVAS})
    assert response.status_code == 409 and response.json()["detail"] == "A template with this id already exists"
    assert document_templates.ID_TAKEN == "A template with this id already exists"
    assert await world.db.one("SELECT 1 AS n FROM document_template_versions WHERE org_id = ? AND template_id = 'same-id'", [world.a.org_id]) is None


async def test_each_unique_index_is_told_apart_by_its_error_text(world):
    """The classifier reads SQLite's own wording (a libSQL/Turso prefix is ignored); this runs the three real violations."""
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, is_default) VALUES (99, 'a', 'quote', 'One', '{}', 1)")
    insert = "INSERT INTO document_templates (org_id, id, kind, name, schema_json, is_default) VALUES (99, ?, 'quote', ?, '{}', ?)"
    answers = {}
    for label, args in (("id", ["a", "Two", 0]), ("name", ["b", "one", 0]), ("default", ["c", "Three", 1])):
        with pytest.raises(Exception) as caught:
            await world.db.execute(insert, args)
        answers[label] = document_templates._conflict(caught.value)
        assert document_templates._conflict(Exception("SQLite error: " + str(caught.value))) == answers[label]
    assert answers == {"id": document_templates.ID_TAKEN, "name": document_templates.NAME_TAKEN, "default": document_templates.DEFAULT_RACE}
    assert document_templates._conflict(RuntimeError("disk I/O error")) is None


# ---------------------------------------------------------------- migration 40

async def test_migration_40_is_idempotent_and_baselines_existing_templates(world):
    await make(world, id="has-history", name="Has history")
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, version) VALUES (?, 'old-one', 'invoice', 'Old', '{\"a\":1}', 3)",
                           [world.a.org_id])
    await world.db.execute("DELETE FROM document_template_versions WHERE template_id = 'old-one'")
    for _ in range(2):                                                               # run twice
        await world.db.execute("DELETE FROM schema_migrations WHERE version = 40")
        await migrations.migrate(world.db)
    old = await versions_of(world, "old-one")
    assert [(r["version_number"], r["name"], r["schema_json"], r["size_bytes"], r["created_by_user_id"]) for r in old] == [(3, "Old", '{"a":1}', 7, None)]
    assert [r["version_number"] for r in await versions_of(world, "has-history")] == [1]
    per_template = await world.db.query("SELECT COUNT(*) AS n FROM document_template_versions GROUP BY org_id, template_id, version_number HAVING n > 1")
    assert per_template == []
    assert (await world.db.one("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 40"))["n"] == 1
    index = await world.db.one("SELECT sql FROM sqlite_master WHERE name = 'idx_document_template_versions_lookup'")
    assert "version_number DESC" in index["sql"]


async def test_a_template_with_a_baseline_row_can_be_restored_to_it(world):
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (?, 'pre-existing', 'quote', 'Before', ?)",
                           [world.a.org_id, json.dumps(CANVAS)])
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 40")
    await migrations.migrate(world.db)
    await world.request("PUT", url(world.a, "/pre-existing"), world.a.owner_id, json={"version": 1, "name": "After", "schema": {**CANVAS, "rows": []}})
    back = await world.request("POST", url(world.a, "/pre-existing/versions/1/restore"), world.a.owner_id, json={"version": 2})
    assert back.status_code == 200 and back.json()["name"] == "Before" and back.json()["schema"] == CANVAS


# ---------------------------------------------------------------- the structure check

def test_every_built_in_design_passes_the_check():
    assert len(DESIGNS) >= 24 and {"default:quote", "default:noc_letter", "design:quotation"} <= set(DESIGNS)
    for name, entry in DESIGNS.items():
        assert validate_template_schema(entry["schema"]) == [], name


@pytest.mark.parametrize("name", sorted(DESIGNS))
async def test_every_built_in_design_can_be_saved_through_the_api(world, name):
    entry = DESIGNS[name]
    kind = entry["templateKind"] or ("letter" if entry["schema"]["kind"].endswith("_letter") else "quote")
    response = await world.request("POST", url(world.a), world.a.owner_id, json={"kind": kind, "name": name, "schema": entry["schema"]})
    assert response.status_code == 200, response.text
    assert response.json()["schema"] == entry["schema"]


def mutated(change) -> dict:
    schema = json.loads(json.dumps(DESIGNS["design:quotation"]["schema"]))
    change(schema)
    return schema


def set_path(*path):
    def apply(value):
        def change(schema):
            node = schema
            for step in path[:-1]:
                node = node[step]
            if value is _DELETE:
                del node[path[-1]]
            else:
                node[path[-1]] = value
        return change
    return apply


_DELETE = object()
BIG_DATA_IMAGE = "data:image/png;base64," + "A" * (20 * 1024)

NEGATIVE = {
    "version one": (set_path("version")(1), "version must be 2"),
    "version text": (set_path("version")("2"), "version must be 2"),
    "version true": (set_path("version")(True), "version must be 2"),
    "no kind": (set_path("kind")(_DELETE), "kind must be one of"),
    "unknown kind": (set_path("kind")("memo"), "kind must be one of"),
    "page size": (set_path("pageConfig", "size")("A3"), "pageConfig.size must be one of A4, LETTER"),
    "page config not an object": (set_path("pageConfig")([]), "pageConfig must be an object"),
    "margin too big": (set_path("pageConfig", "marginsMm", "top")(51), "pageConfig.marginsMm.top must be a number from 0 to 50"),
    "margin negative": (set_path("pageConfig", "marginsMm", "left")(-1), "pageConfig.marginsMm.left"),
    "margin text": (set_path("pageConfig", "marginsMm", "right")("5"), "pageConfig.marginsMm.right"),
    "margin bool": (set_path("pageConfig", "marginsMm", "bottom")(True), "pageConfig.marginsMm.bottom"),
    "rows not a list": (set_path("rows")({}), "rows must be a list"),
    "no rows": (set_path("rows")(_DELETE), "rows is required"),
    "too many rows": (lambda s: s.update(rows=[{"id": f"r{i}", "columns": [{"id": "c", "widthPct": 100, "block": {"type": "spacer"}}]} for i in range(201)]),
                      "rows can hold at most 200 rows"),
    "row not an object": (set_path("rows", 0)("x"), "rows[0] must be an object"),
    "no columns": (set_path("rows", 0, "columns")([]), "rows[0].columns must be a list of 1 to 6 columns"),
    "seven columns": (lambda s: s["rows"][0].update(columns=[s["rows"][0]["columns"][0]] * 7), "rows[0].columns must be a list of 1 to 6 columns"),
    "column too thin": (set_path("rows", 0, "columns", 0, "widthPct")(4), "widthPct must be a number from 5 to 100"),
    "column too wide": (set_path("rows", 0, "columns", 0, "widthPct")(101), "widthPct must be a number from 5 to 100"),
    "column width text": (set_path("rows", 0, "columns", 0, "widthPct")("50"), "widthPct"),
    "no block": (set_path("rows", 0, "columns", 0, "block")(_DELETE), "rows[0].columns[0].block must be an object"),
    "unknown block type": (set_path("rows", 0, "columns", 0, "block", "type")("script"), "block.type is not a known block type"),
    "visible text": (set_path("rows", 0, "visible")("yes"), "rows[0].visible must be true or false"),
    "html too long": (set_path("rows", 0, "columns", 0, "block", "contentHtml")("x" * 20001), "contentHtml is longer than 20000 characters"),
    "string too long": (set_path("rows", 0, "columns", 0, "block", "title")("x" * 2001), "block.title is longer than 2000 characters"),
    "javascript url": (set_path("pageConfig", "backgroundStationeryUrl")("javascript:alert(1)"), "backgroundStationeryUrl must be an http(s) link"),
    "javascript url with a tab": (set_path("pageConfig", "backgroundWatermarkUrl")("java\tscript:alert(1)"), "backgroundWatermarkUrl must be an http(s) link"),
    "javascript url upper case": (set_path("pageConfig", "watermark")({"enabled": True, "url": "JaVaScRiPt:alert(1)"}), "pageConfig.watermark.url must be an http(s) link"),
    "ftp url": (set_path("pageConfig", "backgroundStationeryUrl")("ftp://host/x.png"), "must be an http(s) link"),
    "data html": (set_path("pageConfig", "backgroundStationeryUrl")("data:text/html;base64,PHNjcmlwdD4="), "is a data: link that is not an image"),
    "big data image": (set_path("pageConfig", "backgroundStationeryUrl")(BIG_DATA_IMAGE), "embedded image larger than 20 KB"),
    "url not text": (set_path("pageConfig", "backgroundStationeryUrl")(5), "must be text"),
    "long http url": (set_path("pageConfig", "backgroundWatermarkUrl")("https://host/" + "a" * 2000), "is longer than 2000 characters"),
    "url in an unknown block key": (set_path("rows", 0, "columns", 0, "block", "logoUrl")("javascript:x"), "block.logoUrl must be an http(s) link"),
    "signers not a list": (lambda s: s.update(signers={}), "signers must be a list"),
    "brand config not an object": (set_path("brandConfig")("blue"), "brandConfig must be an object"),
}


@pytest.mark.parametrize("label", sorted(NEGATIVE))
def test_a_broken_canvas_is_refused_with_a_plain_reason(label):
    change, expected = NEGATIVE[label]
    problems = validate_template_schema(mutated(change))
    assert problems and any(expected in p for p in problems), problems
    assert all(isinstance(p, str) for p in problems)


def nested(levels: int) -> dict:
    """A schema with `levels` objects nested inside `extra` (so the whole thing is levels + 1 deep)."""
    node: object = 1
    for _ in range(levels):
        node = {"a": node}
    return {"version": 2, "kind": "quote", "rows": [], "extra": node}


def test_a_canvas_nested_deeper_than_12_levels_is_refused():
    assert validate_template_schema(nested(11)) == []                                 # 12 levels, counting the schema itself
    assert validate_template_schema(nested(12)) == ["schema is nested more than 12 levels deep"]


def test_unknown_keys_and_boundary_values_are_allowed():
    schema = mutated(lambda s: (
        s.update(futureFeature={"anything": [1, "two", None]}, signers=[{"id": "s1", "name": "A", "role": "B", "someNewField": True}]),
        s["pageConfig"].update(size="LETTER", watermark={"enabled": True, "url": "https://example.com/mark.png", "future": 1},
                               backgroundStationeryUrl="/assets/stationery.png", backgroundWatermarkUrl="",
                               marginsMm={"top": 0, "right": 50, "bottom": 12.5, "left": 15}),
        s["rows"][0]["columns"][0]["block"].update(contentHtml="x" * 20000, title="y" * 2000, newBlockSetting={"deep": True}),
        s["rows"][0].update(columns=[dict(s["rows"][0]["columns"][0], widthPct=5)] * 6),
    ))
    assert validate_template_schema(schema) == []
    small_image = mutated(set_path("pageConfig", "backgroundStationeryUrl")("data:image/png;base64," + "A" * 1000))
    assert validate_template_schema(small_image) == []
    exactly_20kb = "data:image/png;base64," + "A" * (20 * 1024 - len("data:image/png;base64,"))
    assert validate_template_schema(mutated(set_path("pageConfig", "backgroundStationeryUrl")(exactly_20kb))) == []


def test_a_schema_that_is_not_an_object_is_refused():
    for value in (None, [], "x", 5):
        assert validate_template_schema(value) == ["schema must be an object"]


def test_at_most_ten_problems_are_listed():
    schema = mutated(lambda s: s.update(version=1, kind="x", rows=[{"columns": []} for _ in range(30)]))
    problems = validate_template_schema(schema)
    assert len(problems) == MAX_PROBLEMS == 10


async def test_the_api_answers_422_with_a_plain_list_of_strings(world):
    created = await make(world)
    bad = {"version": 1, "kind": "x", "rows": [{"columns": []} for _ in range(30)]}
    for response in (
        await world.request("POST", url(world.a), world.a.owner_id, json={"kind": "quote", "name": "Bad", "schema": bad}),
        await put(world, created, {"version": 1, "schema": bad}),
    ):
        assert response.status_code == 422
        detail = response.json()["detail"]
        assert isinstance(detail, list) and len(detail) == 10 and all(isinstance(item, str) for item in detail)
        assert "version must be 2" in detail[0]
    assert [r["version_number"] for r in await versions_of(world, created["id"])] == [1]                # nothing was written
    one = await world.request("POST", url(world.a), world.a.owner_id,
                              json={"kind": "quote", "name": "Js", "schema": mutated(set_path("pageConfig", "backgroundStationeryUrl")("javascript:alert(1)"))})
    assert one.status_code == 422 and one.json()["detail"] == ["pageConfig.backgroundStationeryUrl must be an http(s) link or a relative path"]


async def test_a_rename_without_a_schema_is_not_revalidated(world):
    """Only a schema in the request is checked; renaming a template whose stored canvas predates the check still works."""
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (?, 'odd', 'quote', 'Odd', '{\"nothing\": 1}')", [world.a.org_id])
    response = await world.request("PUT", url(world.a, "/odd"), world.a.owner_id, json={"version": 1, "name": "Odd renamed"})
    assert response.status_code == 200 and response.json()["schema"] == {"nothing": 1}
