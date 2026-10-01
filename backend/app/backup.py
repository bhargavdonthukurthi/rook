"""Nightly logical backup and restore (ARCHITECTURE.md §11).

Turso's point-in-time recovery is the primary safety net. This is the second,
independent one: a full logical export of every table, gzip-compressed, encrypted with
``BACKUP_ENCRYPTION_KEY`` (a Fernet key) and uploaded to object storage, with a 30-day
retention tracked in ``backup_runs``. A backup holds password hashes and every tenant's
data, so nothing is uploaded unless the key is set.

All tables are read inside one read transaction (``query_all``), so the file is a
consistent snapshot even while the application is writing. The whole database is
held in memory while it is built; at the size this system runs at that is fine,
and it is the point to revisit (stream per table) if a database grows past a few
hundred megabytes.
"""
from __future__ import annotations

import base64
import gzip
import json
from datetime import datetime, timedelta, timezone
from typing import Any

from cryptography.fernet import Fernet

from .events import record_event
from .settings import Settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient

FORMAT = "rook-backup-v1"
# Internal bookkeeping and short-lived secrets are not worth keeping.
SKIP_TABLES = frozenset({"schema_migrations", "worker_leases", "idempotency_keys", "auth_otps", "oauth_codes"})


def _stamp(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _db_time(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _json_default(value: Any) -> Any:
    if isinstance(value, (bytes, bytearray)):
        return {"__b64__": base64.b64encode(bytes(value)).decode()}
    return str(value)


def _revive(value: Any) -> Any:
    if isinstance(value, dict) and set(value) == {"__b64__"}:
        return base64.b64decode(value["__b64__"])
    return value


async def list_tables(db: TursoPipelineClient) -> list[str]:
    rows = await db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    return [r["name"] for r in rows if r["name"] not in SKIP_TABLES]


async def dump_database(db: TursoPipelineClient, now: datetime) -> dict[str, Any]:
    names = await list_tables(db)
    # Every table is read inside one read transaction, so the copy is a single consistent snapshot.
    results = await db.query_all([("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations", []),
                                  *[(f"SELECT * FROM {name}", []) for name in names]])
    version, tables = results[0][0]["v"], dict(zip(names, results[1:]))
    return {"format": FORMAT, "created_at": _stamp(now), "schema_version": int(version), "tables": tables,
            "row_counts": {name: len(rows) for name, rows in tables.items()}}


def seal(dump: dict[str, Any], key: str) -> bytes:
    raw = gzip.compress(json.dumps(dump, default=_json_default, ensure_ascii=False).encode("utf-8"))
    return Fernet(key.encode()).encrypt(raw)


def unseal(blob: bytes, key: str) -> dict[str, Any]:
    dump = json.loads(gzip.decompress(Fernet(key.encode()).decrypt(blob)).decode("utf-8"))
    if dump.get("format") != FORMAT:
        raise ValueError(f"Not a {FORMAT} file")
    dump["tables"] = {t: [{c: _revive(v) for c, v in row.items()} for row in rows] for t, rows in dump["tables"].items()}
    return dump


def backup_enabled(settings: Settings, storage: ObjectStorage | None) -> bool:
    return bool(settings.backup_encryption_key.strip() and storage is not None and storage.configured)


async def backup_due(db: TursoPipelineClient, now: datetime, interval_hours: int) -> bool:
    last = await db.one("SELECT created_at FROM backup_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1")
    if not last:
        return True
    try:
        taken = datetime.strptime(last["created_at"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
    except ValueError:
        return True
    return now - taken >= timedelta(hours=interval_hours)


async def run_backup(db: TursoPipelineClient, storage: ObjectStorage, settings: Settings, now: datetime) -> dict[str, Any]:
    key = f"backups/{now:%Y}/{now:%m}/rook-{now:%Y%m%dT%H%M%SZ}.json.gz.enc"
    try:
        dump = await dump_database(db, now)
        blob = seal(dump, settings.backup_encryption_key)
        await storage.upload(key, blob, "application/octet-stream")
    except Exception as exc:
        await db.execute("INSERT INTO backup_runs (object_key, status, error, created_at) VALUES (?, 'failed', ?, ?)", [key, str(exc)[:500], _db_time(now)])
        await record_event(db, org_id=None, event_type="backup.failed", payload={"error": type(exc).__name__})
        raise
    await db.execute("INSERT INTO backup_runs (object_key, size_bytes, row_counts_json, status, created_at) VALUES (?, ?, ?, 'ok', ?)",
                     [key, len(blob), json.dumps(dump["row_counts"]), _db_time(now)])
    await record_event(db, org_id=None, event_type="backup.completed", payload={"size_bytes": len(blob), "schema_version": dump["schema_version"]})
    pruned = await prune_backups(db, storage, now, settings.backup_retention_days)
    return {"object_key": key, "size_bytes": len(blob), "row_counts": dump["row_counts"], "pruned": pruned}


async def prune_backups(db: TursoPipelineClient, storage: ObjectStorage, now: datetime, retention_days: int) -> int:
    cutoff = _db_time(now - timedelta(days=retention_days))
    old = await db.query("SELECT id, object_key FROM backup_runs WHERE deleted_at IS NULL AND status = 'ok' AND created_at < ?", [cutoff])
    for row in old:
        await storage.delete(row["object_key"])
        await db.execute("UPDATE backup_runs SET deleted_at = datetime('now') WHERE id = ?", [row["id"]])
    return len(old)


async def restore_backup(db: TursoPipelineClient, dump: dict[str, Any]) -> dict[str, int]:
    """Load a backup into a database whose schema already exists (run ``migrate`` first). The target must be empty."""
    restored: dict[str, int] = {}
    existing = set(await list_tables(db))
    for table, rows in dump["tables"].items():
        if table not in existing:
            raise ValueError(f"The target database has no table {table!r}; run the migrations first")
        if (await db.one(f"SELECT COUNT(*) AS n FROM {table}"))["n"]:
            if table == "backup_runs":
                continue
            raise ValueError(f"The target table {table!r} is not empty; restore into a fresh database")
        for row in rows:
            columns = list(row)
            await db.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})", [row[c] for c in columns])
        restored[table] = len(rows)
    return restored


async def verify_restore(db: TursoPipelineClient, dump: dict[str, Any]) -> dict[str, tuple[int, int]]:
    """Row counts that do not match the backup: {table: (expected, found)}. Empty means the drill passed."""
    mismatches: dict[str, tuple[int, int]] = {}
    for table, expected in dump["row_counts"].items():
        found = int((await db.one(f"SELECT COUNT(*) AS n FROM {table}"))["n"])
        if found != expected:
            mismatches[table] = (expected, found)
    return mismatches
