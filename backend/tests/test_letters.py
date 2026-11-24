"""Saved letters: the composed-letter fields (rich-text body, customer recipient, template snapshot; migration 43), the list filters, the
single-letter read, the edit (owner and admin only, last write wins, replaces the stored PDF) and the delete (owner and admin, removes the
PDF). Letters saved the old way (a form, no body) keep working unchanged."""
from __future__ import annotations

import json

import pytest

from app.events import EVENT_TYPES
from app.migrations import migrate
from app.schemas import LETTER_BODY_MAX_BYTES, LetterPayload
from fake_turso import FakeTursoClient

PDF = b"%PDF-1.4 letter"
BASE = {"letter_type": "offer", "issue_date": "2026-01-01"}


def url(org, suffix: str = "") -> str:
    return f"/api/v1/organizations/{org.org_id}/letters{suffix}"


def form(meta: dict, pdf: bytes | None = PDF) -> dict:
    out: dict = {"data": {"metadata": json.dumps(meta)}}
    if pdf is not None:
        out["files"] = {"file": ("l.pdf", pdf, "application/pdf")}
    return out


async def save(world, meta: dict, *, org=None, user=None, pdf: bytes | None = PDF):
    org = org or world.a
    return await world.request("POST", url(org), user or org.member_id, **form({**BASE, **meta}, pdf))


async def edit(world, letter_id: int, meta: dict, *, org=None, user=None, pdf: bytes | None = None):
    org = org or world.a
    return await world.request("PUT", url(org, f"/{letter_id}"), user or org.admin_id, **form({**BASE, **meta}, pdf))


COMPOSED = {
    "letter_type": "experience", "subject": "Experience letter", "candidate_name": "Asha Raman", "signatory_name": "R. Menon",
    "body_html": "<p>This is to certify that <strong>Asha Raman</strong> worked with us.</p>",
    "template_id": "tpl-1", "template_version": 3, "template_name": "Experience (formal)",
}


# ---------------------------------------------------------------- saving


async def test_a_letter_saved_the_old_way_keeps_working_and_has_no_body(world):
    response = await save(world, {"candidate_name": "Old Way", "details": "text", "employee_id": world.a.employee_id})
    assert response.status_code == 200, response.text
    row = response.json()
    assert row["body_html"] == "" and row["client_id"] is None and row["template_id"] is None and row["updated_at"] is None
    listed = (await world.request("GET", url(world.a), world.a.viewer_id)).json()
    assert next(r for r in listed if r["id"] == row["id"])["has_body"] == 0


async def test_a_composed_letter_keeps_body_recipient_template_and_author(world):
    response = await save(world, {**COMPOSED, "client_id": world.a.client_id})
    assert response.status_code == 200, response.text
    row = response.json()
    assert row["body_html"] == COMPOSED["body_html"] and row["client_id"] == world.a.client_id and row["employee_id"] is None
    assert (row["template_id"], row["template_version"], row["template_name"]) == ("tpl-1", 3, "Experience (formal)")
    assert row["created_by_user_id"] == world.a.member_id and row["storage_key"] and row["org_id"] == world.a.org_id
    fetched = await world.request("GET", url(world.a, f"/{row['id']}"), world.a.viewer_id)
    assert fetched.status_code == 200 and fetched.json()["body_html"] == COMPOSED["body_html"]
    pdf = await world.request("GET", url(world.a, f"/{row['id']}/pdf"), world.a.viewer_id)
    assert pdf.status_code == 200 and pdf.content == PDF


async def test_the_create_event_names_the_template_only_when_there_is_one(world):
    first = (await save(world, COMPOSED)).json()
    second = (await save(world, {"candidate_name": "No Template"})).json()
    events = {r["entity_id"]: json.loads(r["payload_json"]) for r in await world.db.query(
        "SELECT entity_id, payload_json FROM events WHERE event_type = 'letter.created' AND entity_id IN (?, ?)", [first["id"], second["id"]])}
    assert events[first["id"]] == {"letter_type": "experience", "template_id": "tpl-1"}
    assert events[second["id"]] == {"letter_type": "offer"}


async def test_the_name_is_filled_in_from_the_employee_or_customer_when_left_empty(world):
    employee = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/employees/{world.a.employee_id}", world.a.owner_id)).json()
    by_employee = (await save(world, {"employee_id": world.a.employee_id, "body_html": "<p>x</p>"})).json()
    assert by_employee["candidate_name"] == employee["name"] != ""
    by_client = (await save(world, {"client_id": world.a.client_id, "body_html": "<p>x</p>"})).json()
    assert by_client["candidate_name"] == "A Client"
    typed = (await save(world, {"client_id": world.a.client_id, "candidate_name": "Attn: Accounts"})).json()
    assert typed["candidate_name"] == "Attn: Accounts"


async def test_a_letter_is_for_one_kind_of_recipient(world):
    both = await save(world, {"employee_id": world.a.employee_id, "client_id": world.a.client_id})
    assert both.status_code == 422 and both.json()["detail"] == "A letter is written to an employee or to a customer, not both"
    nobody = await save(world, {"body_html": "<p>Dear all</p>"})
    assert nobody.status_code == 422 and nobody.json()["detail"].startswith("Say who the letter is for")
    # A free-text name alone is a recipient; a letter without a body (the old way) needs none.
    assert (await save(world, {"body_html": "<p>Dear all</p>", "candidate_name": "Whoever"})).status_code == 200
    assert (await save(world, {})).status_code == 200


async def test_the_body_is_limited_to_64_kb_with_a_plain_message(world):
    at_cap = "a" * LETTER_BODY_MAX_BYTES
    assert (await save(world, {"candidate_name": "Big", "body_html": at_cap})).status_code == 200
    over = await save(world, {"candidate_name": "Big", "body_html": at_cap + "a"})
    assert over.status_code == 422 and isinstance(over.json()["detail"], str)
    assert over.json()["detail"].startswith("The letter is too long: at most 64 KB")
    # The cap counts bytes, not characters: 40,000 two-byte letters are 80 KB.
    wide = await save(world, {"candidate_name": "Big", "body_html": "é" * 40_000})
    assert wide.status_code == 422 and wide.json()["detail"].startswith("The letter is too long")


async def test_a_realistic_two_page_letter_and_a_starter_sized_template_snapshot_fit(world):
    paragraph = '<p style="text-align: justify; line-height: 1.5"><span style="font-family: Calibri">' + "word " * 90 + "</span></p>"
    schema = {"version": 2, "kind": "experience_letter", "blocks": [{"id": f"b{i}", "type": "text", "text": "x" * 80} for i in range(45)]}
    assert 4_500 < len(json.dumps(schema, separators=(",", ":"))) < 6_000
    response = await save(world, {**COMPOSED, "body_html": paragraph * 10, "meta_json": {"template_schema": schema, "values": {"name": "Asha"}}})
    assert response.status_code == 200, response.text
    assert json.loads(response.json()["meta_json"])["template_schema"] == schema


async def test_meta_json_keeps_its_16_kb_cap_with_a_plain_message(world):
    response = await save(world, {**COMPOSED, "meta_json": {"blob": "x" * 17_000}})
    assert response.status_code == 422 and response.json()["detail"].startswith("meta_json must be at most 16384 bytes")


@pytest.mark.parametrize("letter_type", ["experience", "salary_revision", "salaryRevision", "custom", "other", "a" * 40])
async def test_letter_types_accept_template_category_ids_custom_and_the_existing_ids(world, letter_type):
    assert (await save(world, {"letter_type": letter_type})).status_code == 200


@pytest.mark.parametrize("letter_type", ["", "has space", "offer1", "x" * 41, "a-b", "../etc", "offer\n"])
async def test_letter_types_that_are_not_ids_are_refused(world, letter_type):
    response = await save(world, {"letter_type": letter_type})
    assert response.status_code == 422, letter_type


async def test_a_template_version_or_name_needs_a_template(world):
    response = await save(world, {"candidate_name": "T", "template_version": 2})
    assert response.status_code == 422 and response.json()["detail"] == "A template version or name needs the template it belongs to"
    blank = await save(world, {"candidate_name": "T", "template_id": "  ", "template_name": ""})
    assert blank.status_code == 200 and blank.json()["template_id"] is None and blank.json()["template_name"] is None
    assert (await save(world, {"candidate_name": "T", "template_id": "t", "template_version": 0})).status_code == 422


async def test_an_unknown_field_or_broken_metadata_keeps_the_generic_message(world):
    unknown = await save(world, {"candidate_name": "T", "surprise": 1})
    broken = await world.request("POST", url(world.a), world.a.member_id, files={"file": ("l.pdf", PDF, "application/pdf")}, data={"metadata": "{nope"})
    assert unknown.status_code == broken.status_code == 422
    assert unknown.json()["detail"] == broken.json()["detail"] == "Invalid letter metadata"


async def test_an_empty_pdf_is_refused(world):
    response = await save(world, {"candidate_name": "T"}, pdf=b"")
    assert response.status_code == 422 and response.json()["detail"] == "Letter PDF is empty"


async def test_the_employee_keeps_a_copy_of_a_composed_letter_on_their_file(world):
    row = (await save(world, {**COMPOSED, "employee_id": world.a.employee_id, "candidate_name": "Asha"})).json()
    kept = await world.db.query("SELECT storage_key FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?",
                                [world.a.org_id, world.a.employee_id])
    assert row["storage_key"] in {a["storage_key"] for a in kept}


def test_the_payload_cap_is_exposed_to_the_model():
    with pytest.raises(ValueError):
        LetterPayload.model_validate({**BASE, "candidate_name": "x", "body_html": "a" * (LETTER_BODY_MAX_BYTES + 1)})


# ---------------------------------------------------------------- tenant isolation


async def test_another_organizations_employee_or_customer_cannot_be_used(world):
    # B writes to A's employee / customer: 404, and nothing is stored or uploaded.
    objects = len(world.storage.objects)
    for meta in ({"employee_id": world.a.employee_id}, {"client_id": world.a.client_id}):
        response = await save(world, {**COMPOSED, **meta}, org=world.b, user=world.b.owner_id)
        assert response.status_code == 404, response.text
    assert await world.db.query("SELECT id FROM letters WHERE org_id = ? AND body_html <> ''", [world.b.org_id]) == []
    assert len(world.storage.objects) == objects  # the uploads happen first and are cleaned up again


async def test_a_failed_create_removes_the_pdf_it_uploaded(world):
    before = set(world.storage.objects)
    response = await save(world, {**COMPOSED, "client_id": world.a.client_id}, org=world.b, user=world.b.owner_id)
    assert response.status_code == 404
    assert set(world.storage.objects) == before


async def test_foreign_ids_are_refused_on_edit_too(world):
    mine = (await save(world, COMPOSED, org=world.b, user=world.b.owner_id)).json()
    for meta in ({"employee_id": world.a.employee_id}, {"client_id": world.a.client_id}):
        response = await edit(world, mine["id"], {**COMPOSED, **meta}, org=world.b, user=world.b.owner_id)
        assert response.status_code == 404, response.text
    assert (await world.request("GET", url(world.b, f"/{mine['id']}"), world.b.owner_id)).json()["client_id"] is None


async def test_one_organizations_letters_are_invisible_to_another(world):
    a_letter = (await save(world, {**COMPOSED, "client_id": world.a.client_id})).json()
    assert [r["id"] for r in (await world.request("GET", url(world.b), world.b.owner_id)).json() if r["id"] == a_letter["id"]] == []
    # Filtering by another organization's customer / employee finds nothing (every query carries the org id).
    for query in (f"?client_id={world.a.client_id}", f"?employee_id={world.a.employee_id}"):
        assert (await world.request("GET", url(world.b) + query, world.b.owner_id)).json() == []
    for method, suffix in (("GET", ""), ("GET", "/pdf"), ("DELETE", "")):
        response = await world.request(method, url(world.b, f"/{a_letter['id']}{suffix}"), world.b.owner_id)
        assert response.status_code == 404, f"{method}{suffix}: {response.status_code}"
    assert (await edit(world, a_letter["id"], COMPOSED, org=world.b, user=world.b.owner_id)).status_code == 404
    assert (await world.request("GET", url(world.a, f"/{a_letter['id']}"), world.a.owner_id)).json()["body_html"] == COMPOSED["body_html"]


# ---------------------------------------------------------------- listing


async def seed_list(world):
    rows = {}
    rows["exp_emp"] = (await save(world, {"letter_type": "experience", "subject": "Experience Letter", "employee_id": world.a.employee_id,
                                          "candidate_name": "Asha Raman", "body_html": "<p>e</p>"})).json()
    rows["warn_client"] = (await save(world, {"letter_type": "warning", "subject": "Formal Warning", "client_id": world.a.client_id,
                                              "candidate_name": "Rahul 100% Co"})).json()
    rows["promo_name"] = (await save(world, {"letter_type": "promotion", "subject": "Promotion & Role Change", "candidate_name": "snake_case Person"})).json()
    return rows


async def listed(world, query: str = "", *, user=None):
    response = await world.request("GET", url(world.a) + query, user or world.a.viewer_id)
    assert response.status_code == 200, response.text
    return response.json()


async def test_the_list_is_still_a_bare_list_newest_first_without_bodies(world):
    rows = await seed_list(world)
    result = await listed(world)
    assert isinstance(result, list)
    ids = [r["id"] for r in result]
    assert ids == sorted(ids, reverse=True) and rows["exp_emp"]["id"] in ids
    assert all("body_html" not in r for r in result)
    assert {r["id"]: r["has_body"] for r in result}[rows["exp_emp"]["id"]] == 1
    assert {r["id"]: r["has_body"] for r in result}[rows["warn_client"]["id"]] == 0


async def test_the_list_filters_by_employee_customer_and_type(world):
    rows = await seed_list(world)
    assert [r["id"] for r in await listed(world, f"?employee_id={world.a.employee_id}") if r["id"] in {x["id"] for x in rows.values()}] == [rows["exp_emp"]["id"]]
    assert [r["id"] for r in await listed(world, f"?client_id={world.a.client_id}")] == [rows["warn_client"]["id"]]
    assert [r["id"] for r in await listed(world, "?letter_type=promotion")] == [rows["promo_name"]["id"]]
    assert await listed(world, "?letter_type=nothing") == []
    assert await listed(world, f"?client_id={world.a.client_id}&letter_type=experience") == []


async def test_the_list_searches_subject_and_recipient_ignoring_case_and_wildcards(world):
    rows = await seed_list(world)
    assert [r["id"] for r in await listed(world, "?q=formal warn")] == [rows["warn_client"]["id"]]
    assert [r["id"] for r in await listed(world, "?q=ASHA")] == [rows["exp_emp"]["id"]]
    assert [r["id"] for r in await listed(world, "?q=100%25")] == [rows["warn_client"]["id"]]      # a literal percent sign
    assert [r["id"] for r in await listed(world, "?q=snake_case")] == [rows["promo_name"]["id"]]    # a literal underscore
    assert await listed(world, "?q=%25") == [r for r in await listed(world, "?q=%25") if "%" in (r["candidate_name"] + r["subject"])]
    assert len(await listed(world, "?q=")) == len(await listed(world))


async def test_the_list_pages_with_limit_and_offset(world):
    await seed_list(world)
    everything = [r["id"] for r in await listed(world)]
    assert len(everything) >= 4
    first = [r["id"] for r in await listed(world, "?limit=2")]
    second = [r["id"] for r in await listed(world, "?limit=2&offset=2")]
    assert first == everything[:2] and second == everything[2:4]
    assert [r["id"] for r in await listed(world, f"?limit=2&offset={len(everything)}")] == []
    for bad in ("?limit=0", "?limit=501", "?offset=-1"):
        assert (await world.request("GET", url(world.a) + bad, world.a.viewer_id)).status_code == 422


# ---------------------------------------------------------------- roles


@pytest.mark.parametrize("role, can_read, can_save", [
    ("owner", True, True), ("admin", True, True), ("member", True, True), ("viewer", True, False), ("cashier", False, False)])
async def test_read_and_save_follow_the_roles(world, role, can_read, can_save):
    user = world.a.user_for(role)
    read = await world.request("GET", url(world.a), user)
    one = await world.request("GET", url(world.a, f"/{world.a.letter_id}"), user)
    wrote = await world.request("POST", url(world.a), user, **form({**BASE, **COMPOSED}))
    assert (read.status_code == 200, one.status_code == 200, wrote.status_code == 200) == (can_read, can_read, can_save)
    assert {read.status_code, one.status_code, wrote.status_code} <= {200, 403}


# ---------------------------------------------------------------- editing


@pytest.mark.parametrize("role, allowed", [("owner", True), ("admin", True), ("member", False), ("viewer", False), ("cashier", False)])
async def test_only_an_owner_or_admin_can_edit_a_saved_letter(world, role, allowed):
    row = (await save(world, COMPOSED)).json()
    response = await edit(world, row["id"], {**COMPOSED, "subject": "Changed"}, user=world.a.user_for(role))
    assert response.status_code == (200 if allowed else 403), response.text
    stored = (await world.request("GET", url(world.a, f"/{row['id']}"), world.a.owner_id)).json()
    assert stored["subject"] == ("Changed" if allowed else "Experience letter")


async def test_an_edit_replaces_the_editable_fields_and_records_the_event(world):
    row = (await save(world, {**COMPOSED, "client_id": world.a.client_id})).json()
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    changed = {"letter_type": "warning", "subject": "Warning", "candidate_name": "Asha R.", "signatory_name": "S. Iyer", "signatory_title": "HR",
               "details": "d", "body_html": "<p>Revised</p>", "employee_id": world.a.employee_id, "template_id": "tpl-2", "template_version": 1,
               "template_name": "Warning", "issue_date": "2026-02-02", "meta_json": {"k": 1}}
    response = await edit(world, row["id"], changed, user=world.a.admin_id)
    assert response.status_code == 200, response.text
    out = response.json()
    assert out["id"] == row["id"] and out["body_html"] == "<p>Revised</p>" and out["subject"] == "Warning" and out["letter_type"] == "warning"
    assert out["employee_id"] == world.a.employee_id and out["client_id"] is None            # the recipient was replaced, not merged
    assert (out["template_id"], out["template_version"], out["template_name"]) == ("tpl-2", 1, "Warning")
    assert out["issue_date"] == "2026-02-02" and json.loads(out["meta_json"]) == {"k": 1}
    assert out["updated_at"] and out["created_at"] == row["created_at"] and out["created_by_user_id"] == world.a.member_id
    assert out["storage_key"] == row["storage_key"]                                            # no file sent: the PDF stays
    events = await world.db.query("SELECT event_type, org_id, actor_id, entity_type, entity_id, payload_json FROM events WHERE id > ?", [before])
    assert [e["event_type"] for e in events] == ["letter.updated"]
    assert (events[0]["org_id"], events[0]["actor_id"], events[0]["entity_type"], events[0]["entity_id"]) == (world.a.org_id, world.a.admin_id, "letters", row["id"])
    assert json.loads(events[0]["payload_json"]) == {"letter_type": "warning", "pdf_replaced": False, "template_id": "tpl-2"}


async def test_an_edit_with_a_new_pdf_replaces_and_removes_the_old_one(world):
    row = (await save(world, COMPOSED)).json()
    old_key = row["storage_key"]
    assert old_key in world.storage.objects
    response = await edit(world, row["id"], {**COMPOSED, "body_html": "<p>v2</p>"}, pdf=b"%PDF-1.4 second")
    assert response.status_code == 200, response.text
    new_key = response.json()["storage_key"]
    assert new_key and new_key != old_key and old_key not in world.storage.objects
    assert world.storage.objects[new_key][0] == b"%PDF-1.4 second"
    download = await world.request("GET", url(world.a, f"/{row['id']}/pdf"), world.a.viewer_id)
    assert download.content == b"%PDF-1.4 second"
    event = await world.db.one("SELECT payload_json FROM events WHERE event_type = 'letter.updated' AND entity_id = ?", [row["id"]])
    assert json.loads(event["payload_json"])["pdf_replaced"] is True


async def test_an_edit_keeps_the_old_pdf_when_it_is_the_copy_on_an_employees_file(world):
    row = (await save(world, {**COMPOSED, "employee_id": world.a.employee_id, "candidate_name": "Asha"})).json()
    old_key = row["storage_key"]
    response = await edit(world, row["id"], {**COMPOSED, "employee_id": world.a.employee_id, "candidate_name": "Asha"}, pdf=b"%PDF-1.4 second")
    assert response.status_code == 200 and response.json()["storage_key"] != old_key
    assert old_key in world.storage.objects          # the employee's file still opens it


async def test_a_failed_edit_removes_the_pdf_it_uploaded_and_changes_nothing(world):
    row = (await save(world, COMPOSED)).json()
    before = set(world.storage.objects)
    response = await edit(world, row["id"], {**COMPOSED, "client_id": world.b.client_id}, pdf=b"%PDF-1.4 second")
    assert response.status_code == 404
    assert set(world.storage.objects) == before
    assert (await world.request("GET", url(world.a, f"/{row['id']}"), world.a.owner_id)).json()["storage_key"] == row["storage_key"]


async def test_an_edit_is_checked_before_anything_is_stored(world):
    row = (await save(world, COMPOSED)).json()
    before = set(world.storage.objects)
    too_long = await edit(world, row["id"], {**COMPOSED, "body_html": "a" * (LETTER_BODY_MAX_BYTES + 1)}, pdf=b"%PDF-1.4 second")
    empty = await edit(world, row["id"], COMPOSED, pdf=b"")
    assert too_long.status_code == empty.status_code == 422
    assert empty.json()["detail"] == "Letter PDF is empty" and too_long.json()["detail"].startswith("The letter is too long")
    assert set(world.storage.objects) == before
    assert (await edit(world, 999_999, COMPOSED)).status_code == 404
    assert await world.db.query("SELECT 1 FROM events WHERE event_type = 'letter.updated'") == []


async def test_an_edit_that_loses_a_race_with_a_delete_leaves_no_event(world):
    row = (await save(world, COMPOSED)).json()
    from app import domain
    await world.db.execute("DELETE FROM letters WHERE id = ?", [row["id"]])
    with pytest.raises(Exception) as caught:
        await domain.update_letter(world.db, world.a.org_id, row["id"], LetterPayload.model_validate({**BASE, **COMPOSED}), None)
    assert getattr(caught.value, "status_code", None) == 404
    assert await world.db.query("SELECT 1 FROM events WHERE event_type = 'letter.updated'") == []


# ---------------------------------------------------------------- deleting


@pytest.mark.parametrize("role, allowed", [("owner", True), ("admin", True), ("member", False), ("viewer", False), ("cashier", False)])
async def test_only_an_owner_or_admin_can_delete_a_letter_and_it_takes_the_pdf_with_it(world, role, allowed):
    row = (await save(world, {**COMPOSED, "client_id": world.a.client_id})).json()
    response = await world.request("DELETE", url(world.a, f"/{row['id']}"), world.a.user_for(role))
    assert response.status_code == (204 if allowed else 403), response.text
    assert (row["storage_key"] not in world.storage.objects) is allowed
    gone = await world.request("GET", url(world.a, f"/{row['id']}"), world.a.owner_id)
    assert gone.status_code == (404 if allowed else 200)
    deleted = await world.db.query("SELECT 1 FROM events WHERE event_type = 'letter.deleted' AND entity_id = ?", [row["id"]])
    assert bool(deleted) is allowed


async def delete_events_since(world, before: int) -> list[tuple[str, int]]:
    rows = await world.db.query("SELECT event_type, entity_id FROM events WHERE id > ? ORDER BY id", [before])
    return [(r["event_type"], r["entity_id"]) for r in rows]


async def last_event_id(world) -> int:
    return (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]


async def test_deleting_a_letter_keeps_the_pdf_while_the_employees_file_still_points_at_it(world):
    row = (await save(world, {**COMPOSED, "employee_id": world.a.employee_id, "candidate_name": "Asha"})).json()
    key = row["storage_key"]
    attachment = await world.db.one("SELECT id FROM attachments WHERE org_id = ? AND storage_key = ?", [world.a.org_id, key])
    assert attachment and key in world.storage.objects
    before = await last_event_id(world)
    response = await world.request("DELETE", url(world.a, f"/{row['id']}"), world.a.admin_id)
    assert response.status_code == 204, response.text
    assert (await world.request("GET", url(world.a, f"/{row['id']}"), world.a.owner_id)).status_code == 404
    assert key in world.storage.objects                          # the employee's copy still opens it
    opened = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/attachments/{attachment['id']}/content", world.a.viewer_id)
    assert opened.status_code == 200 and opened.content == PDF
    assert await delete_events_since(world, before) == [("letter.deleted", row["id"])]


async def test_deleting_a_letter_without_an_attachment_removes_the_pdf(world):
    row = (await save(world, {**COMPOSED, "client_id": world.a.client_id})).json()
    key = row["storage_key"]
    assert key in world.storage.objects
    assert await world.db.query("SELECT 1 FROM attachments WHERE org_id = ? AND storage_key = ?", [world.a.org_id, key]) == []
    before = await last_event_id(world)
    assert (await world.request("DELETE", url(world.a, f"/{row['id']}"), world.a.owner_id)).status_code == 204
    assert key not in world.storage.objects
    assert await delete_events_since(world, before) == [("letter.deleted", row["id"])]


async def test_another_organizations_attachment_with_the_same_key_does_not_keep_the_pdf(world):
    row = (await save(world, {**COMPOSED, "client_id": world.a.client_id})).json()
    key = row["storage_key"]
    await world.db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, storage_key) VALUES (?, 'employee', ?, 'x.pdf', 'application/pdf', 1, ?)",
        [world.b.org_id, world.b.employee_id, key])
    before = await last_event_id(world)
    assert (await world.request("DELETE", url(world.a, f"/{row['id']}"), world.a.owner_id)).status_code == 204
    assert key not in world.storage.objects                      # the guard is org-scoped: B's row is not A's reference
    assert await delete_events_since(world, before) == [("letter.deleted", row["id"])]


async def attachment_url(world, attachment_id: int, suffix: str = "") -> str:
    return f"/api/v1/organizations/{world.a.org_id}/attachments/{attachment_id}{suffix}"


async def test_deleting_the_employees_copy_keeps_the_pdf_a_saved_letter_still_points_at(world):
    row = (await save(world, {**COMPOSED, "employee_id": world.a.employee_id, "candidate_name": "Asha"})).json()
    key = row["storage_key"]
    attachment = await world.db.one("SELECT id FROM attachments WHERE org_id = ? AND storage_key = ?", [world.a.org_id, key])
    response = await world.request("DELETE", await attachment_url(world, attachment["id"]), world.a.admin_id)
    assert response.status_code == 204, response.text
    assert await world.db.query("SELECT 1 FROM attachments WHERE id = ?", [attachment["id"]]) == []   # the attachment row is gone
    assert key in world.storage.objects
    pdf = await world.request("GET", url(world.a, f"/{row['id']}/pdf"), world.a.viewer_id)
    assert pdf.status_code == 200 and pdf.content == PDF


async def test_deleting_an_unrelated_attachment_still_removes_its_object(world):
    key = f"{world.a.org_id}/files/unrelated.pdf"
    await world.storage.upload(key, b"%PDF-1.4 other", "application/pdf")
    await world.db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, storage_key) VALUES (?, 'employee', ?, 'o.pdf', 'application/pdf', 1, ?)",
        [world.a.org_id, world.a.employee_id, key])
    attachment = await world.db.one("SELECT id FROM attachments WHERE org_id = ? AND storage_key = ?", [world.a.org_id, key])
    assert (await world.request("DELETE", await attachment_url(world, attachment["id"]), world.a.admin_id)).status_code == 204
    assert key not in world.storage.objects


async def test_another_organizations_letter_with_the_same_key_does_not_keep_the_object(world):
    key = f"{world.a.org_id}/files/shared_key.pdf"
    await world.storage.upload(key, b"%PDF-1.4 other", "application/pdf")
    await world.db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, storage_key) VALUES (?, 'employee', ?, 'o.pdf', 'application/pdf', 1, ?)",
        [world.a.org_id, world.a.employee_id, key])
    await world.db.execute(
        "INSERT INTO letters (org_id, candidate_name, letter_type, issue_date, subject, storage_key) VALUES (?, 'B Letter', 'offer', '2026-01-01', 's', ?)",
        [world.b.org_id, key])
    attachment = await world.db.one("SELECT id FROM attachments WHERE org_id = ? AND storage_key = ?", [world.a.org_id, key])
    assert (await world.request("DELETE", await attachment_url(world, attachment["id"]), world.a.admin_id)).status_code == 204
    assert key not in world.storage.objects              # the guard is org-scoped: B's letter is not A's reference


async def test_a_saved_letter_has_no_expiry_it_stays_until_deleted(world):
    row = (await save(world, COMPOSED)).json()
    await world.db.execute("UPDATE letters SET created_at = '2000-01-01 00:00:00' WHERE id = ?", [row["id"]])
    assert (await world.request("GET", url(world.a, f"/{row['id']}"), world.a.viewer_id)).status_code == 200
    assert row["storage_key"] in world.storage.objects


# ---------------------------------------------------------------- events and migration


def test_the_letter_events_are_registered():
    assert {"letter.created", "letter.updated", "letter.deleted"} <= EVENT_TYPES


async def test_migration_43_adds_the_columns_once_and_keeps_existing_letters():
    db = FakeTursoClient()
    await migrate(db)
    versions = lambda: db.query("SELECT version FROM schema_migrations")
    assert 43 in {int(r["version"]) for r in await versions()}
    # Put the database back the way it was before migration 43: no new columns, no new indexes, an old letter in the table.
    for index in ("idx_letters_org_created", "idx_letters_org_employee", "idx_letters_org_client"):
        await db.execute(f"DROP INDEX {index}")
    for column in ("client_id", "body_html", "template_id", "template_version", "template_name", "updated_at"):
        await db.execute(f"ALTER TABLE letters DROP COLUMN {column}")
    await db.execute("INSERT INTO letters (org_id, employee_id, candidate_name, letter_type, issue_date, subject) VALUES (1, 5, 'Old', 'offer', '2025-01-01', 'Offer')")
    await db.execute("DELETE FROM schema_migrations WHERE version = 43")
    await migrate(db)
    row = await db.one("SELECT * FROM letters WHERE candidate_name = 'Old'")
    assert (row["body_html"], row["client_id"], row["template_id"], row["template_version"], row["template_name"], row["updated_at"]) == ("", None, None, None, None, None)
    assert row["employee_id"] == 5 and row["subject"] == "Offer"
    assert 43 in {int(r["version"]) for r in await versions()}
    # Running it again with the version row lost and every column already there is a no-op, not a failure.
    await db.execute("DELETE FROM schema_migrations WHERE version = 43")
    await migrate(db)
    assert (await db.one("SELECT COUNT(*) AS n FROM letters WHERE candidate_name = 'Old'"))["n"] == 1
    assert 43 in {int(r["version"]) for r in await versions()}
    indexes = {r["name"] for r in await db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'letters'")}
    assert {"idx_letters_org_created", "idx_letters_org_employee", "idx_letters_org_client"} <= indexes
    await db.close()
