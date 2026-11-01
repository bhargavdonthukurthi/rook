"""Retail reports (module `sales`; docs/retail-api-contract.md, section "Reports and day close"): customer aging, sales by item /
customer / category / day / method, stock valuation and the tax summary. Read only: no events, every query is WHERE org_id = ?.

Nothing here derives its own settlement or tax arithmetic. Aging settles each customer with `customer_accounts.compute_statement`
(the one derivation behind the statement, the customer list, the overview and the Sales register); sales-by and the tax summary read
the same SALE / RETURN rows as `GET /sales/summary` (its range rules, its 366-day and 20,000-sale limits, its before-tax revenue and
its cost estimate) and the stock valuation uses the arithmetic of `GET /stock/summary`.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from fastapi import HTTPException

from . import customer_accounts as accounts
from . import sale_tax, sales
from .csv_export import milli_to_decimal, minor_to_decimal, number_cell, phone_cell
from .exports import EXPORT_ROW_CAP, TOO_MANY_ROWS, Export
from .turso import TursoPipelineClient

BUCKETS = ("not_due", "days_1_30", "days_31_60", "days_61_90", "over_90")
BUCKET_LABELS = {"not_due": "Not yet due", "days_1_30": "1-30 days", "days_31_60": "31-60 days", "days_61_90": "61-90 days",
                 "over_90": "Over 90 days"}
GROUPS = ("item", "customer", "category", "day", "method")
METHOD_LABELS = {"cash": "Cash", "upi": "UPI", "card": "Card", "bank": "Bank transfer", "credit": "On credit"}
_METHOD_ORDER = ("cash", "upi", "card", "bank", "credit")
UNCATEGORISED = "Uncategorised"
NO_ITEMS = "Sales without items"


def bucket_of(days_past_due: int) -> str:
    """Age bucket of an open amount: days past its due date (0 or fewer = not yet overdue). Boundaries: 0 not due, 1 and 30 in the
    first bucket, 31 and 60 in the second, 61 and 90 in the third, 91 and over in the last."""
    if days_past_due <= 0:
        return "not_due"
    if days_past_due <= 30:
        return "days_1_30"
    if days_past_due <= 60:
        return "days_31_60"
    if days_past_due <= 90:
        return "days_61_90"
    return "over_90"


def _check_day(value: str | None, name: str) -> str | None:
    if value is None or value == "":
        return None
    try:
        return accounts._check_date(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"{name} {exc}") from exc


def _empty_buckets() -> dict[str, int]:
    return {b: 0 for b in BUCKETS}


# ------------------------------------------------------------------------------------------------------------------- aging

async def aging(
    db: TursoPipelineClient, org_id: int, *, as_of: str | None = None, q: str | None = None, min_balance: int | None = None,
    bucket: str | None = None, limit: int | None = 50, offset: int = 0,
) -> dict[str, Any]:
    """What each customer owes, by how late it is. The amounts are the REMAINING of every open debit (SALE, OPENING, REFUND, debit
    ADJUSTMENT) after the derived settlement, so they add up to the customer's balance due on the statement. An entry is late by the
    days between its due date (its entry date when it has none) and `as_of` (default today in the organization's timezone).
    `as_of` is a true as-of: when it is given, only the entries dated on or before it are settled (a sale or a payment dated after
    `as_of` does not exist yet that day), so the figures equal the customer's statement with `to=as_of`. Without it the report is
    today's (every active entry, as the customer list settles them). Organization currency only; other currencies are counted in
    `other_currency_count`. `limit=None` returns every row."""
    if bucket is not None and bucket not in BUCKETS:
        raise HTTPException(status_code=422, detail=f"bucket must be one of: {', '.join(BUCKETS)}")
    currency, _ = await accounts._org_settings(db, org_id)
    today = await accounts._org_today(db, org_id)
    given = _check_day(as_of, "as_of")
    day = given or today
    clients = await db.query("SELECT id, name, phone, contact_name, meta_json FROM clients WHERE org_id = ?", [org_id])
    rows = await db.query(
        "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, status, related_entry_id "
        "FROM account_entries WHERE org_id = ? AND status = 'active'", [org_id])
    by_client: dict[int, list[dict[str, Any]]] = {}
    for row in rows:
        by_client.setdefault(int(row["client_id"]), []).append({**row, "lines": []})
    out: list[dict[str, Any]] = []
    other_currency = 0
    for client in clients:
        entries = by_client.get(int(client["id"]))
        if entries and given:
            entries = [e for e in entries if accounts._day(e["entry_date"]) <= given]
        if not entries:
            continue
        buckets = _empty_buckets()
        oldest = 0
        for entry in accounts.compute_statement(entries, day)["entries"]:
            if entry["direction"] != "DEBIT" or entry["status"] != "active" or int(entry["remaining_minor"]) <= 0:
                continue
            if (entry.get("currency") or "") != currency:
                other_currency += 1
                continue
            due = accounts._day(entry.get("due_date")) or accounts._day(entry["entry_date"])
            late = accounts.days_between(day, due)
            buckets[bucket_of(late)] += int(entry["remaining_minor"])
            oldest = max(oldest, late)
        total = sum(buckets.values())
        if total <= 0:
            continue
        out.append({
            "client_id": int(client["id"]), "name": client["name"], "phone": client.get("phone") or "", "buckets": buckets,
            "total_minor": total, "oldest_days_past_due": oldest if oldest > 0 else None,
            "_search": " ".join(str(client.get(k) or "") for k in ("name", "phone", "contact_name")).lower()})
    needle = (q or "").strip().lower()
    if needle:
        out = [r for r in out if needle in r["_search"]]
    if min_balance is not None:
        out = [r for r in out if r["total_minor"] >= min_balance]
    if bucket is not None:
        out = [r for r in out if r["buckets"][bucket] > 0]
    out.sort(key=lambda r: (-r["total_minor"], r["name"].lower(), r["client_id"]))
    totals: dict[str, Any] = {**_empty_buckets(), "total_minor": 0, "customers": len(out)}
    for r in out:
        for b in BUCKETS:
            totals[b] += r["buckets"][b]
        totals["total_minor"] += r["total_minor"]
    page = out if limit is None else out[offset: offset + limit]
    return {
        "currency": currency, "as_of": day, "other_currency_count": other_currency,
        "data": [{k: v for k, v in r.items() if not k.startswith("_")} for r in page],
        "total": len(out), "limit": limit if limit is not None else len(out), "offset": offset if limit is not None else 0, "totals": totals}


# ---------------------------------------------------------------------------------------------------------------- sales by

class _Group:
    __slots__ = ("key", "label", "sale_ids", "quantity", "revenue", "tax", "known_revenue", "cogs", "has_cost")

    def __init__(self, key: str, label: str) -> None:
        self.key, self.label = key, label
        self.sale_ids: set[int] = set()
        self.quantity = Decimal(0)
        self.revenue = self.tax = self.known_revenue = self.cogs = 0
        self.has_cost = False

    def add(self, sale_id: int, *, revenue: int, tax: int, quantity: Decimal | None = None, known_revenue: int = 0, cogs: int = 0,
            has_cost: bool = False) -> None:
        self.sale_ids.add(sale_id)
        self.revenue += revenue
        self.tax += tax
        self.known_revenue += known_revenue
        self.cogs += cogs
        self.has_cost = self.has_cost or has_cost
        if quantity is not None:
            self.quantity += quantity


def _group_row(g: _Group, *, items: bool, total_revenue: int, see_cost: bool) -> dict[str, Any]:
    show_cost = see_cost and g.has_cost
    return {
        "key": g.key, "label": g.label, "count": len(g.sale_ids), "quantity": float(g.quantity) if items else None,
        "revenue_minor": g.revenue, "tax_minor": g.tax, "total_minor": g.revenue + g.tax,
        "known_cost_revenue_minor": g.known_revenue if show_cost else None, "cost_minor": g.cogs if show_cost else None,
        "margin_minor": g.known_revenue - g.cogs if show_cost else None, "share_percent": sales._percent(g.revenue, total_revenue)}


async def sales_by(
    db: TursoPipelineClient, org_id: int, *, group_by: str, date_from: str | None = None, date_to: str | None = None, limit: int | None = 50,
    see_cost: bool = False, offset: int = 0,
) -> dict[str, Any]:
    """Active sales of the range (organization currency; default range = this month so far, at most 366 days and 20,000 sales, exactly
    like `GET /sales/summary`) grouped by item, customer, category, day or payment method.

    `revenue_minor` is BEFORE tax (the summary's top-items / margin basis), `tax_minor` the tax of those sales and `total_minor` their
    sum, so the rows' `total_minor` add up to `sales_total_minor` of the summary and `tax_minor` to its `tax_total_minor` (an item or
    category row adds up only the lines in it). Cost is the summary's estimate: each item's CURRENT cost, only over lines whose item has
    one; `cost_minor` / `margin_minor` are null for a role that cannot see cost and for a group with no known cost."""
    if group_by not in GROUPS:
        raise HTTPException(status_code=422, detail=f"group_by must be one of: {', '.join(GROUPS)}")
    currency, _ = await accounts._org_settings(db, org_id)
    today = await accounts._org_today(db, org_id)
    first, last = sales._resolve_range(date_from, date_to, today)
    own = f"e.org_id = ? AND e.entry_type = 'SALE' AND e.status = 'active' AND e.currency = ? AND {sales._DAY} >= ? AND {sales._DAY} <= ?"
    args: list[Any] = [org_id, currency, first, last]
    counted = await db.one(f"SELECT COUNT(*) AS n FROM account_entries e WHERE {own}", args)
    if int((counted or {}).get("n") or 0) > sales.MAX_SCAN:
        raise HTTPException(status_code=422, detail=sales.TOO_MANY_SALES)
    other = await db.one(
        "SELECT COUNT(*) AS n FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'SALE' AND e.status = 'active' AND e.currency <> ? "
        f"AND {sales._DAY} >= ? AND {sales._DAY} <= ?", [org_id, currency, first, last])
    scan = await db.query(
        "SELECT e.id, e.client_id, e.entry_type, e.direction, e.amount_minor, e.currency, e.entry_date, e.items_json, e.tax_minor, e.meta_json, "
        f"c.name AS client_name, {sales._CASH_METHOD} AS cash_method {sales._FROM} WHERE {own}", args)
    info = await sales._item_info(db, org_id, [int(line["item_id"]) for r in scan for line in accounts._parse_lines(r.get("items_json"))
                                                if line.get("item_id") is not None])
    groups: dict[str, _Group] = {}
    totals = _Group("", "")

    def group(key: str, label: str) -> _Group:
        return groups.setdefault(key, _Group(key, label))

    for r in scan:
        entry = accounts._row_to_entry(r)
        sale_id = int(r["id"])
        tax = int(entry.get("tax_minor", 0))
        inclusive = bool(entry.get("prices_include_tax"))
        parts: list[dict[str, Any]] = []        # the lines, each priced before tax, with the item it names and its known cost
        for line in entry["lines"]:
            quantity = sales._decimal(line.get("quantity"))
            item = info.get(int(line["item_id"])) if line.get("item_id") is not None else None
            line_tax = int(line.get("tax_minor", 0))
            pre_tax = int(line["amount_minor"]) - (line_tax if inclusive else 0)
            cost = item.get("cost_price_minor") if item else None
            known = cost is not None and quantity is not None
            parts.append({
                "line": line, "item": item, "quantity": quantity, "revenue": pre_tax, "tax": line_tax,
                "known_revenue": pre_tax if known else 0, "cogs": accounts.line_amount_minor(quantity, int(cost)) if known else 0, "known": known})
        sale_revenue = int(entry["amount_minor"]) - tax
        totals.add(sale_id, revenue=sale_revenue, tax=tax, known_revenue=sum(p["known_revenue"] for p in parts),
                   cogs=sum(p["cogs"] for p in parts), has_cost=any(p["known"] for p in parts))
        if group_by in ("item", "category"):
            if not parts:       # a sale recorded as a plain total names nothing: one row for all of them
                group("" if group_by == "category" else "none", UNCATEGORISED if group_by == "category" else NO_ITEMS).add(
                    sale_id, revenue=sale_revenue, tax=tax)
            for p in parts:
                line, item = p["line"], p["item"]
                if group_by == "item":
                    description = str(line.get("description") or "").strip()
                    if item is not None:
                        key, label = str(int(item["id"])), item["name"] or description
                    else:
                        key, label = f"d:{description.lower()}", description or NO_ITEMS
                else:
                    category = str((item or {}).get("category") or "").strip()
                    key, label = category, category or UNCATEGORISED
                group(key, label).add(sale_id, revenue=p["revenue"], tax=p["tax"], quantity=p["quantity"], known_revenue=p["known_revenue"],
                                      cogs=p["cogs"], has_cost=p["known"])
        else:
            if group_by == "customer":
                key, label = str(int(r["client_id"])), r["client_name"] or ""
            elif group_by == "day":
                key = label = entry["entry_date"]
            else:
                key = str(r.get("cash_method") or "").lower() or "credit"
                label = METHOD_LABELS.get(key, key.title())
            group(key, label).add(sale_id, revenue=sale_revenue, tax=tax, known_revenue=sum(p["known_revenue"] for p in parts),
                                  cogs=sum(p["cogs"] for p in parts), has_cost=any(p["known"] for p in parts))

    if group_by == "day":       # every day of the range, zeros included (like the summary's by_day)
        cursor = date.fromisoformat(first)
        for _ in range((date.fromisoformat(last) - cursor).days + 1):
            day = cursor.isoformat()
            group(day, day)
            cursor = date.fromordinal(cursor.toordinal() + 1)
        ordered = sorted(groups.values(), key=lambda g: g.key)
    elif group_by == "method":
        ordered = sorted(groups.values(), key=lambda g: (_METHOD_ORDER.index(g.key) if g.key in _METHOD_ORDER else len(_METHOD_ORDER), g.key))
    else:
        ordered = sorted(groups.values(), key=lambda g: (-g.revenue, g.label.lower(), g.key))
    total_revenue = totals.revenue
    rows = [_group_row(g, items=group_by == "item", total_revenue=total_revenue, see_cost=see_cost) for g in ordered]
    paged = limit is not None and group_by not in ("day", "method")      # a day or method report is always shown whole (offset 0)
    shown = rows[offset: offset + limit] if paged else rows
    total_row = _group_row(totals, items=False, total_revenue=total_revenue, see_cost=see_cost)
    total_row.update({"key": "total", "label": "Total", "share_percent": 100.0 if total_revenue > 0 else 0.0})
    return {
        "currency": currency, "group_by": group_by, "date_from": first, "date_to": last, "other_currency_count": int((other or {}).get("n") or 0),
        "data": shown, "total": len(rows), "limit": limit if limit is not None else len(rows), "offset": offset if paged else 0,
        "totals": total_row}


# ------------------------------------------------------------------------------------------------------------ stock valuation

async def stock_valuation(
    db: TursoPipelineClient, org_id: int, *, group_by: str = "item", see_cost: bool = False, limit: int | None = 50, offset: int = 0,
) -> dict[str, Any]:
    """Stock on hand, valued at cost, per item or per category: the arithmetic of `GET /stock/summary` (on hand x cost, half up,
    negative stock counts as zero value, archived items that still hold stock included and flagged). An item with no cost has a null
    value (counted in `items_without_cost`). A role that cannot see cost gets null unit costs and values. `limit=None` returns all."""
    if group_by not in ("item", "category"):
        raise HTTPException(status_code=422, detail="group_by must be one of: item, category")
    rows = await db.query(
        "SELECT i.id AS id, i.name AS name, i.sku AS sku, i.category AS category, i.unit AS unit, i.cost_price_minor AS cost, "
        "i.archived_at IS NOT NULL AS archived, COALESCE(SUM(m.quantity_milli), 0) AS on_hand FROM items i "
        "LEFT JOIN stock_movements m ON m.org_id = i.org_id AND m.item_id = i.id WHERE i.org_id = ? AND i.track_stock = 1 GROUP BY i.id",
        [org_id])
    items: list[dict[str, Any]] = []
    totals = {"tracked_items": 0, "stock_value_minor": 0, "archived_stock_value_minor": 0, "archived_items_with_stock": 0, "items_without_cost": 0}
    for r in rows:
        on_hand, archived = int(r["on_hand"] or 0), bool(int(r["archived"] or 0))
        if archived and on_hand <= 0:
            continue            # an archived item is listed only while it still holds stock
        cost = None if r.get("cost") is None else int(r["cost"])
        value = None if cost is None else ((on_hand * cost + 500) // 1000 if on_hand > 0 else 0)
        if archived:
            totals["archived_items_with_stock"] += 1
            totals["archived_stock_value_minor"] += value or 0
        else:
            totals["tracked_items"] += 1
        totals["stock_value_minor"] += value or 0
        if cost is None and on_hand > 0:
            totals["items_without_cost"] += 1
        items.append({"item_id": int(r["id"]), "name": r["name"], "sku": r.get("sku"), "category": r.get("category") or "", "unit": r.get("unit") or "",
                      "archived": archived, "on_hand_milli": on_hand, "unit_cost_minor": cost, "value_minor": value})
    if not see_cost:
        for item in items:
            item["unit_cost_minor"] = item["value_minor"] = None
        totals = {**totals, "stock_value_minor": None, "archived_stock_value_minor": None}
    if group_by == "item":
        items.sort(key=lambda i: (-(i["value_minor"] or 0), i["name"].lower(), i["item_id"]))
        data: list[dict[str, Any]] = items
    else:
        buckets: dict[str, dict[str, Any]] = {}
        for item in items:
            key = item["category"].strip()
            b = buckets.setdefault(key, {"key": key, "label": key or UNCATEGORISED, "item_count": 0, "archived_item_count": 0,
                                         "value_minor": 0 if see_cost else None})
            b["item_count"] += 1
            b["archived_item_count"] += 1 if item["archived"] else 0
            if see_cost:
                b["value_minor"] += item["value_minor"] or 0
        data = sorted(buckets.values(), key=lambda b: (-(b["value_minor"] or 0), b["label"].lower(), b["key"]))
    page = data if limit is None else data[offset: offset + limit]
    return {"currency": (await accounts._org_settings(db, org_id))[0], "group_by": group_by, "data": page, "total": len(data),
            "limit": limit if limit is not None else len(data), "offset": offset if limit is not None else 0, "totals": totals}


# ------------------------------------------------------------------------------------------------------------------ tax summary

def _tax_slot() -> dict[str, int]:
    return {"sales_taxable_minor": 0, "sales_tax_minor": 0, "returns_taxable_minor": 0, "returns_tax_minor": 0}


def _with_net(slot: dict[str, int]) -> dict[str, int]:
    return {**slot, "net_taxable_minor": slot["sales_taxable_minor"] - slot["returns_taxable_minor"],
            "net_tax_minor": slot["sales_tax_minor"] - slot["returns_tax_minor"]}


async def tax_summary(db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None) -> dict[str, Any]:
    """Tax charged on active sales of the range minus the tax credited by active returns made from lines (the statement's
    `total_tax_minor`), by rate and by month. Taxable amounts are before tax. Organization currency, default range this month so far,
    366 days at most. An organization without sales tax gets the same shape with zeros and empty lists (never a 404)."""
    currency, _ = await accounts._org_settings(db, org_id)
    today = await accounts._org_today(db, org_id)
    first, last = sales._resolve_range(date_from, date_to, today)
    settings = await sale_tax.load_settings(db, org_id)
    where = (f"e.org_id = ? AND e.entry_type IN ('SALE', 'RETURN') AND e.status = 'active' AND e.currency = ? AND {sales._DAY} >= ? "
             f"AND {sales._DAY} <= ? AND (e.tax_minor <> 0 OR e.meta_json LIKE '%\"tax\"%')")
    args: list[Any] = [org_id, currency, first, last]
    counted = await db.one(f"SELECT COUNT(*) AS n FROM account_entries e WHERE {where}", args)
    if int((counted or {}).get("n") or 0) > sales.MAX_SCAN:
        raise HTTPException(status_code=422, detail=sales.TOO_MANY_SALES)
    scan = await db.query(
        "SELECT e.id, e.client_id, e.entry_type, e.direction, e.amount_minor, e.currency, e.entry_date, e.items_json, e.tax_minor, e.meta_json "
        f"FROM account_entries e WHERE {where}", args)
    by_rate: dict[float, dict[str, int]] = {}
    by_month: dict[str, dict[str, int]] = {}
    totals = _tax_slot()
    sales_count = returns_count = 0
    for r in scan:
        entry = accounts._row_to_entry(r)
        if "tax_minor" not in entry:
            continue
        is_sale = entry["entry_type"] == "SALE"
        prefix = "sales" if is_sale else "returns"
        if is_sale:
            sales_count += 1
        else:
            returns_count += 1
        month = by_month.setdefault(entry["entry_date"][:7], _tax_slot())
        for part in entry.get("tax_breakdown", []):
            slot = by_rate.setdefault(float(part["rate"]), _tax_slot())
            for target in (slot, month, totals):
                target[f"{prefix}_taxable_minor"] += int(part["taxable_minor"])
                target[f"{prefix}_tax_minor"] += int(part["tax_minor"])
    return {
        "currency": currency, "as_of": today, "date_from": first, "date_to": last, "tax": sale_tax.receipt_block(settings),
        "sales_count": sales_count, "returns_count": returns_count, "totals": _with_net(totals),
        "by_rate": [{"rate": rate, **_with_net(slot)} for rate, slot in sorted(by_rate.items())],
        "by_month": [{"month": month, **_with_net(slot)} for month, slot in sorted(by_month.items())]}


# ------------------------------------------------------------------------------------------------------------------------- CSV

def _cap(rows: list[list[Any]]) -> list[list[Any]]:
    if len(rows) > EXPORT_ROW_CAP:
        raise HTTPException(status_code=422, detail=TOO_MANY_ROWS)
    return rows


def _m(minor: Any, currency: str) -> Any:
    return "" if minor is None else minor_to_decimal(int(minor), currency)


def aging_export(result: dict[str, Any], filters: dict[str, Any] | None = None) -> Export:
    cur = result["currency"]
    header = ["Customer", "Phone", *[BUCKET_LABELS[b] for b in BUCKETS], "Total owed", "Days late (oldest)"]
    rows = [[r["name"], phone_cell(r["phone"]), *[_m(r["buckets"][b], cur) for b in BUCKETS], _m(r["total_minor"], cur), r["oldest_days_past_due"] or ""]
            for r in result["data"]]
    t = result["totals"]
    rows.append(["Total", "", *[_m(t[b], cur) for b in BUCKETS], _m(t["total_minor"], cur), ""])
    return Export("report_aging", f"customer-aging-{result['as_of']}.csv", header, _cap(rows), filters or {})


def sales_by_export(result: dict[str, Any], see_cost: bool, filters: dict[str, Any] | None = None) -> Export:
    cur, items = result["currency"], result["group_by"] == "item"
    name = {"item": "Item", "customer": "Customer", "category": "Category", "day": "Day", "method": "Paid by"}[result["group_by"]]
    header = [name, "Sales", *(["Quantity"] if items else []), "Amount before tax", "Tax", "Total", *(["Cost", "Margin"] if see_cost else []), "Share %"]

    def line(r: dict[str, Any]) -> list[Any]:
        return [r["label"], r["count"], *([number_cell(f"{r['quantity']:g}") if r["quantity"] is not None else ""] if items else []),
                _m(r["revenue_minor"], cur), _m(r["tax_minor"], cur), _m(r["total_minor"], cur),
                *([_m(r["cost_minor"], cur), _m(r["margin_minor"], cur)] if see_cost else []), number_cell(f"{r['share_percent']:.1f}")]

    rows = [line(r) for r in result["data"]] + [line(result["totals"])]
    return Export("report_sales_by", f"sales-by-{result['group_by']}-{result['date_from']}-to-{result['date_to']}.csv", header, _cap(rows),
                  {"group_by": result["group_by"], **(filters or {})})


def stock_valuation_export(result: dict[str, Any], see_cost: bool, today: str) -> Export:
    cur = result["currency"]
    if result["group_by"] == "item":
        header = ["Item", "SKU", "Category", "Unit", "Archived", "On hand", *(["Unit cost", "Value"] if see_cost else [])]
        rows = [[r["name"], r["sku"] or "", r["category"], r["unit"], "Yes" if r["archived"] else "No", milli_to_decimal(r["on_hand_milli"]),
                 *([_m(r["unit_cost_minor"], cur), _m(r["value_minor"], cur)] if see_cost else [])] for r in result["data"]]
    else:
        header = ["Category", "Items", *(["Value"] if see_cost else [])]
        rows = [[r["label"], r["item_count"], *([_m(r["value_minor"], cur)] if see_cost else [])] for r in result["data"]]
    if see_cost:
        value = _m(result["totals"]["stock_value_minor"], cur)
        rows.append(["Total", *([""] * (len(header) - 2)), value])
    return Export("report_stock_valuation", f"stock-valuation-{today}.csv", header, _cap(rows), {"group_by": result["group_by"]})


def tax_summary_export(result: dict[str, Any], filters: dict[str, Any] | None = None) -> Export:
    cur, label = result["currency"], result["tax"]["label"]
    header = ["Section", "Rate or month", "Sales before tax", f"{label} charged", "Returns before tax", f"{label} credited", "Net before tax", f"{label} net"]

    def line(section: str, key: Any, r: dict[str, Any]) -> list[Any]:
        return [section, key, _m(r["sales_taxable_minor"], cur), _m(r["sales_tax_minor"], cur), _m(r["returns_taxable_minor"], cur),
                _m(r["returns_tax_minor"], cur), _m(r["net_taxable_minor"], cur), _m(r["net_tax_minor"], cur)]

    rows = [line("By rate", number_cell(f"{r['rate']:g}"), r) for r in result["by_rate"]]
    rows += [line("By month", r["month"], r) for r in result["by_month"]]
    rows.append(line("Total", "", result["totals"]))
    return Export("report_tax_summary", f"tax-summary-{result['date_from']}-to-{result['date_to']}.csv", header, _cap(rows), filters or {})
