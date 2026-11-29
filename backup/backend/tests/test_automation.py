"""The automation worker: detectors, drafts, the lease and the approval routes (ARCHITECTURE.md §10.6)."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from app import automation, domain, worker
from app.events import set_actor
from app.schemas import DocumentPayload, ExpensePayload, OrganizationPayload, PaymentPayload, ProjectPayload
from app.settings import Settings

USER_ID = 7
NOW = datetime(2026, 3, 10, 9, 0, tzinfo=timezone.utc)
SETTINGS = Settings(jwt_secret="x" * 32, environment="test")


def _days(n: int) -> datetime:
    return NOW + timedelta(days=n)


def _invoice(**overrides) -> DocumentPayload:
    base = {"kind": "invoice", "reference": "INV-1", "recipient": "Acme Buyer", "client_email": "buyer@example.com", "status": "approved",
            "issue_date": "2026-02-01T00:00:00Z", "due_date": "2026-03-09T00:00:00Z",
            "items": [{"description": "Work", "quantity": 1, "unit_price": 1000}]}
    return DocumentPayload.model_validate({**base, **overrides})


@pytest.fixture
async def org_id(db) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, 'owner', 'x')", [USER_ID])
    org = await domain.create_organization(
        db, {"id": USER_ID, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Acme", "currency": "₹"}))
    yield org["id"]
    set_actor(None)


async def _events(db, event_type: str) -> list[dict]:
    return await db.query("SELECT * FROM events WHERE event_type = ? ORDER BY id", [event_type])


async def _drafts(db) -> list[dict]:
    return await db.query("SELECT * FROM notification_drafts ORDER BY id")


# ---------------------------------------------------------------- settings

def test_threshold_settings_are_parsed_sorted_and_cleaned():
    settings = Settings(overdue_reminder_days="14, 1,7,x,0,7", budget_alert_percents="100,80")
    assert settings.overdue_days_list == [1, 7, 14] and settings.budget_percent_list == [80, 100]


# ---------------------------------------------------------------- lease

async def test_only_one_worker_holds_the_lease(db):
    assert await automation.acquire_lease(db, "a", NOW, 600)
    assert not await automation.acquire_lease(db, "b", NOW + timedelta(seconds=30), 600)
    assert await automation.acquire_lease(db, "a", NOW + timedelta(seconds=30), 600)      # the holder renews


async def test_an_expired_lease_is_taken_over(db):
    assert await automation.acquire_lease(db, "a", NOW, 600)
    assert not await automation.acquire_lease(db, "b", NOW + timedelta(seconds=599), 600)
    assert await automation.acquire_lease(db, "b", NOW + timedelta(seconds=601), 600)
    assert not await automation.acquire_lease(db, "a", NOW + timedelta(seconds=602), 600)


async def test_releasing_the_lease_lets_another_worker_start_at_once(db):
    await automation.acquire_lease(db, "a", NOW, 600)
    await automation.release_lease(db, "b")                      # not the holder: no effect
    assert not await automation.acquire_lease(db, "b", NOW, 600)
    await automation.release_lease(db, "a")
    assert await automation.acquire_lease(db, "b", NOW, 600)


async def test_a_second_worker_does_nothing_while_the_first_is_active(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _invoice())
    assert (await automation.run_once(db, SETTINGS, "a", _days(1)))["overdue"] == 1
    assert await automation.run_once(db, SETTINGS, "b", _days(1)) == {"leased": False}


# ---------------------------------------------------------------- overdue invoices

@pytest.mark.parametrize("days_late,threshold", [(0, None), (1, 1), (6, 1), (7, 7), (13, 7), (14, 14), (90, 14)])
async def test_overdue_events_fire_at_the_highest_threshold_reached(db, org_id, days_late, threshold):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())       # due 2026-03-09
    await automation.run_once(db, SETTINGS, "w", datetime(2026, 3, 9, 9, 0, tzinfo=timezone.utc) + timedelta(days=days_late))
    events = await _events(db, "invoice.overdue")
    if threshold is None:
        assert events == []
        return
    assert len(events) == 1 and events[0]["entity_id"] == doc["id"]
    assert events[0]["idempotency_key"] == f"invoice.overdue:{doc['id']}:{threshold}"
    facts = json.loads(events[0]["payload_json"])
    assert facts["threshold_days"] == threshold and facts["days_overdue"] == days_late and facts["balance_minor"] == 100000


async def test_running_again_does_not_repeat_an_event_but_a_new_threshold_does(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _invoice())
    for _ in range(3):
        await automation.run_once(db, SETTINGS, "w", _days(1))                  # 2 days late
    assert len(await _events(db, "invoice.overdue")) == 1
    await automation.run_once(db, SETTINGS, "w", _days(9))                      # 10 days late -> the 7-day step
    await automation.run_once(db, SETTINGS, "w", _days(9))
    assert [json.loads(e["payload_json"])["threshold_days"] for e in await _events(db, "invoice.overdue")] == [1, 7]


async def test_system_events_are_written_by_the_system_with_no_personal_data(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _invoice())
    await automation.run_once(db, SETTINGS, "w", _days(1))
    event = (await _events(db, "invoice.overdue"))[0]
    assert event["actor_type"] == "system" and event["actor_id"] is None and event["created_by_user_id"] is None
    assert event["correlation_id"]
    assert "buyer@example.com" not in event["payload_json"] and "Acme Buyer" not in event["payload_json"]


@pytest.mark.parametrize("overrides", [
    {"status": "draft"}, {"status": "open"}, {"kind": "quote"}, {"due_date": "2026-04-01T00:00:00Z"}, {"due_date": None}, {"due_date": "not a date"},
])
async def test_documents_that_cannot_be_overdue_are_ignored(db, org_id, overrides):
    await domain.save_document(db, org_id, USER_ID, _invoice(**overrides))
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert await _events(db, "invoice.overdue") == []


async def test_a_fully_paid_or_voided_invoice_is_not_overdue(db, org_id):
    paid = await domain.save_document(db, org_id, USER_ID, _invoice(reference="PAID"))
    await domain.add_payment(db, org_id, paid["id"], PaymentPayload.model_validate({"amount": 1000, "payment_date": "2026-03-01"}))
    voided = await domain.save_document(db, org_id, USER_ID, _invoice(reference="VOID"))
    await domain.set_document_status(db, org_id, voided["id"], "void")
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert await _events(db, "invoice.overdue") == []


async def test_a_part_paid_invoice_reports_only_what_is_left(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    await domain.add_payment(db, org_id, doc["id"], PaymentPayload.model_validate({"amount": 400, "payment_date": "2026-03-01"}))
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert json.loads((await _events(db, "invoice.overdue"))[0]["payload_json"])["balance_minor"] == 60000


async def test_suspended_organizations_and_disabled_modules_are_skipped(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _invoice())
    await db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'invoices'", [org_id])
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert await _events(db, "invoice.overdue") == []
    await db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = 'invoices'", [org_id])
    await db.execute("UPDATE orgs SET status = 'suspended' WHERE id = ?", [org_id])
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert await _events(db, "invoice.overdue") == []


async def test_each_organization_is_handled_on_its_own(db, org_id):
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (8, 'other', 'x')")
    other = (await domain.create_organization(db, {"id": 8, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Other"})))["id"]
    await domain.save_document(db, org_id, USER_ID, _invoice(reference="MINE"))
    await domain.save_document(db, other, 8, _invoice(reference="THEIRS"))
    await automation.run_once(db, SETTINGS, "w", _days(1))
    assert {e["org_id"] for e in await _events(db, "invoice.overdue")} == {org_id, other}
    drafts = await _drafts(db)
    assert {d["org_id"] for d in drafts} == {org_id, other}
    assert {d["org_id"]: ("MINE" if "MINE" in d["title"] else "THEIRS") for d in drafts} == {org_id: "MINE", other: "THEIRS"}


# ---------------------------------------------------------------- retention

def _retained(**overrides) -> DocumentPayload:
    return _invoice(**{"due_date": "2026-12-31T00:00:00Z", "retention_percent": 10, "retention_release_date": "2026-03-15T00:00:00Z",
                       "retention_status": "held", **overrides})


async def test_retention_due_fires_once_when_the_release_date_arrives(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _retained())
    await automation.run_once(db, SETTINGS, "w", datetime(2026, 3, 14, tzinfo=timezone.utc))
    assert await _events(db, "retention.due") == []
    for day in (15, 16, 30):
        await automation.run_once(db, SETTINGS, "w", datetime(2026, 3, day, tzinfo=timezone.utc))
    events = await _events(db, "retention.due")
    assert len(events) == 1 and events[0]["entity_id"] == doc["id"]
    assert json.loads(events[0]["payload_json"])["retention_minor"] == 10000


async def test_released_or_unissued_retention_is_ignored(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _retained(reference="DRAFT", status="draft"))
    released = await domain.save_document(db, org_id, USER_ID, _retained(reference="REL"))
    await db.execute("UPDATE documents SET retention_status = 'released' WHERE id = ?", [released["id"]])
    await domain.save_document(db, org_id, USER_ID, _invoice(reference="NONE", due_date="2026-12-31T00:00:00Z"))
    await automation.run_once(db, SETTINGS, "w", datetime(2026, 4, 1, tzinfo=timezone.utc))
    assert await _events(db, "retention.due") == []


# ---------------------------------------------------------------- budget

async def _project(db, org_id, contract: float, spent: float, status: str = "Active") -> int:
    project = await domain.save_project(db, org_id, ProjectPayload.model_validate(
        {"name": "Tower", "start_date": "2026-01-01", "contract_value": contract, "status": status}))
    if spent:
        await domain.save_expense(db, org_id, project["id"], ExpensePayload.model_validate({"date_logged": "2026-02-01", "amount": spent}))
    return project["id"]


@pytest.mark.parametrize("spent,threshold", [(79.9, None), (80, 80), (99.99, 80), (100, 100), (250, 100)])
async def test_budget_events_fire_at_the_highest_threshold_reached(db, org_id, spent, threshold):
    project_id = await _project(db, org_id, 100, spent)
    await automation.run_once(db, SETTINGS, "w", NOW)
    events = await _events(db, "budget.threshold_crossed")
    if threshold is None:
        assert events == []
    else:
        assert len(events) == 1 and events[0]["entity_id"] == project_id
        assert events[0]["idempotency_key"] == f"budget.threshold_crossed:{project_id}:{threshold}"


async def test_crossing_the_next_budget_threshold_adds_one_more_event(db, org_id):
    project_id = await _project(db, org_id, 100, 85)
    await automation.run_once(db, SETTINGS, "w", NOW)
    await automation.run_once(db, SETTINGS, "w", NOW)
    await domain.save_expense(db, org_id, project_id, ExpensePayload.model_validate({"date_logged": "2026-02-02", "amount": 20}))
    await automation.run_once(db, SETTINGS, "w", NOW)
    assert [json.loads(e["payload_json"])["threshold_percent"] for e in await _events(db, "budget.threshold_crossed")] == [80, 100]


async def test_projects_without_a_budget_or_no_longer_active_are_ignored(db, org_id):
    await _project(db, org_id, 0, 50)
    await _project(db, org_id, 100, 90, status="Completed")
    await automation.run_once(db, SETTINGS, "w", NOW)
    assert await _events(db, "budget.threshold_crossed") == []


# ---------------------------------------------------------------- drafts

async def test_an_overdue_event_becomes_one_pending_reminder_draft(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    summary = await automation.run_once(db, SETTINGS, "w", _days(1))
    assert summary["overdue"] == 1 and summary["drafts_created"] == 1
    (draft,) = await _drafts(db)
    assert (draft["kind"], draft["status"], draft["channel"], draft["entity_id"]) == ("invoice_reminder", "pending", "email", doc["id"])
    assert draft["recipient"] == "buyer@example.com"
    assert "INV-1" in draft["title"] and "INR 1,000.00" in draft["body"] and "Acme Buyer" in draft["body"]
    assert draft["source_event_id"] == (await _events(db, "invoice.overdue"))[0]["id"]


async def test_the_consumer_cursor_advances_and_a_replay_creates_nothing(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _invoice())
    await automation.run_once(db, SETTINGS, "w", _days(1))
    cursor = (await db.one("SELECT last_event_id FROM event_consumers WHERE consumer = ?", [automation.CONSUMER]))["last_event_id"]
    assert cursor == (await _events(db, "invoice.overdue"))[0]["id"]
    await db.execute("UPDATE event_consumers SET last_event_id = 0 WHERE consumer = ?", [automation.CONSUMER])     # at-least-once redelivery
    assert await automation.run_consumer(db) == 0
    assert len(await _drafts(db)) == 1


async def test_no_draft_is_made_for_an_invoice_settled_after_the_event(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    await automation.detect_overdue_invoices(db, SETTINGS, _days(1).date())
    await domain.add_payment(db, org_id, doc["id"], PaymentPayload.model_validate({"amount": 1000, "payment_date": "2026-03-10"}))
    assert await automation.run_consumer(db) == 0 and await _drafts(db) == []


async def test_a_pending_reminder_expires_once_the_invoice_is_paid(db, org_id):
    doc = await domain.save_document(db, org_id, USER_ID, _invoice())
    await automation.run_once(db, SETTINGS, "w", _days(1))
    await domain.add_payment(db, org_id, doc["id"], PaymentPayload.model_validate({"amount": 1000, "payment_date": "2026-03-10"}))
    assert (await automation.run_once(db, SETTINGS, "w", _days(1)))["drafts_expired"] == 1
    assert [d["status"] for d in await _drafts(db)] == ["expired"]


async def test_retention_and_budget_drafts_are_internal_alerts(db, org_id):
    await domain.save_document(db, org_id, USER_ID, _retained())
    await _project(db, org_id, 100, 90)
    await automation.run_once(db, SETTINGS, "w", datetime(2026, 3, 20, tzinfo=timezone.utc))
    by_kind = {d["kind"]: d for d in await _drafts(db)}
    assert set(by_kind) == {"retention_alert", "budget_alert"}
    assert by_kind["retention_alert"]["recipient"] == "" and "INR 100.00" in by_kind["retention_alert"]["body"]
    assert "80%" in by_kind["budget_alert"]["title"] and "Tower" in by_kind["budget_alert"]["title"]


async def test_the_worker_never_reaches_outside_the_database(db, org_id, monkeypatch):
    import socket
    import httpx

    def refuse(*args, **kwargs):
        raise AssertionError("the worker tried to use the network")
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(httpx.AsyncClient, "send", refuse)
    await domain.save_document(db, org_id, USER_ID, _invoice())
    assert (await automation.run_once(db, SETTINGS, "w", _days(1)))["drafts_created"] == 1


# ---------------------------------------------------------------- approval routes

async def test_listing_defaults_to_pending_and_can_filter(world):
    base = f"/api/v1/organizations/{world.a.org_id}/notification-drafts"
    listed = (await world.request("GET", base, world.a.member_id)).json()
    assert [d["id"] for d in listed] == [world.a.draft_id] and listed[0]["status"] == "pending"
    assert (await world.request("GET", base + "?status=approved", world.a.member_id)).json() == []
    assert (await world.request("GET", base + "?status=bogus", world.a.member_id)).status_code == 422
    assert (await world.request("GET", base, world.a.viewer_id)).status_code == 403


async def test_approving_records_who_decided_and_an_event(world):
    url = f"/api/v1/organizations/{world.a.org_id}/notification-drafts/{world.a.draft_id}/approve"
    response = await world.request("POST", url, world.a.admin_id)
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "approved" and body["decided_by_user_id"] == world.a.admin_id and body["decided_at"]
    event = await world.db.one("SELECT * FROM events WHERE event_type = 'notification_draft.approved'")
    assert event["entity_id"] == world.a.draft_id and event["actor_type"] == "user" and event["actor_id"] == world.a.admin_id


async def test_a_draft_can_be_decided_only_once(world):
    base = f"/api/v1/organizations/{world.a.org_id}/notification-drafts/{world.a.draft_id}"
    assert (await world.request("POST", base + "/dismiss", world.a.owner_id)).json()["status"] == "dismissed"
    for action in ("approve", "dismiss"):
        again = await world.request("POST", f"{base}/{action}", world.a.owner_id)
        assert again.status_code == 409
    assert len(await world.db.query("SELECT 1 FROM events WHERE event_type LIKE 'notification_draft.%'")) == 1


async def _lose_a_decision_race(world, monkeypatch):
    org_id, draft_id = world.a.org_id, world.a.draft_id
    real_one, flipped = world.db.one, []

    async def one_then_lose_the_race(sql, args=()):
        row = await real_one(sql, args)
        if "FROM notification_drafts" in sql and not flipped:
            flipped.append(1)       # someone else dismisses it right after we read it as pending
            await world.db.execute("UPDATE notification_drafts SET status = 'dismissed' WHERE id = ?", [draft_id])
        return row
    monkeypatch.setattr(world.db, "one", one_then_lose_the_race)
    with pytest.raises(HTTPException) as exc:
        await automation.decide_draft(world.db, org_id, world.a.admin_id, draft_id, "approved")
    assert exc.value.status_code == 409 and "dismissed" in exc.value.detail
    assert (await real_one("SELECT status FROM notification_drafts WHERE id = ?", [draft_id]))["status"] == "dismissed"
    assert await real_one("SELECT 1 AS x FROM events WHERE event_type LIKE 'notification_draft.%'") is None


async def test_a_decision_lost_in_a_race_changes_nothing_and_records_nothing(world, monkeypatch):
    await _lose_a_decision_race(world, monkeypatch)                 # plain sequential writes


async def test_a_decision_lost_in_a_race_changes_nothing_in_transactional_mode_either(tx_world, monkeypatch):
    await _lose_a_decision_race(tx_world, monkeypatch)              # all-or-nothing batches


async def test_agents_cannot_see_or_decide_drafts(world):
    base = f"/api/v1/organizations/{world.a.org_id}/notification-drafts"
    for method, url in (("GET", base), ("POST", f"{base}/{world.a.draft_id}/approve"), ("POST", f"{base}/{world.a.draft_id}/dismiss")):
        response = await world.request_with_key(method, url, world.a.api_key)
        assert response.status_code == 403, (method, url, response.text)
    assert (await world.db.one("SELECT status FROM notification_drafts WHERE id = ?", [world.a.draft_id]))["status"] == "pending"


# ---------------------------------------------------------------- the process

async def test_the_worker_loop_runs_a_pass_writes_a_heartbeat_and_releases_its_lease(db, org_id, tmp_path, monkeypatch):
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", tmp_path / "beat")
    await domain.save_document(db, org_id, USER_ID, _invoice(due_date="2020-01-01T00:00:00Z"))
    stop = asyncio.Event()
    task = asyncio.create_task(worker.run_forever(Settings(worker_poll_seconds=3600), db, stop))
    for _ in range(100):
        if (tmp_path / "beat").exists():
            break
        await asyncio.sleep(0.05)
    stop.set()
    await asyncio.wait_for(task, 5)
    assert (tmp_path / "beat").exists()
    assert len(await _events(db, "invoice.overdue")) == 1 and len(await _drafts(db)) == 1
    assert await db.one("SELECT 1 AS x FROM worker_leases") is None


async def test_one_failing_pass_does_not_stop_the_loop(db, monkeypatch, tmp_path):
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", tmp_path / "beat")
    calls = []

    async def flaky(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("database hiccup")
        return {"leased": True}
    monkeypatch.setattr(automation, "run_once", flaky)
    stop = asyncio.Event()
    task = asyncio.create_task(worker.run_forever(Settings(worker_poll_seconds=0), db, stop))
    for _ in range(100):
        if len(calls) >= 2:
            break
        await asyncio.sleep(0.05)
    stop.set()
    await asyncio.wait_for(task, 5)
    assert len(calls) >= 2
