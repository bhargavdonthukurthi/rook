"""The customer's tax registration number (clients.tax_id, migration 42): saved, trimmed, capped at 50 characters, returned by every client
read, kept by an update that does not send it, isolated per organization, readable by the counter roles, and present in the organization
export. The document PDF prints it next to the organization's own tax number (docs/document-engine-spec.md); this file tests the data."""
from __future__ import annotations

import pytest

from app.migrations import migrate
from fake_turso import FakeTursoClient


def clients_url(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/clients"


async def create(world, org=None, **body):
    org = org or world.a
    return await world.request("POST", clients_url(org), org.owner_id, json={"name": "Tax Co", **body})


async def test_a_client_is_saved_with_a_trimmed_tax_id_and_returns_it(world):
    created = await create(world, tax_id="  29ABCDE1234F1Z5  ")
    assert created.status_code == 200, created.text
    assert created.json()["tax_id"] == "29ABCDE1234F1Z5"
    listed = (await world.request("GET", clients_url(world.a), world.a.owner_id)).json()
    assert next(c for c in listed if c["id"] == created.json()["id"])["tax_id"] == "29ABCDE1234F1Z5"


async def test_a_client_without_a_tax_id_returns_an_empty_string(world):
    created = await create(world)
    assert created.status_code == 200 and created.json()["tax_id"] == ""
    # The seeded clients (created before the feature) read the same way.
    seeded = (await world.request("GET", clients_url(world.a), world.a.owner_id)).json()
    assert all(isinstance(c["tax_id"], str) for c in seeded)


async def test_tax_id_is_limited_to_50_characters_after_trimming(world):
    assert (await create(world, tax_id="X" * 50)).status_code == 200
    assert (await create(world, tax_id="  " + "X" * 50 + "  ")).status_code == 200      # padding does not count
    assert (await create(world, tax_id="X" * 51)).status_code == 422
    assert (await create(world, tax_id=123)).status_code == 422


async def test_an_update_changes_clears_and_keeps_the_tax_id(world):
    a = world.a
    url = f"{clients_url(a)}/{a.client_id}"
    first = await world.request("PUT", url, a.owner_id, json={"name": "A Client", "tax_id": "TRN-1"})
    assert first.status_code == 200 and first.json()["tax_id"] == "TRN-1"
    # A payload that does not send the key (an older client sending the record back) leaves it alone.
    kept = await world.request("PUT", url, a.owner_id, json={"name": "A Client renamed"})
    assert kept.status_code == 200 and kept.json()["tax_id"] == "TRN-1" and kept.json()["name"] == "A Client renamed"
    changed = await world.request("PUT", url, a.owner_id, json={"name": "A Client renamed", "tax_id": " TRN-2 "})
    assert changed.json()["tax_id"] == "TRN-2"
    cleared = await world.request("PUT", url, a.owner_id, json={"name": "A Client renamed", "tax_id": ""})
    assert cleared.status_code == 200 and cleared.json()["tax_id"] == ""


async def test_tax_ids_do_not_cross_organizations(world):
    a, b = world.a, world.b
    mine = (await create(world, a, tax_id="A-ONLY-1")).json()
    theirs = (await create(world, b, tax_id="B-ONLY-1")).json()
    a_list = (await world.request("GET", clients_url(a), a.owner_id)).json()
    b_list = (await world.request("GET", clients_url(b), b.owner_id)).json()
    assert "B-ONLY-1" not in {c["tax_id"] for c in a_list} and "A-ONLY-1" not in {c["tax_id"] for c in b_list}
    # Organization A cannot update organization B's client through its own URL, and B's value is untouched.
    crossed = await world.request("PUT", f"{clients_url(a)}/{theirs['id']}", a.owner_id, json={"name": "x", "tax_id": "HIJACK"})
    assert crossed.status_code == 404
    assert (await world.db.one("SELECT tax_id FROM clients WHERE id = ?", [theirs["id"]]))["tax_id"] == "B-ONLY-1"
    assert (await world.db.one("SELECT tax_id FROM clients WHERE id = ?", [mine["id"]]))["tax_id"] == "A-ONLY-1"


@pytest.mark.parametrize("role", ["owner", "admin", "member", "viewer", "cashier"])
async def test_every_member_who_reads_clients_sees_the_tax_id(world, role):
    a = world.a
    await world.request("PUT", f"{clients_url(a)}/{a.client_id}", a.owner_id, json={"name": "A Client", "tax_id": "SEEN-1"})
    response = await world.request("GET", clients_url(a), a.user_for(role))
    assert response.status_code == 200, role
    assert next(c for c in response.json() if c["id"] == a.client_id)["tax_id"] == "SEEN-1"


@pytest.mark.parametrize("role", ["viewer", "cashier"])
async def test_read_only_roles_cannot_write_a_tax_id(world, role):
    a = world.a
    response = await world.request("PUT", f"{clients_url(a)}/{a.client_id}", a.user_for(role), json={"name": "A Client", "tax_id": "NOPE"})
    assert response.status_code == 403
    assert (await world.db.one("SELECT tax_id FROM clients WHERE id = ?", [a.client_id]))["tax_id"] != "NOPE"


async def test_the_organization_export_carries_the_tax_id(world):
    a = world.a
    await world.request("PUT", f"{clients_url(a)}/{a.client_id}", a.owner_id, json={"name": "A Client", "tax_id": "EXPORTED-1"})
    body = (await world.request("GET", f"/api/v1/organizations/{a.org_id}/export", a.owner_id)).json()
    assert "EXPORTED-1" in {c.get("tax_id") for c in body["clients"]}


async def test_the_create_and_update_events_are_written(world):
    created = (await create(world, tax_id="EV-1")).json()
    await world.request("PUT", f"{clients_url(world.a)}/{created['id']}", world.a.owner_id, json={"name": "Tax Co", "tax_id": "EV-2"})
    types = [r["event_type"] for r in await world.db.query("SELECT event_type FROM events WHERE entity_type = 'clients' AND entity_id = ?", [created["id"]])]
    assert types == ["client.created", "client.updated"]


async def test_migration_42_adds_the_column_once_and_keeps_existing_rows():
    db = FakeTursoClient()
    await migrate(db)
    await db.execute("INSERT INTO clients (org_id, name) VALUES (1, 'Old')")
    assert (await db.one("SELECT tax_id FROM clients WHERE name = 'Old'"))["tax_id"] == ""
    assert 42 in {int(r["version"]) for r in await db.query("SELECT version FROM schema_migrations")}
    # Re-running (the version row lost, the column already there) is a no-op, not a failure.
    await db.execute("DELETE FROM schema_migrations WHERE version = 42")
    await migrate(db)
    assert (await db.one("SELECT tax_id FROM clients WHERE name = 'Old'"))["tax_id"] == ""
    assert 42 in {int(r["version"]) for r in await db.query("SELECT version FROM schema_migrations")}
    await db.close()
