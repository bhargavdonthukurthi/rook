"""Verify that TursoPipelineClient's transactional batch really rolls back on a real Turso database.

Usage (from backend/, with TURSO_URL / TURSO_AUTH_TOKEN in .env or the environment):

    python scripts/verify_turso_transactions.py --yes

Only a uniquely named scratch table is created and dropped. Point TURSO_URL at a
development database or branch, not production data you care about.
"""
from __future__ import annotations

import argparse
import asyncio
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.settings import Settings  # noqa: E402
from app.turso import TursoError, TursoPipelineClient  # noqa: E402


async def main(confirmed: bool) -> int:
    base = Settings()
    if not (base.turso_url and base.turso_auth_token):
        print("TURSO_URL / TURSO_AUTH_TOKEN are not configured.")
        return 2
    print(f"Target database: {base.turso_url}")
    if not confirmed:
        print("Re-run with --yes to create and drop a scratch table there.")
        return 2

    table = f"_txn_verify_{secrets.token_hex(4)}"
    ok = True
    transactional = TursoPipelineClient(base.model_copy(update={"turso_transactional_batches": True}))
    legacy = TursoPipelineClient(base.model_copy(update={"turso_transactional_batches": False}))
    try:
        await transactional.execute(f"CREATE TABLE {table} (a INTEGER PRIMARY KEY)")

        failing = [
            (f"INSERT INTO {table} (a) VALUES (?)", [1]),
            (f"INSERT INTO {table} (a) VALUES (?)", [2]),
            (f"INSERT INTO {table} (a) VALUES (?)", [2]),  # duplicate primary key -> fails
            (f"INSERT INTO {table} (a) VALUES (?)", [3]),
        ]
        try:
            await transactional.batch(failing)
            print("FAIL: transactional batch with a failing statement did not raise")
            ok = False
        except TursoError as exc:
            print(f"ok   raised as expected: {exc}")
        rows = await transactional.query(f"SELECT COUNT(*) AS n FROM {table}")
        if int(rows[0]["n"]) == 0:
            print("ok   nothing persisted after the failed transactional batch (rolled back)")
        else:
            print(f"FAIL: {rows[0]['n']} row(s) persisted after a failed transactional batch")
            ok = False

        good = [(f"INSERT INTO {table} (a) VALUES (?)", [n]) for n in (10, 11, 12)]
        await transactional.batch(good)
        rows = await transactional.query(f"SELECT COUNT(*) AS n FROM {table}")
        if int(rows[0]["n"]) == 3:
            print("ok   successful transactional batch committed all 3 rows")
        else:
            print(f"FAIL: expected 3 committed rows, found {rows[0]['n']}")
            ok = False

        await transactional.execute(f"DELETE FROM {table}")
        try:
            await legacy.batch(failing)
        except TursoError:
            pass
        rows = await legacy.query(f"SELECT COUNT(*) AS n FROM {table}")
        print(f"info legacy (non-transactional) batch left {rows[0]['n']} row(s) behind after the same failure")
    finally:
        try:
            await transactional.execute(f"DROP TABLE IF EXISTS {table}")
        finally:
            await transactional.close()
            await legacy.close()

    print("\nRESULT:", "PASS - safe to set TURSO_TRANSACTIONAL_BATCHES=true" if ok else "FAIL - leave the flag off")
    return 0 if ok else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--yes", action="store_true", help="confirm creating/dropping a scratch table")
    raise SystemExit(asyncio.run(main(parser.parse_args().yes)))
