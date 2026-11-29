"""Daily cash close and the day lock (retail module `sales`; docs/retail-api-contract.md, section "Reports and day close").

At the end of a trading day an owner or admin counts what is in the till (and what came in by UPI, card and bank transfer),
compares it with what the books say should be there (EXPECTED) and closes the day. The close is a record in `day_closes`
(one row per organization and calendar day, migration 36) and it LOCKS the day: while it is `closed`, no customer-account entry dated
that day can be recorded or voided (`ensure_day_open`, called at the start of every write in customer_accounts.py). Reopening
(owner / admin, with a reason) keeps the record, marks it `reopened` and lifts the lock; closing again replaces the figures.

Expected money per payment method on a day D (organization currency, all from ACTIVE account entries whose `entry_date` is D):

    expected(method) = received(method) - refunded(method)

* received(method) = the PAYMENT entries of that method. This includes the payment of a cash sale (paid now at the counter, linked to
  its sale) and a later payment taken on account, both dated D. `from_sales_minor` / `from_payments_minor` split the two.
* refunded(method) = the REFUND entries of that method (money paid back out, e.g. the refund of a return). A return that is only
  credited to the customer's account pays nothing out, so it is not subtracted.
* expected cash in the till = expected("cash"). A voided entry is never counted (voiding a sale or payment takes it out of the figures).

The day itself is the `entry_date` of the entries, so the organization's timezone only decides what "today" is (default date, "only
today or earlier", the cashier's own-day rule).
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException
from pydantic import Field, field_validator

from . import customer_accounts as accounts
from . import sales
from .events import Latest, UnitOfWork
from .schemas import APIModel
from .turso import TursoPipelineClient

METHODS = ("cash", "upi", "card", "bank")
DAY_CLOSED = "This day is closed; ask an owner or admin to reopen it"
ALREADY_CLOSED = "This day is already closed"
FIGURES_CHANGED = "A sale or payment for this day was just recorded or voided; review the totals and close the day again"
NOT_CLOSED = "This day is not closed"
FUTURE_DAY = "You can only close today or an earlier day"
NOTHING_COUNTED = "Enter the counted amount for at least one payment method"
CASHIER_TODAY_ONLY = "A cashier can only see today's totals"
MAX_MINOR = 10**13      # same bound as customer_accounts.MAX_MINOR (not imported: customer_accounts imports this module)


# ------------------------------------------------------------------------------------------------------------------ the lock

async def ensure_day_open(db: TursoPipelineClient, org_id: int, entry_date: str | None) -> None:
    """409 when the calendar day of `entry_date` has been closed (status 'closed'). No row, or a reopened one, means open.
    One indexed lookup; an organization that never closes a day pays nothing else."""
    day = str(entry_date or "")[:10]
    if not day:     # fail closed: a write that cannot say which day it belongs to must never slip past the lock
        raise ValueError("ensure_day_open needs the entry date of the write (it was empty)")
    row = await db.one("SELECT 1 AS x FROM day_closes WHERE org_id = ? AND close_date = ? AND status = 'closed'", [org_id, day])
    if row:
        raise HTTPException(status_code=409, detail=DAY_CLOSED)


# ------------------------------------------------------------------------------------------------------------ expected figures

def _next_day(day: str) -> str:
    return accounts.add_days(day, 1)


def _clean_day(value: str | None, label: str = "date") -> str | None:
    if value is None or value == "":
        return None
    try:
        return accounts._check_date(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"{label} {exc}") from exc


async def expected_figures(db: TursoPipelineClient, org_id: int, currency: str, day: str) -> dict[str, Any]:
    """What the books say happened on `day` (see the module docstring for the definition of `expected`)."""
    window = "e.entry_date >= ? AND e.entry_date < ?"
    base = [org_id, currency, day, _next_day(day)]
    sale_row = await db.one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total, "
        f"COALESCE(SUM(CASE WHEN {sales._IS_CASH} THEN e.amount_minor ELSE 0 END), 0) AS cash_total "
        f"FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'SALE' AND e.status = 'active' AND e.currency = ? AND {window}", base) or {}
    received = await db.query(
        "SELECT e.method AS method, CASE WHEN EXISTS (SELECT 1 FROM account_entries s WHERE s.org_id = e.org_id AND s.id = e.related_entry_id "
        "AND s.entry_type = 'SALE' AND s.client_id = e.client_id AND s.status = 'active') THEN 1 ELSE 0 END AS linked, "
        "COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total "
        f"FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'PAYMENT' AND e.status = 'active' AND e.currency = ? AND {window} "
        "GROUP BY e.method, linked", base)
    refunded = await db.query(
        "SELECT e.method AS method, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total "
        f"FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'REFUND' AND e.status = 'active' AND e.currency = ? AND {window} "
        "GROUP BY e.method", base)
    return_row = await db.one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total "
        f"FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'RETURN' AND e.status = 'active' AND e.currency = ? AND {window}", base) or {}
    # A voided cash sale also voids its payment (and a voided return its refund): those follow-on voids are not counted again.
    void_row = await db.one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total FROM account_entries e "
        f"WHERE e.org_id = ? AND e.status = 'void' AND e.currency = ? AND {window} AND NOT (e.entry_type IN ('PAYMENT', 'REFUND') "
        "AND EXISTS (SELECT 1 FROM account_entries r WHERE r.org_id = e.org_id AND r.id = e.related_entry_id AND r.status = 'void' "
        "AND r.client_id = e.client_id))", base) or {}

    rows = {m: {"method": m, "received_minor": 0, "from_sales_minor": 0, "from_payments_minor": 0, "refunded_minor": 0,
                "payments_count": 0, "refunds_count": 0} for m in METHODS}
    unclassified_minor = unclassified_count = 0         # payments / refunds whose method is none of the four (legacy or empty)
    for r in received:
        row = rows.get(str(r["method"] or "").lower())
        if row is None:
            unclassified_minor += int(r["total"] or 0)
            unclassified_count += int(r["n"] or 0)
            continue
        total = int(r["total"] or 0)
        row["received_minor"] += total
        row["payments_count"] += int(r["n"] or 0)
        row["from_sales_minor" if int(r["linked"]) else "from_payments_minor"] += total
    for r in refunded:
        row = rows.get(str(r["method"] or "").lower())
        if row is not None:
            row["refunded_minor"] += int(r["total"] or 0)
            row["refunds_count"] += int(r["n"] or 0)
        else:
            unclassified_minor -= int(r["total"] or 0)
            unclassified_count += int(r["n"] or 0)
    methods = []
    for m in METHODS:
        rows[m]["expected_minor"] = rows[m]["received_minor"] - rows[m]["refunded_minor"]
        methods.append(rows[m])
    sale_total = int(sale_row.get("total") or 0)
    cash_total = int(sale_row.get("cash_total") or 0)
    return {
        "sales": {"count": int(sale_row.get("n") or 0), "total_minor": sale_total, "cash_sales_minor": cash_total,
                  "credit_sales_minor": sale_total - cash_total},
        "returns": {"count": int(return_row.get("n") or 0), "total_minor": int(return_row.get("total") or 0)},
        "voided": {"count": int(void_row.get("n") or 0), "total_minor": int(void_row.get("total") or 0)},
        "methods": methods,
        "totals": {"received_minor": sum(r["received_minor"] for r in methods), "refunded_minor": sum(r["refunded_minor"] for r in methods),
                   "expected_minor": sum(r["expected_minor"] for r in methods), "unclassified_minor": unclassified_minor},
        "unclassified_count": unclassified_count,
        "expected_cash_minor": rows["cash"]["expected_minor"],
    }


# ------------------------------------------------------------------------------------------------------------- close records

_SELECT_CLOSE = (
    "SELECT d.*, u.display_name AS closed_by_name, r.display_name AS reopened_by_name FROM day_closes d "
    "LEFT JOIN users u ON u.id = d.closed_by_user_id LEFT JOIN users r ON r.id = d.reopened_by_user_id")


def _loads(raw: Any) -> dict[str, int]:
    try:
        value = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return {}
    return {str(k): int(v) for k, v in value.items()} if isinstance(value, dict) else {}


def _close_view(row: dict[str, Any]) -> dict[str, Any]:
    variance = _loads(row.get("variance_json"))
    return {
        "id": int(row["id"]), "close_date": row["close_date"], "status": row["status"],
        "expected": _loads(row.get("expected_json")), "counted": _loads(row.get("counted_json")), "variance": variance,
        "variance_total_minor": sum(variance.values()), "note": row.get("note") or "",
        "closed_by_user_id": row.get("closed_by_user_id"), "closed_by_name": row.get("closed_by_name") or "", "closed_at": row.get("closed_at"),
        "reopened_by_user_id": row.get("reopened_by_user_id"), "reopened_by_name": row.get("reopened_by_name") or "",
        "reopened_at": row.get("reopened_at"), "reopen_reason": row.get("reopen_reason") or "",
    }


async def _close_row(db: TursoPipelineClient, org_id: int, day: str) -> dict[str, Any] | None:
    return await db.one(f"{_SELECT_CLOSE} WHERE d.org_id = ? AND d.close_date = ?", [org_id, day])


async def resolve_day(db: TursoPipelineClient, org_id: int, requested: str | None, *, role: str | None = None) -> tuple[str, str]:
    """(day, today): the requested day (default today in the organization's timezone). A cashier may only ask for today."""
    today = await accounts._org_today(db, org_id)
    day = _clean_day(requested) or today
    if role == "cashier" and day != today:
        raise HTTPException(status_code=403, detail=CASHIER_TODAY_ONLY)
    return day, today


async def get_daily_close(db: TursoPipelineClient, org_id: int, requested: str | None = None, *, role: str | None = None) -> dict[str, Any]:
    day, today = await resolve_day(db, org_id, requested, role=role)
    currency, _ = await accounts._org_settings(db, org_id)
    figures = await expected_figures(db, org_id, currency, day)
    row = await _close_row(db, org_id, day)
    return {"date": day, "today": today, "is_today": day == today, "is_future": day > today, "currency": currency, **figures,
            "locked": bool(row and row["status"] == "closed"),
            # The cashier sees the day's totals and whether the day is locked, never the record (counted amounts, variance, note, who closed).
            "close": _close_view(row) if row and role != "cashier" else None}


class CountedPayload(APIModel):
    """What was counted per payment method, in minor units. A method that is left out was not counted (no variance for it)."""
    cash: int | None = Field(default=None, ge=0, le=MAX_MINOR)
    upi: int | None = Field(default=None, ge=0, le=MAX_MINOR)
    card: int | None = Field(default=None, ge=0, le=MAX_MINOR)
    bank: int | None = Field(default=None, ge=0, le=MAX_MINOR)


class DayClosePayload(APIModel):
    date: str
    counted: CountedPayload
    note: str = Field(default="", max_length=1000)

    @field_validator("date")
    @classmethod
    def _valid_date(cls, value: str) -> str:
        return accounts._check_date(value)

    @field_validator("note")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class DayReopenPayload(APIModel):
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def _reason_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("reason is required")
        return value


def _is_unique_violation(exc: Exception) -> bool:
    return "unique" in str(exc).lower()


# The books of a day as one comparable string: how many active entries are dated that day, their amounts and ids added up. Read before the
# expected figures and checked again by the statement that writes the close, so a sale, payment or void that landed in between makes the
# close refuse instead of recording figures that no longer match the books.
_FINGERPRINT = ("(SELECT COUNT(*) || ':' || COALESCE(SUM(amount_minor), 0) || ':' || COALESCE(SUM(id), 0) FROM account_entries "
                "WHERE org_id = ? AND status = 'active' AND entry_date >= ? AND entry_date < ?)")


async def _fingerprint(db: TursoPipelineClient, org_id: int, day: str) -> str:
    row = await db.one(f"SELECT {_FINGERPRINT} AS f", [org_id, day, _next_day(day)]) or {}
    return str(row.get("f") or "")


async def close_day(db: TursoPipelineClient, org_id: int, user_id: int | None, payload: DayClosePayload, *, _retry: bool = True) -> dict[str, Any]:
    """Record the close (expected from the books now, counted by the caller, variance = counted - expected per counted method) and
    lock the day. 409 when it is already closed; a day that was reopened is closed again by replacing its figures. 409 FIGURES_CHANGED
    when an entry dated that day was recorded or voided while the figures were being read (close again to recompute)."""
    day = payload.date
    today = await accounts._org_today(db, org_id)
    if day > today:
        raise HTTPException(status_code=422, detail=FUTURE_DAY)
    counted = {m: int(v) for m in METHODS if (v := getattr(payload.counted, m)) is not None}
    if not counted:
        raise HTTPException(status_code=422, detail=NOTHING_COUNTED)
    existing = await db.one("SELECT id, status FROM day_closes WHERE org_id = ? AND close_date = ?", [org_id, day])
    if existing and existing["status"] == "closed":
        raise HTTPException(status_code=409, detail=ALREADY_CLOSED)
    currency, _ = await accounts._org_settings(db, org_id)
    seen = await _fingerprint(db, org_id, day)
    figures = await expected_figures(db, org_id, currency, day)
    expected = {row["method"]: int(row["expected_minor"]) for row in figures["methods"]}
    variance = {m: counted[m] - expected[m] for m in counted}
    event_payload = {"close_date": day, "expected": expected, "counted": counted, "variance": variance}
    still_the_same = [org_id, day, _next_day(day), seen]
    uow = UnitOfWork(db, org_id)
    if existing:
        step = uow.add(
            "UPDATE day_closes SET status = 'closed', expected_json = ?, counted_json = ?, variance_json = ?, note = ?, closed_by_user_id = ?, "
            f"closed_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'reopened' AND {_FINGERPRINT} = ?",
            [json.dumps(expected), json.dumps(counted), json.dumps(variance), payload.note, user_id, org_id, int(existing["id"]), *still_the_same])
        uow.event("day.closed", entity_type="day_closes", entity_id=int(existing["id"]), payload=event_payload, only_if_last_step_changed=True)
    else:
        step = uow.add(
            "INSERT INTO day_closes (org_id, close_date, expected_json, counted_json, variance_json, note, status, closed_by_user_id) "
            f"SELECT ?, ?, ?, ?, ?, ?, 'closed', ? WHERE {_FINGERPRINT} = ?",
            [org_id, day, json.dumps(expected), json.dumps(counted), json.dumps(variance), payload.note, user_id, *still_the_same])
        uow.event("day.closed", entity_type="day_closes", entity_id=Latest("day_closes"), payload=event_payload, only_if_last_step_changed=True)
    try:
        results = await uow.commit(atomic=True)
    except Exception as exc:  # noqa: BLE001
        if not _is_unique_violation(exc):
            raise
        # Another close of the same day got its row in first. Genuinely closed: say so. Closed and reopened again in the meantime (or the
        # row is gone): nothing is wrong with this request, so try once more from the current state.
        row = await db.one("SELECT status FROM day_closes WHERE org_id = ? AND close_date = ?", [org_id, day])
        if row and row["status"] == "closed":
            raise HTTPException(status_code=409, detail=ALREADY_CLOSED) from exc
        if _retry:
            return await close_day(db, org_id, user_id, payload, _retry=False)
        raise HTTPException(status_code=409, detail=FIGURES_CHANGED) from exc
    if results[step].affected_rows == 0:
        row = await db.one("SELECT status FROM day_closes WHERE org_id = ? AND close_date = ?", [org_id, day])
        raise HTTPException(status_code=409, detail=ALREADY_CLOSED if row and row["status"] == "closed" else FIGURES_CHANGED)
    return await get_daily_close(db, org_id, day)


async def reopen_day(db: TursoPipelineClient, org_id: int, user_id: int | None, close_date: str, payload: DayReopenPayload) -> dict[str, Any]:
    """Lift the lock of a closed day (owner / admin, with a reason). The record stays, as `reopened`."""
    day = _clean_day(close_date, "date")
    row = await db.one("SELECT id, status FROM day_closes WHERE org_id = ? AND close_date = ?", [org_id, day])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    if row["status"] != "closed":
        raise HTTPException(status_code=409, detail=NOT_CLOSED)
    uow = UnitOfWork(db, org_id)
    step = uow.add(
        "UPDATE day_closes SET status = 'reopened', reopened_by_user_id = ?, reopened_at = datetime('now'), reopen_reason = ?, "
        "updated_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'closed'", [user_id, payload.reason, org_id, int(row["id"])])
    uow.event("day.reopened", entity_type="day_closes", entity_id=int(row["id"]), only_if_last_step_changed=True,
              payload={"close_date": day, "reason": payload.reason})
    results = await uow.commit(atomic=True)
    if results[step].affected_rows == 0:
        raise HTTPException(status_code=409, detail=NOT_CLOSED)
    return await get_daily_close(db, org_id, day)


async def list_closes(db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None,
                      limit: int = 50, offset: int = 0) -> dict[str, Any]:
    """The close records, newest day first (reopened ones included, with their status). Paged."""
    first, last = _clean_day(date_from, "from"), _clean_day(date_to, "to")
    if first and last and first > last:
        raise HTTPException(status_code=422, detail="from cannot be after to")
    where, args = ["d.org_id = ?"], [org_id]
    if first:
        where.append("d.close_date >= ?")
        args.append(first)
    if last:
        where.append("d.close_date <= ?")
        args.append(last)
    condition = " AND ".join(where)
    total = await db.one(f"SELECT COUNT(*) AS n FROM day_closes d WHERE {condition}", args)
    rows = await db.query(f"{_SELECT_CLOSE} WHERE {condition} ORDER BY d.close_date DESC, d.id DESC LIMIT ? OFFSET ?", [*args, limit, offset])
    return {"data": [_close_view(r) for r in rows], "total": int((total or {}).get("n") or 0), "limit": limit, "offset": offset}
