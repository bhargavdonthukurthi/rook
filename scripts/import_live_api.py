#!/usr/bin/env python3
"""Import workforce records and advances directly via the live Rook API."""
import json
import sqlite3
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

BASE_URL = "https://api.nikithtechservice.com/api/v1"
ORG_ID = 1


def get_token():
    # 1. Read token from Firefox SQLite localStorage
    import shutil
    src = Path.home() / ".mozilla/firefox/q6ovdol0.default-release/storage/default/https+++nikithtechservice.com/ls/data.sqlite"
    dst = Path("/tmp/data.sqlite")
    shutil.copy2(src, dst)
    
    conn = sqlite3.connect(dst)
    val = conn.execute("SELECT value FROM data WHERE key='flutter.api_access_token'").fetchone()[0]
    tok_str = val.decode('utf-8') if isinstance(val, bytes) else val
    tok = json.loads(tok_str)
    
    refresh_val = conn.execute("SELECT value FROM data WHERE key='flutter.api_refresh_token'").fetchone()[0]
    ref_tok = json.loads(refresh_val.decode('utf-8') if isinstance(refresh_val, bytes) else refresh_val)
    
    sess_val = conn.execute("SELECT value FROM data WHERE key='flutter.api_refresh_session_id'").fetchone()[0]
    sess_id = json.loads(sess_val.decode('utf-8') if isinstance(sess_val, bytes) else sess_val)
    
    return tok, ref_tok, sess_id


USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"


def refresh_token(session_id, ref_tok):
    req_body = json.dumps({"session_id": session_id, "refresh_token": ref_tok}).encode('utf-8')
    req = urllib.request.Request(
        f"{BASE_URL}/auth/refresh",
        data=req_body,
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT}
    )
    with urllib.request.urlopen(req) as resp:
        data = json.loads(resp.read().decode('utf-8'))
        return data["access_token"]


def api_request(method, path, body=None, token=None):
    url = f"{BASE_URL}{path}"
    headers = {"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode('utf-8')
    
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as resp:
            content = resp.read().decode('utf-8')
            return json.loads(content) if content else {}
    except urllib.error.HTTPError as e:
        err_msg = e.read().decode('utf-8', errors='ignore')
        raise RuntimeError(f"HTTP {e.code} on {method} {path}: {err_msg}")


def main():
    tok, ref_tok, sess_id = get_token()
    print(f"Connecting to {BASE_URL} for Org {ORG_ID}...")
    
    # Verify token
    try:
        existing_employees = api_request("GET", f"/organizations/{ORG_ID}/employees", token=tok)
    except Exception as e:
        print(f"Token expired ({e}), attempting refresh...")
        tok = refresh_token(sess_id, ref_tok)
        existing_employees = api_request("GET", f"/organizations/{ORG_ID}/employees", token=tok)

    print(f"Successfully authenticated. Found {len(existing_employees)} existing employees in Org {ORG_ID}.")

    # Load handwritten dataset
    json_path = Path(__file__).resolve().parent.parent / "backend" / "data" / "advances_october_handwritten.json"
    with open(json_path, "r", encoding="utf-8") as f:
        entries = json.load(f)

    # Index existing employees by name and passport
    by_name = {e["name"].strip().lower(): e for e in existing_employees}
    by_passport = {e["passport_number"].strip().upper(): e for e in existing_employees if e.get("passport_number")}

    today = "2026-10-29"
    created_count = 0
    matched_count = 0
    advances_count = 0

    for item in entries:
        name = item["name"]
        sheet_name = item["name_on_sheet"]
        passport = (item.get("passport_number") or "").strip().upper()
        role = item.get("role") or "Electrician"
        dept = item.get("department") or "Electrical"
        amount_minor = item.get("advance_amount_minor")
        amount = item.get("advance_amount")
        status = item.get("status") or "DISBURSED"

        # 1. Match or Create Employee
        emp = None
        if passport and passport in by_passport:
            emp = by_passport[passport]
        elif name.lower() in by_name:
            emp = by_name[name.lower()]
        elif sheet_name.lower() in by_name:
            emp = by_name[sheet_name.lower()]

        if emp:
            emp_id = emp["id"]
            matched_count += 1
            print(f"[Line {item['entry_number']}] Matched existing employee: {emp['name']} (ID: {emp_id})")
        else:
            # Create employee
            parts = name.split()
            first_name = parts[0] if parts else name
            last_name = " ".join(parts[1:]) if len(parts) > 1 else ""
            emp_payload = {
                "name": name,
                "first_name": first_name,
                "last_name": last_name,
                "role": role,
                "department": dept,
                "nationality": item.get("nationality") or "india",
                "passport_number": passport,
                "status": "Active",
                "joining_date": today,
                "worker_type": "employee",
                "employment_type": "FULL_TIME"
            }
            res_emp = api_request("POST", f"/organizations/{ORG_ID}/employees", body=emp_payload, token=tok)
            emp_id = res_emp["id"]
            created_count += 1
            by_name[name.lower()] = res_emp
            if passport:
                by_passport[passport] = res_emp
            print(f"[Line {item['entry_number']}] Created employee: {name} (ID: {emp_id})")

        # 2. Record Advance
        if amount_minor and amount_minor > 0:
            # Check if advance already exists for this employee
            existing_advs = api_request("GET", f"/organizations/{ORG_ID}/advances?employee_id={emp_id}", token=tok)
            note_tag = f"Line {item['entry_number']}"
            already_recorded = any(note_tag in (a.get("notes") or "") for a in existing_advs)

            if already_recorded:
                print(f"       -> Advance for Line {item['entry_number']} already exists. Skipping.")
            else:
                adv_payload = {
                    "advance_type": "SALARY",
                    "amount_minor": amount_minor,
                    "currency": "AED",
                    "status": status,
                    "disbursed_date": today if status == "DISBURSED" else None,
                    "recovery_method": "NEXT_PAYROLL",
                    "notes": f"Handwritten register Line {item['entry_number']} ({sheet_name}). {item.get('notes', '')}".strip()
                }
                res_adv = api_request("POST", f"/organizations/{ORG_ID}/employees/{emp_id}/advances", body=adv_payload, token=tok)
                advances_count += 1
                adv_num = res_adv.get("advance_number") or res_adv.get("id")
                print(f"       -> Created advance #{adv_num}: {amount} AED ({status})")

    print("\n" + "=" * 50)
    print("IMPORT COMPLETE:")
    print(f"  Employees created: {created_count}")
    print(f"  Employees matched: {matched_count}")
    print(f"  Advances recorded: {advances_count}")
    print("=" * 50)


if __name__ == "__main__":
    main()
