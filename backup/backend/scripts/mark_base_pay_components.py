"""Flag EARNING components that only mirror an agreement's base rate as base pay (meta_json.base_pay = true).

Payroll already ignores such components (see _is_base_pay_component in app/domain.py), but older data has auto-created
"Hourly Rate" / "Basic Salary" components without the flag, so the UI still lists them as extra pay.

    python scripts/mark_base_pay_components.py                  # dry run: prints what would be flagged
    python scripts/mark_base_pay_components.py --org-id 3       # dry run for one organization
    python scripts/mark_base_pay_components.py --apply          # flag them (merges into meta_json; nothing else changes)

A component matches when it is an EARNING, its name (trimmed, lowercased) is one of the base-pay names payroll uses,
its amount_minor equals the agreement's rate_minor, and it is not already flagged. A real allowance that happens to be
called "Salary" but has a different amount is left alone. Rows are never deleted and amounts are never touched.
Safe to re-run.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.domain import _BASE_PAY_COMPONENT_NAMES  # noqa: E402
from app.settings import get_settings  # noqa: E402
from app.turso import TursoPipelineClient  # noqa: E402

COLUMNS = (
    ("org_id", "org_id"), ("employee_id", "employee_id"), ("compensation_id", "compensation_id"),
    ("component_id", "component id"), ("name", "name"), ("amount_minor", "amount_minor"),
    ("pay_type", "pay_type"), ("rate_minor", "rate_minor"),
)


def _meta(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    try:
        meta = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return meta if isinstance(meta, dict) else {}


async def find_base_pay_components(db, org_id: int | None = None) -> list[dict[str, Any]]:
    """Unflagged EARNING components that mirror their agreement's base rate. Queried one organization at a time."""
    org_ids = [org_id] if org_id is not None else [int(r["id"]) for r in await db.query("SELECT id FROM orgs ORDER BY id")]
    found: list[dict[str, Any]] = []
    for oid in org_ids:
        rows = await db.query(
            "SELECT c.org_id AS org_id, c.employee_id AS employee_id, c.id AS compensation_id, cc.id AS component_id, "
            "cc.name AS name, cc.amount_minor AS amount_minor, cc.meta_json AS meta_json, "
            "c.pay_type AS pay_type, c.rate_minor AS rate_minor "
            "FROM compensation_components cc "
            "JOIN employee_compensation c ON c.id = cc.compensation_id AND c.org_id = cc.org_id "
            "WHERE cc.org_id = ? AND c.org_id = ? AND cc.component_type = 'EARNING' "
            "ORDER BY c.employee_id, c.id, cc.id",
            [oid, oid])
        for row in rows:
            if (row["name"] or "").strip().lower() not in _BASE_PAY_COMPONENT_NAMES:
                continue
            if int(row["amount_minor"] or 0) != int(row["rate_minor"] or 0):
                continue
            meta = _meta(row["meta_json"])
            if meta.get("base_pay"):
                continue
            found.append({**row, "meta_json": meta})
    return found


async def mark_base_pay_components(db, rows: list[dict[str, Any]]) -> int:
    """Set meta_json.base_pay = true on each row's component (existing keys are kept). Returns how many were written."""
    written = 0
    for row in rows:
        meta = {**_meta(row.get("meta_json")), "base_pay": True}
        result = await db.execute(
            "UPDATE compensation_components SET meta_json = ? WHERE id = ? AND org_id = ?",
            [json.dumps(meta), row["component_id"], row["org_id"]])
        written += result.affected_rows
    return written


def _print_table(rows: list[dict[str, Any]]) -> None:
    cells = [[str(row[key]) for key, _ in COLUMNS] for row in rows]
    widths = [max([len(title)] + [len(line[i]) for line in cells]) for i, (_, title) in enumerate(COLUMNS)]
    print("  ".join(title.ljust(widths[i]) for i, (_, title) in enumerate(COLUMNS)))
    for line in cells:
        print("  ".join(value.ljust(widths[i]) for i, value in enumerate(line)))


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--org-id", type=int, help="only this organization")
    parser.add_argument("--apply", action="store_true", help="write the flag (default is a dry run)")
    args = parser.parse_args()
    settings = get_settings()
    db = TursoPipelineClient(settings)
    if not db.configured:
        print("TURSO_URL / TURSO_AUTH_TOKEN are not set")
        return 1
    try:
        rows = await find_base_pay_components(db, args.org_id)
        if rows:
            _print_table(rows)
        if args.apply:
            written = await mark_base_pay_components(db, rows)
            print(f"applied: flagged {written} of {len(rows)} component(s) as base pay")
        else:
            print(f"dry run: {len(rows)} component(s) would be flagged as base pay; add --apply to do it")
        return 0
    finally:
        await db.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
