"""Customer accounts: a credit ledger per customer (retail module `customer_accounts`; docs/retail-api-contract.md).

Two halves in one module:

1. PURE settlement functions (`compute_statement`, `preview_settlement`, `line_amount_minor`, ...). They take plain dicts and
   return plain dicts; no database, no clock (the caller passes `today`). Settlement is DERIVED from the entries every time it
   is needed and is never stored, so a void always leaves every other bill correctly settled or open.
2. The domain functions the routes call (`record_sale`, `record_payment`, `void_account_entry`, ...), which read and write
   `account_entries`, always WHERE org_id = ?, and record their events in the same unit of work as the change.

Settlement model: active debits (SALE, OPENING, REFUND, debit ADJUSTMENT) sorted by (entry_date, id) lay end to end on a scale
of "amount owed"; active credits (PAYMENT, RETURN, credit ADJUSTMENT) sorted the same way lay end to end on a scale of "money
received". A debit is covered by the part of the money scale that overlaps it, a credit settles the debits its own interval
overlaps, and money beyond the last debit is a credit balance that settles later debits as they are recorded. All arithmetic is
integer minor units. Entries in different currencies never mix: each currency is settled on its own scale.
A cash sale's payment (a PAYMENT whose related_entry_id names an active SALE) settles that sale directly first and leaves the
scales for the amount it applied, so older open debts are not touched by it. A refund of a return (a REFUND whose related_entry_id
names an active RETURN) cancels that return the same way: both leave the scales, so a return refunded in cash does not settle some
older sale and the refund never shows up as an open debt.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import Field, field_validator, model_validator

from . import credit_terms, day_close, domain, org_time, retail_stock, sale_tax
from .events import LAST_INSERT, Latest, UnitOfWork, current_actor, event_statement
from .money import DEFAULT_CURRENCY, normalize_currency
from .schemas import APIModel
from .turso import TursoPipelineClient

# ---------------------------------------------------------------------------------------------------------------- constants

MAX_MINOR = 10**13                      # far below 2**53, so every figure survives a JavaScript client
MAX_LINES = 200
ENTRY_TYPES = ("SALE", "OPENING", "PAYMENT", "RETURN", "REFUND", "ADJUSTMENT")
_DIRECTION_BY_TYPE = {"SALE": "DEBIT", "OPENING": "DEBIT", "REFUND": "DEBIT", "PAYMENT": "CREDIT", "RETURN": "CREDIT"}
# Reference number prefixes (per organization sequence for each prefix): bills S-, receipts R-, returns RT-, refunds RF-, ...
REFERENCE_PREFIX = {"SALE": "S-", "PAYMENT": "R-", "RETURN": "RT-", "REFUND": "RF-", "OPENING": "OB-", "ADJUSTMENT": "AD-"}
Method = Literal["cash", "upi", "card", "bank"]
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# ------------------------------------------------------------------------------------------------- pure: dates, money, lines

def _day(value: Any) -> str:
    return str(value or "")[:10]


def add_days(day: str, days: int) -> str:
    return (date.fromisoformat(_day(day)) + timedelta(days=int(days))).isoformat()


def days_between(later: str, earlier: str) -> int:
    return (date.fromisoformat(_day(later)) - date.fromisoformat(_day(earlier))).days


def entry_direction(entry: dict[str, Any]) -> str:
    """DEBIT (the customer owes more) or CREDIT. Adjustments carry their own direction."""
    if entry.get("entry_type") == "ADJUSTMENT":
        return str(entry.get("direction") or "DEBIT").upper()
    return _DIRECTION_BY_TYPE[str(entry["entry_type"])]


def line_amount_minor(quantity: Decimal | int | str, unit_price_minor: int) -> int:
    """round-half-up(quantity x unit price), integer result. The quantity is decimal (3 places at most, enforced on input)."""
    product = Decimal(str(quantity)) * int(unit_price_minor)
    return int(product.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def lines_total_minor(lines: list[dict[str, Any]]) -> int:
    return sum(int(line["amount_minor"]) for line in lines)


# ------------------------------------------------------------------------------------------------------ pure: settlement

def _line_coverage(lines: list[dict[str, Any]], settled_minor: int) -> list[dict[str, Any]]:
    """Walk the lines in order against what is settled: fully covered lines, then at most one partly covered, then open ones."""
    remaining = max(0, int(settled_minor))
    out: list[dict[str, Any]] = []
    for line in lines:
        amount = int(line.get("total_minor", line["amount_minor"]))      # total_minor: the line's amount plus the tax added on top of it
        covered = min(amount, remaining)
        remaining -= covered
        coverage = "covered" if covered == amount else ("open" if covered == 0 else "partial")
        out.append({**line, "covered_minor": covered, "coverage": coverage})
    return out


def _direct_applications(group: list[dict[str, Any]]) -> tuple[dict[int, list[tuple[int, int]]], dict[int, int]]:
    """Money that settles one specific debit directly, before the general pool, and so leaves both scales for the amount it applied.

    - A payment linked to a sale (a cash sale's payment: entry_type PAYMENT, related_entry_id naming an active SALE of this customer
      and currency) settles THAT sale first, up to the sale's amount.
    - A refund linked to a return (the refund-now REFUND of a RETURN, or a manual refund naming the return) cancels that return up
      to the return's amount: the credit and the cash handed back net out, so neither is applied to older open debts.

    Returns ({credit id: [(debit id, amount applied), ...]}, {debit id: amount settled directly}). A link to a void, missing or
    wrongly typed entry gives nothing: the entry is ordinary."""
    def active(entry: dict[str, Any]) -> bool:
        return str(entry.get("status") or "active") == "active"

    capacity = {"PAYMENT": {int(e["id"]): int(e["amount_minor"]) for e in group if active(e) and e.get("entry_type") == "SALE"},
                "REFUND": {int(e["id"]): int(e["amount_minor"]) for e in group if active(e) and e.get("entry_type") == "RETURN"}}
    by_credit: dict[int, list[tuple[int, int]]] = {}
    by_debit: dict[int, int] = {}
    used: dict[tuple[str, int], int] = {}      # what each sale / return has already absorbed
    for entry in group:
        etype = str(entry.get("entry_type"))
        if not active(entry) or etype not in capacity or not entry.get("related_entry_id"):
            continue
        try:
            target = int(entry["related_entry_id"])
        except (TypeError, ValueError):
            continue
        if target not in capacity[etype]:
            continue
        entry_id, amount = int(entry["id"]), int(entry["amount_minor"])
        applied = min(amount, capacity[etype][target] - used.get((etype, target), 0))
        if applied <= 0:
            continue
        used[(etype, target)] = used.get((etype, target), 0) + applied
        if etype == "PAYMENT":          # credit = this payment, debit = the sale it names
            by_credit.setdefault(entry_id, []).append((target, applied))
            by_debit[target] = by_debit.get(target, 0) + applied
        else:                           # credit = the return the refund names, debit = this refund
            by_credit.setdefault(target, []).append((entry_id, applied))
            by_debit[entry_id] = by_debit.get(entry_id, 0) + applied
    return by_credit, by_debit


def _settle_currency_group(group: list[dict[str, Any]], today: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Settle one currency. `group` is already sorted by (entry_date, id). Returns the derived entries (same order) and totals.

    The two scales leave out what linked cash-sale payments settle directly: a sale's scale interval is only its part not settled
    directly, and a linked payment's scale interval is only its remainder (normally zero), so other debts are unaffected."""
    outs: list[dict[str, Any]] = []
    debits: list[tuple[dict[str, Any], int, int, int]] = []    # (entry, start, end, settled directly) on the scale of amounts owed
    credits: list[tuple[dict[str, Any], int, int]] = []        # (entry, start, end) on the scale of money received
    direct_by_credit, direct_by_debit = _direct_applications(group)
    owed = received = 0
    running = 0
    pool_owed = pool_received = 0       # the same scales without the directly settled amounts
    totals: dict[str, Any] = {"total_sales_minor": 0, "total_received_minor": 0, "total_returns_minor": 0, "total_refunds_minor": 0,
                              "total_opening_minor": 0, "last_payment_date": None, "last_entry_date": None}
    for entry in group:
        out = dict(entry)
        out["direction"] = entry_direction(entry)
        out["settles"] = []
        out["settled_minor"] = 0
        out["remaining_minor"] = 0
        out["settlement"] = None
        out["overdue"] = False
        source_lines = list(entry.get("lines") or [])
        outs.append(out)
        if str(entry.get("status") or "active") != "active":
            out["running_balance_minor"] = running
            out["lines"] = _line_coverage_void(source_lines)
            continue
        amount = int(entry["amount_minor"])
        etype = str(entry["entry_type"])
        if out["direction"] == "DEBIT":
            direct = direct_by_debit.get(int(entry["id"]), 0)
            debits.append((out, pool_owed, pool_owed + amount - direct, direct))
            pool_owed += amount - direct
            owed += amount
            running += amount
        else:
            applied = sum(amount for _, amount in direct_by_credit.get(int(entry["id"]), []))
            credits.append((out, pool_received, pool_received + amount - applied))
            pool_received += amount - applied
            received += amount
            running -= amount
            # Credits are fully applied the moment they are recorded; their lines (returns) are all "covered".
            out["lines"] = [{**line, "covered_minor": int(line.get("total_minor", line["amount_minor"])), "coverage": "covered"}
                            for line in source_lines]
        out["running_balance_minor"] = running
        if etype == "SALE":
            totals["total_sales_minor"] += amount
        elif etype == "PAYMENT":
            totals["total_received_minor"] += amount
            totals["last_payment_date"] = _day(entry["entry_date"])
        elif etype == "RETURN":
            totals["total_returns_minor"] += amount
        elif etype == "REFUND":
            totals["total_refunds_minor"] += amount
        elif etype == "OPENING":
            totals["total_opening_minor"] += amount
        totals["last_entry_date"] = _day(entry["entry_date"])

    overdue_minor = overdue_count = oldest_overdue_days = 0
    for out, start, end, direct in debits:
        amount = int(out["amount_minor"])
        settled = direct + max(0, min(end, pool_received) - start)
        remaining = amount - settled
        out["settled_minor"] = settled
        out["remaining_minor"] = remaining
        out["settlement"] = "settled" if remaining == 0 else ("open" if settled == 0 else "partly_settled")
        due = _day(out.get("due_date"))
        out["overdue"] = bool(remaining > 0 and due and due < today)
        out["lines"] = _line_coverage(list(out.get("lines") or []), settled)
        if out["overdue"]:
            overdue_minor += remaining
            overdue_count += 1
            oldest_overdue_days = max(oldest_overdue_days, days_between(today, due))

    # Which debits did each credit settle? Both scales are sorted, so one merge pass finds every overlap.
    first = 0
    debit_outs = {int(d[0]["id"]): d[0] for d in debits}
    for out, c_start, c_end in credits:
        for direct_debit_id, direct_amount in direct_by_credit.get(int(out["id"]), []):
            # a cash-sale payment settles its own sale first, a return cancels the refund given for it
            debit_out = debit_outs[direct_debit_id]
            out["settles"].append({"entry_id": debit_out["id"], "reference_no": debit_out.get("reference_no", ""),
                                   "entry_date": _day(debit_out["entry_date"]), "amount_minor": direct_amount})
        while first < len(debits) and debits[first][2] <= c_start:
            first += 1
        k = first
        while k < len(debits) and debits[k][1] < c_end:
            d_out, d_start, d_end, _ = debits[k]
            overlap = min(c_end, d_end) - max(c_start, d_start)
            if overlap > 0:
                same = next((s for s in out["settles"] if s["entry_id"] == d_out["id"]), None)
                if same:
                    same["amount_minor"] += overlap
                else:
                    out["settles"].append({"entry_id": d_out["id"], "reference_no": d_out.get("reference_no", ""),
                                           "entry_date": _day(d_out["entry_date"]), "amount_minor": overlap})
            k += 1

    balance = owed - received
    totals.update({
        "total_debit_minor": owed, "total_credit_minor": received, "balance_minor": balance,
        "balance_due_minor": max(0, balance), "credit_balance_minor": max(0, -balance),
        "settled_total_minor": min(owed, received),
        "overdue_minor": overdue_minor, "overdue_count": overdue_count, "oldest_overdue_days": oldest_overdue_days,
    })
    return outs, totals


def _line_coverage_void(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{**line, "covered_minor": 0, "coverage": "open"} for line in lines]


def compute_statement(entries: list[dict[str, Any]], today: str) -> dict[str, Any]:
    """Derive settlement for ALL of one customer's entries.

    Input entries are dicts with at least: id, entry_type, amount_minor, entry_date, and optionally direction (adjustments),
    due_date, status ("active" default), currency, reference_no, lines [{description, quantity, unit_price_minor, amount_minor,
    item_id}]. Returns `{"entries": [...], "currencies": {code: totals}}`: the entries sorted by (entry_date, id), each with
    running_balance_minor, settled_minor, remaining_minor, settlement, overdue, settles and per-line coverage; and totals per
    currency (balance, credit balance, overdue, oldest overdue days, sums by type, last payment date). Void entries are listed
    but never counted."""
    today = _day(today)
    ordered = sorted(entries, key=lambda e: (_day(e["entry_date"]), int(e["id"])))
    groups: dict[str, list[dict[str, Any]]] = {}
    for entry in ordered:
        groups.setdefault(str(entry.get("currency") or ""), []).append(entry)
    derived: dict[int, dict[str, Any]] = {}
    currencies: dict[str, dict[str, Any]] = {}
    for currency, group in groups.items():
        outs, totals = _settle_currency_group(group, today)
        currencies[currency] = totals
        for out in outs:
            derived[int(out["id"])] = out
    return {"entries": [derived[int(e["id"])] for e in ordered], "currencies": currencies}


def preview_settlement(entries: list[dict[str, Any]], amount_minor: int, today: str, *, currency: str = "",
                       entry_date: str | None = None) -> dict[str, Any]:
    """What a payment of `amount_minor` would settle if it were recorded now (dated `entry_date`, default today), by running the
    same derivation with that payment appended. Read-only: equal to what recording the payment actually settles."""
    amount = int(amount_minor)
    next_id = max([int(e["id"]) for e in entries], default=0) + 1
    hypothetical = {"id": next_id, "entry_type": "PAYMENT", "amount_minor": amount, "entry_date": _day(entry_date or today),
                    "status": "active", "currency": currency, "lines": [], "reference_no": ""}
    result = compute_statement([*entries, hypothetical], today)
    by_id = {int(e["id"]): e for e in result["entries"]}
    settles = [{**s, "remaining_after_minor": by_id[int(s["entry_id"])]["remaining_minor"]} for s in by_id[next_id]["settles"]]
    return {"amount_minor": amount, "settles": settles, "credit_left_minor": amount - sum(s["amount_minor"] for s in settles)}


# --------------------------------------------------------------------------------------------------------- input models

def _check_date(value: str) -> str:
    text = str(value).strip()
    if not _DATE_RE.match(text):
        raise ValueError("must be a date in YYYY-MM-DD format")
    date.fromisoformat(text)    # rejects 2026-02-31
    return text


class AccountSaleLine(APIModel):
    description: str = Field(min_length=1, max_length=300)
    quantity: Decimal = Field(gt=0, lt=Decimal(10**9), decimal_places=3)
    unit_price_minor: int = Field(ge=0, le=MAX_MINOR)
    item_id: int | None = Field(default=None, ge=1)
    # Sales tax (only read while the organization has it enabled; range-checked then): percent, 0 = zero-rated / exempt. Omitted = the
    # item's tax_rate, else the organization's default rate.
    tax_rate: float | None = None

    @field_validator("description")
    @classmethod
    def _strip(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("description is required")
        return value


class _DatedPayload(APIModel):
    entry_date: str

    @field_validator("entry_date")
    @classmethod
    def _valid_entry_date(cls, value: str) -> str:
        return _check_date(value)


class _LinesOrTotal(_DatedPayload):
    lines: list[AccountSaleLine] | None = Field(default=None, max_length=MAX_LINES)
    amount_minor: int | None = Field(default=None, gt=0, le=MAX_MINOR)
    # Sales tax on a plain total (no lines); ignored when lines are sent (each line has its own) and when tax is disabled.
    tax_rate: float | None = None

    @model_validator(mode="after")
    def _lines_xor_total(self) -> "_LinesOrTotal":
        has_lines = bool(self.lines)
        has_total = self.amount_minor is not None
        if has_lines and has_total:
            raise ValueError("send either lines or amount_minor, not both")
        if not has_lines and not has_total:
            raise ValueError("send at least one line, or amount_minor greater than 0")
        return self


class AccountSalePayload(_LinesOrTotal):
    due_date: str | None = None
    note: str = Field(default="", max_length=1000)
    reference_no: str | None = Field(default=None, max_length=40)
    paid_now_minor: int | None = Field(default=None, ge=0, le=MAX_MINOR)
    method: Method | None = None
    # Owner/admin only: allow a sale that takes the customer over their credit limit while the organization's policy is `block`.
    override_credit_limit: bool = False

    @field_validator("due_date")
    @classmethod
    def _valid_due_date(cls, value: str | None) -> str | None:
        return _check_date(value) if value else None

    @model_validator(mode="after")
    def _due_not_before_sale(self) -> "AccountSalePayload":
        if self.due_date and self.due_date < self.entry_date:
            raise ValueError("due_date cannot be before entry_date")
        return self


class AccountPaymentPayload(_DatedPayload):
    amount_minor: int = Field(gt=0, le=MAX_MINOR)
    method: Method
    note: str = Field(default="", max_length=1000)
    reference_no: str | None = Field(default=None, max_length=40)


class AccountReturnPayload(_LinesOrTotal):
    note: str = Field(default="", max_length=1000)
    refund_now: bool = False
    refund_method: Method | None = None


class AccountOpeningPayload(_DatedPayload):
    amount_minor: int = Field(gt=0, le=MAX_MINOR)
    due_date: str | None = None
    note: str = Field(default="", max_length=1000)

    @field_validator("due_date")
    @classmethod
    def _valid_due_date(cls, value: str | None) -> str | None:
        return _check_date(value) if value else None


class AccountAdjustmentPayload(_DatedPayload):
    direction: Literal["DEBIT", "CREDIT"]
    amount_minor: int = Field(gt=0, le=MAX_MINOR)
    note: str = Field(min_length=1, max_length=1000)

    @field_validator("note")
    @classmethod
    def _note_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("note is required")
        return value


class AccountRefundPayload(_DatedPayload):
    amount_minor: int = Field(gt=0, le=MAX_MINOR)
    method: Method
    note: str = Field(default="", max_length=1000)
    related_entry_id: int | None = Field(default=None, ge=1)


class AccountVoidPayload(APIModel):
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def _reason_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("reason is required")
        return value


# ------------------------------------------------------------------------------------------------------------ db helpers

def _today(timezone: str = org_time.DEFAULT_TIMEZONE) -> str:
    """Today's date in the given IANA zone (UTC by default). Overridable in tests; org code goes through `_org_today`."""
    return org_time.org_today(timezone).isoformat()


CASHIER_ONLY_TODAY = "A cashier can only record entries dated today"
CASHIER_RETURN_BY_LINES = "A cashier can only record a return by lines; ask an owner or admin to record it by amount"


async def check_counter_date(db: TursoPipelineClient, org_id: int, entry_date: str) -> None:
    """A cashier records what happens at the counter now: only today's date in the ORGANIZATION's timezone (no back- or
    future-dating). Every other role (and a trusted internal call, role None) is not restricted."""
    if current_actor().role == domain.CASHIER_ROLE and entry_date != await _org_today(db, org_id):
        raise HTTPException(status_code=403, detail=CASHIER_ONLY_TODAY)


async def _org_today(db: TursoPipelineClient, org_id: int) -> str:
    """Today in the ORGANIZATION's timezone: the one clock for every retail "today" (overdue, entry-date rules, today's and this
    month's figures). A UTC organization reads `_today()` with no argument, so a test that replaces `_today` still controls it."""
    timezone = await org_time.org_timezone(db, org_id)
    return _today() if timezone == org_time.DEFAULT_TIMEZONE else _today(timezone)


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Resource not found")


def _parse_lines(raw: Any) -> list[dict[str, Any]]:
    try:
        stored = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    lines: list[dict[str, Any]] = []
    for item in stored if isinstance(stored, list) else []:
        if not isinstance(item, dict):
            continue
        lines.append({
            "description": str(item.get("description") or ""),
            "quantity": item.get("quantity", 0),
            "unit_price_minor": int(item.get("unitPriceMinor") or 0),
            "amount_minor": int(item.get("amountMinor") or 0),
            "item_id": item.get("itemId"),
        })
        if "taxMinor" in item:        # written only while the organization had sales tax enabled
            lines[-1]["tax_rate"] = float(item.get("taxRate") or 0)
            lines[-1]["tax_minor"] = int(item["taxMinor"] or 0)
    return lines


def _row_to_entry(row: dict[str, Any]) -> dict[str, Any]:
    entry = _plain_entry(row)
    entry.update(sale_tax.entry_fields(row, entry["lines"]))     # tax keys only for an entry recorded with sales tax; else nothing added
    return entry


def _plain_entry(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]), "client_id": int(row["client_id"]), "entry_type": row["entry_type"], "direction": row["direction"],
        "amount_minor": int(row["amount_minor"] or 0), "currency": row.get("currency") or "", "entry_date": _day(row["entry_date"]),
        "due_date": row.get("due_date") or None, "reference_no": row.get("reference_no") or "", "method": row.get("method") or "",
        "note": row.get("note") or "", "lines": _parse_lines(row.get("items_json")),
        "related_entry_id": row.get("related_entry_id"), "status": row.get("status") or "active",
        "void_reason": row.get("void_reason") or "", "voided_at": row.get("voided_at"), "created_at": row.get("created_at"),
        "created_by_user_id": row.get("created_by_user_id"),
    }


def _entry_view(computed: dict[str, Any]) -> dict[str, Any]:
    """The Entry object of the contract."""
    keys = ("id", "client_id", "entry_type", "direction", "amount_minor", "currency", "entry_date", "due_date", "reference_no",
            "method", "note", "lines", "related_entry_id", "status", "void_reason", "voided_at", "created_at", "created_by_user_id",
            "running_balance_minor", "settled_minor", "remaining_minor", "settlement", "overdue", "settles")
    view = {key: computed.get(key) for key in keys}
    view.update({key: computed[key] for key in ("tax_minor", "subtotal_minor", "tax_rate", "prices_include_tax", "tax_breakdown")
                 if key in computed})
    view["lines"] = [{**line, "quantity": float(Decimal(str(line["quantity"])))} for line in computed.get("lines") or []]
    return view


async def _client_entries(db: TursoPipelineClient, org_id: int, client_id: int) -> list[dict[str, Any]]:
    rows = await db.query("SELECT * FROM account_entries WHERE org_id = ? AND client_id = ? ORDER BY entry_date, id", [org_id, client_id])
    return [_row_to_entry(row) for row in rows]


async def _org_settings(db: TursoPipelineClient, org_id: int) -> tuple[str, int]:
    row = await db.one("SELECT currency, default_due_days FROM orgs WHERE id = ?", [org_id])
    if not row:
        raise _not_found()
    return normalize_currency(row.get("currency")) or DEFAULT_CURRENCY, int(row.get("default_due_days") or 0)


def _credit_days(client: dict[str, Any]) -> int | None:
    """The customer's credit days: the `clients.credit_days` column (migration 37), else the legacy `meta_json.credit_days`, else None."""
    stored = client.get("credit_days")
    if stored is not None and 0 <= int(stored) <= credit_terms.MAX_DAYS:
        return int(stored)
    try:
        meta = json.loads(client.get("meta_json") or "{}")
        days = int(meta.get("credit_days"))
    except (TypeError, ValueError, AttributeError):
        return None
    return days if 0 <= days <= 3650 else None


def _default_due_date(entry_date: str, client: dict[str, Any], org_default_days: int) -> str:
    days = _credit_days(client)
    return add_days(entry_date, days if days is not None else org_default_days)


def _is_walk_in(client: dict[str, Any]) -> bool:
    try:
        return bool(json.loads(client.get("meta_json") or "{}").get("walk_in"))
    except (TypeError, ValueError, AttributeError):
        return False


async def _build_lines(db: TursoPipelineClient, org_id: int, payload: _LinesOrTotal) -> tuple[list[dict[str, Any]], int]:
    """Stored lines and the entry amount: the sum of the line amounts, or the given total when there are no lines."""
    if not payload.lines:
        return [], int(payload.amount_minor or 0)
    item_ids = sorted({line.item_id for line in payload.lines if line.item_id is not None})
    if item_ids:
        marks = ", ".join("?" * len(item_ids))
        found = await db.query(f"SELECT id FROM items WHERE org_id = ? AND id IN ({marks})", [org_id, *item_ids])
        if {int(row["id"]) for row in found} != set(item_ids):
            raise _not_found()
    stored: list[dict[str, Any]] = []
    for line in payload.lines:
        amount = line_amount_minor(line.quantity, line.unit_price_minor)
        if amount > MAX_MINOR:
            raise HTTPException(status_code=422, detail="A line amount is too large")
        entry: dict[str, Any] = {"description": line.description, "quantity": float(line.quantity),
                                 "unitPriceMinor": line.unit_price_minor, "amountMinor": amount}
        if line.item_id is not None:
            entry["itemId"] = line.item_id
        stored.append(entry)
    total = sum(item["amountMinor"] for item in stored)
    if total <= 0:
        raise HTTPException(status_code=422, detail="The amount must be greater than 0")
    if total > MAX_MINOR:
        raise HTTPException(status_code=422, detail="The total amount is too large")
    return stored, total


async def _price_with_tax(db: TursoPipelineClient, org_id: int, payload: _LinesOrTotal, stored: list[dict[str, Any]], amount: int,
                          *, is_return: bool = False) -> sale_tax.Priced:
    """Add the organization's optional sales tax to an entry priced by `_build_lines`. With tax disabled this is the identity (and
    reads only the organization's settings row), so the entry is stored exactly as it always was."""
    settings = await sale_tax.load_settings(db, org_id)
    priced = await sale_tax.price_entry(db, org_id, settings, payload, stored, amount, amount_only_return=is_return)
    if priced.amount_minor > MAX_MINOR:
        raise HTTPException(status_code=422, detail="The total amount is too large")
    return priced


def _tax_event(priced: sale_tax.Priced) -> dict[str, Any]:
    return {"tax_minor": priced.tax_minor} if priced.meta is not None else {}


def _stock_lines(stored: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"item_id": line["itemId"], "quantity": line["quantity"]} for line in stored if line.get("itemId") is not None]


def _prefix_range(prefix: str) -> tuple[str, str]:
    """[low, high) bounds of every string starting with `prefix`: the prefix itself and the prefix with its last character raised by one."""
    return prefix, prefix[:-1] + chr(ord(prefix[-1]) + 1)


async def _next_reference(db: TursoPipelineClient, org_id: int, prefix: str) -> str:
    # A range on (org_id, reference_no) can use idx_account_entries_ref; `LIKE 'S-%'` could not (and was case-insensitive).
    low, high = _prefix_range(prefix)
    row = await db.one(
        "SELECT MAX(CAST(SUBSTR(reference_no, ?) AS INTEGER)) AS n FROM account_entries "
        "WHERE org_id = ? AND reference_no >= ? AND reference_no < ?", [len(prefix) + 1, org_id, low, high])
    return f"{prefix}{max(0, int((row or {}).get('n') or 0)) + 1:06d}"     # max(0, ..): a prefix like "S" meets "S-000001" and reads it as -1


async def _next_numbered(db: TursoPipelineClient, org_id: int, kind: str) -> str:
    """The next bill / receipt / return number, with the organization's own prefix (migration 37; S- / R- / RT- until changed)."""
    return await _next_reference(db, org_id, await credit_terms.prefix_for(db, org_id, kind))


async def _ensure_reference_free(db: TursoPipelineClient, org_id: int, reference_no: str) -> None:
    if await db.one("SELECT 1 AS x FROM account_entries WHERE org_id = ? AND reference_no = ?", [org_id, reference_no]):
        raise HTTPException(status_code=409, detail=f"Reference number {reference_no} is already in use")


def _is_reference_conflict(exc: Exception) -> bool:
    text = str(exc).lower()
    return "unique" in text and "reference_no" in text


async def _with_reference_retry(attempt: Any) -> Any:
    """Numbers are derived from the highest existing one; a unique index (migration 30) turns a lost race into an error and the
    whole unit of work (atomic) is rebuilt with fresh numbers."""
    last: Exception | None = None
    for _ in range(8):
        try:
            return await attempt()
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            if not _is_reference_conflict(exc):
                raise
            last = exc
    raise HTTPException(status_code=409, detail="Could not allocate a free reference number; try again") from last


_INSERT_COLUMNS = ("(org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, method, note, "
                   "items_json, related_entry_id, created_by_user_id)")
_RELATED_BY_REF = "(SELECT id FROM account_entries WHERE org_id = ? AND reference_no = ?)"


def _stage_entry(
    uow: UnitOfWork, org_id: int, client_id: int, entry_type: str, *, direction: str, amount_minor: int, currency: str,
    entry_date: str, due_date: str | None, reference_no: str, method: str, note: str, stored_lines: list[dict[str, Any]],
    user_id: int | None, related_entry_id: int | None = None, related_ref: str | None = None, unless_active_opening: bool = False,
    tax_minor: int = 0, tax_meta: dict[str, Any] | None = None,
) -> int:
    """Queue the INSERT of one entry; returns its step index. A related entry can be named by id or by the reference number of an
    entry queued earlier in the same unit of work."""
    values: list[Any] = [org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, method,
                         note, json.dumps(stored_lines)]
    if related_ref is not None:
        related_sql, related_args = _RELATED_BY_REF, [org_id, related_ref]
    else:
        related_sql, related_args = "?", [related_entry_id]
    row_sql = ", ".join(["?"] * 12 + [related_sql, "?"])
    args = [*values, *related_args, user_id]
    if unless_active_opening:
        sql = (f"INSERT INTO account_entries {_INSERT_COLUMNS} SELECT {row_sql} WHERE NOT EXISTS "
               "(SELECT 1 FROM account_entries WHERE org_id = ? AND client_id = ? AND entry_type = 'OPENING' AND status = 'active')")
        args = [*args, org_id, client_id]
    elif tax_meta is not None:
        sql = f"INSERT INTO account_entries {_INSERT_COLUMNS[:-1]}, tax_minor, meta_json) VALUES ({row_sql}, ?, ?)"
        args = [*args, tax_minor, json.dumps(tax_meta)]
    else:
        sql = f"INSERT INTO account_entries {_INSERT_COLUMNS} VALUES ({row_sql})"
    return uow.add(sql, args)


def _event_step(uow: UnitOfWork, org_id: int, event_type: str, entity_id: Any, payload: dict[str, Any]) -> None:
    """Queue an event as an ordinary step so it can name the row inserted by the step just before it (LAST_INSERT)."""
    sql, args = event_statement(org_id, event_type, entity_type="account_entries", entity_id=entity_id, payload=payload)
    uow.add(sql, args)


def _link_steps(uow: UnitOfWork, org_id: int, first_ref: str, second_ref: str) -> None:
    """Point `first_ref`'s related_entry_id at `second_ref` (the second entry was inserted pointing back at the first)."""
    uow.add(
        f"UPDATE account_entries SET related_entry_id = {_RELATED_BY_REF}, updated_at = datetime('now') WHERE org_id = ? AND reference_no = ?",
        [org_id, second_ref, org_id, first_ref])


def _event_payload(client_id: int, entry_type: str, amount_minor: int, reference_no: str, **extra: Any) -> dict[str, Any]:
    return {"client_id": client_id, "entry_type": entry_type, "amount_minor": amount_minor, "reference_no": reference_no, **extra}


async def _views(db: TursoPipelineClient, org_id: int, client_id: int, ids: list[int | None]) -> list[dict[str, Any] | None]:
    """The derived Entry objects for the given entry ids, settled against the customer's full history."""
    computed = compute_statement(await _client_entries(db, org_id, client_id), await _org_today(db, org_id))
    by_id = {int(e["id"]): e for e in computed["entries"]}
    return [_entry_view(by_id[int(i)]) if i is not None else None for i in ids]


# ------------------------------------------------------------------------------------------------------------ credit limit

async def _balance_minor(db: TursoPipelineClient, org_id: int, client_id: int, currency: str) -> int:
    """What the customer owes now (negative = in credit) in the organization's currency; other currencies are settled apart and never mix."""
    computed = compute_statement(await _client_entries(db, org_id, client_id), await _org_today(db, org_id))
    return int((computed["currencies"].get(currency) or {}).get("balance_minor", 0))


async def _enforce_credit_limit(db: TursoPipelineClient, org_id: int, client: dict[str, Any], currency: str, credit_amount: int,
                                override: bool) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """The credit-limit policy for a sale. `credit_amount` is the part NOT paid now (a cash sale counts only its unpaid part).
    Returns (extra event payload, warning for the response). Nothing is read beyond the client row when the customer has no limit, the
    policy is `off` or nothing is left on credit. `warn`: the sale goes through and the response carries `credit_warning`. `block`: 409,
    unless an owner/admin (or a trusted internal call) sends `override_credit_limit`; the override is recorded in the event."""
    limit = credit_terms.stored_terms(client)["credit_limit_minor"]
    if limit is None or credit_amount <= 0:
        return {}, None
    policy = await credit_terms.load_policy(db, org_id)
    if policy == "off":
        return {}, None
    balance = await _balance_minor(db, org_id, int(client["id"]), currency)
    over = credit_terms.over_by_minor(limit, balance, credit_amount)
    if over <= 0:
        return {}, None
    detail = {"limit_minor": limit, "balance_after_minor": balance + credit_amount, "over_by_minor": over}
    if policy == "warn":
        return {}, detail
    role = current_actor().role         # None = trusted internal call
    if override and (role is None or role in domain.MANAGE_ROLES):
        return {"credit_limit_override": detail}, None
    raise HTTPException(status_code=409, detail=credit_terms.OVER_LIMIT)


async def get_credit_check(db: TursoPipelineClient, org_id: int, client_id: int, amount_minor: int) -> dict[str, Any]:
    """Read only: what taking `amount_minor` more on credit would do to this customer's balance under the organization's policy."""
    client = await domain.verify_child(db, org_id, "clients", client_id)
    currency, _ = await _org_settings(db, org_id)
    return credit_terms.check(credit_terms.stored_terms(client)["credit_limit_minor"], await _balance_minor(db, org_id, client_id, currency),
                              amount_minor, await credit_terms.load_policy(db, org_id))


async def set_credit_terms(db: TursoPipelineClient, org_id: int, client_id: int, payload: credit_terms.CreditTermsPayload) -> dict[str, Any]:
    client = await domain.verify_child(db, org_id, "clients", client_id)
    if _is_walk_in(client):
        raise HTTPException(status_code=422, detail=credit_terms.WALK_IN_NO_TERMS)
    await credit_terms.set_terms(db, org_id, client, payload)
    terms = credit_terms.stored_terms(await domain.verify_child(db, org_id, "clients", client_id))      # what is stored now
    currency, _ = await _org_settings(db, org_id)
    return {"client_id": client_id, **credit_terms.terms_view(terms, await _balance_minor(db, org_id, client_id, currency))}


# ------------------------------------------------------------------------------------------------------ write operations

async def record_sale(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountSalePayload) -> dict[str, Any]:
    client = await domain.verify_child(db, org_id, "clients", client_id)
    await check_counter_date(db, org_id, payload.entry_date)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    currency, default_days = await _org_settings(db, org_id)
    stored, amount = await _build_lines(db, org_id, payload)
    priced = await _price_with_tax(db, org_id, payload, stored, amount)
    stored, amount = priced.stored, priced.amount_minor        # the amount owed: tax included (identical to before while tax is off)
    paid_now = int(payload.paid_now_minor or 0)
    if paid_now > amount:
        raise HTTPException(status_code=422, detail="paid_now_minor cannot be more than the sale total")
    due_date = payload.due_date or _default_due_date(payload.entry_date, client, default_days)
    explicit_ref = (payload.reference_no or "").strip() or None
    if explicit_ref:
        await _ensure_reference_free(db, org_id, explicit_ref)
    credit_event, credit_warning = await _enforce_credit_limit(db, org_id, client, currency, amount - paid_now, payload.override_credit_limit)
    method = payload.method or "cash"

    async def attempt() -> tuple[int, int | None]:
        sale_ref = explicit_ref or await _next_numbered(db, org_id, "SALE")
        uow = UnitOfWork(db, org_id)
        sale_step = _stage_entry(
            uow, org_id, client_id, "SALE", direction="DEBIT", amount_minor=amount, currency=currency, entry_date=payload.entry_date,
            due_date=due_date, reference_no=sale_ref, method="", note=payload.note.strip(), stored_lines=stored, user_id=user_id,
            tax_minor=priced.tax_minor, tax_meta=priced.meta)
        _event_step(uow, org_id, "account.sale_recorded", LAST_INSERT,
                    _event_payload(client_id, "SALE", amount, sale_ref, currency=currency, paid_now_minor=paid_now, due_date=due_date,
                                   **_tax_event(priced), **credit_event))
        if _stock_lines(stored):
            await retail_stock.stage_sale_deduction(
                uow, db, org_id, reference=retail_stock.StockReference("account_entry", lookup=("account_entries", "reference_no", sale_ref)),
                lines=_stock_lines(stored), movement_date=payload.entry_date, user_id=user_id)
        pay_step: int | None = None
        if paid_now > 0:
            pay_ref = await _next_numbered(db, org_id, "PAYMENT")
            pay_step = _stage_entry(
                uow, org_id, client_id, "PAYMENT", direction="CREDIT", amount_minor=paid_now, currency=currency,
                entry_date=payload.entry_date, due_date=None, reference_no=pay_ref, method=method, note="Cash sale", stored_lines=[],
                user_id=user_id, related_ref=sale_ref)
            _event_step(uow, org_id, "account.payment_recorded", LAST_INSERT,
                        _event_payload(client_id, "PAYMENT", paid_now, pay_ref, currency=currency, method=method, sale_reference_no=sale_ref))
            _link_steps(uow, org_id, sale_ref, pay_ref)
        results = await uow.commit(atomic=True)
        return int(results[sale_step].last_insert_id), (int(results[pay_step].last_insert_id) if pay_step is not None else None)

    sale_id, payment_id = await _with_reference_retry(attempt)
    sale, payment = await _views(db, org_id, client_id, [sale_id, payment_id])
    return {"sale": sale, "payment": payment, **({"credit_warning": credit_warning} if credit_warning else {})}


async def record_payment(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountPaymentPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    await check_counter_date(db, org_id, payload.entry_date)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    currency, _ = await _org_settings(db, org_id)
    explicit_ref = (payload.reference_no or "").strip() or None
    if explicit_ref:
        await _ensure_reference_free(db, org_id, explicit_ref)

    async def attempt() -> int:
        ref = explicit_ref or await _next_numbered(db, org_id, "PAYMENT")
        uow = UnitOfWork(db, org_id)
        step = _stage_entry(
            uow, org_id, client_id, "PAYMENT", direction="CREDIT", amount_minor=payload.amount_minor, currency=currency,
            entry_date=payload.entry_date, due_date=None, reference_no=ref, method=payload.method, note=payload.note.strip(),
            stored_lines=[], user_id=user_id)
        _event_step(uow, org_id, "account.payment_recorded", LAST_INSERT,
                    _event_payload(client_id, "PAYMENT", payload.amount_minor, ref, currency=currency, method=payload.method))
        return int((await uow.commit(atomic=True))[step].last_insert_id)

    (entry,) = await _views(db, org_id, client_id, [await _with_reference_retry(attempt)])
    return entry  # type: ignore[return-value]


async def preview_payment_settlement(db: TursoPipelineClient, org_id: int, client_id: int, amount_minor: int,
                                     entry_date: str | None = None) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    currency, _ = await _org_settings(db, org_id)
    return preview_settlement(
        await _client_entries(db, org_id, client_id), amount_minor, await _org_today(db, org_id), currency=currency, entry_date=entry_date)


async def record_return(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountReturnPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    await check_counter_date(db, org_id, payload.entry_date)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    # A return is an EDIT-role route, but paying money out is not: `refund_now` is the refund route's MANAGE rule, and a return by
    # amount alone (no lines) restocks nothing, so while stock is tracked it is a manager's call too.
    role = current_actor().role       # None = trusted internal call
    if role is not None and role not in domain.MANAGE_ROLES:
        if payload.refund_now:
            raise HTTPException(status_code=403, detail="Only an owner or admin can refund money with a return")
        if role == domain.CASHIER_ROLE and not payload.lines:
            raise HTTPException(status_code=403, detail=CASHIER_RETURN_BY_LINES)
        if not payload.lines and await retail_stock.inventory_enabled(db, org_id):
            raise HTTPException(status_code=403, detail="Only an owner or admin can record a return without lines while stock is tracked")
    currency, _ = await _org_settings(db, org_id)
    stored, amount = await _build_lines(db, org_id, payload)
    priced = await _price_with_tax(db, org_id, payload, stored, amount, is_return=True)
    stored, amount = priced.stored, priced.amount_minor        # a return by lines credits the tax too; an amount-only return is as given
    refund_method = payload.refund_method or "cash"

    async def attempt() -> tuple[int, int | None]:
        return_ref = await _next_numbered(db, org_id, "RETURN")
        uow = UnitOfWork(db, org_id)
        return_step = _stage_entry(
            uow, org_id, client_id, "RETURN", direction="CREDIT", amount_minor=amount, currency=currency, entry_date=payload.entry_date,
            due_date=None, reference_no=return_ref, method="", note=payload.note.strip(), stored_lines=stored, user_id=user_id,
            tax_minor=priced.tax_minor, tax_meta=priced.meta)
        _event_step(uow, org_id, "account.return_recorded", LAST_INSERT,
                    _event_payload(client_id, "RETURN", amount, return_ref, currency=currency, refund_now=payload.refund_now,
                                   **_tax_event(priced)))
        if _stock_lines(stored):
            await retail_stock.stage_return_restock(
                uow, db, org_id, reference=retail_stock.StockReference("account_entry", lookup=("account_entries", "reference_no", return_ref)),
                lines=_stock_lines(stored), movement_date=payload.entry_date, user_id=user_id)
        refund_step: int | None = None
        if payload.refund_now:
            refund_ref = await _next_reference(db, org_id, REFERENCE_PREFIX["REFUND"])
            refund_step = _stage_entry(
                uow, org_id, client_id, "REFUND", direction="DEBIT", amount_minor=amount, currency=currency,
                entry_date=payload.entry_date, due_date=None, reference_no=refund_ref, method=refund_method, note="Refund for return",
                stored_lines=[], user_id=user_id, related_ref=return_ref)
            _event_step(uow, org_id, "account.refund_recorded", LAST_INSERT,
                        _event_payload(client_id, "REFUND", amount, refund_ref, currency=currency, method=refund_method, return_reference_no=return_ref))
            _link_steps(uow, org_id, return_ref, refund_ref)
        results = await uow.commit(atomic=True)
        return int(results[return_step].last_insert_id), (int(results[refund_step].last_insert_id) if refund_step is not None else None)

    return_id, refund_id = await _with_reference_retry(attempt)
    entry, refund = await _views(db, org_id, client_id, [return_id, refund_id])
    return {"return": entry, "refund": refund}


async def set_opening_balance(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountOpeningPayload) -> dict[str, Any]:
    client = await domain.verify_child(db, org_id, "clients", client_id)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    currency, default_days = await _org_settings(db, org_id)
    conflict = HTTPException(status_code=409, detail="This customer already has an opening balance; void it first to enter a new one")
    if await db.one("SELECT 1 AS x FROM account_entries WHERE org_id = ? AND client_id = ? AND entry_type = 'OPENING' AND status = 'active'",
                    [org_id, client_id]):
        raise conflict
    due_date = payload.due_date or _default_due_date(payload.entry_date, client, default_days)
    if due_date < payload.entry_date:
        raise HTTPException(status_code=422, detail="due_date cannot be before entry_date")

    async def attempt() -> int:
        ref = await _next_reference(db, org_id, REFERENCE_PREFIX["OPENING"])
        uow = UnitOfWork(db, org_id)
        step = _stage_entry(
            uow, org_id, client_id, "OPENING", direction="DEBIT", amount_minor=payload.amount_minor, currency=currency,
            entry_date=payload.entry_date, due_date=due_date, reference_no=ref, method="", note=payload.note.strip(), stored_lines=[],
            user_id=user_id, unless_active_opening=True)
        uow.event("account.opening_balance_set", entity_type="account_entries", entity_id=Latest("account_entries"),
                  payload=_event_payload(client_id, "OPENING", payload.amount_minor, ref, currency=currency, due_date=due_date),
                  only_if_last_step_changed=True)
        results = await uow.commit(atomic=True)
        if results[step].affected_rows == 0:
            raise conflict      # lost a race with another opening balance
        return int(results[step].last_insert_id)

    (entry,) = await _views(db, org_id, client_id, [await _with_reference_retry(attempt)])
    return entry  # type: ignore[return-value]


async def record_account_adjustment(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int,
                                    payload: AccountAdjustmentPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    currency, _ = await _org_settings(db, org_id)

    async def attempt() -> int:
        ref = await _next_reference(db, org_id, REFERENCE_PREFIX["ADJUSTMENT"])
        uow = UnitOfWork(db, org_id)
        step = _stage_entry(
            uow, org_id, client_id, "ADJUSTMENT", direction=payload.direction, amount_minor=payload.amount_minor, currency=currency,
            entry_date=payload.entry_date, due_date=None, reference_no=ref, method="", note=payload.note, stored_lines=[], user_id=user_id)
        _event_step(uow, org_id, "account.adjusted", LAST_INSERT,
                    _event_payload(client_id, "ADJUSTMENT", payload.amount_minor, ref, currency=currency, direction=payload.direction))
        return int((await uow.commit(atomic=True))[step].last_insert_id)

    (entry,) = await _views(db, org_id, client_id, [await _with_reference_retry(attempt)])
    return entry  # type: ignore[return-value]


async def record_refund(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountRefundPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    await day_close.ensure_day_open(db, org_id, payload.entry_date)     # a closed day takes no new entries (409)
    currency, _ = await _org_settings(db, org_id)
    if payload.related_entry_id is not None:
        related = await domain.verify_child(db, org_id, "account_entries", payload.related_entry_id)
        if int(related["client_id"]) != client_id:
            raise HTTPException(status_code=422, detail="related_entry_id belongs to another customer")

    async def attempt() -> int:
        ref = await _next_reference(db, org_id, REFERENCE_PREFIX["REFUND"])
        uow = UnitOfWork(db, org_id)
        step = _stage_entry(
            uow, org_id, client_id, "REFUND", direction="DEBIT", amount_minor=payload.amount_minor, currency=currency,
            entry_date=payload.entry_date, due_date=None, reference_no=ref, method=payload.method, note=payload.note.strip(),
            stored_lines=[], user_id=user_id, related_entry_id=payload.related_entry_id)
        _event_step(uow, org_id, "account.refund_recorded", LAST_INSERT,
                    _event_payload(client_id, "REFUND", payload.amount_minor, ref, currency=currency, method=payload.method,
                                   related_entry_id=payload.related_entry_id))
        return int((await uow.commit(atomic=True))[step].last_insert_id)

    (entry,) = await _views(db, org_id, client_id, [await _with_reference_retry(attempt)])
    return entry  # type: ignore[return-value]


_CASCADE = {"SALE": "PAYMENT", "RETURN": "REFUND"}     # a cash sale's payment and a return's refund-now go with it


_VOID_SQL = ("UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') "
             "WHERE org_id = ? AND id = ? AND status = 'active'")


def _void_step(uow: UnitOfWork, org_id: int, entry_id: int, reason: str) -> None:
    uow.add(_VOID_SQL, [reason, org_id, entry_id])


async def void_account_entry(db: TursoPipelineClient, org_id: int, user_id: int | None, entry_id: int, payload: AccountVoidPayload) -> dict[str, Any]:
    row = await domain.verify_child(db, org_id, "account_entries", entry_id)
    if row.get("status") != "active":
        raise HTTPException(status_code=409, detail="This entry is already void")
    await day_close.ensure_day_open(db, org_id, row.get("entry_date"))      # voiding an entry of a closed day is refused (409)
    client_id = int(row["client_id"])
    linked: dict[str, Any] | None = None
    if row.get("related_entry_id") and _CASCADE.get(str(row["entry_type"])):
        candidate = await db.one("SELECT * FROM account_entries WHERE org_id = ? AND id = ?", [org_id, row["related_entry_id"]])
        if (candidate and candidate["entry_type"] == _CASCADE[str(row["entry_type"])] and candidate["status"] == "active"
                and int(candidate.get("related_entry_id") or 0) == entry_id):
            linked = candidate
            await day_close.ensure_day_open(db, org_id, candidate.get("entry_date"))
    today = await _org_today(db, org_id)
    uow = UnitOfWork(db, org_id)
    if linked:
        _void_step(uow, org_id, int(linked["id"]), payload.reason)
    if row["entry_type"] in ("SALE", "RETURN"):
        await retail_stock.stage_void_restore(
            uow, db, org_id, reference=retail_stock.StockReference("account_entry", id=entry_id), movement_date=today, user_id=user_id,
            only_if_last_step_changed=True)
    void_step = uow.add(_VOID_SQL, [payload.reason, org_id, entry_id])
    # Both events are written only if THIS call really voided the entry: a concurrent void that lost the race adds nothing.
    uow.event("account.entry_voided", entity_type="account_entries", entity_id=entry_id, only_if_last_step_changed=True, payload={
        "client_id": client_id, "entry_type": row["entry_type"], "amount_minor": int(row["amount_minor"] or 0),
        "reference_no": row.get("reference_no") or "", "reason": payload.reason,
        "also_voided_entry_id": int(linked["id"]) if linked else None})
    try:
        results = await uow.commit(atomic=True)
    except Exception:
        fresh = await db.one("SELECT status FROM account_entries WHERE org_id = ? AND id = ?", [org_id, entry_id])
        if fresh and fresh["status"] != "active":
            raise HTTPException(status_code=409, detail="This entry is already void")
        raise
    if results[void_step].affected_rows == 0:
        raise HTTPException(status_code=409, detail="This entry is already void")
    (entry,) = await _views(db, org_id, client_id, [entry_id])
    return entry  # type: ignore[return-value]


async def get_walk_in_client(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    """The organization's system walk-in customer, created on first use. The insert is conditional, so two first requests at once
    still make one."""
    find = "SELECT id, name FROM clients WHERE org_id = ? AND json_extract(meta_json, '$.walk_in') = 1 ORDER BY id LIMIT 1"
    row = await db.one(find, [org_id])
    if not row:
        uow = UnitOfWork(db, org_id)
        uow.add(
            "INSERT INTO clients (org_id, name, status, meta_json) SELECT ?, 'Walk-in customer', 'Active', ? WHERE NOT EXISTS "
            "(SELECT 1 FROM clients WHERE org_id = ? AND json_extract(meta_json, '$.walk_in') = 1)",
            [org_id, json.dumps({"walk_in": True}), org_id])
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"), payload={"walk_in": True},
                  only_if_last_step_changed=True)
        await uow.commit(atomic=True)
        row = await db.one(find, [org_id])
    return {"client_id": int(row["id"]), "name": row["name"]}  # type: ignore[index]


# ------------------------------------------------------------------------------------------------------ read operations

def _summary_from_totals(totals: dict[str, Any]) -> dict[str, Any]:
    return {
        "total_sales_minor": totals["total_sales_minor"], "total_received_minor": totals["total_received_minor"],
        "balance_due_minor": totals["balance_due_minor"], "credit_balance_minor": totals["credit_balance_minor"],
        "overdue_minor": totals["overdue_minor"], "oldest_overdue_days": totals["oldest_overdue_days"],
        "last_payment_date": totals["last_payment_date"],
        "total_returns_minor": totals["total_returns_minor"], "total_refunds_minor": totals["total_refunds_minor"],
        "total_opening_minor": totals["total_opening_minor"],
    }


def _check_range(date_from: str | None, date_to: str | None) -> None:
    for name, value in (("from", date_from), ("to", date_to)):
        if value:
            try:
                _check_date(value)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=f"{name} {exc}") from exc
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="from cannot be after to")


async def get_customer_statement(db: TursoPipelineClient, org_id: int, client_id: int, date_from: str | None = None,
                                 date_to: str | None = None) -> dict[str, Any]:
    client = await domain.verify_child(db, org_id, "clients", client_id)
    _check_range(date_from, date_to)
    currency, _ = await _org_settings(db, org_id)
    today = await _org_today(db, org_id)
    entries = await _client_entries(db, org_id, client_id)
    full = compute_statement(entries, today)
    # Opening/closing balances and the summary use the organization's currency; other currencies keep their own scales.
    own = [e for e in full["entries"] if (e.get("currency") or "") == currency and e["status"] == "active"]
    opening = 0
    closing = 0
    for e in own:
        if date_from and e["entry_date"] < date_from:
            opening = e["running_balance_minor"]
        if not date_to or e["entry_date"] <= date_to:
            closing = e["running_balance_minor"]
    in_range = [e for e in full["entries"]
                if (not date_from or e["entry_date"] >= date_from) and (not date_to or e["entry_date"] <= date_to)]
    up_to = [e for e in entries if not date_to or e["entry_date"] <= date_to]
    summary_totals = compute_statement(up_to, today)["currencies"].get(currency) or _settle_currency_group([], today)[1]
    balances = {code: totals["balance_minor"] for code, totals in full["currencies"].items()}
    statement = {
        "client": {"id": int(client["id"]), "name": client["name"], "phone": client.get("phone") or "", "email": client.get("email") or ""},
        "currency": currency, "from": date_from or None, "to": date_to or None,
        "opening_balance_minor": opening, "closing_balance_minor": closing,
        "entries": [_entry_view(e) for e in in_range],
        "summary": _summary_from_totals(summary_totals),
        "balances_by_currency": balances,
    }
    await _add_tax_to_statement(db, org_id, statement, up_to, currency)
    statement["client"].update(credit_terms.customer_fields(client, int((full["currencies"].get(currency) or {}).get("balance_minor", 0))))
    return statement


async def _add_tax_to_statement(db: TursoPipelineClient, org_id: int, statement: dict[str, Any], up_to: list[dict[str, Any]],
                                currency: str) -> None:
    """Sales tax on the statement, only for an organization that has it enabled or a customer with taxed entries (else untouched):
    `tax` (label, registration number, ... for the receipt) and `summary.total_tax_minor` (tax of the active sales minus the tax
    credited by active returns made from lines, org currency, up to the end of the range)."""
    settings = await sale_tax.load_settings(db, org_id)
    taxed = [e for e in up_to if "tax_minor" in e and e["status"] == "active" and (e.get("currency") or "") == currency]
    if not settings.enabled and not any("tax_minor" in e for e in up_to):
        return
    statement["tax"] = sale_tax.receipt_block(settings)
    statement["summary"]["total_tax_minor"] = (sum(e["tax_minor"] for e in taxed if e["entry_type"] == "SALE")
                                               - sum(e["tax_minor"] for e in taxed if e["entry_type"] == "RETURN"))


async def _settled_accounts(db: TursoPipelineClient, org_id: int, currency: str, today: str, include_walk_in: bool) -> list[dict[str, Any]]:
    """One row per customer with the balance and overdue figures from settling their active entries (org currency). Shared by the
    customer list and the dashboard overview so their numbers cannot drift apart. `related_entry_id` is selected on purpose: it is
    what lets a cash sale's payment and a return's refund settle their own sale / return exactly like the statement does."""
    clients = await db.query(
        "SELECT id, name, phone, contact_name, meta_json, credit_days, credit_limit_minor FROM clients WHERE org_id = ?" +
        ("" if include_walk_in else " AND COALESCE(json_extract(meta_json, '$.walk_in'), 0) <> 1"), [org_id])
    rows = await db.query(
        "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, status, related_entry_id "
        "FROM account_entries WHERE org_id = ? AND status = 'active'", [org_id])
    by_client: dict[int, list[dict[str, Any]]] = {}
    for row in rows:
        by_client.setdefault(int(row["client_id"]), []).append({**row, "lines": []})
    accounts: list[dict[str, Any]] = []
    for client in clients:
        entries = by_client.get(int(client["id"]), [])
        totals = compute_statement(entries, today)["currencies"].get(currency) or _settle_currency_group([], today)[1]
        accounts.append({
            "client_id": int(client["id"]), "name": client["name"], "phone": client.get("phone") or "",
            "balance_minor": totals["balance_minor"], "overdue_minor": totals["overdue_minor"],
            "oldest_overdue_days": totals["oldest_overdue_days"], "last_payment_date": totals["last_payment_date"],
            "last_entry_date": totals["last_entry_date"], **credit_terms.customer_fields(client, totals["balance_minor"]),
            "_walk_in": _is_walk_in(client), "_search": " ".join(
                str(client.get(k) or "") for k in ("name", "phone", "contact_name")).lower(),
        })
    return accounts


def _accounts_summary(accounts: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "total_owed_minor": sum(a["balance_minor"] for a in accounts if a["balance_minor"] > 0),
        "customers_owing": sum(1 for a in accounts if a["balance_minor"] > 0),
        "overdue_minor": sum(a["overdue_minor"] for a in accounts),
    }


OVERVIEW_TOP_DEBTORS = 5
OVERVIEW_RECENT = 8


async def get_customer_accounts_overview(db: TursoPipelineClient, org_id: int, days: int = 30) -> dict[str, Any]:
    """Everything the retail dashboard needs in one read: what is owed (same figures as the list summary), today / this month's
    sales and receipts, a per-day trend, the biggest debtors and the latest entries. Read only; every query is WHERE org_id = ?."""
    currency, _ = await _org_settings(db, org_id)
    as_of = await _org_today(db, org_id)
    # The totals count every customer, the walk-in customer's unpaid sales included (the sales figures below include them too).
    accounts = await _settled_accounts(db, org_id, currency, as_of, True)
    summary = _accounts_summary(accounts)

    # Sales are active SALE entries and received money is active PAYMENT entries (a cash sale is both), in the org currency.
    start = add_days(as_of, -(days - 1))
    # Plain range comparisons on entry_date (stored as YYYY-MM-DD) so the (org_id, entry_type, status, entry_date) index is used; the
    # exclusive upper bound keeps a stray timestamp on the last day inside the range.
    month_start = as_of[:7] + "-01"
    next_month_start = add_days(month_start, 31)[:7] + "-01"       # the 1st plus 31 days is always inside the next month
    by_day = await db.query(
        "SELECT SUBSTR(entry_date, 1, 10) AS day, entry_type, SUM(amount_minor) AS total FROM account_entries "
        "WHERE org_id = ? AND status = 'active' AND currency = ? AND entry_type IN ('SALE', 'PAYMENT') "
        "AND entry_date >= ? AND entry_date < ? GROUP BY day, entry_type", [org_id, currency, start, add_days(as_of, 1)])
    trend_by_day = {add_days(start, i): {"date": add_days(start, i), "sales_minor": 0, "received_minor": 0} for i in range(days)}
    for row in by_day:
        slot = trend_by_day.get(str(row["day"]))
        if slot is not None:
            slot["sales_minor" if row["entry_type"] == "SALE" else "received_minor"] += int(row["total"] or 0)
    trend = list(trend_by_day.values())
    today_row = trend_by_day[as_of]

    month_rows = await db.query(
        "SELECT entry_type, SUM(amount_minor) AS total, COUNT(*) AS n FROM account_entries "
        "WHERE org_id = ? AND status = 'active' AND currency = ? AND entry_type IN ('SALE', 'PAYMENT') "
        "AND entry_date >= ? AND entry_date < ? GROUP BY entry_type", [org_id, currency, month_start, next_month_start])
    month_totals = {row["entry_type"]: (int(row["total"] or 0), int(row["n"] or 0)) for row in month_rows}

    debtors = sorted((a for a in accounts if a["balance_minor"] > 0 and not a["_walk_in"]), key=lambda a: (-a["balance_minor"], a["name"].lower(), a["client_id"]))
    recent = await db.query(
        "SELECT e.id, e.client_id, c.name AS client_name, e.entry_type, e.direction, e.amount_minor, e.entry_date, e.reference_no, e.status "
        "FROM account_entries e JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id WHERE e.org_id = ? "
        "ORDER BY e.entry_date DESC, e.id DESC LIMIT ?", [org_id, OVERVIEW_RECENT])
    return {
        "currency": currency, "as_of": as_of,
        "totals": {
            "owed_minor": summary["total_owed_minor"], "overdue_minor": summary["overdue_minor"], "customers_owing": summary["customers_owing"],
            "sales_today_minor": today_row["sales_minor"], "sales_month_minor": month_totals.get("SALE", (0, 0))[0],
            "sales_count_month": month_totals.get("SALE", (0, 0))[1],
            "received_today_minor": today_row["received_minor"], "received_month_minor": month_totals.get("PAYMENT", (0, 0))[0],
            "payments_count_month": month_totals.get("PAYMENT", (0, 0))[1],
        },
        "trend": trend,
        "top_debtors": [{
            "client_id": a["client_id"], "name": a["name"], "balance_minor": a["balance_minor"], "overdue_minor": a["overdue_minor"],
            "oldest_overdue_days": a["oldest_overdue_days"] if a["overdue_minor"] > 0 else None,
        } for a in debtors[:OVERVIEW_TOP_DEBTORS]],
        "recent": [{
            "id": int(r["id"]), "client_id": int(r["client_id"]), "client_name": r["client_name"], "entry_type": r["entry_type"],
            "direction": r["direction"], "amount_minor": int(r["amount_minor"] or 0), "entry_date": _day(r["entry_date"]),
            "reference_no": r.get("reference_no") or "", "status": r.get("status") or "active",
        } for r in recent],
    }


async def list_customer_accounts(
    db: TursoPipelineClient, org_id: int, *, q: str | None = None, only_owing: bool = False, overdue: bool = False,
    include_walk_in: bool = False, limit: int = 50, offset: int = 0, over_limit: bool = False,
) -> dict[str, Any]:
    currency, _ = await _org_settings(db, org_id)
    # The summary counts every customer (the walk-in customer's unpaid sales too, like the overview); the rows hide the walk-in
    # customer unless `include_walk_in`.
    accounts = await _settled_accounts(db, org_id, currency, await _org_today(db, org_id), True)
    summary = _accounts_summary(accounts)
    limited = [a for a in accounts if a.get("credit_limit_minor") is not None]
    if limited:         # only once some customer has a credit limit: otherwise the summary is what it always was
        summary["customers_over_limit"] = sum(1 for a in limited if a["over_limit"])
    if not include_walk_in:
        accounts = [a for a in accounts if not a["_walk_in"]]
    needle = (q or "").strip().lower()
    if needle:
        accounts = [a for a in accounts if needle in a["_search"]]
    if only_owing:
        accounts = [a for a in accounts if a["balance_minor"] > 0]
    if overdue:
        accounts = [a for a in accounts if a["overdue_minor"] > 0]
    if over_limit:
        accounts = [a for a in accounts if a.get("over_limit")]
    accounts.sort(key=lambda a: (-a["balance_minor"], a["name"].lower(), a["client_id"]))
    page = [{k: v for k, v in a.items() if not k.startswith("_")} for a in accounts[offset: offset + limit]]
    return {"data": page, "total": len(accounts), "limit": limit, "offset": offset, "summary": summary}
