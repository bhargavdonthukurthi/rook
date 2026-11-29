"""Import workforce employee records and advance payments from handwritten register data.

Usage:
    python scripts/import_workforce_advances.py --dry-run
    python scripts/import_workforce_advances.py --org-id 1 --apply
    python scripts/import_workforce_advances.py --org-id 1 --file data/advances_october_handwritten.json --apply

Matches existing employees by passport number or case-insensitive full name to avoid duplicates.
Safe to re-run.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import datetime, UTC
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.settings import Settings
from app.turso import TursoPipelineClient


def load_dataset(file_path: Path) -> list[dict[str, Any]]:
    if not file_path.exists():
        raise FileNotFoundError(f"Data file not found: {file_path}")
    if file_path.suffix.lower() == ".json":
        with open(file_path, "r", encoding="utf-8") as f:
            return json.load(f)
    elif file_path.suffix.lower() == ".csv":
        import csv
        with open(file_path, "r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            data = []
            for row in reader:
                amt = float(row["advance_amount"]) if row["advance_amount"] else None
                data.append({
                    "entry_number": int(row["entry_number"]),
                    "name_on_sheet": row["name_on_sheet"],
                    "name": row["standard_name"],
                    "role": row["role"],
                    "department": row["department"],
                    "advance_amount": amt,
                    "advance_amount_minor": int(amt * 100) if amt is not None else None,
                    "currency": row["currency"] or "AED",
                    "checked": row["checked"].lower() == "true",
                    "status": row["status"],
                    "passport_number": row["passport_number"] or None,
                    "nationality": row["nationality"] or None,
                    "notes": row["notes"],
                })
            return data
    else:
        raise ValueError(f"Unsupported file format: {file_path.suffix}")


async def sync_workforce_advances(
    db: TursoPipelineClient,
    org_id: int,
    entries: list[dict[str, Any]],
    *,
    apply: bool = False,
    override_currency: str | None = None,
    disburse_all: bool = False,
) -> dict[str, Any]:
    # Check org existence
    org = await db.one("SELECT id, name, currency FROM orgs WHERE id = ?", [org_id])
    if not org:
        raise ValueError(f"Organization ID {org_id} not found in database.")

    org_currency = override_currency or org.get("currency") or "AED"
    today = datetime.now(UTC).strftime("%Y-%m-%d")

    # Fetch existing employees in this org
    existing_employees = await db.query(
        "SELECT id, name, passport_number, employee_code, role, department FROM employees WHERE org_id = ?",
        [org_id]
    )
    emp_by_name = {e["name"].strip().lower(): e for e in existing_employees}
    emp_by_passport = {
        e["passport_number"].strip().upper(): e
        for e in existing_employees
        if e.get("passport_number")
    }

    results = {
        "employees_created": 0,
        "employees_matched": 0,
        "advances_created": 0,
        "advances_skipped": 0,
        "details": [],
    }

    for item in entries:
        std_name = item.get("name", "").strip()
        sheet_name = item.get("name_on_sheet", "").strip()
        passport = (item.get("passport_number") or "").strip().upper()
        role = item.get("role") or "Electrician"
        dept = item.get("department") or "Electrical"
        nationality = item.get("nationality") or "india"
        amount = item.get("advance_amount")
        amount_minor = item.get("advance_amount_minor")
        checked = bool(item.get("checked"))
        currency = item.get("currency") or org_currency

        # Determine advance status
        status = "DISBURSED" if (disburse_all or checked) else "REQUESTED"

        # 1. Match or Create Employee
        emp = None
        if passport and passport in emp_by_passport:
            emp = emp_by_passport[passport]
        elif std_name.lower() in emp_by_name:
            emp = emp_by_name[std_name.lower()]
        elif sheet_name.lower() in emp_by_name:
            emp = emp_by_name[sheet_name.lower()]

        emp_action = "matched"
        emp_id = None

        if emp:
            emp_id = emp["id"]
            results["employees_matched"] += 1
        else:
            emp_action = "created"
            results["employees_created"] += 1
            if apply:
                # Generate unique employee code
                count_row = await db.one("SELECT COUNT(*) as c FROM employees WHERE org_id = ?", [org_id])
                emp_code = f"EMP-{int(count_row['c']) + 1:04d}"
                parts = std_name.split()
                first_name = parts[0] if parts else std_name
                last_name = " ".join(parts[1:]) if len(parts) > 1 else ""

                insert_emp = await db.execute(
                    """INSERT INTO employees (
                        org_id, name, first_name, last_name, role, department,
                        status, nationality, passport_number, employee_code,
                        worker_type, employment_type, joining_date, meta_json,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, 'employee', 'FULL_TIME', ?, '{}', datetime('now'), datetime('now'))""",
                    [org_id, std_name, first_name, last_name, role, dept, nationality, passport, emp_code, today]
                )
                emp_id = insert_emp.last_insert_id
                emp_by_name[std_name.lower()] = {
                    "id": emp_id,
                    "name": std_name,
                    "passport_number": passport,
                    "employee_code": emp_code,
                }
            else:
                emp_id = -1

        # 2. Advance Record
        adv_action = "none"
        if amount_minor and amount_minor > 0:
            # Check if advance already recorded for this employee and sheet line
            existing_adv = None
            if emp_id != -1 and apply:
                existing_adv = await db.one(
                    """SELECT id FROM employee_advances 
                    WHERE org_id = ? AND employee_id = ? AND amount_minor = ? 
                    AND (notes LIKE ? OR notes LIKE ?)""",
                    [org_id, emp_id, amount_minor, f"%Line {item['entry_number']}%", "%Handwritten register%"]
                )

            if existing_adv:
                adv_action = "already_exists"
                results["advances_skipped"] += 1
            else:
                adv_action = f"advance_{status.lower()}"
                results["advances_created"] += 1
                if apply and emp_id != -1:
                    adv_count = await db.one("SELECT COUNT(*) as c FROM employee_advances WHERE org_id = ?", [org_id])
                    adv_num = f"ADV-{int(adv_count['c']) + 1:04d}"
                    notes = f"Handwritten register Line {item['entry_number']} ({sheet_name}). {item.get('notes', '')}".strip()
                    disbursed_dt = today if status == "DISBURSED" else None

                    insert_adv = await db.execute(
                        """INSERT INTO employee_advances (
                            org_id, employee_id, advance_number, advance_type,
                            amount_minor, disbursed_date, status, repaid_amount_minor,
                            recovery_method, notes, currency, meta_json,
                            created_at, updated_at
                        ) VALUES (?, ?, ?, 'SALARY', ?, ?, ?, 0, 'NEXT_PAYROLL', ?, ?, '{}', datetime('now'), datetime('now'))""",
                        [org_id, emp_id, adv_num, amount_minor, disbursed_dt, status, notes, currency]
                    )
                    adv_id = insert_adv.last_insert_id

                    if status == "DISBURSED":
                        await db.execute(
                            """INSERT INTO employee_ledger (
                                org_id, employee_id, entry_date, entry_type, amount_minor,
                                direction, reference_type, reference_id, notes, currency,
                                created_at
                            ) VALUES (?, ?, ?, 'ADVANCE_DISBURSEMENT', ?, 'DEBIT', 'advance', ?, ?, ?, datetime('now'))""",
                            [org_id, emp_id, disbursed_dt, amount_minor, adv_id, f"Advance #{adv_num} (SALARY) disbursed", currency]
                        )
        else:
            results["advances_skipped"] += 1

        results["details"].append({
            "line": item["entry_number"],
            "sheet_name": sheet_name,
            "standard_name": std_name,
            "employee_action": emp_action,
            "advance_amount": amount,
            "currency": currency,
            "advance_action": adv_action,
            "status": status if amount else "N/A",
        })

    return results


async def main() -> None:
    parser = argparse.ArgumentParser(description="Import workforce employee records and advance payments.")
    parser.add_argument("--org-id", type=int, default=1, help="Target Organization ID (default: 1)")
    parser.add_argument("--file", type=str, default="data/advances_october_handwritten.json", help="Path to JSON or CSV dataset")
    parser.add_argument("--apply", action="store_true", help="Apply changes to the database (defaults to dry-run)")
    parser.add_argument("--currency", type=str, default="AED", help="Currency code for advances (default: AED)")
    parser.add_argument("--disburse-all", action="store_true", help="Disburse all advances even if unchecked on sheet")
    args = parser.parse_args()

    settings = Settings()
    if not settings.turso_url:
        print("[!] Warning: TURSO_URL not configured in environment. Using FakeTurso / local mode if available.")

    file_path = Path(__file__).resolve().parent.parent / args.file
    if not file_path.exists():
        file_path = Path(args.file)

    entries = load_dataset(file_path)
    print(f"Loaded {len(entries)} workforce entries from {file_path.name}")
    print(f"Mode: {'APPLY (Live DB Mutation)' if args.apply else 'DRY RUN (Preview Only)'}")
    print(f"Target Organization ID: {args.org_id} | Default Currency: {args.currency}\n")

    db = TursoPipelineClient(settings)
    try:
        res = await sync_workforce_advances(
            db,
            args.org_id,
            entries,
            apply=args.apply,
            override_currency=args.currency,
            disburse_all=args.disburse_all,
        )

        header = f"{'#':<3} {'Sheet Name':<15} {'Standard Name':<20} {'Emp Action':<12} {'Advance':<10} {'Adv Action':<18}"
        print(header)
        print("-" * len(header))
        for d in res["details"]:
            adv_str = f"{d['currency']} {d['advance_amount']}" if d['advance_amount'] else "—"
            print(f"{d['line']:<3} {d['sheet_name']:<15} {d['standard_name']:<20} {d['employee_action']:<12} {adv_str:<10} {d['advance_action']:<18}")

        print("\n" + "=" * 50)
        print(f"Summary:")
        print(f"  Employees to create:  {res['employees_created']}")
        print(f"  Employees matched:    {res['employees_matched']}")
        print(f"  Advances to record:   {res['advances_created']}")
        print(f"  Advances skipped:     {res['advances_skipped']}")
        print("=" * 50)
        if not args.apply:
            print("\n[i] Run with `--apply` to write these records to the database.")
    finally:
        await db.close()


if __name__ == "__main__":
    asyncio.run(main())
