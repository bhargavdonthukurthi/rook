from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Any, Iterable

from fastapi import HTTPException, status
import httpx

from .settings import Settings


class TursoError(RuntimeError):
    pass


@dataclass
class ExecuteResult:
    affected_rows: int
    last_insert_id: int | None


class TursoPipelineClient:
    """Minimal async client for Turso's HTTP pipeline endpoint.

    Keeping the protocol adapter local makes the server the only component
    holding Turso credentials while retaining the existing libSQL database.
    """

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        raw_url = settings.turso_url.strip()
        if raw_url.startswith("libsql://"):
            raw_url = "https://" + raw_url.removeprefix("libsql://")
        self.endpoint = (raw_url.rstrip("/") + "/v2/pipeline") if raw_url else ""
        self.token = settings.turso_auth_token
        self._client = client or httpx.AsyncClient(timeout=30.0)
        self._owns_client = client is None

    @property
    def configured(self) -> bool:
        return bool(self.endpoint and self.token)

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def query(self, sql: str, args: Iterable[Any] = ()) -> list[dict[str, Any]]:
        result = await self._request(sql, list(args))
        columns = [column["name"] for column in (result.get("cols") or [])]
        return [
            {columns[index]: self._decode_value(value) for index, value in enumerate(row)}
            for row in (result.get("rows") or [])
        ]

    async def one(self, sql: str, args: Iterable[Any] = ()) -> dict[str, Any] | None:
        rows = await self.query(sql, args)
        return rows[0] if rows else None

    async def execute(self, sql: str, args: Iterable[Any] = ()) -> ExecuteResult:
        result = await self._request(sql, list(args))
        raw_id = result.get("last_insert_rowid")
        try:
            last_id = int(raw_id) if raw_id is not None else None
        except (TypeError, ValueError):
            last_id = None
        return ExecuteResult(int(result.get("affected_row_count") or 0), last_id)

    async def batch(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> None:
        requests = [
            {"type": "execute", "stmt": {"sql": sql, "args": [self._encode_arg(arg) for arg in args]}}
            for sql, args in statements
        ]
        await self._post(requests)

    async def _request(self, sql: str, args: list[Any]) -> dict[str, Any]:
        results = await self._post([
            {"type": "execute", "stmt": {"sql": sql, "args": [self._encode_arg(arg) for arg in args]}}
        ])
        if not results:
            return {}
        response = results[0].get("response", {})
        if not isinstance(response, dict):
            return {}
        return response.get("result") or {}

    async def _post(self, requests: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not self.configured:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Turso database is not configured. Please set TURSO_URL and TURSO_AUTH_TOKEN in environment or backend/.env",
            )
        response = await self._client.post(
            self.endpoint,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
            json={"requests": [*requests, {"type": "close"}]},
        )
        if response.status_code != 200:
            raise TursoError(f"Turso HTTP {response.status_code}: {response.text}")
        body = response.json()
        results = body.get("results", [])
        for result in results:
            if result.get("type") == "error":
                raise TursoError(str(result.get("error")))
        return results[:-1] if results and results[-1].get("type") == "ok" else results


    @staticmethod
    def _encode_arg(value: Any) -> dict[str, Any]:
        if value is None:
            return {"type": "null", "value": None}
        if isinstance(value, bool):
            return {"type": "integer", "value": "1" if value else "0"}
        if isinstance(value, int):
            return {"type": "integer", "value": str(value)}
        if isinstance(value, float):
            return {"type": "float", "value": value}
        if isinstance(value, bytes):
            return {"type": "blob", "base64": base64.b64encode(value).decode("ascii")}
        return {"type": "text", "value": str(value)}

    @staticmethod
    def _decode_value(value: dict[str, Any]) -> Any:
        value_type = value.get("type")
        raw = value.get("value")
        if value_type == "null":
            return None
        if value_type == "integer":
            return int(raw)
        if value_type == "float":
            return float(raw)
        if value_type == "blob":
            return base64.b64decode(value.get("base64") or raw or "")
        return raw
