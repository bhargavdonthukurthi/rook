"""The integer money model (ARCHITECTURE.md §10.3)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from app import money

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import generate_money_fixtures  # noqa: E402


# ---------------------------------------------------------------- currencies

@pytest.mark.parametrize("raw,expected", [
    ("₹", "INR"), ("$", "USD"), ("€", "EUR"), ("£", "GBP"), ("AED", "AED"), ("aed", "AED"), (" sar ", "SAR"),
    ("¥", "JPY"), ("kwd", "KWD"), ("Rs.", "INR"), ("XYZ", "XYZ"), ("", None), (None, None), ("dirham", None), ("12", None),
])
def test_normalize_currency_understands_symbols_and_codes(raw, expected):
    assert money.normalize_currency(raw) == expected


@pytest.mark.parametrize("code,exponent", [("AED", 2), ("INR", 2), ("USD", 2), ("JPY", 0), ("KWD", 3), ("BHD", 3), ("OMR", 3), ("XYZ", 2), (None, 2)])
def test_currency_exponents(code, exponent):
    assert money.currency_exponent(code) == exponent


def test_every_symbol_the_org_form_offers_maps_to_a_known_currency():
    for symbol in ("₹", "$", "€", "£", "AED", "SAR"):
        assert money.normalize_currency(symbol) in money.CURRENCY_EXPONENTS


# ---------------------------------------------------------------- conversion

@pytest.mark.parametrize("value,exponent,expected", [
    (0, 2, 0), (19.99, 2, 1999), (2.675, 2, 268), (-2.675, 2, -268), (1.005, 2, 101), (0.1 + 0.2, 2, 30),
    (213.35000000000002, 2, 21335), (0.005, 2, 1), (-0.004, 2, 0), (1234.567, 3, 1234567), (1234.5, 0, 1235), (5, 0, 5),
])
def test_to_minor_rounds_half_away_from_zero(value, exponent, expected):
    assert money.to_minor(value, exponent) == expected


def test_to_minor_never_returns_negative_zero_and_always_an_int():
    assert money.to_minor(-0.0, 2) == 0 and type(money.to_minor(-0.0, 2)) is int
    assert type(money.to_minor(12.5, 2)) is int


@pytest.mark.parametrize("minor,exponent,expected", [(21335, 2, 213.35), (5, 0, 5.0), (1234567, 3, 1234.567), (-150, 2, -1.5)])
def test_from_minor(minor, exponent, expected):
    assert money.from_minor(minor, exponent) == expected


def test_minor_units_round_trip_through_major_units_for_every_amount_up_to_a_thousand():
    for exponent in (0, 2, 3):
        for minor in range(-2000, 2001):
            assert money.to_minor(money.from_minor(minor, exponent), exponent) == minor


# ---------------------------------------------------------------- percentages

@pytest.mark.parametrize("percent,expected", [(0, 0), (5, 5000), (7.5, 7500), (33.333, 33333), (12.3456, 12346), (0.0005, 1), (-10, -10000), (15.9995, 16000)])
def test_pct_milli(percent, expected):
    assert money.pct_milli(percent) == expected


@pytest.mark.parametrize("base,percent,expected", [
    (10000, 5, 500), (10000, 7.5, 750), (12345, 5, 617), (12345, 100, 12345), (0, 50, 0), (1, 50, 1), (1, 49.9, 0),
    (99, 5, 5), (-1500, 10, -150), (-1, 50, -1), (200000, 33.333, 66666),
])
def test_percent_of_is_exact_integer_math_half_away_from_zero(base, percent, expected):
    assert money.percent_of(base, percent) == expected


def test_percent_of_is_exact_for_huge_amounts():
    base = 9_007_199_254_740_993   # beyond what a double can hold exactly
    assert money.percent_of(base, 100) == base
    assert money.percent_of(base, 50) == (base + 1) // 2


# ---------------------------------------------------------------- lines and breakdowns

@pytest.mark.parametrize("item_type,quantity,unit_price,exponent,expected", [
    ("standard", 3, 19.99, 2, 5997), ("standard", 2.5, 4.99, 2, 1248), ("standard", 7, 0.145, 2, 102),
    ("flatFee", 5, 250.5, 2, 25050), ("descriptionOnly", 9, 100, 2, 0), ("standard", 3, 1.5, 0, 5), ("standard", 2, 1.2345, 3, 2469),
])
def test_line_totals_are_rounded_once_per_line(item_type, quantity, unit_price, exponent, expected):
    assert money.line_total_minor(item_type, quantity, unit_price, exponent) == expected


def test_summing_rounded_lines_differs_from_rounding_the_sum_and_we_use_the_first():
    lines = [money.line_total_minor("standard", 1, 0.145, 2)] * 3          # each line rounds to 0.15
    assert sum(lines) == 45 and money.to_minor(3 * 0.145, 2) == 44


def test_a_full_breakdown_is_internally_consistent():
    result = money.compute_breakdown(
        10000, 2, discount_value=3, discount_is_percent=False, tax_percent=5, shipping_charges=4, adjustment=2, round_off=0.5, retention_percent=10)
    assert result.discount == 300 and result.net == 9700 and result.tax == 485        # 5% of 97.00 = 4.85
    assert result.total == 9700 + 485 + 400 + 200 + 50 == 10835
    assert result.retention == 1084                                                     # 10% of 108.35 = 10.835, half away from zero
    assert result.balance == result.total - result.retention == 9751


def test_a_zero_decimal_currency_never_produces_fractions():
    result = money.compute_breakdown(
        150000, 0, discount_value=5, discount_is_percent=True, tax_percent=10, shipping_charges=300, adjustment=0, round_off=0, retention_percent=0)
    assert (result.discount, result.net, result.tax, result.total) == (7500, 142500, 14250, 157050)


# ---------------------------------------------------------------- shared fixtures with the Flutter tests

def test_the_shared_fixture_file_is_up_to_date():
    on_disk = json.loads(generate_money_fixtures.FIXTURE.read_text(encoding="utf-8"))
    assert on_disk == generate_money_fixtures.build(), "run `python scripts/generate_money_fixtures.py` and commit the result"
