import asyncio
import time
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from google.auth.exceptions import TransportError

from app import auth, main
from app.schemas import FirebaseExchangeRequest
from app.settings import Settings


def _settings() -> Settings:
    return Settings(jwt_secret="x" * 32, firebase_project_id="demo-project")


def _request(db) -> SimpleNamespace:
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(db=db, settings=_settings())),
        client=SimpleNamespace(host="203.0.113.7"), headers={"user-agent": "pytest"})


async def _add_user(db, email="owner@example.com", status="active") -> None:
    await db.execute(
        "INSERT INTO users (id, username, email, password_hash, status) VALUES (1, 'owner', ?, 'x', ?)", [email, status])


# ---- verify_firebase_token: error classification ----

async def test_verify_returns_claims_on_success(monkeypatch):
    monkeypatch.setattr(auth, "_verify_firebase_token_sync", lambda settings, token: {"email": "a@b.co"})
    assert await auth.verify_firebase_token(_settings(), "tok") == {"email": "a@b.co"}


async def test_verify_maps_invalid_token_to_401(monkeypatch):
    def bad(settings, token):
        raise ValueError("Wrong number of segments")
    monkeypatch.setattr(auth, "_verify_firebase_token_sync", bad)
    with pytest.raises(HTTPException) as exc_info:
        await auth.verify_firebase_token(_settings(), "tok")
    assert exc_info.value.status_code == 401


async def test_verify_maps_transport_error_to_503_not_401(monkeypatch):
    def down(settings, token):
        raise TransportError("could not reach google")
    monkeypatch.setattr(auth, "_verify_firebase_token_sync", down)
    with pytest.raises(HTTPException) as exc_info:
        await auth.verify_firebase_token(_settings(), "tok")
    assert exc_info.value.status_code == 503


async def test_verify_times_out_to_503_without_blocking_the_event_loop(monkeypatch):
    monkeypatch.setattr(auth, "FIREBASE_VERIFY_TIMEOUT_SECONDS", 0.1)
    monkeypatch.setattr(auth, "_verify_firebase_token_sync", lambda settings, token: time.sleep(0.5))
    ticks = 0

    async def ticker():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.01)
            ticks += 1

    ticker_task = asyncio.create_task(ticker())
    try:
        with pytest.raises(HTTPException) as exc_info:
            await auth.verify_firebase_token(_settings(), "tok")
    finally:
        ticker_task.cancel()
    assert exc_info.value.status_code == 503
    # A blocked loop would have let the ticker run ~0 times during the wait.
    assert ticks >= 5


# ---- /auth/firebase/exchange handler ----

async def test_exchange_issues_tokens_for_an_existing_active_user(db, monkeypatch):
    await _add_user(db)

    async def ok(settings, token):
        return {"email": "OWNER@example.com"}
    monkeypatch.setattr(auth, "verify_firebase_token", ok)
    result = await main.firebase_exchange(FirebaseExchangeRequest(id_token="tok"), _request(db))
    assert result["tokens"]["access_token"]
    assert result["user"]["email"] == "owner@example.com"


async def test_exchange_returns_404_when_no_account_exists(db, monkeypatch):
    async def ok(settings, token):
        return {"email": "nobody@example.com"}
    monkeypatch.setattr(auth, "verify_firebase_token", ok)
    with pytest.raises(HTTPException) as exc_info:
        await main.firebase_exchange(FirebaseExchangeRequest(id_token="tok"), _request(db))
    assert exc_info.value.status_code == 404


async def test_exchange_propagates_503_from_verification(db, monkeypatch):
    async def unavailable(settings, token):
        raise HTTPException(status_code=503, detail="down")
    monkeypatch.setattr(auth, "verify_firebase_token", unavailable)
    with pytest.raises(HTTPException) as exc_info:
        await main.firebase_exchange(FirebaseExchangeRequest(id_token="tok"), _request(db))
    assert exc_info.value.status_code == 503


async def test_exchange_logs_the_failing_stage_for_unexpected_errors(db, monkeypatch):
    await _add_user(db)

    async def ok(settings, token):
        return {"email": "owner@example.com"}

    async def boom(*args, **kwargs):
        raise RuntimeError("db exploded")
    logged = []
    monkeypatch.setattr(auth, "verify_firebase_token", ok)
    monkeypatch.setattr(auth, "issue_tokens", boom)
    monkeypatch.setattr(main, "log_event", lambda name, payload=None, severity="info": logged.append((name, payload)))
    with pytest.raises(RuntimeError):
        await main.firebase_exchange(FirebaseExchangeRequest(id_token="tok"), _request(db))
    assert logged == [("auth.firebase_exchange_failed", {"stage": "issue_tokens", "error_type": "RuntimeError"})]
