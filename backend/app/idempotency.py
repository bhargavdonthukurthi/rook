"""Idempotency for create requests (ARCHITECTURE.md §10.5).

A client (typically an agent that may retry) sends ``Idempotency-Key`` on a POST.
The first request runs normally and its successful response is stored; a repeat
with the same key and identical body gets the stored response instead of creating
a second record; the same key with a different body is rejected. Keys are scoped
to the caller and the organization.
"""
from __future__ import annotations

import hashlib
import json
import secrets
from typing import Callable

from fastapi import HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

# Responses that contain secrets must never be stored.
_NEVER_STORE_SUFFIXES = ("/api-keys",)
_KEY_MAX_LENGTH = 200
# Long enough for a client that was offline for a while to retry safely (the offline plan allows up to two weeks).
_RETENTION = "-14 days"
# A request that never recorded its outcome (the process died mid-request) holds its key only this long; after that the same key
# may be used again, instead of answering 409 until the 14-day cleanup removes the row.
_IN_FLIGHT_TIMEOUT = "-5 minutes"
_LOOKUP = ("SELECT request_hash, status_code, response_json, "
           f"(status_code IS NULL AND created_at < datetime('now', '{_IN_FLIGHT_TIMEOUT}')) AS abandoned "
           "FROM idempotency_keys WHERE org_id = ? AND principal = ? AND idem_key = ?")


def request_fingerprint(request: Request, body: bytes) -> str:
    material = b"\n".join([request.method.encode(), request.url.path.encode(), request.url.query.encode(), body])
    return hashlib.sha256(material).hexdigest()


class IdempotentRoute(APIRoute):
    def get_route_handler(self) -> Callable:
        original = super().get_route_handler()

        async def handler(request: Request) -> Response:
            key = request.headers.get("idempotency-key")
            org_param = request.path_params.get("org_id")
            if key is None or request.method != "POST" or org_param is None or request.url.path.rstrip("/").endswith(_NEVER_STORE_SUFFIXES):
                return await original(request)
            if not key.strip() or len(key) > _KEY_MAX_LENGTH:
                raise HTTPException(status_code=422, detail=f"Idempotency-Key must be 1-{_KEY_MAX_LENGTH} characters")

            from .context import db_for, resolve_principal  # local import: context imports this package's siblings

            try:
                principal = await resolve_principal(request, enforce_limits=False)
            except HTTPException:
                return await original(request)      # let the normal path produce the 401/429
            db = db_for(request)
            org_id = int(org_param)
            body = await request.body()
            fingerprint = request_fingerprint(request, body)
            scope = (org_id, principal.ref, key)

            existing = await _lookup(db, scope)
            if existing:
                return _replay(existing, fingerprint)

            try:
                await db.execute(
                    "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash) VALUES (?, ?, ?, ?, ?, ?)",
                    [*scope, request.method, request.url.path, fingerprint])
            except Exception as exc:                # a concurrent request with the same key won the race
                if "UNIQUE constraint failed" not in str(exc):
                    raise
                existing = await _lookup(db, scope)
                if existing:
                    return _replay(existing, fingerprint)
                raise
            if secrets.randbelow(20) == 0:
                await db.execute(f"DELETE FROM idempotency_keys WHERE created_at < datetime('now', '{_RETENTION}')")

            try:
                response = await original(request)
            except BaseException:
                await _release(db, scope)
                raise
            if 200 <= response.status_code < 300 and hasattr(response, "body"):
                await db.execute(
                    "UPDATE idempotency_keys SET status_code = ?, response_json = ? WHERE org_id = ? AND principal = ? AND idem_key = ?",
                    [response.status_code, bytes(response.body).decode("utf-8"), *scope])
            else:
                await _release(db, scope)            # failures are not remembered, so the client can fix the request and retry
            return response

        return handler


async def _lookup(db, scope: tuple[int, str, str]) -> dict | None:
    """The stored row for this key, or None. A row whose request never finished (status still NULL after the timeout) is deleted
    and reported as missing, so a retry runs the request again."""
    existing = await db.one(_LOOKUP, list(scope))
    if existing and existing.get("abandoned"):
        await db.execute(
            "DELETE FROM idempotency_keys WHERE org_id = ? AND principal = ? AND idem_key = ? AND status_code IS NULL "
            f"AND created_at < datetime('now', '{_IN_FLIGHT_TIMEOUT}')", list(scope))
        return None
    return existing


async def _release(db, scope: tuple[int, str, str]) -> None:
    await db.execute("DELETE FROM idempotency_keys WHERE org_id = ? AND principal = ? AND idem_key = ?", list(scope))


def _replay(existing: dict, fingerprint: str) -> Response:
    if existing["request_hash"] != fingerprint:
        raise HTTPException(status_code=422, detail="This Idempotency-Key was already used with a different request")
    if existing["status_code"] is None:
        raise HTTPException(status_code=409, detail="A request with this Idempotency-Key is still being processed",
                            headers={"Retry-After": "1"})
    headers = {"Idempotent-Replay": "true"}
    if not existing["response_json"]:      # a success with no body, e.g. 204
        return Response(status_code=int(existing["status_code"]), headers=headers)
    return JSONResponse(json.loads(existing["response_json"]), status_code=int(existing["status_code"]), headers=headers)
