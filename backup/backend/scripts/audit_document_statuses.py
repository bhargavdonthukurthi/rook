"""Read-only audit of document statuses in a real database (Phase 9 step 1).

Runs a handful of SELECT/COUNT queries and prints what it finds -- it never writes.

Usage (from backend/, with TURSO_URL / TURSO_AUTH_TOKEN in .env or the environment):

    python scripts/audit_document_statuses.py --yes
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.settings import Settings  # noqa: E402
from app.turso import TursoPipelineClient  # noqa: E402

KNOWN = ("draft", "open", "pending_approval", "overdue", "partially_paid", "approved", "paid", "paid_retention")
PAID_LIKE = ("paid", "paid_retention", "partially_paid")
PAYMENTS = "(SELECT COALESCE(SUM(p.amount), 0) FROM invoice_payments p WHERE p.invoice_id = d.id)"

CHECKS = [
    ("Documents by kind and status", "SELECT kind, status, COUNT(*) AS n FROM documents GROUP BY kind, status ORDER BY kind, status", True),
    ("Statuses the app does not know (would display as DRAFT)",
     f"SELECT kind, status, COUNT(*) AS n FROM documents WHERE status NOT IN ({','.join(repr(s) for s in KNOWN)}) GROUP BY kind, status", True),
    ("Quotes carrying invoice-only statuses (paid / partially_paid / paid_retention / overdue)",
     "SELECT status, COUNT(*) AS n FROM documents WHERE kind = 'quote' AND status IN ('paid', 'partially_paid', 'paid_retention', 'overdue') GROUP BY status", True),
    ("Invoices marked paid-like with NO payments recorded",
     f"SELECT d.status, COUNT(*) AS n, ROUND(SUM(d.balance_due), 2) AS balance_hidden FROM documents d "
     f"WHERE d.kind = 'invoice' AND d.status IN ({','.join(repr(s) for s in PAID_LIKE)}) AND {PAYMENTS} = 0 GROUP BY d.status", True),
    ("Invoices with payments whose stored status is still not payment-driven",
     f"SELECT d.status, COUNT(*) AS n FROM documents d WHERE d.kind = 'invoice' AND {PAYMENTS} > 0 "
     f"AND d.status NOT IN ({','.join(repr(s) for s in PAID_LIKE)}) GROUP BY d.status", True),
    ("Paid invoices whose balance_due is not zero (stored total / payments disagree)",
     "SELECT COUNT(*) AS n FROM documents WHERE kind = 'invoice' AND status = 'paid' AND ABS(balance_due) > 0.01", False),
    ("Invoices whose payments exceed what was payable (total - retention)",
     f"SELECT COUNT(*) AS n FROM documents d WHERE d.kind = 'invoice' AND {PAYMENTS} > (d.total - d.retention_amount) + 0.01", False),
]


async def main(confirmed: bool) -> int:
    settings = Settings()
    if not (settings.turso_url and settings.turso_auth_token):
        print("TURSO_URL / TURSO_AUTH_TOKEN are not configured.")
        return 2
    print(f"Target database: {settings.turso_url}  (read-only queries)")
    if not confirmed:
        print("Re-run with --yes to run the audit.")
        return 2
    db = TursoPipelineClient(settings)
    try:
        for title, sql, as_table in CHECKS:
            rows = await db.query(sql)
            print(f"\n== {title}")
            if not rows:
                print("   (none)")
            elif as_table:
                for row in rows:
                    print("   " + "  ".join(f"{key}={value}" for key, value in row.items()))
            else:
                print("   " + "  ".join(f"{key}={value}" for key, value in rows[0].items()))
    finally:
        await db.close()
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--yes", action="store_true", help="confirm running the read-only audit")
    raise SystemExit(asyncio.run(main(parser.parse_args().yes)))
