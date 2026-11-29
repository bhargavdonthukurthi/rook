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
        self.transactional_batches = settings.turso_transactional_batches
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

    async def batch(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[ExecuteResult]:
        """Run several statements in one round trip; returns one ExecuteResult per statement."""
        statements = list(statements)
        if self.transactional_batches and len(statements) > 1:
            return await self._transactional_batch(statements)
        # Legacy path: independent statements. A failure does not stop or undo the others.
        requests = [
            {"type": "execute", "stmt": {"sql": sql, "args": [self._encode_arg(arg) for arg in args]}}
            for sql, args in statements
        ]
        results = await self._post(requests)
        return [self._execute_result((item.get("response") or {}).get("result")) for item in results]

    async def atomic_batch(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[ExecuteResult]:
        """Run statements in one transaction regardless of the default batch mode."""
        return await self._transactional_batch(list(statements))

    async def query_all(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[list[dict[str, Any]]]:
        """Run several SELECTs inside one read transaction (one round trip), so they all see the same moment of the database.
        Returns the rows of each statement, in order."""
        statements = list(statements)
        if not statements:
            return []
        count = len(statements)
        steps: list[dict[str, Any]] = [{"stmt": {"sql": "BEGIN"}}]
        for index, (sql, args) in enumerate(statements):
            steps.append({
                "stmt": {"sql": sql, "args": [self._encode_arg(arg) for arg in args]},
                "condition": {"type": "ok", "step": index},
            })
        commit_step = count + 1
        steps.append({"stmt": {"sql": "COMMIT"}, "condition": {"type": "ok", "step": count}})
        steps.append({"stmt": {"sql": "ROLLBACK"}, "condition": {"type": "not", "cond": {"type": "ok", "step": commit_step}}})
        results = await self._post([{"type": "batch", "batch": {"steps": steps}}])
        outcome = ((results[0].get("response") or {}) if results else {}).get("result") or {}
        for error in (outcome.get("step_errors") or [])[: commit_step + 1]:
            if error:
                raise TursoError(str(error.get("message") or error))
        step_results = outcome.get("step_results") or []
        decoded: list[list[dict[str, Any]]] = []
        for i in range(1, count + 1):
            result = (step_results[i] if i < len(step_results) else None) or {}
            columns = [column["name"] for column in (result.get("cols") or [])]
            decoded.append([
                {columns[index]: self._decode_value(value) for index, value in enumerate(row)}
                for row in (result.get("rows") or [])
            ])
        return decoded

    @staticmethod
    def _execute_result(result: dict[str, Any] | None) -> ExecuteResult:
        result = result or {}
        raw_id = result.get("last_insert_rowid")
        try:
            last_id = int(raw_id) if raw_id is not None else None
        except (TypeError, ValueError):
            last_id = None
        return ExecuteResult(int(result.get("affected_row_count") or 0), last_id)

    async def _transactional_batch(self, statements: list[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[ExecuteResult]:
        """All-or-nothing batch using the Hrana `batch` request: BEGIN, each
        statement only if the previous step succeeded, COMMIT only if the last
        statement succeeded, and ROLLBACK if COMMIT did not run successfully."""
        count = len(statements)
        steps: list[dict[str, Any]] = [{"stmt": {"sql": "BEGIN"}}]
        for index, (sql, args) in enumerate(statements):
            steps.append({
                "stmt": {"sql": sql, "args": [self._encode_arg(arg) for arg in args]},
                "condition": {"type": "ok", "step": index},
            })
        commit_step = count + 1
        steps.append({"stmt": {"sql": "COMMIT"}, "condition": {"type": "ok", "step": count}})
        steps.append({"stmt": {"sql": "ROLLBACK"}, "condition": {"type": "not", "cond": {"type": "ok", "step": commit_step}}})
        results = await self._post([{"type": "batch", "batch": {"steps": steps}}])
        response = (results[0].get("response") or {}) if results else {}
        outcome = response.get("result") or {}
        step_errors = outcome.get("step_errors") or []
        for error in step_errors[: commit_step + 1]:
            if error:
                raise TursoError(str(error.get("message") or error))
        step_results = outcome.get("step_results") or []
        # step 0 is BEGIN; the caller's statements are steps 1..count
        return [self._execute_result(step_results[i] if i < len(step_results) else None) for i in range(1, count + 1)]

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
            # The server sends unpadded base64; the decoder needs the padding restored.
            encoded = value.get("base64") or raw or ""
            return base64.b64decode(encoded + "=" * (-len(encoded) % 4))
        return raw
