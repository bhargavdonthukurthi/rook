from __future__ import annotations

import asyncio
import logging
import time
import traceback
from datetime import UTC, datetime
from typing import Any, Callable

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from .settings import Settings, get_settings

logger = logging.getLogger("rook.observability")
logger.setLevel(logging.INFO)
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] [rook.observability] %(message)s", datefmt="%Y-%m-%d %H:%M:%S"))
    logger.addHandler(_handler)
    logger.propagate = False


def _format_event_summary(event: dict[str, Any]) -> str:
    evt_type = event.get("event_type", "event")
    if evt_type == "http_request":
        base = f"HTTP {event.get('method')} {event.get('path')} -> {event.get('status_code')} ({event.get('duration_ms')}ms)"
        if event.get("error"):
            base += f" [Error: {event.get('error')}]"
        return base
    return f"{evt_type}: {event}"


class ObservabilityService:
    """Manages Axiom logging and event ingestion with safe local fallback."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._client: Any | None = None
        self._init_client()

    def _init_client(self) -> None:
        token = self.settings.axiom_token.strip()
        dataset = self.settings.axiom_dataset.strip()
        edge_url = getattr(self.settings, "axiom_edge_url", "").strip() or None
        if token and dataset:
            try:
                from axiom_py import AsyncClient

                self._client = AsyncClient(token=token, edge_url=edge_url)
                logger.info(f"Axiom logging initialized for dataset: '{dataset}' (edge: {edge_url or 'default'})")
            except Exception as exc:
                logger.warning(f"Failed to initialize Axiom client: {exc}")
                self._client = None
        else:
            self._client = None

    @property
    def is_configured(self) -> bool:
        return (
            self._client is not None
            and bool(self.settings.axiom_token.strip())
            and bool(self.settings.axiom_dataset.strip())
        )

    @property
    def dataset(self) -> str:
        return self.settings.axiom_dataset.strip()

    async def ingest_events(self, events: list[dict[str, Any]]) -> None:
        """Safely ingest events to Axiom asynchronously without raising exceptions."""
        if not events:
            return

        if not self.is_configured:
            for event in events:
                level = (
                    logging.ERROR
                    if event.get("severity") == "error"
                    else (logging.WARNING if event.get("severity") == "warning" else logging.INFO)
                )
                logger.log(level, f"[Axiom Fallback] {_format_event_summary(event)}")
            return

        try:
            await self._client.ingest_events(self.dataset, events)
        except Exception as exc:
            err_str = str(exc)
            # Auto-heal edge deployment requirement (e.g. "eu-central-1" required by Axiom)
            if "edge deployment domain" in err_str:
                import re
                match = re.search(r'must use the "([^"]+)" edge deployment domain', err_str)
                if match:
                    edge_region = match.group(1)
                    new_edge_url = f"https://{edge_region}.aws.edge.axiom.co"
                    logger.info(f"Auto-configured Axiom edge_url to: {new_edge_url}")
                    from axiom_py import AsyncClient
                    token = self.settings.axiom_token.strip()
                    try:
                        await self._client.close()
                    except Exception:
                        pass
                    self._client = AsyncClient(token=token, edge_url=new_edge_url)
                    try:
                        await self._client.ingest_events(self.dataset, events)
                        return
                    except Exception as retry_exc:
                        logger.warning(f"Failed to ingest to Axiom after auto-healing edge: {retry_exc}")
                        return
            logger.warning(f"Failed to ingest {len(events)} event(s) to Axiom: {exc}")

    def dispatch_event(self, event: dict[str, Any]) -> None:
        """Non-blocking fire-and-forget dispatch of a single event."""
        events = [event]
        if not self.is_configured:
            level = (
                logging.ERROR
                if event.get("severity") == "error"
                else (logging.WARNING if event.get("severity") == "warning" else logging.INFO)
            )
            logger.log(level, f"[Axiom Fallback] {_format_event_summary(event)}")
            return

        try:
            loop = asyncio.get_running_loop()
            loop.create_task(self.ingest_events(events))
        except RuntimeError:
            # Fallback if outside an active asyncio event loop
            logger.info(f"[Axiom Fallback] {_format_event_summary(event)}")

    async def close(self) -> None:
        if self._client is not None:
            try:
                await self._client.close()
            except Exception as exc:
                logger.debug(f"Error closing Axiom client: {exc}")
            finally:
                self._client = None


_observability_service: ObservabilityService | None = None


def get_observability(settings: Settings | None = None) -> ObservabilityService:
    global _observability_service
    if _observability_service is None or (settings is not None and settings != _observability_service.settings):
        _observability_service = ObservabilityService(settings)
    return _observability_service


def log_event(event_name: str, payload: dict[str, Any] | None = None, severity: str = "info") -> None:
    """Helper function for route handlers or services to dispatch custom application events to Axiom."""
    service = get_observability()
    event = {
        "_time": datetime.now(UTC).isoformat(),
        "event_type": event_name,
        "severity": severity,
        **(payload or {}),
    }
    service.dispatch_event(event)


async def log_event_async(event_name: str, payload: dict[str, Any] | None = None, severity: str = "info") -> None:
    """Async helper function for route handlers to dispatch custom application events to Axiom."""
    service = get_observability()
    event = {
        "_time": datetime.now(UTC).isoformat(),
        "event_type": event_name,
        "severity": severity,
        **(payload or {}),
    }
    await service.ingest_events([event])


class AxiomLoggingMiddleware(BaseHTTPMiddleware):
    """ASGI HTTP middleware that records incoming request metrics, status code, latency,

    and captures unhandled errors to Axiom.
    """

    async def dispatch(self, request: Request, call_next: Callable[[Request], Any]) -> Response:
        start_time = time.perf_counter()
        timestamp = datetime.now(UTC).isoformat()
        client_host = request.client.host if request.client else None
        method = request.method
        path = request.url.path
        query = str(request.url.query) if request.url.query else None
        user_agent = request.headers.get("user-agent")

        service = get_observability(getattr(request.app.state, "settings", None))

        try:
            response = await call_next(request)
            duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
            status_code = response.status_code

            severity = "info"
            if status_code >= 500:
                severity = "error"
            elif status_code >= 400:
                severity = "warning"

            event: dict[str, Any] = {
                "_time": timestamp,
                "event_type": "http_request",
                "method": method,
                "path": path,
                "query": query,
                "client_host": client_host,
                "user_agent": user_agent,
                "status_code": status_code,
                "duration_ms": duration_ms,
                "severity": severity,
            }

            # If request.state recorded an unhandled exception info, include it
            if hasattr(request.state, "error_traceback"):
                event["error"] = getattr(request.state, "error_message", None)
                event["error_type"] = getattr(request.state, "error_type", None)
                event["traceback"] = getattr(request.state, "error_traceback", None)

            service.dispatch_event(event)
            return response

        except Exception as exc:
            duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
            tb = traceback.format_exc()
            error_event = {
                "_time": timestamp,
                "event_type": "http_request_exception",
                "method": method,
                "path": path,
                "query": query,
                "client_host": client_host,
                "user_agent": user_agent,
                "status_code": 500,
                "duration_ms": duration_ms,
                "severity": "error",
                "error": str(exc),
                "error_type": type(exc).__name__,
                "traceback": tb,
            }
            service.dispatch_event(error_event)
            from starlette.responses import JSONResponse
            return JSONResponse(
                status_code=500,
                content={"detail": "Internal server error"},
            )
