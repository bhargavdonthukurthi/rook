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
scales for the amount it applied, so older open debts are not touched by it.
"""
from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import Field, field_validator, model_validator

from . import domain, retail_stock
from .events import LAST_INSERT, Latest, UnitOfWork, event_statement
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
        amount = int(line["amount_minor"])
        covered = min(amount, remaining)
        remaining -= covered
        coverage = "covered" if covered == amount else ("open" if covered == 0 else "partial")
        out.append({**line, "covered_minor": covered, "coverage": coverage})
    return out


def _direct_applications(group: list[dict[str, Any]]) -> tuple[dict[int, tuple[int, int]], dict[int, int]]:
    """A payment linked to a sale (a cash sale's payment: entry_type PAYMENT, related_entry_id naming an active SALE of this customer
    and currency) settles THAT sale first, up to the sale's amount. Returns ({payment id: (sale id, amount applied)},
    {sale id: amount settled directly}). A link to a void, missing or non-sale entry gives nothing: the payment is ordinary."""
    sale_amounts = {int(e["id"]): int(e["amount_minor"]) for e in group
                    if str(e.get("status") or "active") == "active" and e.get("entry_type") == "SALE"}
    by_payment: dict[int, tuple[int, int]] = {}
    by_sale: dict[int, int] = {}
    for entry in group:
        if str(entry.get("status") or "active") != "active" or entry.get("entry_type") != "PAYMENT" or not entry.get("related_entry_id"):
            continue
        try:
            sale_id = int(entry["related_entry_id"])
        except (TypeError, ValueError):
            continue
        if sale_id not in sale_amounts:
            continue
        applied = min(int(entry["amount_minor"]), sale_amounts[sale_id] - by_sale.get(sale_id, 0))
        if applied > 0:
            by_payment[int(entry["id"])] = (sale_id, applied)
            by_sale[sale_id] = by_sale.get(sale_id, 0) + applied
    return by_payment, by_sale


def _settle_currency_group(group: list[dict[str, Any]], today: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Settle one currency. `group` is already sorted by (entry_date, id). Returns the derived entries (same order) and totals.

    The two scales leave out what linked cash-sale payments settle directly: a sale's scale interval is only its part not settled
    directly, and a linked payment's scale interval is only its remainder (normally zero), so other debts are unaffected."""
    outs: list[dict[str, Any]] = []
    debits: list[tuple[dict[str, Any], int, int, int]] = []    # (entry, start, end, settled directly) on the scale of amounts owed
    credits: list[tuple[dict[str, Any], int, int]] = []        # (entry, start, end) on the scale of money received
    direct_by_payment, direct_by_sale = _direct_applications(group)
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
            direct = direct_by_sale.get(int(entry["id"]), 0)
            debits.append((out, pool_owed, pool_owed + amount - direct, direct))
            pool_owed += amount - direct
            owed += amount
            running += amount
        else:
            applied = direct_by_payment.get(int(entry["id"]), (0, 0))[1]
            credits.append((out, pool_received, pool_received + amount - applied))
            pool_received += amount - applied
            received += amount
            running -= amount
            # Credits are fully applied the moment they are recorded; their lines (returns) are all "covered".
            out["lines"] = [{**line, "covered_minor": int(line["amount_minor"]), "coverage": "covered"} for line in source_lines]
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
        direct_sale_id, direct_amount = direct_by_payment.get(int(out["id"]), (0, 0))
        if direct_amount > 0:       # a cash-sale payment settles its own sale first
            sale_out = debit_outs[direct_sale_id]
            out["settles"].append({"entry_id": sale_out["id"], "reference_no": sale_out.get("reference_no", ""),
                                   "entry_date": _day(sale_out["entry_date"]), "amount_minor": direct_amount})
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

def _today() -> str:
    """Overridable in tests."""
    return datetime.now(UTC).date().isoformat()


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
    return lines


def _row_to_entry(row: dict[str, Any]) -> dict[str, Any]:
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


def _stock_lines(stored: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"item_id": line["itemId"], "quantity": line["quantity"]} for line in stored if line.get("itemId") is not None]


async def _next_reference(db: TursoPipelineClient, org_id: int, prefix: str) -> str:
    row = await db.one(
        "SELECT MAX(CAST(SUBSTR(reference_no, ?) AS INTEGER)) AS n FROM account_entries WHERE org_id = ? AND reference_no LIKE ?",
        [len(prefix) + 1, org_id, prefix + "%"])
    return f"{prefix}{int((row or {}).get('n') or 0) + 1:06d}"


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
    computed = compute_statement(await _client_entries(db, org_id, client_id), _today())
    by_id = {int(e["id"]): e for e in computed["entries"]}
    return [_entry_view(by_id[int(i)]) if i is not None else None for i in ids]


# ------------------------------------------------------------------------------------------------------ write operations

async def record_sale(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountSalePayload) -> dict[str, Any]:
    client = await domain.verify_child(db, org_id, "clients", client_id)
    currency, default_days = await _org_settings(db, org_id)
    stored, amount = await _build_lines(db, org_id, payload)
    paid_now = int(payload.paid_now_minor or 0)
    if paid_now > amount:
        raise HTTPException(status_code=422, detail="paid_now_minor cannot be more than the sale total")
    due_date = payload.due_date or _default_due_date(payload.entry_date, client, default_days)
    explicit_ref = (payload.reference_no or "").strip() or None
    if explicit_ref:
        await _ensure_reference_free(db, org_id, explicit_ref)
    method = payload.method or "cash"

    async def attempt() -> tuple[int, int | None]:
        sale_ref = explicit_ref or await _next_reference(db, org_id, REFERENCE_PREFIX["SALE"])
        uow = UnitOfWork(db, org_id)
        sale_step = _stage_entry(
            uow, org_id, client_id, "SALE", direction="DEBIT", amount_minor=amount, currency=currency, entry_date=payload.entry_date,
            due_date=due_date, reference_no=sale_ref, method="", note=payload.note.strip(), stored_lines=stored, user_id=user_id)
        _event_step(uow, org_id, "account.sale_recorded", LAST_INSERT,
                    _event_payload(client_id, "SALE", amount, sale_ref, currency=currency, paid_now_minor=paid_now, due_date=due_date))
        if _stock_lines(stored):
            await retail_stock.stage_sale_deduction(
                uow, db, org_id, reference=retail_stock.StockReference("account_entry", lookup=("account_entries", "reference_no", sale_ref)),
                lines=_stock_lines(stored), movement_date=payload.entry_date, user_id=user_id)
        pay_step: int | None = None
        if paid_now > 0:
            pay_ref = await _next_reference(db, org_id, REFERENCE_PREFIX["PAYMENT"])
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
    return {"sale": sale, "payment": payment}


async def record_payment(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountPaymentPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    currency, _ = await _org_settings(db, org_id)
    explicit_ref = (payload.reference_no or "").strip() or None
    if explicit_ref:
        await _ensure_reference_free(db, org_id, explicit_ref)

    async def attempt() -> int:
        ref = explicit_ref or await _next_reference(db, org_id, REFERENCE_PREFIX["PAYMENT"])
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
    return preview_settlement(await _client_entries(db, org_id, client_id), amount_minor, _today(), currency=currency, entry_date=entry_date)


async def record_return(db: TursoPipelineClient, org_id: int, user_id: int | None, client_id: int, payload: AccountReturnPayload) -> dict[str, Any]:
    await domain.verify_child(db, org_id, "clients", client_id)
    currency, _ = await _org_settings(db, org_id)
    stored, amount = await _build_lines(db, org_id, payload)
    refund_method = payload.refund_method or "cash"

    async def attempt() -> tuple[int, int | None]:
        return_ref = await _next_reference(db, org_id, REFERENCE_PREFIX["RETURN"])
        uow = UnitOfWork(db, org_id)
        return_step = _stage_entry(
            uow, org_id, client_id, "RETURN", direction="CREDIT", amount_minor=amount, currency=currency, entry_date=payload.entry_date,
            due_date=None, reference_no=return_ref, method="", note=payload.note.strip(), stored_lines=stored, user_id=user_id)
        _event_step(uow, org_id, "account.return_recorded", LAST_INSERT,
                    _event_payload(client_id, "RETURN", amount, return_ref, currency=currency, refund_now=payload.refund_now))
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


def _void_step(uow: UnitOfWork, org_id: int, entry_id: int, reason: str) -> None:
    uow.add("UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') "
            "WHERE org_id = ? AND id = ? AND status = 'active'", [reason, org_id, entry_id])


async def void_account_entry(db: TursoPipelineClient, org_id: int, user_id: int | None, entry_id: int, payload: AccountVoidPayload) -> dict[str, Any]:
    row = await domain.verify_child(db, org_id, "account_entries", entry_id)
    if row.get("status") != "active":
        raise HTTPException(status_code=409, detail="This entry is already void")
    client_id = int(row["client_id"])
    linked: dict[str, Any] | None = None
    if row.get("related_entry_id") and _CASCADE.get(str(row["entry_type"])):
        candidate = await db.one("SELECT * FROM account_entries WHERE org_id = ? AND id = ?", [org_id, row["related_entry_id"]])
        if (candidate and candidate["entry_type"] == _CASCADE[str(row["entry_type"])] and candidate["status"] == "active"
                and int(candidate.get("related_entry_id") or 0) == entry_id):
            linked = candidate
    today = _today()
    uow = UnitOfWork(db, org_id)
    if linked:
        _void_step(uow, org_id, int(linked["id"]), payload.reason)
    if row["entry_type"] in ("SALE", "RETURN"):
        await retail_stock.stage_void_restore(
            uow, db, org_id, reference=retail_stock.StockReference("account_entry", id=entry_id), movement_date=today, user_id=user_id)
    _void_step(uow, org_id, entry_id, payload.reason)
    _event_step(uow, org_id, "account.entry_voided", entry_id, {
        "client_id": client_id, "entry_type": row["entry_type"], "amount_minor": int(row["amount_minor"] or 0),
        "reference_no": row.get("reference_no") or "", "reason": payload.reason,
        "also_voided_entry_id": int(linked["id"]) if linked else None})
    try:
        await uow.commit(atomic=True)
    except Exception:
        fresh = await db.one("SELECT status FROM account_entries WHERE org_id = ? AND id = ?", [org_id, entry_id])
        if fresh and fresh["status"] != "active":
            raise HTTPException(status_code=409, detail="This entry is already void")
        raise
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
    today = _today()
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
    return {
        "client": {"id": int(client["id"]), "name": client["name"], "phone": client.get("phone") or "", "email": client.get("email") or ""},
        "currency": currency, "from": date_from or None, "to": date_to or None,
        "opening_balance_minor": opening, "closing_balance_minor": closing,
        "entries": [_entry_view(e) for e in in_range],
        "summary": _summary_from_totals(summary_totals),
        "balances_by_currency": balances,
    }


async def list_customer_accounts(
    db: TursoPipelineClient, org_id: int, *, q: str | None = None, only_owing: bool = False, overdue: bool = False,
    include_walk_in: bool = False, limit: int = 50, offset: int = 0,
) -> dict[str, Any]:
    currency, _ = await _org_settings(db, org_id)
    today = _today()
    clients = await db.query(
        "SELECT id, name, phone, contact_name, meta_json FROM clients WHERE org_id = ?" +
        ("" if include_walk_in else " AND COALESCE(json_extract(meta_json, '$.walk_in'), 0) <> 1"), [org_id])
    rows = await db.query(
        "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, status "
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
            "last_entry_date": totals["last_entry_date"], "_search": " ".join(
                str(client.get(k) or "") for k in ("name", "phone", "contact_name")).lower(),
        })
    summary = {
        "total_owed_minor": sum(a["balance_minor"] for a in accounts if a["balance_minor"] > 0),
        "customers_owing": sum(1 for a in accounts if a["balance_minor"] > 0),
        "overdue_minor": sum(a["overdue_minor"] for a in accounts),
    }
    needle = (q or "").strip().lower()
    if needle:
        accounts = [a for a in accounts if needle in a["_search"]]
    if only_owing:
        accounts = [a for a in accounts if a["balance_minor"] > 0]
    if overdue:
        accounts = [a for a in accounts if a["overdue_minor"] > 0]
    accounts.sort(key=lambda a: (-a["balance_minor"], a["name"].lower(), a["client_id"]))
    page = [{k: v for k, v in a.items() if k != "_search"} for a in accounts[offset: offset + limit]]
    return {"data": page, "total": len(accounts), "limit": limit, "offset": offset, "summary": summary}
