"""The event mechanism itself (ARCHITECTURE.md §7.2, §10.2): schema, unit of work, atomicity, actors, auth events."""
from __future__ import annotations

import json

import bcrypt
import pytest

from app import domain, events
from app.events import LAST_INSERT, Actor, Latest, UnitOfWork
from app.schemas import ClientPayload
from fake_turso import FakeTursoClient


async def _events(db, since: int = 0):
    return await db.query("SELECT * FROM events WHERE id > ? ORDER BY id", [since])


async def _fresh(db, transactional: bool):
    db._conn.close()
    db = FakeTursoClient(transactional=transactional)
    from app.migrations import migrate
    await migrate(db)
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    return db


# ---------------------------------------------------------------- schema (migration 12)

async def test_events_table_has_the_v2_envelope(db):
    columns = {row["name"] for row in await db.query("PRAGMA table_info(events)")}
    assert {"event_version", "actor_type", "actor_id", "idempotency_key", "correlation_id"} <= columns


async def test_consumer_cursor_table_and_indexes_exist(db):
    assert {row["name"] for row in await db.query("PRAGMA table_info(event_consumers)")} >= {"consumer", "last_event_id"}
    indexes = {row["name"] for row in await db.query("SELECT name FROM sqlite_master WHERE type = 'index'")}
    assert {"idx_events_type_id", "idx_events_entity"} <= indexes


# ---------------------------------------------------------------- unit of work

@pytest.mark.parametrize("transactional", [False, True], ids=["sequential", "transactional"])
async def test_latest_resolves_each_tables_own_newest_row_even_after_later_inserts(db, transactional):
    db = await _fresh(db, transactional)
    await db.execute("INSERT INTO clients (id, org_id, name) VALUES (900, 1, 'pre-existing')")
    uow = UnitOfWork(db, 1)
    project_step = uow.add("INSERT INTO projects (org_id, name, start_date) VALUES (1, 'P', '2026-01-01')")
    client_step = uow.add("INSERT INTO clients (org_id, name) VALUES (1, 'C')")   # a later insert into another table
    uow.event("project.created", entity_type="projects", entity_id=Latest("projects"))
    uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))
    results = await uow.commit()

    recorded = await _events(db)
    assert recorded[0]["entity_id"] == results[project_step].last_insert_id
    assert recorded[1]["entity_id"] == results[client_step].last_insert_id
    assert recorded[1]["entity_id"] != 900


@pytest.mark.parametrize("transactional", [False, True], ids=["sequential", "transactional"])
async def test_last_insert_links_a_follow_up_statement_to_the_row_just_inserted(db, transactional):
    db = await _fresh(db, transactional)
    await db.execute("INSERT INTO clients (id, org_id, name) VALUES (500, 1, 'old')")
    uow = UnitOfWork(db, 1)
    uow.add("INSERT INTO projects (org_id, name, start_date) VALUES (1, 'P', '2026-01-01')")
    uow.add("UPDATE projects SET client_id = 500, tagline = 'n' WHERE id = ?", [LAST_INSERT])
    results = await uow.commit()
    row = await db.one("SELECT tagline FROM projects WHERE id = ?", [results[0].last_insert_id])
    assert row["tagline"] == "n"


async def test_unknown_event_types_are_rejected_at_emission(db):
    uow = UnitOfWork(db, 1)
    with pytest.raises(ValueError, match="EVENT_TYPES"):
        uow.event("client.exploded")


# ---------------------------------------------------------------- atomicity

class _BrokenEvents:
    """Makes the event INSERT fail, to prove what happens to the change it belongs with."""
    def __init__(self, monkeypatch):
        monkeypatch.setattr(events, "_EVENT_SQL", "INSERT INTO no_such_events_table VALUES ({entity}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")


async def test_with_transactional_batches_a_failing_event_rolls_back_the_change(db, monkeypatch):
    db = await _fresh(db, transactional=True)
    _BrokenEvents(monkeypatch)
    with pytest.raises(Exception):
        await domain.save_client(db, 1, ClientPayload.model_validate({"name": "Ghost"}))
    assert await db.query("SELECT id FROM clients") == []


async def test_with_transactional_batches_a_failing_step_rolls_back_the_earlier_steps(db):
    db = await _fresh(db, transactional=True)
    uow = UnitOfWork(db, 1)
    uow.add("INSERT INTO clients (org_id, name) VALUES (1, 'kept')")
    uow.add("INSERT INTO no_such_table VALUES (1)")
    uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))
    with pytest.raises(Exception):
        await uow.commit()
    assert await db.query("SELECT id FROM clients") == []
    assert await db.query("SELECT id FROM events") == []


async def test_without_transactional_batches_the_change_survives_but_a_failed_step_stops_the_rest(db, monkeypatch):
    db = await _fresh(db, transactional=False)
    uow = UnitOfWork(db, 1)
    uow.add("INSERT INTO clients (org_id, name) VALUES (1, 'first')")
    uow.add("INSERT INTO no_such_table VALUES (1)")
    uow.add("INSERT INTO clients (org_id, name) VALUES (1, 'never runs')")
    with pytest.raises(Exception):
        await uow.commit()
    assert [r["name"] for r in await db.query("SELECT name FROM clients")] == ["first"]   # today's behaviour, preserved


async def test_a_successful_change_and_its_event_commit_together(db):
    db = await _fresh(db, transactional=True)
    client = await domain.save_client(db, 1, ClientPayload.model_validate({"name": "Acme Ltd"}))
    recorded = await _events(db)
    assert [(e["event_type"], e["entity_type"], e["entity_id"], e["org_id"]) for e in recorded] == [("client.created", "clients", client["id"], 1)]


# ---------------------------------------------------------------- actors

async def test_direct_domain_calls_are_attributed_to_the_system(db):
    events.set_actor(None)
    await db.execute("INSERT OR IGNORE INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    await domain.save_client(db, 1, ClientPayload.model_validate({"name": "By system"}))
    event = (await _events(db))[-1]
    assert event["actor_type"] == "system" and event["actor_id"] is None and event["created_by_user_id"] is None


async def test_an_explicit_actor_is_recorded_on_every_event(db):
    await db.execute("INSERT OR IGNORE INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    events.set_actor(Actor(user_id=42, actor_type="agent", ip_address="198.51.100.9", user_agent="tool/1", correlation_id="abc123"))
    try:
        await domain.save_client(db, 1, ClientPayload.model_validate({"name": "By agent"}))
    finally:
        events.set_actor(None)
    event = (await _events(db))[-1]
    assert (event["actor_type"], event["actor_id"], event["ip_address"], event["user_agent"], event["correlation_id"]) == \
        ("agent", 42, "198.51.100.9", "tool/1", "abc123")
    assert event["created_by_user_id"] is None   # the legacy column stays "the human user", never an agent


async def test_an_http_request_stamps_ip_agent_and_a_shared_correlation_id(world):
    a = world.a
    base = f"/api/v1/organizations/{a.org_id}"
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    response = await world.request("POST", base + "/clients", a.member_id, json={"name": "Correlated"},
                                   headers={"x-request-id": "req-123", "user-agent": "rook-tests"})
    assert response.status_code == 200
    (event,) = await _events(world.db, before)
    assert event["correlation_id"] == "req-123" and event["user_agent"] == "rook-tests" and event["ip_address"]


# ---------------------------------------------------------------- payload hygiene

async def test_event_payloads_never_carry_secrets(world):
    a = world.a
    base = f"/api/v1/organizations/{a.org_id}/members"
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await world.request("POST", base, a.owner_id, json={"display_name": "New", "email": "secret.test@example.com",
                                                        "role": "member", "password": "SuperSecret123!", "create_hr_employee": False})
    await world.request("PUT", f"{base}/{a.viewer_id}/password", a.owner_id, json={"password": "AnotherSecret123!"})
    dump = json.dumps([dict(e) for e in await _events(world.db, before)])
    assert "SuperSecret123!" not in dump and "AnotherSecret123!" not in dump and "secret.test@example.com" not in dump


async def test_employee_events_carry_no_pii(world):
    a = world.a
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await world.request("POST", f"/api/v1/organizations/{a.org_id}/employees", a.member_id,
                        json={"name": "Jane Roe", "joining_date": "2026-01-01", "national_id": "784-1999-1234567-1",
                              "passport_number": "P1234567", "salary": 9000})
    dump = json.dumps([dict(e) for e in await _events(world.db, before)])
    for value in ("Jane Roe", "784-1999", "P1234567", "9000"):
        assert value not in dump


# ---------------------------------------------------------------- authentication events

async def test_login_refresh_and_logout_are_recorded(world):
    password_hash = bcrypt.hashpw(b"correct horse", bcrypt.gensalt()).decode()
    await world.db.execute("UPDATE users SET password_hash = ? WHERE id = ?", [password_hash, world.a.owner_id])
    email = (await world.db.one("SELECT email FROM users WHERE id = ?", [world.a.owner_id]))["email"]

    bad = await world.request("POST", "/api/v1/auth/login", None, json={"email": email, "password": "wrong"})
    assert bad.status_code == 401
    good = await world.request("POST", "/api/v1/auth/login", None, json={"email": email, "password": "correct horse"})
    assert good.status_code == 200
    tokens = good.json()["tokens"]

    refreshed = await world.request("POST", "/api/v1/auth/refresh", None,
                                    json={"session_id": tokens["session_id"], "refresh_token": tokens["refresh_token"]})
    assert refreshed.status_code == 200
    new_tokens = refreshed.json()["tokens"]
    headers = {"Authorization": f"Bearer {new_tokens['access_token']}"}
    out = await world.client.request("POST", "/api/v1/auth/logout", headers=headers, json={"session_id": new_tokens["session_id"]})
    assert out.status_code == 204

    types = [e["event_type"] for e in await _events(world.db)]
    for expected in ("auth.login_failed", "auth.login_success", "auth.token_refreshed", "auth.logout"):
        assert expected in types
    logout = next(e for e in await _events(world.db) if e["event_type"] == "auth.logout")
    assert logout["created_by_user_id"] == world.a.owner_id


# ---------------------------------------------------------------- list_events still reads the new rows

async def test_the_audit_log_endpoint_returns_events_with_the_new_fields(world):
    a = world.a
    await world.request("POST", f"/api/v1/organizations/{a.org_id}/clients", a.member_id, json={"name": "Visible"})
    response = await world.request("GET", f"/api/v1/organizations/{a.org_id}/events?event_type=client.created", a.admin_id)
    assert response.status_code == 200
    row = response.json()[0]
    assert row["event_type"] == "client.created" and row["actor_type"] == "user" and row["actor_id"] == a.member_id
