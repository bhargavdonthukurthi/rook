#!/usr/bin/env python3
"""Convert advance records to actual employee base salaries and remove erroneous advances."""
import json
import sqlite3
import sys
from pathlib import Path
import urllib.request
import urllib.error
import shutil

BASE_URL = "https://api.nikithtechservice.com/api/v1"
ORG_ID = 1
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"

SALARY_MAP = {
    "Aslam": 1500,
    "Vishal": 1500,
    "Amanullah": 1700,
    "Kannaya": 1400,
    "Prasanna": 1300,
    "V.V.S. Murthy K": 1300,
    "Srinivas Dora T": 1300,
    "Siva Ramesh R": 1400,
    "Adamu": 1300,
    "Satya": 0,
    "Anjay": 1200,
    "Ranjith Kumar": 1800,
    "B. Sai": 1400,
    "Mohan Venkata K": 1300,
    "Jaya Krishna T": 1300,
    "Suresh": 1200,
    "Gangadhar": 1200,
    "Rajesh Kadasu": 0,
    "Durga Prasad": 1300,
    "Sai Durga K": 3000,
    "Virendhar": 1800,
    "Chinna": 1500,
    "Anil": 1500,
}


def get_token_from_browser():
    try:
        src = Path.home() / ".mozilla/firefox/q6ovdol0.default-release/storage/default/https+++nikithtechservice.com/ls/data.sqlite"
        dst = Path("/tmp/data.sqlite")
        shutil.copy2(src, dst)
        conn = sqlite3.connect(dst)
        val = conn.execute("SELECT value FROM data WHERE key='flutter.api_access_token'").fetchone()[0]
        tok_str = val.decode('utf-8') if isinstance(val, bytes) else val
        return json.loads(tok_str)
    except Exception as e:
        return None


def api_request(method, path, body=None, token=None):
    url = f"{BASE_URL}{path}"
    headers = {"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req) as resp:
        content = resp.read().decode('utf-8')
        return json.loads(content) if content else {}


def run_fix(token):
    print(f"Connecting to {BASE_URL} for Org {ORG_ID}...")
    
    # 1. Fetch all advances for Org 1
    advs = api_request("GET", f"/organizations/{ORG_ID}/advances", token=token)
    print(f"Found {len(advs)} total advances in Org {ORG_ID}.")
    
    # Find advances created from handwritten register
    target_advs = [
        a for a in advs
        if "Handwritten register" in (a.get("notes") or "") or
        (a.get("advance_number") or "").startswith("ADV-10")
    ]
    print(f"Found {len(target_advs)} advance records to delete.")
    
    deleted_count = 0
    for a in target_advs:
        adv_id = a["id"]
        adv_num = a.get("advance_number") or adv_id
        try:
            api_request("DELETE", f"/organizations/{ORG_ID}/advances/{adv_id}", token=token)
            deleted_count += 1
            print(f"  Deleted advance #{adv_num} (ID: {adv_id})")
        except Exception as e:
            print(f"  Failed to delete advance #{adv_num}: {e}")

    # 2. Fetch all employees in Org 1
    employees = api_request("GET", f"/organizations/{ORG_ID}/employees", token=token)
    print(f"\nFound {len(employees)} employees in Org {ORG_ID}.")
    
    updated_count = 0
    for emp in employees:
        emp_name = emp["name"]
        if emp_name in SALARY_MAP:
            target_salary = float(SALARY_MAP[emp_name])
            emp_id = emp["id"]
            
            # Update employee salary and compensation
            update_payload = {
                "name": emp["name"],
                "first_name": emp.get("first_name") or emp["name"].split()[0],
                "last_name": emp.get("last_name") or "",
                "role": emp.get("role") or "Electrician",
                "department": emp.get("department") or "Electrical",
                "salary": target_salary,
                "status": emp.get("status") or "Active",
                "nationality": emp.get("nationality") or "india",
                "passport_number": emp.get("passport_number") or "",
                "joining_date": emp.get("joining_date") or "2026-10-29",
                "worker_type": emp.get("worker_type") or "employee",
                "employment_type": emp.get("employment_type") or "FULL_TIME",
                "compensation": {
                    "pay_type": "monthly_salary",
                    "rate": target_salary,
                    "currency": "AED",
                    "effective_from": "2026-10-01",
                    "status": "ACTIVE"
                } if target_salary > 0 else None
            }
            try:
                api_request("PUT", f"/organizations/{ORG_ID}/employees/{emp_id}", body=update_payload, token=token)
                updated_count += 1
                sal_disp = f"{target_salary:,.0f} AED/mo" if target_salary > 0 else "Not set"
                print(f"  Updated salary for {emp_name} (ID: {emp_id}): {sal_disp}")
            except Exception as e:
                print(f"  Failed to update salary for {emp_name}: {e}")

    print("\n" + "=" * 50)
    print("CONVERSION COMPLETE:")
    print(f"  Advances deleted: {deleted_count}")
    print(f"  Employee salaries updated: {updated_count}")
    print("=" * 50)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--token", type=str, default=None, help="Bearer access token")
    args = parser.parse_args()
    
    token = args.token or get_token_from_browser()
    if not token:
        print("[!] No bearer token provided or found in browser session.")
        print("Usage: python3 scripts/fix_salaries_remove_advances.py --token <BEARER_TOKEN>")
        sys.exit(1)
        
    run_fix(token)
