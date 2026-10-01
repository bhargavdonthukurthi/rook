from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.observability import ObservabilityService, get_observability, log_event, log_event_async
from app.settings import Settings


def test_settings_axiom_defaults() -> None:
    settings = Settings()
    assert hasattr(settings, "axiom_token")
    assert hasattr(settings, "axiom_dataset")


def test_observability_unconfigured_fallback() -> None:
    settings = Settings(axiom_token="", axiom_dataset="")
    service = ObservabilityService(settings)
    assert not service.is_configured
    assert service.dataset == ""

    # Should not raise exception
    service.dispatch_event({"event_type": "test_event", "message": "hello"})


@pytest.mark.asyncio
async def test_observability_ingest_unconfigured() -> None:
    settings = Settings(axiom_token="", axiom_dataset="")
    service = ObservabilityService(settings)
    assert not service.is_configured

    # Empty list and events should run cleanly
    await service.ingest_events([])
    await service.ingest_events([
        {"event_type": "info_event", "severity": "info"},
        {"event_type": "warn_event", "severity": "warning"},
        {"event_type": "err_event", "severity": "error"},
    ])


@pytest.mark.asyncio
async def test_observability_configured_calls_client() -> None:
    settings = Settings(axiom_token="mock_token_123", axiom_dataset="test-dataset")
    service = ObservabilityService(settings)

    mock_client = AsyncMock()
    service._client = mock_client
    assert service.is_configured
    assert service.dataset == "test-dataset"

    events = [{"event_type": "user_action", "user_id": 42}]
    await service.ingest_events(events)

    mock_client.ingest_events.assert_awaited_once_with("test-dataset", events)
    await service.close()


@pytest.mark.asyncio
async def test_observability_ingest_client_failure_is_safe() -> None:
    settings = Settings(axiom_token="mock_token_123", axiom_dataset="test-dataset")
    service = ObservabilityService(settings)

    mock_client = AsyncMock()
    mock_client.ingest_events.side_effect = RuntimeError("Network timeout to Axiom")
    service._client = mock_client

    # Should NOT raise RuntimeError; should handle gracefully
    await service.ingest_events([{"event_type": "test"}])


@pytest.mark.asyncio
async def test_observability_auto_heals_edge_domain() -> None:
    settings = Settings(axiom_token="mock_token_123", axiom_dataset="test-dataset")
    service = ObservabilityService(settings)

    mock_client = AsyncMock()
    mock_client.ingest_events.side_effect = RuntimeError(
        'API error 400: ingest into dataset "fastapi-logs" must use the "eu-central-1" edge deployment domain, not api.axiom.co'
    )
    service._client = mock_client

    with patch("axiom_py.AsyncClient") as mock_async_client_cls:
        healed_client = AsyncMock()
        mock_async_client_cls.return_value = healed_client

        await service.ingest_events([{"event_type": "test_event"}])

        mock_async_client_cls.assert_called_with(
            token="mock_token_123", edge_url="https://eu-central-1.aws.edge.axiom.co"
        )
        healed_client.ingest_events.assert_awaited_once()


@pytest.mark.asyncio
async def test_log_event_helpers() -> None:
    # Synchronous helper
    log_event("custom.sync_event", {"metric": 100}, severity="info")

    # Async helper
    await log_event_async("custom.async_event", {"metric": 200}, severity="warning")


@pytest.mark.asyncio
async def test_http_request_middleware_tracking() -> None:
    service = get_observability()
    ingested_events: list[dict] = []

    with patch.object(service, "dispatch_event", side_effect=lambda evt: ingested_events.append(evt)):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            resp = await client.get("/health")
            assert resp.status_code == 200
            assert resp.json() == {"status": "ok"}

    assert len(ingested_events) >= 1
    req_event = next(e for e in ingested_events if e.get("event_type") == "http_request")
    assert req_event["method"] == "GET"
    assert req_event["path"] == "/health"
    assert req_event["status_code"] == 200
    assert req_event["severity"] == "info"
    assert "duration_ms" in req_event


async def _super_admin(world) -> int:
    await world.db.execute("UPDATE users SET is_super_admin = 1 WHERE id = ?", [world.a.owner_id])
    return world.a.owner_id


@pytest.mark.asyncio
async def test_diagnostic_routes_are_not_public(world) -> None:
    for method, url in (("POST", "/api/v1/observability/test-event"), ("GET", "/api/v1/observability/test-error")):
        anonymous = await world.request(method, url, None, **({"json": {"event_name": "x"}} if method == "POST" else {}))
        ordinary_user = await world.request(method, url, world.a.owner_id, **({"json": {"event_name": "x"}} if method == "POST" else {}))
        assert anonymous.status_code == 401, url
        assert ordinary_user.status_code == 403, url


@pytest.mark.asyncio
async def test_custom_event_route(world) -> None:
    dispatched: list[dict] = []
    service = get_observability()
    admin_id = await _super_admin(world)

    with patch.object(service, "dispatch_event", side_effect=lambda evt: dispatched.append(evt)):
        resp = await world.request(
            "POST", "/api/v1/observability/test-event", admin_id,
            json={"event_name": "app.test_metric", "severity": "info", "data": {"clicks": 5}},
        )
        assert resp.status_code == 200
        assert resp.json() == {"status": "dispatched", "event_name": "app.test_metric"}

    custom_evt = next((e for e in dispatched if e.get("event_type") == "app.test_metric"), None)
    assert custom_evt is not None
    assert custom_evt["clicks"] == 5


@pytest.mark.asyncio
async def test_unhandled_500_exception_capture(world) -> None:
    dispatched: list[dict] = []
    service = get_observability()
    admin_id = await _super_admin(world)

    with patch.object(service, "dispatch_event", side_effect=lambda evt: dispatched.append(evt)):
        resp = await world.request("GET", "/api/v1/observability/test-error", admin_id)
        assert resp.status_code == 500
        assert resp.json() == {"detail": "Internal server error"}

    err_events = [e for e in dispatched if e.get("severity") == "error"]
    assert len(err_events) >= 1

    # Check that error details and traceback were captured
    exception_event = next(e for e in err_events if "RuntimeError" in str(e.get("error_type", "")) or "RuntimeError" in str(e.get("traceback", "")))
    assert "Intentional test 500 error" in str(exception_event.get("error", "")) or "Intentional test 500 error" in str(exception_event.get("traceback", ""))
    assert exception_event["status_code"] == 500
