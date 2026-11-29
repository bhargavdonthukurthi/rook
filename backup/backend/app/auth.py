from __future__ import annotations

import asyncio
import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import bcrypt
import jwt
from fastapi import HTTPException, status

from .settings import Settings
from .turso import TursoPipelineClient


def utcnow() -> datetime:
    return datetime.now(UTC)


def iso(value: datetime) -> str:
    return value.isoformat()


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def make_access_token(settings: Settings, user_id: int) -> str:
    now = utcnow()
    return jwt.encode({"sub": str(user_id), "type": "access", "iat": now, "exp": now + timedelta(minutes=settings.access_token_minutes)}, settings.jwt_secret, algorithm=settings.jwt_algorithm)


async def issue_tokens(settings: Settings, db: TursoPipelineClient, user_id: int) -> dict[str, str | int]:
    refresh = secrets.token_urlsafe(48)
    session_id = secrets.token_urlsafe(18)
    expires = utcnow() + timedelta(days=settings.refresh_token_days)
    await db.execute(
        "INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
        [session_id, user_id, hash_refresh_token(refresh), iso(expires)],
    )
    return {"access_token": make_access_token(settings, user_id), "refresh_token": refresh, "token_type": "bearer", "expires_in": settings.access_token_minutes * 60, "session_id": session_id}


async def authenticate_password(db: TursoPipelineClient, email: str, password: str) -> dict[str, Any] | None:
    user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [email.strip()])
    if not user or user.get("status") != "active" or not user.get("password_hash"):
        return None
    try:
        valid = bcrypt.checkpw(password.encode("utf-8"), str(user["password_hash"]).encode("utf-8"))
    except ValueError:
        valid = False
    if not valid:
        return None
    await db.execute("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", [user["id"]])
    return user


def decode_access_token(settings: Settings, token: str) -> int:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        if payload.get("type") != "access":
            raise jwt.InvalidTokenError("Not an access token")
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired access token") from exc


async def rotate_refresh_token(settings: Settings, db: TursoPipelineClient, session_id: str, refresh_token: str) -> dict[str, str | int]:
    session = await db.one("SELECT * FROM auth_sessions WHERE id = ?", [session_id])
    if not session or session.get("revoked_at") or session.get("token_hash") != hash_refresh_token(refresh_token):
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    expiry = datetime.fromisoformat(str(session["expires_at"]).replace("Z", "+00:00"))
    if expiry <= utcnow():
        await db.execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [session_id])
        raise HTTPException(status_code=401, detail="Refresh token expired")
    await db.execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [session_id])
    return await issue_tokens(settings, db, int(session["user_id"]))


FIREBASE_CERT_FETCH_TIMEOUT_SECONDS = 5.0
FIREBASE_VERIFY_TIMEOUT_SECONDS = 10.0


def _verify_firebase_token_sync(settings: Settings, id_token: str) -> dict[str, Any]:
    from google.auth.transport import requests as google_requests
    from google.oauth2 import id_token as google_id_token

    class _TimeoutRequest(google_requests.Request):
        # google-auth's default per-call timeout is 120s -- far too long to hold a worker on.
        def __call__(self, url, method="GET", body=None, headers=None, timeout=FIREBASE_CERT_FETCH_TIMEOUT_SECONDS, **kwargs):
            return super().__call__(url, method=method, body=body, headers=headers, timeout=timeout, **kwargs)

    return google_id_token.verify_firebase_token(
        id_token, _TimeoutRequest(), audience=settings.firebase_project_id
    )


async def verify_firebase_token(settings: Settings, id_token: str) -> dict[str, Any]:
    from google.auth.exceptions import TransportError

    unavailable = HTTPException(status_code=503, detail="Google sign-in is temporarily unavailable. Please try again shortly.")
    try:
        # Runs in a thread: the cert fetch is blocking network I/O and must not stall the event loop.
        return await asyncio.wait_for(
            asyncio.to_thread(_verify_firebase_token_sync, settings, id_token),
            timeout=FIREBASE_VERIFY_TIMEOUT_SECONDS,
        )
    except (asyncio.TimeoutError, TransportError) as exc:
        raise unavailable from exc
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid Firebase token") from exc

