"""Money as integers in minor units (ARCHITECTURE.md §10.3).

Every amount is a whole number of the currency's smallest unit (cents, fils, ...).
Sums and differences are exact integer arithmetic. The only rounding happens at
the edges, and it is written to be reproducible in Dart with the same IEEE-754
operations, so the server and the app agree to the last unit:

* a money input (unit price, shipping, ...) becomes minor units with ``to_minor``;
* a line total is rounded once, per line;
* a percentage is applied with integer math on the percentage in thousandths
  (``percent_of``), rounding half away from zero.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

CURRENCY_EXPONENTS: dict[str, int] = {
    "INR": 2, "USD": 2, "EUR": 2, "GBP": 2, "AED": 2, "SAR": 2, "QAR": 2, "CAD": 2, "AUD": 2, "SGD": 2, "CHF": 2,
    "ZAR": 2, "EGP": 2, "PKR": 2, "BDT": 2, "LKR": 2, "NPR": 2,
    "JPY": 0, "KRW": 0, "VND": 0,
    "KWD": 3, "BHD": 3, "OMR": 3,
}
# The organization form stores a symbol, not an ISO code, so existing data needs mapping.
CURRENCY_SYMBOLS: dict[str, str] = {
    "₹": "INR", "Rs": "INR", "Rs.": "INR", "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "د.إ": "AED", "ر.س": "SAR",
}
DEFAULT_CURRENCY = "INR"


def normalize_currency(value: object) -> str | None:
    """An ISO code for a symbol or code, or None if it cannot be understood."""
    if not value:
        return None
    text = str(value).strip()
    if text in CURRENCY_SYMBOLS:
        return CURRENCY_SYMBOLS[text]
    upper = text.upper()
    if upper in CURRENCY_EXPONENTS:
        return upper
    if len(upper) == 3 and upper.isalpha():
        return upper   # an ISO-shaped code we do not list: accepted, with the common 2 decimals
    return None


def currency_exponent(code: str | None) -> int:
    return CURRENCY_EXPONENTS.get(code or "", 2)


def to_minor(value: float, exponent: int) -> int:
    """Major units -> minor units, half away from zero. Mirror in Dart: `sign * (abs * 10^e + 0.5 + 1e-9).floor()`."""
    scale = 10 ** exponent
    sign = -1 if value < 0 else 1
    return sign * math.floor(abs(value) * scale + 0.5 + 1e-9)


def from_minor(minor: int, exponent: int) -> float:
    return minor / (10 ** exponent)


def pct_milli(percent: float) -> int:
    """A percentage in thousandths of a percent (7.5% -> 7500); inputs beyond 3 decimals are rounded."""
    sign = -1 if percent < 0 else 1
    return sign * math.floor(abs(percent) * 1000 + 0.5 + 1e-9)


def percent_of(base_minor: int, percent: float) -> int:
    """`percent`% of an amount, in exact integer math, half away from zero."""
    numerator = base_minor * pct_milli(percent)
    if numerator < 0:
        return -((-numerator + 50_000) // 100_000)
    return (numerator + 50_000) // 100_000


def line_total_minor(item_type: str, quantity: float, unit_price: float, exponent: int) -> int:
    if item_type == "descriptionOnly":
        return 0
    if item_type == "flatFee":
        return to_minor(unit_price, exponent)
    return to_minor(quantity * unit_price, exponent)


@dataclass(frozen=True)
class Breakdown:
    subtotal: int
    discount: int
    net: int
    tax: int
    shipping: int
    adjustment: int
    round_off: int
    total: int
    retention: int
    balance: int


def compute_breakdown(
    subtotal_minor: int, exponent: int, *, discount_value: float, discount_is_percent: bool, tax_percent: float,
    shipping_charges: float, adjustment: float, round_off: float, retention_percent: float,
) -> Breakdown:
    discount = percent_of(subtotal_minor, discount_value) if discount_is_percent else to_minor(discount_value, exponent)
    net = subtotal_minor - discount
    tax = percent_of(net, tax_percent)
    shipping = to_minor(shipping_charges, exponent)
    adjust = to_minor(adjustment, exponent)
    rounding = to_minor(round_off, exponent)
    total = net + tax + shipping + adjust + rounding
    retention = percent_of(total, retention_percent)
    return Breakdown(subtotal=subtotal_minor, discount=discount, net=net, tax=tax, shipping=shipping, adjustment=adjust,
                     round_off=rounding, total=total, retention=retention, balance=total - retention)
