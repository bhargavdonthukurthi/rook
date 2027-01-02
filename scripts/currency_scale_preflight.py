#!/usr/bin/env python3
"""Read-only, aggregate inventory of currency-scale migration risks.

Only use a consistent, offline SQLite snapshot from before the currency-scale
change, never a live Turso replica. Mixed or new-scale data cannot be reliably
classified because records do not have a per-record scale version.
This is a partial inventory, not a migration or reconciliation.
"""

import argparse
import json
import sqlite3
import sys
from pathlib import Path

# Pinned currency-code reference and current ledger fallback, as documented in
# rust_api/src/db/documents.rs. Keep in sync when that table changes.
ISO_EXPONENT = {
    "BIF": 0, "CLF": 4, "CLP": 0, "DJF": 0, "GNF": 0, "IQD": 3,
    "ISK": 0, "JOD": 3, "KMF": 0, "LYD": 3, "PYG": 0, "RWF": 0,
    "TND": 3, "UGX": 0, "UYI": 0, "UYW": 4, "VUV": 0, "XAF": 0,
    "XOF": 0, "XPF": 0,
}
LEDGER_EXPONENT = 2
I64_MAX = 9_223_372_036_854_775_807
I64_MIN = -9_223_372_036_854_775_808
JS_SAFE_INTEGER = 9_007_199_254_740_991


def identifier(value: str) -> str:
    """Quote names read from the SQLite schema; never interpolate data values."""
    return '"' + value.replace('"', '""') + '"'


def inventory(connection: sqlite3.Connection) -> dict:
    tables = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type = 'table' "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    output = {"direct_currency_tables": [], "unattributed_tables": []}
    currency_expr = (
        "CASE WHEN typeof(currency) = 'text' AND length(trim(currency)) = 3 "
        "AND upper(trim(currency)) GLOB '[A-Z][A-Z][A-Z]' "
        "THEN upper(trim(currency)) ELSE '[invalid or missing]' END"
    )
    for (table,) in tables:
        columns = [row[1] for row in connection.execute(
            "SELECT * FROM pragma_table_info(?)", (table,)
        )]
        money_columns = sorted(col for col in columns if col.endswith("_minor"))
        json_columns = sorted(col for col in columns if col.endswith("_json"))
        if not money_columns and not json_columns:
            continue
        table_sql = identifier(table)
        if "currency" not in columns:
            count = connection.execute(f"SELECT COUNT(*) FROM {table_sql}").fetchone()[0]
            output["unattributed_tables"].append({
                "table": table, "rows": count, "minor_columns": money_columns,
                "json_columns": json_columns,
            })
            continue
        group_rows = connection.execute(
            f"SELECT {currency_expr}, COUNT(*) FROM {table_sql} "
            f"GROUP BY {currency_expr} ORDER BY 1"
        ).fetchall()
        groups = []
        for currency, count in group_rows:
            entry = {"currency": currency, "rows": count}
            if currency in ISO_EXPONENT:
                target = ISO_EXPONENT[currency]
                entry.update({"ledger_exponent": LEDGER_EXPONENT, "iso_exponent": target})
                factor = 10 ** abs(target - LEDGER_EXPONENT)
                columns_report = []
                for column in money_columns:
                    column_sql = identifier(column)
                    # SQLite integer modulo and comparisons are exact for stored 64-bit integers.
                    if target < LEDGER_EXPONENT:
                        risk_expr = f"typeof({column_sql}) = 'integer' AND {column_sql} % ? != 0"
                        risk_params = [factor]
                        risk_name = "not_divisible_by_scale_factor"
                        # A divisible amount above this bound remains too large
                        # for exact representation in a JavaScript number.
                        browser_limit = JS_SAFE_INTEGER * factor
                    else:
                        # Scaling an integer outside these bounds would overflow signed i64.
                        lower = -((-I64_MIN) // factor)
                        upper = I64_MAX // factor
                        risk_expr = f"typeof({column_sql}) = 'integer' AND ({column_sql} < ? OR {column_sql} > ?)"
                        risk_params = [lower, upper]
                        risk_name = "would_overflow_i64"
                        browser_limit = JS_SAFE_INTEGER // factor
                    sql = (
                        f"SELECT SUM(CASE WHEN {column_sql} IS NULL THEN 1 ELSE 0 END), "
                        f"SUM(CASE WHEN {column_sql} IS NOT NULL AND typeof({column_sql}) != 'integer' THEN 1 ELSE 0 END), "
                        f"SUM(CASE WHEN {risk_expr} THEN 1 ELSE 0 END), "
                        f"SUM(CASE WHEN typeof({column_sql}) = 'integer' AND ({column_sql} < ? OR {column_sql} > ?) THEN 1 ELSE 0 END) "
                        f"FROM {table_sql} WHERE {currency_expr} = ?"
                    )
                    nulls, invalid, risk, browser_risk = connection.execute(
                        sql, [*risk_params, -browser_limit, browser_limit, currency]
                    ).fetchone()
                    columns_report.append({
                        "column": column, "null_rows": nulls or 0, "non_integer_rows": invalid or 0,
                        risk_name: risk or 0,
                        "would_exceed_js_safe_integer": browser_risk or 0,
                    })
                entry["minor_columns"] = columns_report
            elif currency == "[invalid or missing]":
                entry["requires_manual_currency_review"] = True
            groups.append(entry)
        output["direct_currency_tables"].append({
            "table": table, "minor_columns": money_columns,
            "json_columns": json_columns, "currency_groups": groups,
        })
    return output


def relationship_inventory(connection: sqlite3.Connection) -> dict:
    """Aggregate indirect amounts only when their tenant-scoped currency is known."""
    schemas = {
        name: {row[1] for row in connection.execute("SELECT * FROM pragma_table_info(?)", (name,))}
        for name in (
            "documents", "invoice_payments", "payment_allocations",
            "customer_credit_receipts", "customer_credit_applications", "customer_credit_refunds",
        )
    }
    relations = {
        "payment_allocations": {
            "requires": {
                "payment_allocations": {"org_id", "invoice_id", "payment_id", "amount_minor"},
                "documents": {"org_id", "id", "currency"},
                "invoice_payments": {"org_id", "id", "invoice_id"},
            },
            "sql": """SELECT a.amount_minor, i.id, p.id, pi.id, i.currency, pi.currency,
                            CASE WHEN p.invoice_id != a.invoice_id THEN 1 ELSE 0 END
                     FROM payment_allocations a
                     LEFT JOIN documents i ON i.org_id = a.org_id AND i.id = a.invoice_id
                     LEFT JOIN invoice_payments p ON p.org_id = a.org_id AND p.id = a.payment_id
                     LEFT JOIN documents pi ON pi.org_id = p.org_id AND pi.id = p.invoice_id""",
            "parents": 3,
            "currencies": 2,
        },
        "customer_credit_applications": {
            "requires": {
                "customer_credit_applications": {"org_id", "credit_id", "invoice_id", "amount_minor"},
                "customer_credit_receipts": {"org_id", "id", "currency"},
                "documents": {"org_id", "id", "currency"},
            },
            "sql": """SELECT a.amount_minor, r.id, i.id, r.currency, i.currency, 0
                     FROM customer_credit_applications a
                     LEFT JOIN customer_credit_receipts r ON r.org_id = a.org_id AND r.id = a.credit_id
                     LEFT JOIN documents i ON i.org_id = a.org_id AND i.id = a.invoice_id""",
            "parents": 2,
            "currencies": 2,
        },
        "customer_credit_refunds": {
            "requires": {
                "customer_credit_refunds": {"org_id", "credit_id", "amount_minor"},
                "customer_credit_receipts": {"org_id", "id", "currency"},
            },
            "sql": """SELECT f.amount_minor, r.id, r.currency, 0
                     FROM customer_credit_refunds f
                     LEFT JOIN customer_credit_receipts r ON r.org_id = f.org_id AND r.id = f.credit_id""",
            "parents": 1,
            "currencies": 1,
        },
    }

    def currency_code(raw):
        if not isinstance(raw, str):
            return None
        text = raw.strip()
        aliases = {"₹": "INR", "Rs": "INR", "Rs.": "INR", "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "د.إ": "AED", "ر.س": "SAR"}
        if text in aliases:
            return aliases[text]
        code = text.upper()
        return code if len(code) == 3 and code.isascii() and code.isalpha() else None

    output = {}
    for name, spec in relations.items():
        missing = {table: sorted(required - schemas[table]) for table, required in spec["requires"].items() if required - schemas[table]}
        if missing:
            output[name] = {"status": "skipped_missing_schema", "migration_blocker": True, "missing_columns": missing}
            continue
        result = {
            "status": "scanned", "rows": 0, "orphan_rows": 0,
            "migration_ready": False,
            "scope": "Partial relationship scan only; remaining currencies and related snapshots require review.",
            "invalid_currency_rows": 0, "currency_mismatch_rows": 0,
            "payment_invoice_differs_rows": 0, "currency_groups": {},
            "currency_comparison": "receipt only; no independent refund currency" if spec["currencies"] == 1 else "both linked records",
        }
        if name == "payment_allocations":
            result["payment_invoice_difference_note"] = "A payment linked to a different invoice can be a legitimate split allocation; review it rather than treating it as corruption."
        for row in connection.execute(spec["sql"]):
            result["rows"] += 1
            parent_end = 1 + spec["parents"]
            if any(parent is None for parent in row[1:parent_end]):
                result["orphan_rows"] += 1
                continue
            codes = [currency_code(value) for value in row[parent_end:parent_end + spec["currencies"]]]
            if any(code is None for code in codes):
                result["invalid_currency_rows"] += 1
                continue
            if len(set(codes)) != 1:
                result["currency_mismatch_rows"] += 1
                continue
            if row[-1]:
                result["payment_invoice_differs_rows"] += 1
            code = codes[0]
            group = result["currency_groups"].setdefault(code, {
                "rows": 0, "null_amount_rows": 0, "non_integer_amount_rows": 0,
                "not_divisible_by_scale_factor": 0, "would_overflow_i64": 0,
                "would_exceed_js_safe_integer": 0,
                "scale_checked_against_pinned_mismatch_list": code in ISO_EXPONENT,
            })
            group["rows"] += 1
            amount = row[0]
            if amount is None:
                group["null_amount_rows"] += 1
                continue
            if not isinstance(amount, int):
                group["non_integer_amount_rows"] += 1
                continue
            if code in ISO_EXPONENT:
                target = ISO_EXPONENT[code]
                factor = 10 ** abs(target - LEDGER_EXPONENT)
                if target < LEDGER_EXPONENT:
                    if amount % factor:
                        group["not_divisible_by_scale_factor"] += 1
                    if abs(amount) > JS_SAFE_INTEGER * factor:
                        group["would_exceed_js_safe_integer"] += 1
                else:
                    if amount < -((-I64_MIN) // factor) or amount > I64_MAX // factor:
                        group["would_overflow_i64"] += 1
                    if abs(amount) > JS_SAFE_INTEGER // factor:
                        group["would_exceed_js_safe_integer"] += 1
        risk_keys = ("null_amount_rows", "non_integer_amount_rows", "not_divisible_by_scale_factor", "would_overflow_i64", "would_exceed_js_safe_integer")
        result["migration_blocker"] = bool(
            result["orphan_rows"] or result["invalid_currency_rows"] or result["currency_mismatch_rows"]
            or result["payment_invoice_differs_rows"]
            or any(group[key] for group in result["currency_groups"].values() for key in risk_keys)
        )
        output[name] = result
    return output


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="Path to a consistent offline SQLite snapshot")
    parser.add_argument(
        "--legacy-two-decimal-snapshot", action="store_true",
        help="Confirm this snapshot predates the scale change and affected values use the legacy two-decimal fallback",
    )
    args = parser.parse_args()
    if not args.legacy_two_decimal_snapshot:
        parser.error("confirm the snapshot predates the currency-scale change with --legacy-two-decimal-snapshot; mixed/new data cannot be classified")
    path = args.snapshot.resolve(strict=True)
    if not path.is_file():
        parser.error("snapshot must be an existing file")
    if Path(str(path) + "-wal").exists() or Path(str(path) + "-journal").exists():
        parser.error("snapshot has a WAL or journal; create a consistent standalone offline snapshot first")
    connection = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        connection.execute("PRAGMA query_only = ON")
        result = inventory(connection)
        result["relationship_inventory"] = relationship_inventory(connection)
    finally:
        connection.close()
    report = {
        "scope": "Partial aggregate inventory of direct currency columns and selected payment and credit relationships; no data was changed.",
        "limitations": [
            "Use only a consistent offline snapshot; immutable mode does not read WAL files.",
            "This report assumes affected records used the old two-decimal fallback; it cannot detect or classify mixed/new-scale records.",
            "Most tables without a direct currency column still require relationship-based attribution; only selected payment and credit links are inspected.",
            "JSON, PDF, provider records, historic currency defaults and external references are not inspected.",
            "Divisibility and i64 overflow checks are necessary but do not establish that a conversion is correct.",
            "No migration, reconciliation, backup validation, or application-specific amount limit check is performed; the JavaScript integer check is only a general bound.",
            "The ISO mismatch list is pinned and does not validate other currency codes.",
        ],
        "source": "datasets/currency-codes aa9ca4b5a52eeb80d4d04cb2fee136aed9edd483",
        "inventory": result,
    }
    json.dump(report, sys.stdout, indent=2, ensure_ascii=True)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, sqlite3.Error) as error:
        print(f"Preflight could not read the snapshot: {error}", file=sys.stderr)
        raise SystemExit(1)
