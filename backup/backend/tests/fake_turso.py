from __future__ import annotations

import sqlite3
from typing import Any, Iterable

from app.turso import ExecuteResult


class FakeTursoClient:
    """Duck-typed stand-in for TursoPipelineClient, backed by real sqlite3 in
    :memory: mode. Nothing in domain.py/main.py does isinstance checks against
    TursoPipelineClient, so this drops in directly wherever `db` is threaded
    through.

    Deliberately non-transactional per statement, matching Turso's actual
    pipeline endpoint (confirmed by reading turso.py: no BEGIN/COMMIT
    anywhere, each statement in a batch commits as it's processed). A fully
    transactional fake would be *more* forgiving than production and could
    mask exactly the class of bug this test suite exists to catch.
    """

    def __init__(self, transactional: bool = False) -> None:
        # Mirrors TursoPipelineClient.transactional_batches: when True, batch() is all-or-nothing.
        self.transactional_batches = transactional
        self._conn = sqlite3.connect(":memory:")
        self._conn.row_factory = sqlite3.Row
        self._conn.isolation_level = None  # autocommit -- each statement lands immediately

    @property
    def configured(self) -> bool:
        return True

    async def close(self) -> None:
        self._conn.close()

    async def query(self, sql: str, args: Iterable[Any] = ()) -> list[dict[str, Any]]:
        cursor = self._conn.execute(sql, tuple(args))
        return [dict(row) for row in cursor.fetchall()]

    async def one(self, sql: str, args: Iterable[Any] = ()) -> dict[str, Any] | None:
        rows = await self.query(sql, args)
        return rows[0] if rows else None

    async def execute(self, sql: str, args: Iterable[Any] = ()) -> ExecuteResult:
        cursor = self._conn.execute(sql, tuple(args))
        return ExecuteResult(affected_rows=cursor.rowcount if cursor.rowcount >= 0 else 0,
                              last_insert_id=cursor.lastrowid)

    async def query_all(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[list[dict[str, Any]]]:
        statements = list(statements)
        if not statements:
            return []
        self._conn.execute("BEGIN")
        try:
            return [[dict(row) for row in self._conn.execute(sql, tuple(args)).fetchall()] for sql, args in statements]
        finally:
            self._conn.execute("COMMIT")

    async def batch(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[ExecuteResult]:
        statements = list(statements)
        transactional = self.transactional_batches and len(statements) > 1
        results: list[ExecuteResult] = []
        if transactional:
            self._conn.execute("BEGIN")
        try:
            for sql, args in statements:
                cursor = self._conn.execute(sql, tuple(args))
                results.append(ExecuteResult(affected_rows=cursor.rowcount if cursor.rowcount >= 0 else 0,
                                             last_insert_id=cursor.lastrowid))
        except Exception:
            if transactional:
                self._conn.execute("ROLLBACK")
            raise
        if transactional:
            self._conn.execute("COMMIT")
        return results

    async def atomic_batch(self, statements: Iterable[tuple[str, list[Any] | tuple[Any, ...]]]) -> list[ExecuteResult]:
        """Run every statement in one SQLite transaction, independent of batch mode."""
        self._conn.execute("BEGIN")
        try:
            results = []
            for sql, args in statements:
                cursor = self._conn.execute(sql, tuple(args))
                results.append(ExecuteResult(affected_rows=cursor.rowcount if cursor.rowcount >= 0 else 0,
                                             last_insert_id=cursor.lastrowid))
            self._conn.execute("COMMIT")
            return results
        except Exception:
            self._conn.execute("ROLLBACK")
            raise
