"""Sales register and analytics (retail module `sales`; docs/retail-api-contract.md, section "Sales").

The module creates nothing: a sale is still recorded through the customer-accounts sale route. This file only READS the
`account_entries` rows whose entry_type is SALE (cash sales included; voided ones only when asked for) and presents them as one
list across customers, one detail view and one summary with KPIs. No events are recorded; every query is WHERE org_id = ?.

Settlement (settled / remaining / overdue / status) is never stored and never recomputed here: it comes from
`customer_accounts.compute_statement` run over the FULL active history of the customers involved, exactly like the customer
statement and the Payments Received list, so the figures equal the statement's whatever the page, filter or range.
"""
from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Iterator

from fastapi import HTTPException

from . import customer_accounts as accounts
from . import sale_tax
from .turso import TursoPipelineClient

STATUSES = ("paid", "partly_paid", "unpaid", "void")
_SETTLEMENT_STATUSES = ("paid", "partly_paid", "unpaid")
SORTS = ("date_desc", "date_asc", "amount_desc", "amount_asc")
MAX_SCAN = 20_000       # most sales a summary will read line by line; a longer range answers 422 (not a truncated result)
MAX_DAYS = 366          # longest range a summary accepts (it returns one by_day row per day)
TOP_N = 5
_CHUNK = 400            # ids per IN (...) list

RANGE_TOO_LONG = f"The date range cannot be longer than {MAX_DAYS} days"
TOO_MANY_SALES = "Too many sales in this range; choose a shorter date range"

_DAY = "SUBSTR(e.entry_date, 1, 10)"
# A cash sale's payment: the PAYMENT linked to the sale (related_entry_id), same customer, same currency, in the same state as the
# sale (the payment of a voided sale is void too). This is the link customer_accounts.compute_statement settles directly.
_LINK = ("p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id "
         "AND p.currency = e.currency AND p.status = e.status")
_IS_CASH = f"EXISTS (SELECT 1 FROM account_entries p WHERE {_LINK})"
_CASH_METHOD = f"(SELECT p.method FROM account_entries p WHERE {_LINK} ORDER BY p.id LIMIT 1)"
_FROM = "FROM account_entries e JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id"


def _like(value: str) -> str:
    return "%" + value.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Resource not found")


def _chunks(values: list[Any]) -> Iterator[list[Any]]:
    for start in range(0, len(values), _CHUNK):
        yield values[start:start + _CHUNK]


def _status_of(void: bool, amount: int, settled: int) -> str:
    if void:
        return "void"
    if settled >= amount:
        return "paid"
    return "partly_paid" if settled > 0 else "unpaid"


# ------------------------------------------------------------------------------------------------------------- settlement

async def _settlement(db: TursoPipelineClient, org_id: int, client_ids: list[int]) -> dict[int, dict[str, Any]]:
    """{sale entry id: {settled_minor, remaining_minor, overdue}} for the SALE entries of these customers, derived from the customers'
    full active history (never from a page or a date range alone)."""
    wanted = sorted(set(client_ids))
    by_client: dict[int, list[dict[str, Any]]] = {}
    for chunk in _chunks(wanted):
        marks = ", ".join("?" * len(chunk))
        rows = await db.query(
            "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, status, related_entry_id "
            f"FROM account_entries WHERE org_id = ? AND status = 'active' AND client_id IN ({marks}) ORDER BY entry_date, id",
            [org_id, *chunk])
        for row in rows:
            by_client.setdefault(int(row["client_id"]), []).append(accounts._row_to_entry(row))
    today = await accounts._org_today(db, org_id)
    settled: dict[int, dict[str, Any]] = {}
    for entries in by_client.values():
        for entry in accounts.compute_statement(entries, today)["entries"]:
            if entry["entry_type"] == "SALE":
                settled[int(entry["id"])] = {
                    "settled_minor": int(entry["settled_minor"]), "remaining_minor": int(entry["remaining_minor"]),
                    "overdue": bool(entry["overdue"])}
    return settled


# ------------------------------------------------------------------------------------------------------------------- rows

def _items_summary(lines: list[dict[str, Any]]) -> str:
    names = [str(line.get("description") or "") for line in lines[:2]]
    text = ", ".join(names)
    return f"{text} +{len(lines) - 2} more" if len(lines) > 2 else text


def _sale_row(row: dict[str, Any], settle: dict[str, Any] | None) -> dict[str, Any]:
    """The Sale object of the contract, from a `SELECT e.*, c.name AS client_name, <is_cash>, <cash_method>` row."""
    entry = accounts._row_to_entry(row)
    amount = int(entry["amount_minor"])
    void = entry["status"] != "active"
    settled = 0 if void else int((settle or {}).get("settled_minor", 0))
    remaining = 0 if void else int((settle or {}).get("remaining_minor", amount))
    is_cash = bool(row.get("is_cash"))
    out = {
        "id": entry["id"], "reference_no": entry["reference_no"], "client_id": entry["client_id"], "client_name": row.get("client_name") or "",
        "entry_date": entry["entry_date"], "due_date": accounts._day(entry["due_date"]) or None, "amount_minor": amount,
        "currency": entry["currency"], "settled_minor": settled, "remaining_minor": remaining,
        "status": _status_of(void, amount, settled), "overdue": False if void else bool((settle or {}).get("overdue", False)),
        "is_cash_sale": is_cash, "method": (row.get("cash_method") or "") if is_cash else None,
        "line_count": len(entry["lines"]), "items_summary": _items_summary(entry["lines"]), "note": entry["note"],
        "created_by_user_id": entry["created_by_user_id"],
    }
    if "tax_minor" in entry:        # only a sale recorded with sales tax carries these (amount = subtotal + tax when exclusive)
        out["tax_minor"], out["subtotal_minor"] = entry["tax_minor"], entry["subtotal_minor"]
    return out


def _sort_candidates(rows: list[dict[str, Any]], sort: str) -> list[dict[str, Any]]:
    """The SQL ORDER BY of the same sort, for the filters that need the derived settlement (stable sorts)."""
    if sort == "date_asc":
        return sorted(rows, key=lambda r: (r["day"], r["id"]))
    ordered = sorted(rows, key=lambda r: (r["day"], r["id"]), reverse=True)
    if sort == "amount_desc":
        return sorted(ordered, key=lambda r: -r["amount"])
    if sort == "amount_asc":
        return sorted(ordered, key=lambda r: r["amount"])
    return ordered


_ORDER_SQL = {
    "date_desc": f"{_DAY} DESC, e.id DESC", "date_asc": f"{_DAY} ASC, e.id ASC",
    "amount_desc": f"e.amount_minor DESC, {_DAY} DESC, e.id DESC", "amount_asc": f"e.amount_minor ASC, {_DAY} DESC, e.id DESC",
}
_SELECT_ROW = f"SELECT e.*, c.name AS client_name, {_IS_CASH} AS is_cash, {_CASH_METHOD} AS cash_method"


async def list_sales(
    db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None, client_id: int | None = None,
    status: str | None = None, payment_method: str | None = None, overdue: bool = False, q: str | None = None, sort: str = "date_desc",
    include_void: bool = False, limit: int = 50, offset: int = 0,
) -> dict[str, Any]:
    """Active SALE entries of the organization (voided ones too with include_void, or alone with status=void), paged."""
    accounts._check_range(date_from, date_to)
    if sort not in SORTS:
        raise HTTPException(status_code=422, detail=f"sort must be one of: {', '.join(SORTS)}")
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of: {', '.join(STATUSES)}")
    by_settlement = status in _SETTLEMENT_STATUSES or overdue
    where = ["e.org_id = ?", "e.entry_type = 'SALE'"]
    args: list[Any] = [org_id]
    if status == "void":
        where.append("e.status = 'void'")
    elif by_settlement or not include_void:
        where.append("e.status = 'active'")
    if date_from:
        where.append(f"{_DAY} >= ?")
        args.append(date_from)
    if date_to:
        where.append(f"{_DAY} <= ?")
        args.append(date_to)
    if client_id is not None:
        where.append("e.client_id = ?")
        args.append(client_id)
    if payment_method and payment_method.strip():
        where.append(f"LOWER({_CASH_METHOD}) = ?")
        args.append(payment_method.strip().lower())
    needle = (q or "").strip()
    if needle:
        where.append("(LOWER(c.name) LIKE ? ESCAPE '\\' OR LOWER(e.reference_no) LIKE ? ESCAPE '\\')")
        args.extend([_like(needle), _like(needle)])
    source = f"{_FROM} WHERE " + " AND ".join(where)

    settled: dict[int, dict[str, Any]]
    if by_settlement:
        # paid / partly_paid / unpaid / overdue are derived, so every candidate is settled first, then filtered, sorted and paged.
        candidates = await db.query(f"SELECT e.id, e.client_id, {_DAY} AS day, e.amount_minor AS amount {source}", args)
        settled = await _settlement(db, org_id, [int(r["client_id"]) for r in candidates])
        kept = []
        for r in candidates:
            s = settled.get(int(r["id"])) or {"settled_minor": 0, "remaining_minor": int(r["amount"]), "overdue": False}
            if status in _SETTLEMENT_STATUSES and _status_of(False, int(r["amount"]), s["settled_minor"]) != status:
                continue
            if overdue and not s["overdue"]:
                continue
            kept.append({"id": int(r["id"]), "day": r["day"], "amount": int(r["amount"])})
        ordered = _sort_candidates(kept, sort)
        total = len(ordered)
        page_ids = [r["id"] for r in ordered[offset: offset + limit]]
        rows: list[dict[str, Any]] = []
        if page_ids:
            marks = ", ".join("?" * len(page_ids))
            fetched = await db.query(
                f"{_SELECT_ROW} {_FROM} WHERE e.org_id = ? AND e.entry_type = 'SALE' AND e.id IN ({marks})", [org_id, *page_ids])
            by_id = {int(r["id"]): r for r in fetched}
            rows = [by_id[i] for i in page_ids if i in by_id]
    else:
        counted = await db.one(f"SELECT COUNT(*) AS n {source}", args)
        total = int((counted or {}).get("n") or 0)
        rows = await db.query(f"{_SELECT_ROW} {source} ORDER BY {_ORDER_SQL[sort]} LIMIT ? OFFSET ?", [*args, limit, offset])
        settled = await _settlement(db, org_id, [int(r["client_id"]) for r in rows])
    return {"data": [_sale_row(r, settled.get(int(r["id"]))) for r in rows], "total": total, "limit": limit, "offset": offset}


# ----------------------------------------------------------------------------------------------------------------- detail

def _payment_ref(entry: dict[str, Any]) -> dict[str, Any]:
    return {"id": entry["id"], "reference_no": entry["reference_no"], "entry_date": entry["entry_date"], "method": entry["method"],
            "amount_minor": entry["amount_minor"]}


async def get_sale(db: TursoPipelineClient, org_id: int, entry_id: int) -> dict[str, Any]:
    """One sale with its lines, settlement, the payments that settled it and its void information. 404 for any entry that is not a
    SALE of this organization."""
    row = await db.one(f"{_SELECT_ROW} {_FROM} WHERE e.org_id = ? AND e.id = ? AND e.entry_type = 'SALE'", [org_id, entry_id])
    if not row:
        raise _not_found()
    client_id = int(row["client_id"])
    history = await db.query(
        "SELECT * FROM account_entries WHERE org_id = ? AND client_id = ? ORDER BY entry_date, id", [org_id, client_id])
    computed = accounts.compute_statement([accounts._row_to_entry(r) for r in history], await accounts._org_today(db, org_id))["entries"]
    sale = next(e for e in computed if int(e["id"]) == entry_id)
    void = sale["status"] != "active"
    data = _sale_row(row, {"settled_minor": sale["settled_minor"], "remaining_minor": sale["remaining_minor"], "overdue": sale["overdue"]})
    data["lines"] = [{
        "description": line["description"], "quantity": float(Decimal(str(line["quantity"]))), "unit_price_minor": int(line["unit_price_minor"]),
        "amount_minor": int(line["amount_minor"]), "item_id": line.get("item_id"), "covered_minor": line["covered_minor"],
        "coverage": line["coverage"], **{k: line[k] for k in ("tax_rate", "tax_minor", "total_minor") if k in line}}
        for line in sale["lines"]]
    # `settles` of the customer's active payments is exactly what the statement shows for them (a cash sale's payment applies first).
    data["settled_by"] = [
        {**_payment_ref(e), "amount_minor": int(s["amount_minor"]), "payment_amount_minor": e["amount_minor"],
         "is_linked": e.get("related_entry_id") == entry_id}
        for e in computed if e["entry_type"] == "PAYMENT" and e["status"] == "active"
        for s in e["settles"] if int(s["entry_id"]) == entry_id]
    linked = next((e for e in computed if e["entry_type"] == "PAYMENT" and e.get("related_entry_id") == entry_id
                   and e["status"] == sale["status"] and e["currency"] == sale["currency"]), None)
    data["linked_payment"] = {**_payment_ref(linked), "status": linked["status"]} if linked else None
    data["void"] = {"reason": sale["void_reason"], "voided_at": sale["voided_at"]} if void else None
    data["created_at"] = sale["created_at"]
    if "tax_minor" in sale:
        data.update({k: sale[k] for k in ("tax_rate", "prices_include_tax", "tax_breakdown")})
        data["tax"] = sale_tax.receipt_block(await sale_tax.load_settings(db, org_id))
    return data


# ---------------------------------------------------------------------------------------------------------------- summary

def _percent(part: int, whole: int) -> float:
    if whole <= 0:
        return 0.0
    return float((Decimal(part) * 100 / Decimal(whole)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def _resolve_range(date_from: str | None, date_to: str | None, today: str) -> tuple[str, str]:
    accounts._check_range(date_from, date_to)
    last = date_to or today
    first = date_from or (last[:7] + "-01")
    if first > last:
        raise HTTPException(status_code=422, detail="from cannot be after to")
    if (date.fromisoformat(last) - date.fromisoformat(first)).days + 1 > MAX_DAYS:
        raise HTTPException(status_code=422, detail=RANGE_TOO_LONG)
    return first, last


async def _totals_between(db: TursoPipelineClient, org_id: int, currency: str, first: str, last: str) -> dict[str, int]:
    row = await db.one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'SALE' "
        f"AND e.status = 'active' AND e.currency = ? AND {_DAY} >= ? AND {_DAY} <= ?", [org_id, currency, first, last])
    return {"sales_count": int((row or {}).get("n") or 0), "sales_total_minor": int((row or {}).get("total") or 0)}


async def _item_info(db: TursoPipelineClient, org_id: int, item_ids: list[int]) -> dict[int, dict[str, Any]]:
    info: dict[int, dict[str, Any]] = {}
    for chunk in _chunks(sorted(set(item_ids))):
        marks = ", ".join("?" * len(chunk))
        for row in await db.query(f"SELECT id, name, category, cost_price_minor FROM items WHERE org_id = ? AND id IN ({marks})", [org_id, *chunk]):
            info[int(row["id"])] = row
    return info


def _decimal(value: Any) -> Decimal | None:
    try:
        number = Decimal(str(value))
    except Exception:  # noqa: BLE001
        return None
    return number if number.is_finite() and number > 0 else None


async def get_sales_summary(db: TursoPipelineClient, org_id: int, date_from: str | None = None, date_to: str | None = None) -> dict[str, Any]:
    """KPIs over the active SALE entries dated in the range, in the organization currency only (entries in another currency are
    only counted in `other_currency_count`). Default range: this month so far. Counts, sums, by_day, by_method and top_customers are
    SQL aggregates; only the sales of the range are read line by line (at most MAX_SCAN of them, else 422)."""
    currency, _ = await accounts._org_settings(db, org_id)
    today = await accounts._org_today(db, org_id)
    first, last = _resolve_range(date_from, date_to, today)
    in_range = f"e.org_id = ? AND e.entry_type = 'SALE' AND {_DAY} >= ? AND {_DAY} <= ?"
    range_args: list[Any] = [org_id, first, last]
    own_active = f"{in_range} AND e.status = 'active' AND e.currency = ?"
    own_args = [*range_args, currency]

    groups = await db.query(
        "SELECT e.status AS status, CASE WHEN e.currency = ? THEN 1 ELSE 0 END AS own, COUNT(*) AS n, "
        f"COALESCE(SUM(e.amount_minor), 0) AS total, COALESCE(SUM(CASE WHEN {_IS_CASH} THEN e.amount_minor ELSE 0 END), 0) AS cash_total "
        f"FROM account_entries e WHERE {in_range} GROUP BY e.status, own", [currency, *range_args])
    count = total = cash_total = voided = other = 0
    for g in groups:
        own = int(g["own"]) == 1
        if g["status"] == "active" and own:
            count, total, cash_total = int(g["n"]), int(g["total"]), int(g["cash_total"])
        elif g["status"] == "active":
            other += int(g["n"])
        elif own:
            voided += int(g["n"])
    if count > MAX_SCAN:
        raise HTTPException(status_code=422, detail=TOO_MANY_SALES)

    day_rows = await db.query(
        f"SELECT {_DAY} AS day, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total FROM account_entries e WHERE {own_active} GROUP BY day", own_args)
    per_day = {str(r["day"]): (int(r["n"]), int(r["total"])) for r in day_rows}
    by_day = []
    cursor = date.fromisoformat(first)
    for _ in range((date.fromisoformat(last) - cursor).days + 1):
        day = cursor.isoformat()
        by_day.append({"date": day, "count": per_day.get(day, (0, 0))[0], "total_minor": per_day.get(day, (0, 0))[1]})
        cursor = date.fromordinal(cursor.toordinal() + 1)

    method_rows = await db.query(
        "SELECT p.method AS method, COUNT(*) AS n, COALESCE(SUM(p.amount_minor), 0) AS total FROM account_entries p "
        "JOIN account_entries e ON e.org_id = p.org_id AND e.id = p.related_entry_id AND e.client_id = p.client_id "
        f"AND e.entry_type = 'SALE' AND e.currency = p.currency AND e.status = p.status WHERE {own_active} "
        "AND p.entry_type = 'PAYMENT' AND p.status = 'active' GROUP BY p.method ORDER BY total DESC, p.method", own_args)
    by_method = [{"method": r["method"] or "", "count": int(r["n"]), "total_minor": int(r["total"])} for r in method_rows]

    customer_rows = await db.query(
        "SELECT e.client_id AS client_id, c.name AS name, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total "
        f"{_FROM} WHERE {own_active} GROUP BY e.client_id, c.name ORDER BY total DESC, LOWER(c.name), e.client_id LIMIT {TOP_N}", own_args)
    top_customers = [{"client_id": int(r["client_id"]), "name": r["name"] or "", "sales_count": int(r["n"]),
                      "sales_total_minor": int(r["total"])} for r in customer_rows]

    # The sales of the range, read line by line (items and margin) and settled (paid / credit).
    scan = await db.query(
        "SELECT e.id, e.client_id, e.entry_type, e.direction, e.amount_minor, e.currency, e.entry_date, e.items_json, e.tax_minor, e.meta_json "
        f"FROM account_entries e WHERE {own_active}", own_args)
    settlement = await _settlement(db, org_id, [int(r["client_id"]) for r in scan])
    paid = sum(settlement.get(int(r["id"]), {}).get("settled_minor", 0) for r in scan)
    credit = sum(settlement.get(int(r["id"]), {}).get("remaining_minor", int(r["amount_minor"])) for r in scan)

    sold: list[dict[str, Any]] = []
    tax_total = 0
    tax_groups: dict[float, list[int]] = {}
    for r in scan:
        entry = accounts._row_to_entry(r)
        tax_total += int(entry.get("tax_minor", 0))
        for part in entry.get("tax_breakdown", []):
            slot = tax_groups.setdefault(float(part["rate"]), [0, 0])
            slot[0] += int(part["taxable_minor"])
            slot[1] += int(part["tax_minor"])
        inclusive = bool(entry.get("prices_include_tax"))
        for line in entry["lines"]:
            quantity = _decimal(line.get("quantity"))
            if quantity is not None:
                # Revenue and margin are before tax: a line price that includes tax gives the tax back (no tax recorded: unchanged).
                pre_tax = int(line["amount_minor"]) - (int(line.get("tax_minor", 0)) if inclusive else 0)
                sold.append({"item_id": line.get("item_id"), "description": str(line.get("description") or "").strip(),
                             "quantity": quantity, "amount": pre_tax})
    info = await _item_info(db, org_id, [int(s["item_id"]) for s in sold if s["item_id"] is not None])
    grouped: dict[tuple[str, Any], dict[str, Any]] = {}
    known_revenue = known_cogs = 0
    for s in sold:
        item = info.get(int(s["item_id"])) if s["item_id"] is not None else None
        key = ("i", int(s["item_id"])) if s["item_id"] is not None else ("d", s["description"].lower())
        group = grouped.setdefault(key, {
            "item_id": int(s["item_id"]) if s["item_id"] is not None else None,
            "name": (item["name"] if item else None) or s["description"], "quantity": Decimal(0), "revenue_minor": 0})
        group["quantity"] += s["quantity"]
        group["revenue_minor"] += s["amount"]
        if item is not None and item.get("cost_price_minor") is not None:
            known_revenue += s["amount"]
            known_cogs += accounts.line_amount_minor(s["quantity"], int(item["cost_price_minor"]))

    def top(metric: str) -> list[dict[str, Any]]:
        ranked = sorted(grouped.items(), key=lambda kv: (-kv[1][metric], str(kv[1]["name"]).lower(), str(kv[0])))[:TOP_N]
        return [{"item_id": g["item_id"], "name": g["name"], "quantity": float(g["quantity"]), "revenue_minor": g["revenue_minor"]}
                for _, g in ranked]

    month_start = today[:7] + "-01"
    return {
        "currency": currency, "as_of": today, "date_from": first, "date_to": last,
        "sales_count": count, "sales_total_minor": total, "average_sale_minor": (total + count // 2) // count if count else 0,
        "paid_minor": paid, "credit_minor": credit, "cash_sales_total_minor": cash_total, "credit_sales_total_minor": total - cash_total,
        "voided_count": voided, "other_currency_count": other,
        "by_day": by_day, "by_method": by_method,
        "top_items": {"by_revenue": top("revenue_minor"), "by_quantity": top("quantity")},
        "top_customers": top_customers,
        "margin": {"known_cost_revenue_minor": known_revenue, "known_cost_cogs_minor": known_cogs,
                   "margin_minor": known_revenue - known_cogs, "coverage_percent": _percent(known_revenue, total - tax_total)},
        "tax_total_minor": tax_total,
        "by_tax_rate": [{"rate": rate, "taxable_minor": groups[0], "tax_minor": groups[1]} for rate, groups in sorted(tax_groups.items())],
        "today": {"date": today, **await _totals_between(db, org_id, currency, today, today)},
        "month_to_date": {"date_from": month_start, "date_to": today, **await _totals_between(db, org_id, currency, month_start, today)},
    }
