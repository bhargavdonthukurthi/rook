"""Template categories (one default per kind and category), per-template usage counts, and per-customer default templates
(migration 41).

Categories: a template may carry a short `category`; the default is one per (kind, category), uncategorised templates share one slot
exactly as before. Usage: `GET /document-templates/usage` counts the documents started from each template. Customer defaults:
`GET|PUT /clients/{id}/template-defaults`, cleared when the template or the customer is deleted.
"""
from __future__ import annotations

import json

import pytest

from app import document_templates, migrations, tenant
from app.events import EVENT_TYPES
from test_document_templates import CANVAS, make, url


def client_url(org, client_id: int | None = None) -> str:
    return f"/api/v1/organizations/{org.org_id}/clients/{client_id or org.client_id}/template-defaults"


async def defaults_of(world, user=None, org=None, client_id=None) -> dict:
    org = org or world.a
    response = await world.request("GET", client_url(org, client_id), user or org.owner_id)
    assert response.status_code == 200, response.text
    return response.json()["defaults"]


async def set_client_default(world, kind, template_id, org=None, user=None, client_id=None):
    org = org or world.a
    return await world.request("PUT", client_url(org, client_id), user or org.owner_id, json={"kind": kind, "template_id": template_id})


async def default_flags(world, org=None) -> dict:
    org = org or world.a
    listing = (await world.request("GET", url(org), org.owner_id)).json()["data"]
    return {t["id"]: t["is_default"] for t in listing}


async def add_document(world, meta, org=None, status="draft", kind="invoice") -> None:
    org = org or world.a
    await world.db.execute("INSERT INTO documents (org_id, kind, status, meta_json) VALUES (?, ?, ?, ?)",
                           [org.org_id, kind, status, meta if isinstance(meta, str) else json.dumps(meta)])


async def client_events(world, org=None) -> list[dict]:
    org = org or world.a
    rows = await world.db.query(
        "SELECT event_type, entity_type, entity_id, payload_json FROM events WHERE org_id = ? AND event_type = 'client.template_default_set' ORDER BY id",
        [org.org_id])
    return [{"entity": (r["entity_type"], r["entity_id"]), "payload": json.loads(r["payload_json"])} for r in rows]


# ---------------------------------------------------------------- category on templates

async def test_a_category_roundtrips_and_defaults_to_null(world):
    plain = await make(world, name="Plain", kind="letter")
    offer = await make(world, name="Offer", kind="letter", category="offer-letter")
    assert plain["category"] is None and offer["category"] == "offer-letter"
    listing = {t["id"]: t["category"] for t in (await world.request("GET", url(world.a), world.a.viewer_id)).json()["data"]}
    assert listing[plain["id"]] is None and listing[offer["id"]] == "offer-letter"
    one = (await world.request("GET", url(world.a, "/" + offer["id"]), world.a.viewer_id)).json()
    assert one["category"] == "offer-letter"


@pytest.mark.parametrize("bad", ["", "has space", "dot.dot", "x" * 41, "café", "a/b"])
async def test_a_bad_category_is_refused(world, bad):
    response = await world.request("POST", url(world.a), world.a.owner_id,
                                   json={"kind": "letter", "name": "Bad", "schema": CANVAS, "category": bad})
    assert response.status_code == 422
    created = await make(world, kind="letter", name="Fine")
    update = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "category": bad})
    assert update.status_code == 422


async def test_a_category_of_40_characters_is_fine(world):
    created = await make(world, kind="letter", category="A_b-9" * 8)
    assert len(created["category"]) == 40


async def test_update_sets_changes_clears_and_keeps_the_category(world):
    created = await make(world, kind="letter", category="offer")
    kept = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "name": "Renamed"})
    assert kept.json()["category"] == "offer"                                    # omitted keeps
    moved = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 2, "category": "warning"})
    assert moved.json()["category"] == "warning" and moved.json()["version"] == 3
    cleared = await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 3, "category": None})
    assert cleared.json()["category"] is None


async def test_the_category_is_in_events_and_the_versions_get(world):
    created = await make(world, kind="letter", category="offer")
    await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": created["id"]})
    rows = await world.db.query(
        "SELECT event_type, payload_json FROM events WHERE org_id = ? AND event_type LIKE 'document_template.%' ORDER BY id", [world.a.org_id])
    payloads = {r["event_type"]: json.loads(r["payload_json"]) for r in rows}
    assert payloads["document_template.created"]["category"] == "offer"
    assert payloads["document_template.default_changed"]["category"] == "offer"
    version = (await world.request("GET", url(world.a, f"/{created['id']}/versions/1"), world.a.viewer_id)).json()
    assert version["category"] == "offer" and version["is_current"] is True


async def test_two_letter_defaults_with_different_categories_coexist(world):
    offer = await make(world, name="Offer", kind="letter", category="offer")
    warning = await make(world, name="Warning", kind="letter", category="warning")
    assert (await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": offer["id"]})).status_code == 200
    assert (await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": warning["id"]})).status_code == 200
    flags = await default_flags(world)
    assert flags[offer["id"]] is True and flags[warning["id"]] is True


async def test_a_default_is_unique_within_its_category(world):
    first = await make(world, name="One", kind="letter", category="offer")
    second = await make(world, name="Two", kind="letter", category="offer")
    other = await make(world, name="Other", kind="letter", category="warning")
    for template in (first, other, second):
        await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": template["id"]})
    flags = await default_flags(world)
    assert flags[first["id"]] is False and flags[second["id"]] is True and flags[other["id"]] is True


async def test_the_database_itself_refuses_two_defaults_in_one_category(world):
    await make(world, name="One", kind="letter", category="offer", is_default=True)
    await make(world, name="Two", kind="letter", category="warning", is_default=True)
    await make(world, name="Three", kind="letter", is_default=True)                # uncategorised
    with pytest.raises(Exception, match="UNIQUE"):
        await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, category, is_default) "
                               "VALUES (?, 'dup-1', 'letter', 'Dup', '{}', 'offer', 1)", [world.a.org_id])
    with pytest.raises(Exception, match="UNIQUE"):
        await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, is_default) "
                               "VALUES (?, 'dup-2', 'letter', 'Dup2', '{}', 1)", [world.a.org_id])
    await world.db.execute("INSERT INTO document_templates (org_id, id, kind, name, schema_json, category, is_default) "
                           "VALUES (?, 'ok-1', 'letter', 'Fine', '{}', 'other', 1)", [world.a.org_id])


async def test_creating_as_default_replaces_only_the_default_of_its_own_category(world):
    offer = await make(world, name="Offer", kind="letter", category="offer", is_default=True)
    plain = await make(world, name="Plain", kind="letter", is_default=True)
    offer2 = await make(world, name="Offer 2", kind="letter", category="offer", is_default=True)
    flags = await default_flags(world)
    assert flags[offer["id"]] is False and flags[offer2["id"]] is True and flags[plain["id"]] is True


async def test_an_uncategorised_template_behaves_exactly_as_before(world):
    first, second = await make(world, name="One"), await make(world, name="Two")
    categorised = await make(world, name="Cat", category="x")
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": categorised["id"]})
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": first["id"]})
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": second["id"]})
    flags = await default_flags(world)
    assert flags[first["id"]] is False and flags[second["id"]] is True and flags[categorised["id"]] is True
    cleared = await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": None})
    by_id = {t["id"]: t["is_default"] for t in cleared.json()["data"]}
    assert by_id[second["id"]] is False and by_id[categorised["id"]] is True       # clearing "no category" leaves a category's default alone


async def test_clearing_a_default_can_name_its_category(world):
    offer = await make(world, name="Offer", kind="letter", category="offer", is_default=True)
    plain = await make(world, name="Plain", kind="letter", is_default=True)
    await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": None, "category": "offer"})
    flags = await default_flags(world)
    assert flags[offer["id"]] is False and flags[plain["id"]] is True


async def test_an_explicit_category_must_be_the_templates_own(world):
    offer = await make(world, name="Offer", kind="letter", category="offer")
    plain = await make(world, name="Plain", kind="letter")
    mismatch = await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id,
                                   json={"template_id": offer["id"], "category": "warning"})
    assert mismatch.status_code == 422 and mismatch.json()["detail"] == document_templates.CATEGORY_MISMATCH == "This template is in another category"
    explicit_null = await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id,
                                        json={"template_id": offer["id"], "category": None})
    assert explicit_null.status_code == 422
    match = await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id,
                                json={"template_id": offer["id"], "category": "offer"})
    assert match.status_code == 200
    plain_ok = await world.request("PUT", url(world.a, "/defaults/letter"), world.a.owner_id, json={"template_id": plain["id"], "category": None})
    assert plain_ok.status_code == 200
    flags = await default_flags(world)
    assert flags[offer["id"]] is True and flags[plain["id"]] is True


async def test_moving_a_default_to_another_category_gives_up_the_default(world):
    offer = await make(world, name="Offer", kind="letter", category="offer", is_default=True)
    warning = await make(world, name="Warning", kind="letter", category="warning", is_default=True)
    moved = await world.request("PUT", url(world.a, "/" + offer["id"]), world.a.owner_id, json={"version": 1, "category": "warning"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["category"] == "warning" and moved.json()["is_default"] is False
    flags = await default_flags(world)
    assert flags[warning["id"]] is True


async def test_names_stay_unique_per_kind_across_categories(world):
    await make(world, name="Same", kind="letter", category="offer")
    dup = await world.request("POST", url(world.a), world.a.owner_id,
                              json={"kind": "letter", "name": "same", "schema": CANVAS, "category": "warning"})
    assert dup.status_code == 409 and document_templates.NAME_TAKEN in dup.text


async def test_defaults_per_category_are_per_organization(world):
    await make(world, world.a, name="A", kind="letter", category="offer", is_default=True)
    await make(world, world.b, name="B", kind="letter", category="offer", is_default=True)
    assert list((await default_flags(world, world.b)).values()).count(True) >= 1
    assert sum(1 for t in (await world.request("GET", url(world.a), world.a.owner_id)).json()["data"] if t["is_default"] and t["category"] == "offer") == 1


# ---------------------------------------------------------------- migration 41

async def _as_before_migration_41(world) -> None:
    await world.db.execute("DROP INDEX IF EXISTS uq_document_templates_default_category")
    await world.db.execute("ALTER TABLE document_templates DROP COLUMN category")
    await world.db.execute("DROP TABLE client_template_defaults")
    await world.db.execute("DROP INDEX IF EXISTS idx_client_template_defaults_template")
    await world.db.execute("CREATE UNIQUE INDEX uq_document_templates_default ON document_templates(org_id, kind) WHERE is_default = 1")
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 41")


async def _index_names(world) -> set[str]:
    return {r["name"] for r in await world.db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'document_templates'")}


async def test_migration_41_on_a_populated_database_keeps_every_row_and_is_idempotent(world):
    await make(world, world.a, id="q-def", name="Quote default", kind="quote", is_default=True)
    await make(world, world.a, id="i-def", name="Invoice default", kind="invoice", is_default=True)
    await make(world, world.a, id="l-1", name="Letter", kind="letter")
    await make(world, world.b, id="q-def", name="B quote default", kind="quote", is_default=True)
    await _as_before_migration_41(world)
    before = await world.db.query("SELECT org_id, id, kind, name, is_default, version, schema_json FROM document_templates ORDER BY org_id, id")
    assert "uq_document_templates_default" in await _index_names(world)

    await migrations.migrate(world.db)
    after = await world.db.query("SELECT org_id, id, kind, name, is_default, version, schema_json FROM document_templates ORDER BY org_id, id")
    assert after == before
    assert all(r["category"] is None for r in await world.db.query("SELECT category FROM document_templates"))
    names = await _index_names(world)
    assert "uq_document_templates_default" not in names and "uq_document_templates_default_category" in names
    assert (await world.db.one("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'client_template_defaults'"))["n"] == 1
    assert (await world.db.one("SELECT 1 AS n FROM schema_migrations WHERE version = 41")) is not None
    # the API works on the migrated data: the old default moves within its (uncategorised) slot, a categorised one coexists
    other = await make(world, world.a, name="Quote two", kind="quote")
    await world.request("PUT", url(world.a, "/defaults/quote"), world.a.owner_id, json={"template_id": other["id"]})
    cat = await make(world, world.a, name="Quote cat", kind="quote", category="vip", is_default=True)
    flags = await default_flags(world)
    assert flags["q-def"] is False and flags[other["id"]] is True and flags[cat["id"]] is True

    await world.db.execute("DELETE FROM schema_migrations WHERE version = 41")        # run it again: the column, index and table exist
    await migrations.migrate(world.db)
    assert await default_flags(world) == flags
    assert (await world.db.one("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 41"))["n"] == 1


async def test_migration_41_runs_when_the_column_already_exists(world):
    await world.db.execute("DROP INDEX IF EXISTS uq_document_templates_default_category")
    await world.db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default ON document_templates(org_id, kind) WHERE is_default = 1")
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 41")
    await migrations.migrate(world.db)                                               # category column is still there: tolerated
    assert "uq_document_templates_default_category" in await _index_names(world)


# ---------------------------------------------------------------- usage counts

def usage_url(org) -> str:
    return url(org, "/usage")


async def test_usage_counts_documents_per_template_and_omits_unused_and_unknown_ids(world):
    used, twice, unused = await make(world, name="Used"), await make(world, name="Twice", kind="invoice"), await make(world, name="Unused")
    await add_document(world, {"template_ref": used["id"]}, status="draft")
    await add_document(world, {"template_ref": twice["id"], "other": 1}, status="issued")
    await add_document(world, {"template_ref": twice["id"]}, status="void", kind="quote")
    await add_document(world, {"template_ref": "no-such-template"})
    await add_document(world, {"nothing": True})
    await add_document(world, "{}")
    await add_document(world, "this is not json")
    response = await world.request("GET", usage_url(world.a), world.a.viewer_id)
    assert response.status_code == 200, response.text
    assert response.json() == {"data": {used["id"]: 1, twice["id"]: 2}}
    assert unused["id"] not in response.json()["data"]


async def test_usage_is_empty_without_documents_and_the_route_is_not_read_as_a_template_id(world):
    body = (await world.request("GET", usage_url(world.a), world.a.owner_id)).json()
    assert body == {"data": {}}
    await make(world, id="usage", name="Named like the route")
    still = (await world.request("GET", usage_url(world.a), world.a.owner_id)).json()
    assert "data" in still                                                            # the aggregate, not the template called "usage"
    assert (await world.request("GET", url(world.a, "/usage"), world.a.owner_id)).json() == {"data": {}}


async def test_usage_is_isolated_between_organizations(world):
    mine = await make(world, world.a, id="shared-id", name="Mine")
    theirs = await make(world, world.b, id="shared-id", name="Theirs")
    await add_document(world, {"template_ref": mine["id"]}, org=world.a)
    await add_document(world, {"template_ref": mine["id"]}, org=world.a)
    await add_document(world, {"template_ref": theirs["id"]}, org=world.b)
    own_only = await make(world, world.a, id="only-a", name="Only A")
    await add_document(world, {"template_ref": "only-a"}, org=world.b)               # B's document points at A's template id: not B's template
    a = (await world.request("GET", usage_url(world.a), world.a.owner_id)).json()["data"]
    b = (await world.request("GET", usage_url(world.b), world.b.owner_id)).json()["data"]
    assert a == {"shared-id": 2} and b == {"shared-id": 1}
    assert own_only["id"] not in b


async def test_usage_follows_the_template_not_its_edits_or_deletion(world):
    created = await make(world, name="Studio")
    await add_document(world, {"template_ref": created["id"]})
    await world.request("PUT", url(world.a, "/" + created["id"]), world.a.owner_id, json={"version": 1, "name": "Renamed"})
    assert (await world.request("GET", usage_url(world.a), world.a.owner_id)).json()["data"] == {created["id"]: 1}
    await world.request("DELETE", url(world.a, "/" + created["id"]), world.a.owner_id)
    assert (await world.request("GET", usage_url(world.a), world.a.owner_id)).json()["data"] == {}


async def test_usage_is_one_aggregate_query(world):
    for i in range(4):
        template = await make(world, name=f"T{i}")
        await add_document(world, {"template_ref": template["id"]})
    statements: list[str] = []
    real = world.db.query

    async def spy(sql, args=()):
        statements.append(sql)
        return await real(sql, args)

    world.db.query = spy
    try:
        response = await world.request("GET", usage_url(world.a), world.a.owner_id)
    finally:
        world.db.query = real
    assert response.status_code == 200 and len(response.json()["data"]) == 4
    assert len([s for s in statements if "document_templates" in s or "documents" in s]) == 1


async def test_usage_is_readable_by_every_member_role_but_not_the_cashier(world):
    for uid in (world.a.owner_id, world.a.admin_id, world.a.member_id, world.a.viewer_id):
        assert (await world.request("GET", usage_url(world.a), uid)).status_code == 200
    assert (await world.request("GET", usage_url(world.a), world.a.cashier_id)).status_code == 403
    assert (await world.request("GET", usage_url(world.a), world.b.owner_id)).status_code in (403, 404)
    assert (await world.request("GET", usage_url(world.a), None)).status_code == 401


# ---------------------------------------------------------------- per-customer defaults

async def test_a_customer_starts_with_no_defaults(world):
    assert await defaults_of(world, world.a.viewer_id) == {"quote": None, "invoice": None, "letter": None}


async def test_set_replace_and_clear_a_customer_default(world):
    one, two = await make(world, name="One", kind="invoice"), await make(world, name="Two", kind="invoice")
    letter = await make(world, name="Letter", kind="letter")
    first = await set_client_default(world, "invoice", one["id"])
    assert first.status_code == 200, first.text
    assert first.json() == {"defaults": {"quote": None, "invoice": one["id"], "letter": None}}
    await set_client_default(world, "letter", letter["id"])
    replaced = await set_client_default(world, "invoice", two["id"])
    assert replaced.json()["defaults"] == {"quote": None, "invoice": two["id"], "letter": letter["id"]}
    cleared = await set_client_default(world, "invoice", None)
    assert cleared.json()["defaults"] == {"quote": None, "invoice": None, "letter": letter["id"]}
    rows = await world.db.query("SELECT kind, template_id FROM client_template_defaults WHERE org_id = ?", [world.a.org_id])
    assert rows == [{"kind": "letter", "template_id": letter["id"]}]


async def test_a_template_of_the_other_kind_is_refused(world):
    quote = await make(world, name="Quote", kind="quote")
    response = await set_client_default(world, "invoice", quote["id"])
    assert response.status_code == 422 and response.json()["detail"] == "This template is for the other document type"
    assert await defaults_of(world) == {"quote": None, "invoice": None, "letter": None}


async def test_a_missing_template_or_customer_is_a_404(world):
    assert (await set_client_default(world, "invoice", "no-such-template")).status_code == 404
    template = await make(world, name="Inv", kind="invoice")
    assert (await set_client_default(world, "invoice", template["id"], client_id=987654)).status_code == 404
    assert (await world.request("GET", client_url(world.a, 987654), world.a.owner_id)).status_code == 404


async def test_another_organizations_template_or_customer_cannot_be_used(world):
    theirs = await make(world, world.b, name="Theirs", kind="invoice")
    steal = await set_client_default(world, "invoice", theirs["id"])
    assert steal.status_code == 404
    mine = await make(world, world.a, name="Mine", kind="invoice")
    hijack = await set_client_default(world, "invoice", mine["id"], org=world.b, client_id=world.a.client_id)       # B's route, A's customer
    assert hijack.status_code == 404
    peek = await world.request("GET", client_url(world.b, world.a.client_id), world.b.owner_id)
    assert peek.status_code == 404
    assert await world.db.query("SELECT 1 FROM client_template_defaults") == []


async def test_the_same_template_and_customer_ids_in_two_organizations_keep_separate_defaults(world):
    a_tpl = await make(world, world.a, id="shared", name="A", kind="invoice")
    await make(world, world.b, id="shared", name="B", kind="invoice")
    await set_client_default(world, "invoice", a_tpl["id"])
    await world.db.execute("INSERT INTO client_template_defaults (org_id, client_id, kind, template_id) VALUES (?, ?, 'invoice', 'shared')",
                           [world.b.org_id, world.a.client_id])                      # same customer id, other organization: its own row
    assert (await defaults_of(world))["invoice"] == "shared"
    cleared = await set_client_default(world, "invoice", None)
    assert cleared.json()["defaults"]["invoice"] is None
    rows = await world.db.query("SELECT org_id FROM client_template_defaults")
    assert [r["org_id"] for r in rows] == [world.b.org_id]


async def test_roles_for_customer_defaults(world):
    template = await make(world, name="Inv", kind="invoice")
    body = {"kind": "invoice", "template_id": template["id"]}
    for uid in (world.a.owner_id, world.a.admin_id, world.a.member_id, world.a.viewer_id):
        assert (await world.request("GET", client_url(world.a), uid)).status_code == 200
    for uid in (world.a.member_id, world.a.viewer_id, world.a.cashier_id):
        assert (await world.request("PUT", client_url(world.a), uid, json=body)).status_code == 403
    assert (await world.request("GET", client_url(world.a), world.a.cashier_id)).status_code == 403
    assert (await world.request("PUT", client_url(world.a), world.a.admin_id, json=body)).status_code == 200
    assert (await world.request("PUT", client_url(world.a), world.a.owner_id, json={"kind": "invoice", "template_id": None})).status_code == 200


async def test_the_clients_module_must_be_on(world):
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'clients'", [world.a.org_id])
    assert (await world.request("GET", client_url(world.a), world.a.owner_id)).status_code == 403


async def test_bad_bodies_are_422(world):
    template = await make(world, name="Inv", kind="invoice")
    for body in ({"kind": "receipt", "template_id": template["id"]}, {"template_id": template["id"]}, {"kind": "invoice"},
                 {"kind": "invoice", "template_id": template["id"], "client_id": 5}, {"kind": "invoice", "template_id": "bad id!"}):
        assert (await world.request("PUT", client_url(world.a), world.a.owner_id, json=body)).status_code == 422, body


async def test_deleting_a_template_clears_every_customer_default_pointing_to_it(world):
    doomed, kept = await make(world, name="Doomed", kind="invoice"), await make(world, name="Kept", kind="invoice")
    other_client = (await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.owner_id, json={"name": "Second"})).json()["id"]
    await set_client_default(world, "invoice", doomed["id"])
    await set_client_default(world, "invoice", doomed["id"], client_id=other_client)
    await set_client_default(world, "quote", (await make(world, name="Q", kind="quote"))["id"], client_id=other_client)
    b_template = await make(world, world.b, id=doomed["id"], name="Same id elsewhere", kind="invoice")
    await set_client_default(world, "invoice", b_template["id"], org=world.b, client_id=world.b.client_id)
    assert (await world.request("DELETE", url(world.a, "/" + doomed["id"]), world.a.owner_id)).status_code == 204
    assert (await defaults_of(world))["invoice"] is None
    assert (await defaults_of(world, client_id=other_client))["invoice"] is None
    assert (await defaults_of(world, client_id=other_client))["quote"] is not None
    assert (await defaults_of(world, org=world.b, client_id=world.b.client_id))["invoice"] == b_template["id"]
    assert kept["id"]


async def test_a_refused_template_delete_keeps_the_customer_defaults(world):
    template = await make(world, name="Inv", kind="invoice")
    await set_client_default(world, "invoice", template["id"])
    stale = await world.request("DELETE", url(world.a, "/" + template["id"]) + "?version=9", world.a.owner_id)
    assert stale.status_code == 409
    assert (await defaults_of(world))["invoice"] == template["id"]


async def test_deleting_a_customer_removes_its_defaults(world):
    created = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.owner_id, json={"name": "Temp"})
    client_id = created.json()["id"]
    template = await make(world, name="Inv", kind="invoice")
    await set_client_default(world, "invoice", template["id"], client_id=client_id)
    await set_client_default(world, "invoice", template["id"])                         # another customer keeps theirs
    gone = await world.request("DELETE", f"/api/v1/organizations/{world.a.org_id}/clients/{client_id}", world.a.owner_id)
    assert gone.status_code == 204
    rows = await world.db.query("SELECT client_id FROM client_template_defaults WHERE org_id = ?", [world.a.org_id])
    assert [r["client_id"] for r in rows] == [world.a.client_id]


async def test_a_refused_customer_delete_keeps_the_defaults(world):
    created = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.owner_id, json={"name": "Walk"})
    client_id = created.json()["id"]
    await world.db.execute("UPDATE clients SET meta_json = '{\"walk_in\": true}' WHERE org_id = ? AND id = ?", [world.a.org_id, client_id])
    template = await make(world, name="Inv", kind="invoice")
    await set_client_default(world, "invoice", template["id"], client_id=client_id)
    refused = await world.request("DELETE", f"/api/v1/organizations/{world.a.org_id}/clients/{client_id}", world.a.owner_id)
    assert refused.status_code == 409
    assert (await defaults_of(world, client_id=client_id))["invoice"] == template["id"]


async def test_setting_and_clearing_write_one_event_with_ids_only(world):
    template = await make(world, name="Inv", kind="invoice")
    await set_client_default(world, "invoice", template["id"])
    await set_client_default(world, "invoice", None)
    await set_client_default(world, "invoice", None)                                  # nothing to clear: no event
    events = await client_events(world)
    assert len(events) == 2
    assert events[0]["entity"] == ("clients", world.a.client_id)
    assert events[0]["payload"] == {"client_id": world.a.client_id, "kind": "invoice", "template_id": template["id"]}
    assert events[1]["payload"] == {"client_id": world.a.client_id, "kind": "invoice", "template_id": None}
    assert "client.template_default_set" in EVENT_TYPES
    assert await client_events(world, world.b) == []


async def test_a_failed_set_writes_no_event(world):
    quote = await make(world, name="Quote", kind="quote")
    await set_client_default(world, "invoice", quote["id"])                           # 422
    await set_client_default(world, "invoice", "missing")                             # 404
    assert await client_events(world) == []


async def test_the_customer_default_is_guarded_in_sql_against_a_template_deleted_in_between(world, monkeypatch):
    template = await make(world, name="Inv", kind="invoice")
    real = world.db.atomic_batch

    async def template_vanishes_first(statements):
        await world.db.execute("DELETE FROM document_templates WHERE org_id = ? AND id = ?", [world.a.org_id, template["id"]])
        return await real(statements)

    monkeypatch.setattr(world.db, "atomic_batch", template_vanishes_first)
    response = await set_client_default(world, "invoice", template["id"])
    assert response.status_code == 404
    assert await world.db.query("SELECT 1 FROM client_template_defaults") == [] and await client_events(world) == []


async def test_customer_defaults_are_in_the_export_and_the_purge_list(world):
    template = await make(world, name="Inv", kind="invoice")
    await set_client_default(world, "invoice", template["id"])
    await make(world, world.b, name="B inv", kind="invoice")
    export = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/export", world.a.owner_id)
    assert export.status_code == 200
    rows = export.json()["client_template_defaults"]
    assert [(r["org_id"], r["kind"], r["template_id"]) for r in rows] == [(world.a.org_id, "invoice", template["id"])]
    assert "client_template_defaults" in tenant.ORG_TABLES
