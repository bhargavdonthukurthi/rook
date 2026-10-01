"""Automation: detectors, the draft consumer and the worker lease (ARCHITECTURE.md §10.6).

Detectors read the database and emit deduplicated *system* events. A consumer
reads the event stream through its cursor and prepares drafts that a person must
approve. Nothing here sends anything externally (§7.3): approving a draft only
records a decision for a human to act on.

Every function takes the current time as an argument so tests can drive a fake clock.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timezone
from typing import Any

from fastapi import HTTPException

from . import backup, tenant
from .events import Actor, UnitOfWork, event_statement, new_correlation_id, set_actor
from .money import currency_exponent, normalize_currency
from .settings import Settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient

LEASE_NAME = "automation-worker"
CONSUMER = "notification_drafts"
DETECTOR_EVENTS = ("invoice.overdue", "retention.due", "budget.threshold_crossed")
DRAFT_STATUSES = ("pending", "approved", "dismissed", "expired")
OVERDUE_STATUSES = ("approved", "overdue", "partially_paid")
ISSUED_STATUSES = ("approved", "overdue", "partially_paid", "paid", "paid_retention")


def iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _day(value: Any) -> date | None:
    text = str(value or "")[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def format_minor(minor: int, currency: Any) -> str:
    code = normalize_currency(currency) or ""
    exponent = currency_exponent(code or None)
    return f"{code} {minor / 10 ** exponent:,.{exponent}f}".strip()


# ---------------------------------------------------------------- lease

async def acquire_lease(db: TursoPipelineClient, holder: str, now: datetime, ttl_seconds: int) -> bool:
    """True if this process is the single active worker. Renews the lease when it already holds it."""
    from datetime import timedelta

    stamp, expires = iso(now), iso(now + timedelta(seconds=ttl_seconds))
    await db.execute(
        "INSERT OR IGNORE INTO worker_leases (name, holder, expires_at, heartbeat_at) VALUES (?, ?, ?, ?)", [LEASE_NAME, holder, expires, stamp])
    await db.execute(
        "UPDATE worker_leases SET holder = ?, expires_at = ?, heartbeat_at = ? WHERE name = ? AND (holder = ? OR expires_at < ?)",
        [holder, expires, stamp, LEASE_NAME, holder, stamp])
    row = await db.one("SELECT holder FROM worker_leases WHERE name = ?", [LEASE_NAME])
    return bool(row and row["holder"] == holder)


async def release_lease(db: TursoPipelineClient, holder: str) -> None:
    await db.execute("DELETE FROM worker_leases WHERE name = ? AND holder = ?", [LEASE_NAME, holder])


# ---------------------------------------------------------------- detectors

async def _emit(db: TursoPipelineClient, *, org_id: int, event_type: str, entity_type: str, entity_id: int,
                payload: dict[str, Any], key: str) -> bool:
    """Write a system event once per dedupe key. Returns True only if this call created it."""
    if await db.one("SELECT 1 AS x FROM events WHERE org_id = ? AND event_type = ? AND idempotency_key = ?", [org_id, event_type, key]):
        return False
    sql, args = event_statement(
        org_id, event_type, entity_type=entity_type, entity_id=entity_id, payload=payload, idempotency_key=key,
        actor=Actor(actor_type="system", correlation_id=new_correlation_id()), subselect=False)
    # The unique index on (org_id, event_type, idempotency_key) makes a concurrent duplicate a no-op.
    result = await db.execute(sql.replace("INSERT INTO", "INSERT OR IGNORE INTO", 1), args)
    return result.affected_rows > 0


def _highest_reached(value: float, thresholds: list[int]) -> int | None:
    reached = [t for t in thresholds if value >= t]
    return max(reached) if reached else None


async def detect_overdue_invoices(db: TursoPipelineClient, settings: Settings, today: date) -> int:
    rows = await db.query(
        f"""SELECT d.id, d.org_id, d.reference, d.due_date, d.balance_due_minor, d.currency
            FROM documents d
            JOIN orgs o ON o.id = d.org_id AND o.status = 'active'
            JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'invoices' AND m.enabled = 1
            WHERE d.kind = 'invoice' AND d.status IN ({','.join('?' * len(OVERDUE_STATUSES))})
              AND d.balance_due_minor > 0 AND COALESCE(d.due_date, '') != ''""", list(OVERDUE_STATUSES))
    emitted = 0
    for row in rows:
        due = _day(row["due_date"])
        if due is None:
            continue
        days = (today - due).days
        threshold = _highest_reached(days, settings.overdue_days_list)
        if threshold is None:
            continue
        payload = {"reference": row["reference"], "due_date": str(row["due_date"])[:10], "days_overdue": days, "threshold_days": threshold,
                   "balance_minor": int(row["balance_due_minor"]), "currency": row["currency"]}
        if await _emit(db, org_id=row["org_id"], event_type="invoice.overdue", entity_type="documents", entity_id=row["id"],
                       payload=payload, key=f"invoice.overdue:{row['id']}:{threshold}"):
            emitted += 1
    return emitted


async def detect_retention_due(db: TursoPipelineClient, settings: Settings, today: date) -> int:
    rows = await db.query(
        f"""SELECT d.id, d.org_id, d.reference, d.retention_release_date, d.retention_amount_minor, d.currency
            FROM documents d
            JOIN orgs o ON o.id = d.org_id AND o.status = 'active'
            JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'invoices' AND m.enabled = 1
            WHERE d.kind = 'invoice' AND d.status IN ({','.join('?' * len(ISSUED_STATUSES))}) AND d.retention_status = 'held'
              AND d.retention_amount_minor > 0 AND COALESCE(d.retention_release_date, '') != ''""", list(ISSUED_STATUSES))
    emitted = 0
    for row in rows:
        release = _day(row["retention_release_date"])
        if release is None or release > today:
            continue
        payload = {"reference": row["reference"], "release_date": str(row["retention_release_date"])[:10],
                   "retention_minor": int(row["retention_amount_minor"]), "currency": row["currency"]}
        if await _emit(db, org_id=row["org_id"], event_type="retention.due", entity_type="documents", entity_id=row["id"],
                       payload=payload, key=f"retention.due:{row['id']}"):
            emitted += 1
    return emitted


async def detect_budget_thresholds(db: TursoPipelineClient, settings: Settings, today: date) -> int:
    rows = await db.query(
        """SELECT p.id, p.org_id, p.name, p.contract_value_minor, COALESCE(SUM(e.amount_minor), 0) AS spent_minor
           FROM projects p
           JOIN orgs o ON o.id = p.org_id AND o.status = 'active'
           JOIN org_modules m ON m.org_id = p.org_id AND m.module_id = 'projects' AND m.enabled = 1
           LEFT JOIN project_expenses e ON e.project_id = p.id
           WHERE p.status = 'Active' AND p.contract_value_minor > 0
           GROUP BY p.id, p.org_id, p.name, p.contract_value_minor""")
    emitted = 0
    for row in rows:
        spent, contract = int(row["spent_minor"]), int(row["contract_value_minor"])
        # Compare in whole numbers (spent * 100 >= threshold * contract) so a project exactly at 80% is never missed to rounding.
        reached = [t for t in settings.budget_percent_list if spent * 100 >= t * contract]
        threshold = max(reached) if reached else None
        if threshold is None:
            continue
        payload = {"project": row["name"], "threshold_percent": threshold, "used_percent": round(spent * 100 / contract, 1),
                   "spent_minor": spent, "contract_value_minor": contract}
        if await _emit(db, org_id=row["org_id"], event_type="budget.threshold_crossed", entity_type="projects", entity_id=row["id"],
                       payload=payload, key=f"budget.threshold_crossed:{row['id']}:{threshold}"):
            emitted += 1
    return emitted


# ---------------------------------------------------------------- drafts

async def create_draft(
    db: TursoPipelineClient, *, org_id: int, kind: str, title: str, body: str = "", recipient: str = "", channel: str = "email",
    entity_type: str | None = None, entity_id: int | None = None, source_event_id: int | None = None, dedupe_key: str,
    meta: dict[str, Any] | None = None,
) -> bool:
    """Insert a pending draft unless one with the same dedupe key exists. Returns True if it was created."""
    result = await db.execute(
        """INSERT OR IGNORE INTO notification_drafts (org_id, kind, entity_type, entity_id, title, body, recipient, channel,
           source_event_id, dedupe_key, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [org_id, kind, entity_type, entity_id, title, body, recipient, channel, source_event_id, dedupe_key, json.dumps(meta or {})])
    return result.affected_rows > 0


async def _draft_for_event(db: TursoPipelineClient, event: dict[str, Any]) -> dict[str, Any] | None:
    facts = json.loads(event.get("payload_json") or "{}")
    kind, org_id, entity_id = event["event_type"], int(event["org_id"]), event["entity_id"]
    common = {"org_id": org_id, "entity_type": event["entity_type"], "entity_id": entity_id, "source_event_id": int(event["id"]),
              "dedupe_key": f"event:{event['id']}", "meta": {"event_type": kind}}
    if kind == "invoice.overdue":
        doc = await db.one("SELECT * FROM documents WHERE id = ? AND org_id = ?", [entity_id, org_id])
        if not doc or doc["status"] == "void" or int(doc.get("balance_due_minor") or 0) <= 0:
            return None    # settled or cancelled since the event was recorded
        amount = format_minor(int(doc["balance_due_minor"]), doc.get("currency"))
        name = (doc.get("recipient") or "").strip() or "there"
        return {**common, "kind": "invoice_reminder", "recipient": doc.get("client_email") or "",
                "title": f"Payment reminder: invoice {doc.get('reference') or entity_id} is {facts.get('days_overdue', '')} days overdue",
                "body": (f"Hello {name},\n\nThis is a friendly reminder that invoice {doc.get('reference') or entity_id} for {amount} "
                         f"was due on {facts.get('due_date', '')}. If you have already paid, please ignore this message; otherwise we "
                         "would appreciate payment at your earliest convenience.\n\nThank you.")}
    if kind == "retention.due":
        doc = await db.one("SELECT * FROM documents WHERE id = ? AND org_id = ?", [entity_id, org_id])
        if not doc or doc["status"] == "void" or doc.get("retention_status") != "held":
            return None
        amount = format_minor(int(doc.get("retention_amount_minor") or 0), doc.get("currency"))
        return {**common, "kind": "retention_alert",
                "title": f"Retention release due: invoice {doc.get('reference') or entity_id}",
                "body": f"Retention of {amount} on invoice {doc.get('reference') or entity_id} was due for release on "
                        f"{facts.get('release_date', '')}. Review the project and release it to the client when ready."}
    if kind == "budget.threshold_crossed":
        project = await db.one("SELECT name FROM projects WHERE id = ? AND org_id = ?", [entity_id, org_id])
        if not project:
            return None
        return {**common, "kind": "budget_alert",
                "title": f"Budget alert: {project['name']} has used {facts.get('threshold_percent')}% of its contract value",
                "body": f"Logged expenses are {facts.get('used_percent')}% of the contract value. Review the project's costs."}
    return None


async def run_consumer(db: TursoPipelineClient, limit: int = 200) -> int:
    """Turn new detector events into pending drafts. At-least-once: the dedupe key makes a replay harmless."""
    await db.execute("INSERT OR IGNORE INTO event_consumers (consumer, last_event_id) VALUES (?, 0)", [CONSUMER])
    cursor = int((await db.one("SELECT last_event_id FROM event_consumers WHERE consumer = ?", [CONSUMER]))["last_event_id"])
    events = await db.query(
        f"SELECT * FROM events WHERE id > ? AND event_type IN ({','.join('?' * len(DETECTOR_EVENTS))}) ORDER BY id LIMIT ?",
        [cursor, *DETECTOR_EVENTS, limit])
    created = 0
    for event in events:
        draft = await _draft_for_event(db, event)
        if draft and await create_draft(db, **draft):
            created += 1
    if events:
        await db.execute("UPDATE event_consumers SET last_event_id = ?, updated_at = datetime('now') WHERE consumer = ?",
                         [int(events[-1]["id"]), CONSUMER])
    return created


async def expire_stale_drafts(db: TursoPipelineClient, now: datetime) -> int:
    """A reminder for an invoice that has since been paid or voided is no longer needed."""
    result = await db.execute(
        """UPDATE notification_drafts SET status = 'expired', decided_at = ?
           WHERE status = 'pending' AND kind = 'invoice_reminder' AND entity_id IN
             (SELECT id FROM documents WHERE status = 'void' OR balance_due_minor <= 0)""", [iso(now)])
    return result.affected_rows


# ---------------------------------------------------------------- one pass

async def run_once(db: TursoPipelineClient, settings: Settings, holder: str, now: datetime,
                   storage: ObjectStorage | None = None) -> dict[str, Any]:
    if not await acquire_lease(db, holder, now, settings.worker_lease_seconds):
        return {"leased": False}
    set_actor(Actor(actor_type="system", correlation_id=new_correlation_id()))
    today = now.astimezone(timezone.utc).date()
    summary: dict[str, Any] = {"leased": True}
    summary["overdue"] = await detect_overdue_invoices(db, settings, today)
    summary["retention_due"] = await detect_retention_due(db, settings, today)
    summary["budget"] = await detect_budget_thresholds(db, settings, today)
    summary["drafts_created"] = await run_consumer(db)
    summary["drafts_expired"] = await expire_stale_drafts(db, now)
    summary["orgs_purged"] = await tenant.purge_expired_orgs(db, storage, now, settings.org_deletion_grace_days)
    if storage is not None and backup.backup_enabled(settings, storage) and await backup.backup_due(db, now, settings.backup_interval_hours):
        try:
            summary["backup"] = await backup.run_backup(db, storage, settings, now)
        except Exception as exc:   # recorded as backup.failed; the next pass retries
            summary["backup_error"] = type(exc).__name__
    return summary


# ---------------------------------------------------------------- people deciding on drafts

async def list_drafts(db: TursoPipelineClient, org_id: int, status: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    if status is not None and status not in DRAFT_STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {list(DRAFT_STATUSES)}")
    sql, args = "SELECT * FROM notification_drafts WHERE org_id = ?", [org_id]
    if status:
        sql, args = sql + " AND status = ?", [*args, status]
    return await db.query(sql + " ORDER BY id DESC LIMIT ?", [*args, max(1, min(limit, 500))])


async def decide_draft(db: TursoPipelineClient, org_id: int, user_id: int, draft_id: int, decision: str) -> dict[str, Any]:
    if decision not in {"approved", "dismissed"}:
        raise ValueError(decision)
    draft = await db.one("SELECT * FROM notification_drafts WHERE id = ? AND org_id = ?", [draft_id, org_id])
    if not draft:
        raise HTTPException(status_code=404, detail="Resource not found")
    if draft["status"] != "pending":
        raise HTTPException(status_code=409, detail=f"This draft was already {draft['status']}")
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE notification_drafts SET status = ?, decided_by_user_id = ?, decided_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'pending'",
            [decision, user_id, org_id, draft_id])
    # The update only applies to a still-pending draft, and the event is written only if it did: if someone else decided in the
    # meantime, this request changes nothing and records nothing.
    uow.event("notification_draft." + decision, entity_type="notification_drafts", entity_id=draft_id, payload={"kind": draft["kind"]},
              only_if_last_step_changed=True)
    results = await uow.commit()
    if results[0].affected_rows == 0:
        current = await db.one("SELECT status FROM notification_drafts WHERE id = ? AND org_id = ?", [draft_id, org_id])
        raise HTTPException(status_code=409, detail=f"This draft was already {(current or {}).get('status', 'decided')}")
    return await db.one("SELECT * FROM notification_drafts WHERE id = ? AND org_id = ?", [draft_id, org_id])
