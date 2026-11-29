"""Take a logical backup now (the worker does this nightly).

    python scripts/run_backup.py            # uses TURSO_*, OCI_PAR_URL and BACKUP_ENCRYPTION_KEY from backend/.env
    python scripts/run_backup.py --to FILE  # write the encrypted file locally instead of uploading
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import backup  # noqa: E402
from app.settings import get_settings  # noqa: E402
from app.storage import ObjectStorage  # noqa: E402
from app.turso import TursoPipelineClient  # noqa: E402

KEY_HELP = 'Generate one with: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"'


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--to", help="write the encrypted backup to this file instead of uploading")
    args = parser.parse_args()
    settings = get_settings()
    if not settings.backup_encryption_key.strip():
        print("BACKUP_ENCRYPTION_KEY is not set. " + KEY_HELP)
        return 1
    db = TursoPipelineClient(settings)
    if not db.configured:
        print("TURSO_URL / TURSO_AUTH_TOKEN are not set")
        return 1
    now = datetime.now(timezone.utc)
    try:
        if args.to:
            dump = await backup.dump_database(db, now)
            Path(args.to).write_bytes(backup.seal(dump, settings.backup_encryption_key))
            print(f"wrote {args.to}: {sum(dump['row_counts'].values())} rows in {len(dump['row_counts'])} tables")
            return 0
        storage = ObjectStorage(settings)
        if not storage.configured:
            print("OCI_PAR_URL is not set; use --to FILE or configure object storage")
            return 1
        result = await backup.run_backup(db, storage, settings, now)
        print(f"uploaded {result['object_key']} ({result['size_bytes']} bytes); pruned {result['pruned']} old backup(s)")
        return 0
    finally:
        await db.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
