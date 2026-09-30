from __future__ import annotations

import os

# Tests must never reach real services. Settings() reads backend/.env, so blank out every
# external endpoint/credential *before* any app module builds its settings.
for _name in ("OCI_PAR_URL", "TURSO_URL", "TURSO_AUTH_TOKEN", "AXIOM_TOKEN", "AXIOM_DATASET", "AXIOM_EDGE_URL", "FIREBASE_PROJECT_ID"):
    os.environ[_name] = ""

import pytest_asyncio

from app.migrations import migrate
from fake_turso import FakeTursoClient


@pytest_asyncio.fixture
async def db():
    """A fresh, fully-migrated FakeTursoClient for each test.

    Async fixture -- this repo has no pytest.ini/pyproject.toml, so
    pytest-asyncio runs in its default *strict* mode, where a plain
    @pytest.fixture on an async function silently doesn't get awaited
    correctly. Must be @pytest_asyncio.fixture specifically.
    """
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
