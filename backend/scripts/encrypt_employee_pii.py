"""Seal existing plaintext employee PII, or re-seal it after a key rotation.

    python scripts/encrypt_employee_pii.py          # dry run: counts what would change
    python scripts/encrypt_employee_pii.py --yes    # do it

Needs PII_ENCRYPTION_KEY. For a rotation, put the NEW key first (PII_ENCRYPTION_KEY=new,old),
run this once, then drop the old key. Safe to re-run.
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import pii  # noqa: E402
from app.settings import get_settings  # noqa: E402
from app.turso import TursoPipelineClient  # noqa: E402

KEY_HELP = 'Generate one with: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"'


async def seal_all(db, vault: pii.PiiVault, *, apply: bool) -> dict[str, int]:
    counts = {"sealed": 0, "rotated": 0, "current": 0, "unreadable": 0}
    for row in await db.query("SELECT * FROM employees ORDER BY id"):
        token = row.get("pii_enc")
        if token:
            try:
                values = vault.open(token)
            except pii.PiiUnavailable:
                counts["unreadable"] += 1
                continue
            if vault.is_current(token):
                counts["current"] += 1
                continue
            counts["rotated"] += 1
        else:
            values = {f: row.get(f) for f in pii.PII_FIELDS}
            counts["sealed"] += 1
        if apply:
            await db.execute(
                "UPDATE employees SET pii_enc = ?, salary = NULL, national_id = '', passport_number = '', date_of_birth = NULL WHERE id = ?",
                [vault.seal(values), row["id"]])
    return counts


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--yes", action="store_true")
    args = parser.parse_args()
    settings = get_settings()
    vault = pii.PiiVault(settings)
    if not vault.enabled:
        print("PII_ENCRYPTION_KEY is not set. " + KEY_HELP)
        return 1
    db = TursoPipelineClient(settings)
    try:
        counts = await seal_all(db, vault, apply=args.yes)
        print(("applied: " if args.yes else "dry run: ") + ", ".join(f"{k}={v}" for k, v in counts.items()))
        return 1 if counts["unreadable"] else 0
    finally:
        await db.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
