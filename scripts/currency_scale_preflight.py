#!/usr/bin/env python3
"""Read-only, aggregate inventory of currency-scale migration risks.

Only use a consistent, offline SQLite snapshot, never a live Turso replica.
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
                    else:
                        # Scaling an integer outside these bounds would overflow signed i64.
                        lower = -((-I64_MIN) // factor)
                        upper = I64_MAX // factor
                        risk_expr = f"typeof({column_sql}) = 'integer' AND ({column_sql} < ? OR {column_sql} > ?)"
                        risk_params = [lower, upper]
                        risk_name = "would_overflow_i64"
                    sql = (
                        f"SELECT SUM(CASE WHEN {column_sql} IS NULL THEN 1 ELSE 0 END), "
                        f"SUM(CASE WHEN {column_sql} IS NOT NULL AND typeof({column_sql}) != 'integer' THEN 1 ELSE 0 END), "
                        f"SUM(CASE WHEN {risk_expr} THEN 1 ELSE 0 END) "
                        f"FROM {table_sql} WHERE {currency_expr} = ?"
                    )
                    nulls, invalid, risk = connection.execute(sql, [*risk_params, currency]).fetchone()
                    columns_report.append({
                        "column": column, "null_rows": nulls or 0, "non_integer_rows": invalid or 0,
                        risk_name: risk or 0,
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="Path to a consistent offline SQLite snapshot")
    args = parser.parse_args()
    path = args.snapshot.resolve(strict=True)
    if not path.is_file():
        parser.error("snapshot must be an existing file")
    if Path(str(path) + "-wal").exists() or Path(str(path) + "-journal").exists():
        parser.error("snapshot has a WAL or journal; create a consistent standalone offline snapshot first")
    connection = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        connection.execute("PRAGMA query_only = ON")
        result = inventory(connection)
    finally:
        connection.close()
    report = {
        "scope": "Partial aggregate inventory of direct currency columns; no data was changed.",
        "limitations": [
            "Use only a consistent offline snapshot; immutable mode does not read WAL files.",
            "Tables without a direct currency column require relationship-based attribution.",
            "JSON, PDF, provider records, historic currency defaults and external references are not inspected.",
            "Divisibility and i64 overflow checks are necessary but do not establish that a conversion is correct.",
            "No migration, reconciliation, backup validation, or application-safe limit check is performed.",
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
