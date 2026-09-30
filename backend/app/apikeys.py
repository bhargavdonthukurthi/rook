"""API keys for agents (ARCHITECTURE.md §10.5): creation, listing, revocation, authentication, rate limiting."""
from __future__ import annotations

import hashlib
import json
import secrets
import time
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import HTTPException

from .events import Latest, UnitOfWork
from .scopes import SCOPES
from .turso import TursoPipelineClient

KEY_PREFIX = "rk_live_"
MAX_ACTIVE_KEYS_PER_ORG = 20
_LAST_USED_REFRESH = "-5 minutes"


def generate_key() -> str:
    return KEY_PREFIX + secrets.token_urlsafe(32)


def hash_key(key: str) -> str:
    # The key is 256 bits of randomness, so a fast hash is appropriate (same reasoning as refresh tokens).
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _now_sql() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")


def _public(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"], "name": row["name"], "key_prefix": row["key_prefix"],
        "scopes": json.loads(row.get("scopes_json") or "[]"), "created_by_user_id": row.get("created_by_user_id"),
        "created_at": row.get("created_at"), "last_used_at": row.get("last_used_at"),
        "expires_at": row.get("expires_at"), "revoked_at": row.get("revoked_at"),
    }


def scope_catalogue() -> list[dict[str, str]]:
    return [{"scope": scope, "description": description} for scope, description in SCOPES.items()]


async def create_api_key(
    db: TursoPipelineClient, org_id: int, created_by_user_id: int, name: str, scopes: list[str], expires_in_days: int | None = None,
) -> dict[str, Any]:
    """Returns the new key's details including the plaintext key -- the only time it is ever available."""
    unknown = sorted(set(scopes) - set(SCOPES))
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown scope(s): {unknown}. Valid scopes: {sorted(SCOPES)}")
    if not scopes:
        raise HTTPException(status_code=422, detail="Choose at least one scope")
    active = await db.one(
        "SELECT COUNT(*) AS n FROM api_keys WHERE org_id = ? AND revoked_at IS NULL "
        "AND (expires_at IS NULL OR expires_at > ?)", [org_id, _now_sql()])
    if int((active or {}).get("n") or 0) >= MAX_ACTIVE_KEYS_PER_ORG:
        raise HTTPException(status_code=422, detail=f"An organization can have at most {MAX_ACTIVE_KEYS_PER_ORG} active API keys")
    key = generate_key()
    expires_at = (datetime.now(UTC) + timedelta(days=expires_in_days)).strftime("%Y-%m-%d %H:%M:%S") if expires_in_days else None
    ordered_scopes = [scope for scope in SCOPES if scope in set(scopes)]
    uow = UnitOfWork(db, org_id)
    step = uow.add(
        "INSERT INTO api_keys (org_id, name, key_prefix, key_hash, scopes_json, created_by_user_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [org_id, name, key[:12], hash_key(key), json.dumps(ordered_scopes), created_by_user_id, expires_at])
    uow.event("api_key.created", entity_type="api_keys", entity_id=Latest("api_keys"), payload={"name": name, "scopes": ordered_scopes})
    results = await uow.commit()
    row = await db.one("SELECT * FROM api_keys WHERE id = ? AND org_id = ?", [results[step].last_insert_id, org_id])
    return {**_public(row or {}), "key": key}


async def list_api_keys(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    rows = await db.query("SELECT * FROM api_keys WHERE org_id = ? ORDER BY id DESC", [org_id])
    return [_public(row) for row in rows]


async def revoke_api_key(db: TursoPipelineClient, org_id: int, key_id: int) -> None:
    row = await db.one("SELECT id, revoked_at FROM api_keys WHERE id = ? AND org_id = ?", [key_id, org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    if row.get("revoked_at"):
        return  # already revoked: revoking again is a no-op, not an error
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND org_id = ?", [key_id, org_id])
    uow.event("api_key.revoked", entity_type="api_keys", entity_id=key_id)
    await uow.commit()


async def authenticate_key(db: TursoPipelineClient, raw_key: str) -> dict[str, Any] | None:
    """The key row (with parsed scopes) if the key is valid right now, else None."""
    row = await db.one(
        "SELECT k.*, o.status AS org_status FROM api_keys k JOIN orgs o ON o.id = k.org_id WHERE k.key_hash = ?", [hash_key(raw_key)])
    if not row or row.get("revoked_at") or row.get("org_status") != "active":
        return None
    if row.get("expires_at") and str(row["expires_at"]) <= _now_sql():
        return None
    last_used = row.get("last_used_at")
    if last_used is None or str(last_used) < (datetime.now(UTC) - timedelta(minutes=5)).strftime("%Y-%m-%d %H:%M:%S"):
        await db.execute("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", [row["id"]])
    return {**row, "scopes": json.loads(row.get("scopes_json") or "[]")}


class SlidingWindowLimiter:
    """In-memory, per-key request limiter. Fine for a single API process; move to shared storage before scaling out."""

    def __init__(self, window_seconds: float = 60.0) -> None:
        self.window = window_seconds
        self._hits: dict[int, deque[float]] = defaultdict(deque)

    def reset(self) -> None:
        self._hits.clear()

    def check(self, key_id: int, limit: int) -> None:
        if limit <= 0:
            return
        now = time.monotonic()
        hits = self._hits[key_id]
        while hits and now - hits[0] >= self.window:
            hits.popleft()
        if len(hits) >= limit:
            retry_after = max(1, int(self.window - (now - hits[0])) + 1)
            raise HTTPException(status_code=429, detail="API key rate limit exceeded", headers={"Retry-After": str(retry_after)})
        hits.append(now)


RATE_LIMITER = SlidingWindowLimiter()
