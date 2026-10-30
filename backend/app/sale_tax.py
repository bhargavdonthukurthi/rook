"""Optional sales tax (GST / VAT) on customer-account sales and returns (docs/retail-api-contract.md, section "Sales tax").

Tax is an OPTION an organization switches on. While it is off, nothing here changes any stored value or any response: every entry
is priced, stored and read exactly as before. While it is on, a SALE (and a RETURN made from lines) carries tax:

* the settings live in additive `orgs` columns (migration 35) and are changed through `PUT /organizations/{id}` (MANAGE roles);
* the rate is a PERCENT as a float (7.5 = 7.5 %, 0..100), exactly as `tax_rates.percent`, `items.tax_rate` and `documents.tax_percent`
  already are; it is applied with `money.percent_of`'s own integer arithmetic on thousandths of a percent, half away from zero;
* the organization's default sales rate is the sales override when set, else the existing default row of `tax_rates`
  (Settings > Taxes & VAT), else none (0 %); the registration number shown on receipts is the existing `orgs.tax_id`;
* per line: `amount` = round-half-up(quantity x unit price) as always; tax is `percent_of(amount, rate)` when prices EXCLUDE tax,
  or `amount - round-half-up(amount x 100000 / (100000 + rate in thousandths))` when prices INCLUDE tax;
* the entry's `amount_minor` (what is owed, which every settlement figure uses) = sum of line amounts + tax when exclusive, = sum of
  line amounts when inclusive; `account_entries.tax_minor` = the sum of line taxes; `subtotal_minor` (derived on read) = amount - tax.

Pure functions plus two small reads of the organization row; no function here writes. The caller (customer_accounts) stores the result.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from .money import pct_milli, percent_of
from .turso import TursoPipelineClient

MAX_RATE = 100.0
LABEL_MAX = 20
DEFAULT_LABEL = "Tax"

RATE_OUT_OF_RANGE = "The tax rate must be between 0 and 100"
LABEL_TOO_LONG = f"The tax label must be at most {LABEL_MAX} characters"
SETTINGS_FIELDS = ("account_sales_tax_enabled", "account_sales_prices_include_tax", "account_sales_tax_rate", "account_sales_tax_label")

_SCALE = 100_000        # 100 % in thousandths of a percent


@dataclass(frozen=True)
class TaxSettings:
    enabled: bool = False
    inclusive: bool = False           # entered prices already contain the tax
    default_rate: float | None = None  # effective organization default (override, else the default tax_rates row), percent
    label: str = DEFAULT_LABEL
    registration_number: str = ""     # orgs.tax_id


# -------------------------------------------------------------------------------------------------------------------- math

def clean_rate(value: Any) -> float:
    """A valid percent as a float rounded to thousandths of a percent, or 422."""
    try:
        rate = float(value)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail=RATE_OUT_OF_RANGE) from None
    if not math.isfinite(rate) or rate < 0 or rate > MAX_RATE:
        raise HTTPException(status_code=422, detail=RATE_OUT_OF_RANGE)
    return pct_milli(rate) / 1000


def tax_of(amount_minor: int, rate: float, inclusive: bool) -> int:
    """The tax in an amount: added on top of it (exclusive) or contained in it (inclusive). Integer math, half up."""
    milli = pct_milli(rate)
    if milli <= 0 or amount_minor <= 0:
        return 0
    if not inclusive:
        return percent_of(amount_minor, rate)
    divisor = _SCALE + milli
    pre_tax = (2 * amount_minor * _SCALE + divisor) // (2 * divisor)      # round-half-up(amount x 100000 / (100000 + milli))
    return amount_minor - pre_tax


def resolve_rate(settings: TaxSettings, explicit: Any, item_rate: Any) -> float:
    """line `tax_rate` -> the item's `tax_rate` -> the organization default -> 0. Only the explicit one can be invalid (422)."""
    if explicit is not None:
        return clean_rate(explicit)
    for candidate in (item_rate, settings.default_rate):
        if candidate is not None:
            try:
                return clean_rate(candidate)
            except HTTPException:
                continue        # an out-of-range stored rate is skipped, never taxed
    return 0.0


# ---------------------------------------------------------------------------------------------------------------- settings

def _truthy(value: Any) -> bool:
    return bool(int(value or 0))


async def load_settings(db: TursoPipelineClient, org_id: int) -> TaxSettings:
    """The organization's sales-tax settings. One read when disabled, two when enabled and no override rate is set."""
    row = await db.one(
        "SELECT tax_id, account_sales_tax_enabled, account_sales_prices_include_tax, account_sales_tax_rate, account_sales_tax_label "
        "FROM orgs WHERE id = ?", [org_id])
    if not row or not _truthy(row.get("account_sales_tax_enabled")):
        return TaxSettings(enabled=False, registration_number=str((row or {}).get("tax_id") or ""),
                           label=str((row or {}).get("account_sales_tax_label") or DEFAULT_LABEL))
    rate = row.get("account_sales_tax_rate")
    if rate is None:
        rate = await _default_tax_rate(db, org_id)
    return TaxSettings(
        enabled=True, inclusive=_truthy(row.get("account_sales_prices_include_tax")), default_rate=None if rate is None else float(rate),
        label=str(row.get("account_sales_tax_label") or DEFAULT_LABEL), registration_number=str(row.get("tax_id") or ""))


async def _default_tax_rate(db: TursoPipelineClient, org_id: int) -> float | None:
    row = await db.one("SELECT percent FROM tax_rates WHERE org_id = ? AND is_default = 1 ORDER BY id LIMIT 1", [org_id])
    return None if not row or row.get("percent") is None else float(row["percent"])


async def decorate_org(db: TursoPipelineClient, org: dict[str, Any]) -> dict[str, Any]:
    """The organization response: the four settings as booleans / numbers and the effective default rate (null when none)."""
    org["account_sales_tax_enabled"] = _truthy(org.get("account_sales_tax_enabled"))
    org["account_sales_prices_include_tax"] = _truthy(org.get("account_sales_prices_include_tax"))
    org["account_sales_tax_label"] = str(org.get("account_sales_tax_label") or DEFAULT_LABEL)
    rate = org.get("account_sales_tax_rate")
    org["account_sales_tax_rate"] = None if rate is None else float(rate)
    org["account_sales_default_tax_rate"] = org["account_sales_tax_rate"] if rate is not None else await _default_tax_rate(db, int(org["id"]))
    return org


def settings_changes(payload: Any) -> dict[str, Any]:
    """The orgs columns an organization update changes (only the fields the request carried), validated; {} when none.
    A null `account_sales_tax_rate` clears the override; a null boolean or label leaves the stored value alone."""
    sent = payload.model_fields_set
    changes: dict[str, Any] = {}
    for name in ("account_sales_tax_enabled", "account_sales_prices_include_tax"):
        value = getattr(payload, name, None)
        if name in sent and value is not None:
            changes[name] = 1 if value else 0
    if "account_sales_tax_rate" in sent:
        rate = payload.account_sales_tax_rate
        changes["account_sales_tax_rate"] = None if rate is None else clean_rate(rate)
    if "account_sales_tax_label" in sent and payload.account_sales_tax_label is not None:
        label = payload.account_sales_tax_label.strip() or DEFAULT_LABEL
        if len(label) > LABEL_MAX:
            raise HTTPException(status_code=422, detail=LABEL_TOO_LONG)
        changes["account_sales_tax_label"] = label
    return changes


def settings_update_sql(changes: dict[str, Any], org_id: int) -> tuple[str, list[Any]]:
    assignments = ", ".join(f"{column} = ?" for column in changes)
    return f"UPDATE orgs SET {assignments}, updated_at = datetime('now') WHERE id = ?", [*changes.values(), org_id]


def settings_event_payload(changes: dict[str, Any]) -> dict[str, Any] | None:
    return {"sales_tax": dict(changes)} if changes else None


# ------------------------------------------------------------------------------------------------------------------ pricing

@dataclass(frozen=True)
class Priced:
    stored: list[dict[str, Any]]      # the lines, each with taxRate / taxMinor when tax applies
    amount_minor: int                 # what is owed
    tax_minor: int
    meta: dict[str, Any] | None       # entry meta_json; None = nothing to store (tax disabled or not applicable)


async def _item_rates(db: TursoPipelineClient, org_id: int, item_ids: list[int]) -> dict[int, Any]:
    if not item_ids:
        return {}
    marks = ", ".join("?" * len(item_ids))
    rows = await db.query(f"SELECT id, tax_rate FROM items WHERE org_id = ? AND id IN ({marks})", [org_id, *item_ids])
    return {int(row["id"]): row.get("tax_rate") for row in rows}


async def price_entry(db: TursoPipelineClient, org_id: int, settings: TaxSettings, payload: Any, stored: list[dict[str, Any]],
                      subtotal_minor: int, *, amount_only_return: bool = False) -> Priced:
    """Apply tax to an entry that `_build_lines` has already priced without it (`stored` lines and their sum, or the plain total).

    Disabled: returned untouched. Enabled with lines: each line gets `taxRate` / `taxMinor`. Enabled with a plain total (a sale):
    the optional `tax_rate` of the payload (else the organization default) is applied to the total. `amount_only_return` is for
    returns: a plain-amount return cannot be split, so it is left as given, with no tax."""
    if not settings.enabled:
        return Priced(stored, subtotal_minor, 0, None)
    inclusive = settings.inclusive
    if not stored:
        if amount_only_return:
            return Priced(stored, subtotal_minor, 0, None)
        rate = resolve_rate(settings, getattr(payload, "tax_rate", None), None)
        tax = tax_of(subtotal_minor, rate, inclusive)
        return Priced(stored, subtotal_minor + (0 if inclusive else tax), tax, {"tax": {"inclusive": inclusive, "rate": rate}})
    explicit = [getattr(line, "tax_rate", None) for line in payload.lines]
    needs_item = sorted({int(line["itemId"]) for line, rate in zip(stored, explicit) if rate is None and line.get("itemId") is not None})
    item_rates = await _item_rates(db, org_id, needs_item)
    taxed: list[dict[str, Any]] = []
    total_tax = 0
    for line, rate_in in zip(stored, explicit):
        item_rate = item_rates.get(int(line["itemId"])) if line.get("itemId") is not None else None
        rate = resolve_rate(settings, rate_in, item_rate)
        tax = tax_of(int(line["amountMinor"]), rate, inclusive)
        taxed.append({**line, "taxRate": rate, "taxMinor": tax})
        total_tax += tax
    return Priced(taxed, subtotal_minor + (0 if inclusive else total_tax), total_tax, {"tax": {"inclusive": inclusive}})


# --------------------------------------------------------------------------------------------------------------------- reads

def tax_meta(raw: Any) -> dict[str, Any] | None:
    """The `tax` object of an entry's meta_json, or None when the entry was recorded without tax."""
    try:
        meta = json.loads(raw or "{}") if not isinstance(raw, dict) else raw
    except (TypeError, ValueError):
        return None
    tax = meta.get("tax") if isinstance(meta, dict) else None
    return tax if isinstance(tax, dict) else None


def breakdown(lines: list[dict[str, Any]], amount_minor: int, tax_minor: int, rate: float | None, inclusive: bool) -> list[dict[str, Any]]:
    """Per-rate tax of one entry: [{rate, taxable_minor, tax_minor}] ascending by rate. `taxable_minor` is the amount before tax."""
    groups: dict[float, list[int]] = {}
    taxed = [line for line in lines if "tax_minor" in line]
    if taxed:
        for line in taxed:
            amount, tax = int(line["amount_minor"]), int(line["tax_minor"])
            slot = groups.setdefault(float(line.get("tax_rate") or 0), [0, 0])
            slot[0] += amount - tax if inclusive else amount
            slot[1] += tax
    elif rate is not None:
        groups[float(rate)] = [amount_minor - tax_minor, tax_minor]
    return [{"rate": r, "taxable_minor": groups[r][0], "tax_minor": groups[r][1]} for r in sorted(groups)]


def entry_fields(row: dict[str, Any], lines: list[dict[str, Any]]) -> dict[str, Any]:
    """The additive tax keys of one entry read from a row (`SELECT *`), or {} when the entry carries no tax data. Also gives each taxed
    line its `total_minor` (what the customer owes for that line). A row selected without tax_minor / meta_json carries none."""
    tax_minor = int(row.get("tax_minor") or 0)
    meta = tax_meta(row.get("meta_json"))
    if meta is None and not tax_minor:
        return {}
    inclusive = bool((meta or {}).get("inclusive"))
    amount = int(row.get("amount_minor") or 0)
    for line in lines:
        if "tax_minor" in line:
            line["total_minor"] = int(line["amount_minor"]) + (0 if inclusive else int(line["tax_minor"]))
    rate = (meta or {}).get("rate")
    rate = None if rate is None else float(rate)
    return {"tax_minor": tax_minor, "subtotal_minor": amount - tax_minor, "tax_rate": rate, "prices_include_tax": inclusive,
            "tax_breakdown": breakdown(lines, amount, tax_minor, rate, inclusive)}


def receipt_block(settings: TaxSettings) -> dict[str, Any]:
    """What a receipt prints about the tax regime (the numbers themselves are on the entries)."""
    return {"enabled": settings.enabled, "label": settings.label, "registration_number": settings.registration_number,
            "prices_include_tax": settings.inclusive, "default_rate": settings.default_rate}
