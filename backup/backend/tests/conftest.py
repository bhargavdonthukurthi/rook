from __future__ import annotations

import os

# Tests must never reach real services. Settings() reads backend/.env, so blank out every
# external endpoint/credential *before* any app module builds its settings.
for _name in ("OCI_PAR_URL", "TURSO_URL", "TURSO_AUTH_TOKEN", "AXIOM_TOKEN", "AXIOM_DATASET", "AXIOM_EDGE_URL", "FIREBASE_PROJECT_ID"):
    os.environ[_name] = ""

from urllib.parse import urlparse

import pytest_asyncio

from app.migrations import migrate
from app.settings import Settings
from app.turso import TursoPipelineClient
from fake_turso import FakeTursoClient

# Opt-in: run the `db`-based tests against a real libSQL server (same HTTP protocol as Turso) instead of the sqlite fake, e.g.
#   docker run -d -p 8081:8080 ghcr.io/tursodatabase/libsql-server:latest
#   ROOK_TEST_LIBSQL_URL=http://127.0.0.1:8081 python -m pytest tests/test_numbering.py
# Set ROOK_TEST_LIBSQL_TX=1 to exercise transactional batches. Every table is dropped before each test, so only a throwaway local
# server is accepted -- never point this at Turso itself.
LIBSQL_URL = os.environ.get("ROOK_TEST_LIBSQL_URL", "")


def _require_local(url: str) -> None:
    host = urlparse(url).hostname
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError(f"ROOK_TEST_LIBSQL_URL must point at a local throwaway server, not {host!r}")


async def _wipe(client: TursoPipelineClient) -> None:
    for row in await client.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'"):
        await client.execute(f"DROP TABLE IF EXISTS \"{row['name']}\"")


@pytest_asyncio.fixture
async def db():
    """A fresh, fully-migrated FakeTursoClient for each test.

    Async fixture -- this repo has no pytest.ini/pyproject.toml, so
    pytest-asyncio runs in its default *strict* mode, where a plain
    @pytest.fixture on an async function silently doesn't get awaited
    correctly. Must be @pytest_asyncio.fixture specifically.
    """
    if LIBSQL_URL:
        _require_local(LIBSQL_URL)
        client = TursoPipelineClient(Settings(
            _env_file=None, turso_url=LIBSQL_URL, turso_auth_token="local",
            turso_transactional_batches=os.environ.get("ROOK_TEST_LIBSQL_TX") == "1"))
        await _wipe(client)
    else:
        client = FakeTursoClient()
    await migrate(client)
    yield client
    await client.close()


@pytest_asyncio.fixture
async def world():
    from api_world import make_world
    w = await make_world()
    yield w
    await w.client.aclose()
    await w.db.close()


@pytest_asyncio.fixture
async def tx_world():
    """Same world, but on a database whose batches are all-or-nothing (what production runs with the flag on)."""
    from api_world import make_world
    w = await make_world(transactional=True)
    yield w
    await w.client.aclose()
    await w.db.close()
