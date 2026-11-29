"""Explicit atomic commits for payroll-sized units of work."""

import json

import httpx
import pytest

from app.events import LAST_INSERT, Latest, UnitOfWork
from app.migrations import migrate
from app.settings import Settings
from app.turso import TursoPipelineClient
from fake_turso import FakeTursoClient


async def _db(transactional: bool) -> FakeTursoClient:
    db = FakeTursoClient(transactional=transactional)
    await migrate(db)
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    return db


@pytest.mark.parametrize("transactional", [False, True])
async def test_explicit_atomic_uow_rolls_back_steps_and_events(transactional):
    db = await _db(transactional)
    try:
        uow = UnitOfWork(db, 1)
        uow.add("INSERT INTO clients (id, org_id, name) VALUES (700, 1, 'temporary')")
        uow.add("INSERT INTO clients (id, org_id, name) VALUES (700, 1, 'duplicate')")
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))

        with pytest.raises(Exception, match="UNIQUE constraint failed"):
            await uow.commit(atomic=True)

        assert await db.query("SELECT id FROM clients WHERE id = 700") == []
        assert await db.query("SELECT id FROM events WHERE org_id = 1") == []
        assert db.transactional_batches is transactional
    finally:
        await db.close()


@pytest.mark.parametrize("transactional", [False, True])
async def test_explicit_atomic_uow_returns_step_ids_and_resolves_latest_references(transactional):
    db = await _db(transactional)
    try:
        await db.execute("INSERT INTO clients (id, org_id, name) VALUES (900, 1, 'existing')")
        uow = UnitOfWork(db, 1)
        project_step = uow.add("INSERT INTO projects (org_id, name, start_date) VALUES (1, 'New', '2026-01-01')")
        uow.add("UPDATE projects SET tagline = 'linked' WHERE id = ?", [LAST_INSERT])
        client_step = uow.add("INSERT INTO clients (org_id, name) VALUES (1, 'New client')")
        uow.event("project.created", entity_type="projects", entity_id=Latest("projects"))
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))

        results = await uow.commit(atomic=True)

        assert len(results) == 3
        assert [result.affected_rows for result in results] == [1, 1, 1]
        assert results[project_step].last_insert_id is not None
        assert results[client_step].last_insert_id is not None
        assert await db.one("SELECT tagline FROM projects WHERE id = ?", [results[project_step].last_insert_id]) == {"tagline": "linked"}
        recorded = await db.query("SELECT event_type, entity_id FROM events WHERE org_id = 1 ORDER BY id")
        assert recorded == [
            {"event_type": "project.created", "entity_id": results[project_step].last_insert_id},
            {"event_type": "client.created", "entity_id": results[client_step].last_insert_id},
        ]
        assert db.transactional_batches is transactional
    finally:
        await db.close()


@pytest.mark.parametrize("transactional", [False, True])
async def test_explicit_atomic_batch_uses_hrana_transaction_even_for_one_statement(transactional):
    seen = []

    def respond(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append(body)
        return httpx.Response(200, json={"results": [
            {"type": "ok", "response": {"type": "batch", "result": {
                "step_results": [{}, {"affected_row_count": 1, "last_insert_rowid": "17"}, {}, None],
                "step_errors": [None] * 4,
            }}},
            {"type": "ok", "response": {"type": "close"}},
        ]})

    http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    client = TursoPipelineClient(Settings(_env_file=None, turso_url="https://db.example", turso_auth_token="tok",
                                          turso_transactional_batches=transactional), client=http)
    try:
        results = await client.atomic_batch([("INSERT INTO t (a) VALUES (?)", [3])])
        assert [(result.affected_rows, result.last_insert_id) for result in results] == [(1, 17)]
        assert client.transactional_batches is transactional
        requests = seen[0]["requests"]
        assert [request["type"] for request in requests] == ["batch", "close"]
        steps = requests[0]["batch"]["steps"]
        assert [step["stmt"]["sql"] for step in steps] == ["BEGIN", "INSERT INTO t (a) VALUES (?)", "COMMIT", "ROLLBACK"]
        assert steps[1]["condition"] == {"type": "ok", "step": 0}
        assert steps[2]["condition"] == {"type": "ok", "step": 1}
        assert steps[3]["condition"] == {"type": "not", "cond": {"type": "ok", "step": 2}}
    finally:
        await http.aclose()


@pytest.mark.parametrize("transactional", [False, True])
async def test_explicit_atomic_uow_rolls_back_when_event_insert_fails(transactional):
    db = await _db(transactional)
    try:
        await db.execute("""CREATE TRIGGER fail_test_event BEFORE INSERT ON events
            WHEN NEW.event_type = 'client.updated'
            BEGIN SELECT RAISE(ABORT, 'injected event failure'); END""")
        uow = UnitOfWork(db, 1)
        uow.add("INSERT INTO clients (id, org_id, name) VALUES (700, 1, 'temporary')")
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))
        uow.event("client.updated", entity_type="clients", entity_id=Latest("clients"))

        with pytest.raises(Exception, match="injected event failure"):
            await uow.commit(atomic=True)

        assert await db.query("SELECT id FROM clients WHERE id = 700") == []
        assert await db.query("SELECT id FROM events WHERE org_id = 1") == []
        assert db.transactional_batches is transactional
    finally:
        await db.close()
