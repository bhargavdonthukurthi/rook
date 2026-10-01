"""Behaviour that only a real libSQL server can prove: the sqlite fake is not the Turso protocol.

Skipped unless ROOK_TEST_LIBSQL_URL points at a throwaway local server (see tests/conftest.py):

    docker run -d -p 8081:8080 ghcr.io/tursodatabase/libsql-server:latest
    ROOK_TEST_LIBSQL_URL=http://127.0.0.1:8081 python -m pytest tests/test_libsql_integration.py
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

import pytest

from app import backup
from app.events import UnitOfWork
from app.migrations import migrate
from conftest import LIBSQL_URL, _wipe

pytestmark = pytest.mark.skipif(not LIBSQL_URL, reason="needs ROOK_TEST_LIBSQL_URL (a local libSQL server)")

NOW = datetime(2026, 6, 1, 9, 0, tzinfo=timezone.utc)
KEY = "A" * 43 + "="     # replaced below with a real Fernet key


@pytest.fixture
def fernet_key() -> str:
    from cryptography.fernet import Fernet
    return Fernet.generate_key().decode()


async def _seed_draft(db) -> int:
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    return (await db.execute(
        "INSERT INTO notification_drafts (org_id, kind, title, status, dedupe_key) VALUES (1, 'invoice_reminder', 't', 'pending', 'k')")).last_insert_id


async def _decide(db, draft_id: int) -> int:
    uow = UnitOfWork(db, 1)
    uow.add("UPDATE notification_drafts SET status = 'approved' WHERE id = ? AND status = 'pending'", [draft_id])
    uow.event("notification_draft.approved", entity_type="notification_drafts", entity_id=draft_id, only_if_last_step_changed=True)
    return (await uow.commit())[0].affected_rows


async def test_a_guarded_event_is_written_only_when_the_update_changed_a_row(db):
    draft_id = await _seed_draft(db)
    assert await _decide(db, draft_id) == 1
    assert await _decide(db, draft_id) == 0                      # already approved: the update changes nothing
    events = await db.query("SELECT * FROM events WHERE event_type = 'notification_draft.approved'")
    assert len(events) == 1 and events[0]["entity_id"] == draft_id


async def test_detector_events_are_deduplicated_by_the_unique_index(db):
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    sql = ("INSERT OR IGNORE INTO events (org_id, event_type, event_version, entity_type, entity_id, payload_json, actor_type, idempotency_key) "
           "VALUES (1, 'invoice.overdue', 1, 'documents', 5, '{}', 'system', 'invoice.overdue:5:7')")
    first, second = await db.execute(sql), await db.execute(sql)
    assert (first.affected_rows, second.affected_rows) == (1, 0)
    assert (await db.one("SELECT COUNT(*) AS n FROM events"))["n"] == 1


async def test_a_binary_column_survives_the_round_trip(db):
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')")
    await db.execute("INSERT INTO attachments (org_id, owner_type, owner_id, filename, bytes) VALUES (1, 'employee', 1, 'a.bin', ?)", [bytes(range(256))])
    assert (await db.one("SELECT bytes FROM attachments"))["bytes"] == bytes(range(256))


async def test_a_backup_taken_in_one_snapshot_restores_into_a_clean_database(db, fernet_key):
    await _seed_draft(db)
    await db.execute("INSERT INTO attachments (org_id, owner_type, owner_id, filename, bytes) VALUES (1, 'employee', 1, 'a.bin', ?)", [b"\x00\xffabc"])
    dump = await backup.dump_database(db, NOW)
    assert dump["row_counts"]["orgs"] == 1 and dump["row_counts"]["notification_drafts"] == 1
    restored_dump = backup.unseal(backup.seal(dump, fernet_key), fernet_key)

    await _wipe(db)
    await migrate(db)
    restored = await backup.restore_backup(db, restored_dump)
    assert await backup.verify_restore(db, restored_dump) == {}
    assert restored["orgs"] == 1
    assert (await db.one("SELECT bytes FROM attachments"))["bytes"] == b"\x00\xffabc"


async def test_query_all_returns_every_table_from_one_read_transaction(db):
    await _seed_draft(db)
    orgs, drafts = await db.query_all([("SELECT id, slug FROM orgs", []), ("SELECT id, status FROM notification_drafts", [])])
    assert orgs == [{"id": 1, "slug": "acme"}] and drafts[0]["status"] == "pending"
    assert await db.query_all([]) == []
