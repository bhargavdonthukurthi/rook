from __future__ import annotations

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
