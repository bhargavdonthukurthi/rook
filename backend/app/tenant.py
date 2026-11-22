"""Tenant lifecycle: export everything an organization owns, soft-delete it, restore it, and purge it after the grace period
(ARCHITECTURE.md §11).

Deleting an organization never removes rows at once. It flips ``orgs.status`` to ``pending_deletion`` (so every request
to it answers 404 and the worker ignores it), revokes its API keys, and leaves a window in which an owner can restore it.
The worker purges it once the window has passed.
"""
from __future__ import annotations

import asyncio
import base64
import json
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from . import pii
from .events import UnitOfWork
from .storage import ObjectStorage
from .turso import TursoPipelineClient

ORG_TABLES = (
    "notification_drafts", "invoice_payments", "attachments", "letters", "documents",
    "payslips", "payroll_runs", "employee_leaves", "pay_rate_rules", "pay_groups",
    "timesheets", "employee_reimbursements", "employee_loans", "employee_advances", "employee_ledger",
    "employee_compensation", "employee_assignments", "employee_documents", "departments",
    "employees", "clients", "contracts",
    "items", "stock_movements", "account_entries", "goods_ledger_entries",
    "price_list_items", "price_lists", "day_closes", "document_template_versions", "document_templates", "client_template_defaults",
    "idempotency_keys", "api_keys", "events", "org_modules", "org_members", "tax_rates",
)
PROJECT_CHILDREN = ("project_expenses", "project_milestones")
EXPORT_ORDER = {"document_template_versions": "template_id, version_number", "client_template_defaults": "client_id, kind"}      # tables with no `id` column
SECRET_COLUMNS = {"api_keys": {"key_hash"}, "idempotency_keys": {"response_json", "request_hash"}}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _stamp(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(stamp: str | None) -> datetime | None:
    try:
        return datetime.strptime(str(stamp), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


# ---------------------------------------------------------------- export

def _clean(row: dict[str, Any], table: str, *, include_files: bool = False) -> dict[str, Any]:
    out = {k: v for k, v in row.items() if k not in SECRET_COLUMNS.get(table, set())}
    if isinstance(out.get("bytes"), (bytes, bytearray)):
        if include_files:
            out["content_base64"] = base64.b64encode(bytes(out["bytes"])).decode()
        del out["bytes"]
    return out


async def export_org(db: TursoPipelineClient, org_id: int, *, include_files: bool = False) -> dict[str, Any]:
    org = await db.one("SELECT * FROM orgs WHERE id = ?", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    data: dict[str, Any] = {"organization": org}

    tables_simple = ("org_modules", "clients", "projects", "documents", "invoice_payments", "letters", "tax_rates",
                     "items", "stock_movements", "account_entries", "goods_ledger_entries",
                     "notification_drafts", "attachments", "api_keys", "events", "price_lists", "price_list_items", "day_closes", "document_templates",
                     "document_template_versions", "client_template_defaults")

    statements = [(f"SELECT * FROM {table} WHERE org_id = ? ORDER BY {EXPORT_ORDER.get(table, 'id')}", [org_id]) for table in tables_simple]
    statements.append((
        "SELECT t.* FROM project_milestones t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id", [org_id]
    ))
    statements.append((
        "SELECT t.* FROM project_expenses t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id", [org_id]
    ))
    statements.append((
        "SELECT m.user_id, m.role, m.joined_at, u.username, u.email, u.display_name FROM org_members m "
        "JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.id", [org_id]
    ))
    statements.append(("SELECT * FROM employees WHERE org_id = ? ORDER BY id", [org_id]))

    results = await db.query_all(statements)

    for idx, table in enumerate(tables_simple):
        data[table] = [_clean(r, table, include_files=include_files) for r in results[idx]]

    data["project_milestones"] = results[len(tables_simple)]
    data["project_expenses"] = results[len(tables_simple) + 1]
    data["members"] = results[len(tables_simple) + 2]
    data["employees"] = [pii.shape_employee(e, pii.vault(), reveal=True) for e in results[len(tables_simple) + 3]]

    counts = {key: len(value) for key, value in data.items() if isinstance(value, list)}
    uow = UnitOfWork(db, org_id)
    uow.event("org.exported", entity_type="orgs", entity_id=org_id, payload={"rows": counts, "include_files": include_files})
    await uow.commit()
    return {"format": "rook-org-export-v1", "exported_at": _stamp(_now()), "row_counts": counts, **data}


def export_bytes(export: dict[str, Any]) -> bytes:
    return json.dumps(export, default=str, ensure_ascii=False, indent=1).encode("utf-8")


# ---------------------------------------------------------------- soft delete and restore

async def request_deletion(db: TursoPipelineClient, org_id: int, user_id: int, confirm_slug: str, grace_days: int,
                           now: datetime | None = None) -> dict[str, Any]:
    org = await db.one("SELECT id, slug, status FROM orgs WHERE id = ?", [org_id])
    if not org or org["status"] != "active":
        raise HTTPException(status_code=404, detail="Organization not found")
    if (confirm_slug or "").strip().lower() != str(org["slug"]).lower():
        raise HTTPException(status_code=422, detail="Type the organization's slug to confirm deletion")
    moment = now or _now()
    purge_after = _stamp(moment + timedelta(days=grace_days))
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE orgs SET status = 'pending_deletion', deletion_requested_at = ?, deletion_requested_by = ?, updated_at = datetime('now') WHERE id = ?",
            [_stamp(moment), user_id, org_id])
    uow.add("UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND revoked_at IS NULL", [org_id])
    uow.event("org.deletion_requested", entity_type="orgs", entity_id=org_id, payload={"purge_after": purge_after, "grace_days": grace_days})
    await uow.commit()
    return {"status": "pending_deletion", "org_id": org_id, "purge_after": purge_after}


async def list_pending_deletion(db: TursoPipelineClient, user: dict[str, Any], grace_days: int) -> list[dict[str, Any]]:
    if int(user.get("is_super_admin") or 0) == 1:
        rows = await db.query("SELECT id, slug, name, deletion_requested_at FROM orgs WHERE status = 'pending_deletion' ORDER BY id")
    else:
        rows = await db.query(
            "SELECT o.id, o.slug, o.name, o.deletion_requested_at FROM orgs o JOIN org_members m ON m.org_id = o.id "
            "WHERE o.status = 'pending_deletion' AND m.user_id = ? AND m.role = 'owner' ORDER BY o.id", [user["id"]])
    for row in rows:
        requested = _parse(row["deletion_requested_at"])
        row["purge_after"] = _stamp(requested + timedelta(days=grace_days)) if requested else None
    return rows


async def restore_org(db: TursoPipelineClient, user: dict[str, Any], org_id: int) -> dict[str, Any]:
    allowed = {o["id"] for o in await list_pending_deletion(db, user, 0)}
    if org_id not in allowed:
        raise HTTPException(status_code=404, detail="Organization not found")
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE orgs SET status = 'active', deletion_requested_at = NULL, deletion_requested_by = NULL, updated_at = datetime('now') WHERE id = ?", [org_id])
    uow.event("org.deletion_cancelled", entity_type="orgs", entity_id=org_id)
    await uow.commit()
    return {"status": "active", "org_id": org_id}


# ---------------------------------------------------------------- purge

async def purge_org(db: TursoPipelineClient, storage: ObjectStorage | None, org_id: int) -> dict[str, int]:
    org = await db.one("SELECT id, slug FROM orgs WHERE id = ? AND status = 'pending_deletion'", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    object_keys_sql = " UNION ALL ".join(
        f"SELECT storage_key FROM {table} WHERE org_id = ? AND COALESCE(storage_key, '') != ''"
        for table in ("documents", "letters", "attachments")
    )
    object_keys = [row["storage_key"] for row in await db.query(object_keys_sql, [org_id, org_id, org_id])]
    if storage is not None:
        branding = await db.one("SELECT logo_url, stamp_url, signature_url, letterhead_url FROM orgs WHERE id = ?", [org_id]) or {}
        object_keys += [key for key in (storage.key_from_url(url) for url in branding.values()) if key]

    count_tables = (*PROJECT_CHILDREN, *ORG_TABLES, "projects", "orgs")
    count_statements = []
    for table in count_tables:
        if table in PROJECT_CHILDREN:
            count_statements.append((f"SELECT COUNT(*) AS n FROM {table} WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)", [org_id]))
        elif table == "orgs":
            count_statements.append(("SELECT COUNT(*) AS n FROM orgs WHERE id = ?", [org_id]))
        else:
            count_statements.append((f"SELECT COUNT(*) AS n FROM {table} WHERE org_id = ?", [org_id]))

    count_results = await db.query_all(count_statements)
    counts = {table: int(count_results[i][0]["n"]) for i, table in enumerate(count_tables)}
    uow = UnitOfWork(db, None)
    for table in PROJECT_CHILDREN:
        uow.add(f"DELETE FROM {table} WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)", [org_id])
    uow.add("DELETE FROM projects WHERE org_id = ?", [org_id])
    for table in ORG_TABLES:
        uow.add(f"DELETE FROM {table} WHERE org_id = ?", [org_id])
    uow.add("UPDATE users SET default_org_id = NULL WHERE default_org_id = ?", [org_id])
    uow.add("DELETE FROM orgs WHERE id = ? AND status = 'pending_deletion'", [org_id])
    # The organization's own events are gone, so the record of the purge is kept without an org.
    uow.event("org.purged", entity_type="orgs", entity_id=org_id, payload={"slug": org["slug"], "rows": counts})
    await uow.commit()
    if storage is not None:
        # best effort: an orphaned object is harmless, a failed purge is not
        await asyncio.gather(*(storage.delete(key) for key in object_keys), return_exceptions=True)
    return counts


async def purge_expired_orgs(db: TursoPipelineClient, storage: ObjectStorage | None, now: datetime, grace_days: int) -> int:
    cutoff = _stamp(now - timedelta(days=grace_days))
    due = await db.query(
        "SELECT id FROM orgs WHERE status = 'pending_deletion' AND deletion_requested_at IS NOT NULL AND deletion_requested_at <= ? ORDER BY id", [cutoff])
    purged = 0
    for row in due:
        await purge_org(db, storage, int(row["id"]))
        purged += 1
    return purged
