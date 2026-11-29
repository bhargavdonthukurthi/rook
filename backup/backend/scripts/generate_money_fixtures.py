"""Writes the shared server/app money test cases to test/fixtures/money_cases.json.

The Flutter test reads the same file, so any drift between the Python and Dart
implementations of app/money.py fails a test on one side. Re-run after changing
app/money.py:

    python scripts/generate_money_fixtures.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import money  # noqa: E402

FIXTURE = Path(__file__).resolve().parents[2] / "test" / "fixtures" / "money_cases.json"

TO_MINOR_INPUTS = [0, 0.1, 0.005, 0.015, 1.005, 2.675, -2.675, 19.99, 59.969999999999995, 1234.567, 0.1 + 0.2, 213.35000000000002, 999999.995, -0.004, 1e7 + 0.005]
PCT_INPUTS = [0, 5, 7.5, 33.333, 12.3456, 0.0005, 100, 15.9995, -10]
BASES = [0, 1, 99, 100, 12345, 200000, 99999999, -1500]
PERCENT_OF_PAIRS = [(base, pct) for base in BASES for pct in (0, 5, 7.5, 33.333, 12.3456, 100)]
LINES = [
    ("standard", 1, 19.99), ("standard", 3, 19.99), ("standard", 2.5, 4.99), ("standard", 0.333, 3.0), ("standard", 7, 0.145),
    ("flatFee", 5, 250.5), ("descriptionOnly", 9, 100),
]
BREAKDOWNS = [
    dict(subtotal_minor=20000, exponent=2, discount_value=0, discount_is_percent=True, tax_percent=0, shipping_charges=0, adjustment=0, round_off=0, retention_percent=0),
    dict(subtotal_minor=20000, exponent=2, discount_value=10, discount_is_percent=True, tax_percent=5, shipping_charges=0, adjustment=0, round_off=0, retention_percent=0),
    dict(subtotal_minor=10000, exponent=2, discount_value=33.333, discount_is_percent=True, tax_percent=7.5, shipping_charges=0, adjustment=0, round_off=0, retention_percent=10),
    dict(subtotal_minor=10000, exponent=2, discount_value=3, discount_is_percent=False, tax_percent=5, shipping_charges=4, adjustment=2, round_off=0.5, retention_percent=10),
    dict(subtotal_minor=123456789, exponent=2, discount_value=12.3456, discount_is_percent=True, tax_percent=18, shipping_charges=99.99, adjustment=-25.5, round_off=-0.01, retention_percent=5),
    dict(subtotal_minor=150000, exponent=0, discount_value=5, discount_is_percent=True, tax_percent=10, shipping_charges=300, adjustment=0, round_off=0, retention_percent=0),
    dict(subtotal_minor=1234567, exponent=3, discount_value=2.5, discount_is_percent=False, tax_percent=5, shipping_charges=1.234, adjustment=0, round_off=0, retention_percent=10),
]


def build() -> dict:
    cases: dict = {"currencies": {}, "symbols": dict(money.CURRENCY_SYMBOLS), "normalize": [], "to_minor": [], "pct_milli": [],
                   "percent_of": [], "lines": [], "breakdowns": []}
    cases["currencies"] = dict(money.CURRENCY_EXPONENTS)
    for raw in ["₹", "$", "€", "£", "AED", "aed", " sar ", "د.إ", "¥", "", "xx", "ABC", "kwd", "Rs."]:
        cases["normalize"].append({"input": raw, "expected": money.normalize_currency(raw)})
    for exponent in (0, 2, 3):
        for value in TO_MINOR_INPUTS:
            cases["to_minor"].append({"value": value, "exponent": exponent, "expected": money.to_minor(value, exponent)})
    for pct in PCT_INPUTS:
        cases["pct_milli"].append({"percent": pct, "expected": money.pct_milli(pct)})
    for base, pct in PERCENT_OF_PAIRS:
        cases["percent_of"].append({"base": base, "percent": pct, "expected": money.percent_of(base, pct)})
    for item_type, quantity, unit_price in LINES:
        for exponent in (0, 2, 3):
            cases["lines"].append({"type": item_type, "quantity": quantity, "unit_price": unit_price, "exponent": exponent,
                                   "expected": money.line_total_minor(item_type, quantity, unit_price, exponent)})
    for spec in BREAKDOWNS:
        result = money.compute_breakdown(spec["subtotal_minor"], spec["exponent"], **{k: v for k, v in spec.items() if k not in ("subtotal_minor", "exponent")})
        cases["breakdowns"].append({**spec, "expected": {
            "subtotal": result.subtotal, "discount": result.discount, "net": result.net, "tax": result.tax, "shipping": result.shipping,
            "adjustment": result.adjustment, "round_off": result.round_off, "total": result.total, "retention": result.retention,
            "balance": result.balance}})
    return cases


if __name__ == "__main__":
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(json.dumps(build(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {FIXTURE}")
