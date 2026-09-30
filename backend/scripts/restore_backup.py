"""Restore drill: load a backup into a SCRATCH Turso database and check the row counts.

    python scripts/restore_backup.py --file rook-backup.json.gz.enc --target-url libsql://scratch-db.turso.io \
        --target-token <token> --key <BACKUP_ENCRYPTION_KEY> --yes

The target must be an empty database that is NOT the production one; the script refuses
to run if the target URL equals the TURSO_URL in backend/.env. Nothing is ever written to
the source. Run quarterly and record the result (see docs/OPERATIONS.md).
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import backup  # noqa: E402
from app.migrations import migrate  # noqa: E402
from app.settings import Settings, get_settings  # noqa: E402
from app.turso import TursoPipelineClient  # noqa: E402


def _norm(url: str) -> str:
    return url.strip().removeprefix("libsql://").removeprefix("https://").rstrip("/").lower()


def same_database(a: str, b: str) -> bool:
    return bool(a.strip()) and _norm(a) == _norm(b)


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--file", required=True)
    parser.add_argument("--target-url", required=True)
    parser.add_argument("--target-token", required=True)
    parser.add_argument("--key", help="defaults to BACKUP_ENCRYPTION_KEY")
    parser.add_argument("--yes", action="store_true", help="actually write to the target")
    args = parser.parse_args()
    current = get_settings()
    if same_database(args.target_url, current.turso_url):
        print("Refusing: the target is the configured (production) database. Restore into a scratch database.")
        return 2
    key = args.key or current.backup_encryption_key
    dump = backup.unseal(Path(args.file).read_bytes(), key)
    print(f"backup of {dump['created_at']}, schema v{dump['schema_version']}: "
          f"{sum(dump['row_counts'].values())} rows in {len(dump['tables'])} tables")
    if not args.yes:
        print("dry run; add --yes to restore into", args.target_url)
        return 0
    db = TursoPipelineClient(Settings(_env_file=None, turso_url=args.target_url, turso_auth_token=args.target_token))
    try:
        await migrate(db)
        restored = await backup.restore_backup(db, dump)
        bad = await backup.verify_restore(db, dump)
        print(f"restored {sum(restored.values())} rows")
        if bad:
            print("ROW COUNT MISMATCH:", bad)
            return 1
        print("drill passed: every table matches the backup")
        return 0
    finally:
        await db.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
