"""Data exports for the retail product: one CSV per screen (docs/retail-api-contract.md, section "Exports").

Nothing here owns business logic. Every export calls the same query function the screen's list route calls (customer list, statement,
sales register, payments received, items, price list prices, goods held), so a CSV always agrees with what the screen shows for the
same filters; this module only turns those results into rows and columns.

* A builder returns an ``Export`` (kind, file name, header, rows, the filter keys that were used). Rows are collected, with a hard limit
  of ``EXPORT_ROW_CAP`` rows: past it the request is refused with a plain 422 instead of producing a truncated file.
* ``deliver`` writes ONE ``data.exported`` event (kind, row count, filter keys only: no filter values, no names, no amounts) through a
  UnitOfWork, although the export itself only reads, and returns the streaming CSV (``csv_export.csv_response``).
* Money is formatted from integer minor units with the currency's own decimals (``minor_to_decimal``); quantities from thousandths.
* A role that cannot see what an item costs (``domain.can_see_cost``) gets no cost column and no stock value column at all.

Every query behind these builders is already scoped by ``org_id``.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from fastapi import HTTPException
from fastapi.responses import Response, StreamingResponse

from . import account_payments
from . import customer_accounts as accounts
from . import goods_ledger, price_lists, retail_items, sale_tax, sales
from .csv_export import csv_response, milli_to_decimal, minor_to_decimal, number_cell, phone_cell, safe_filename
from .events import UnitOfWork
from .org_time import today_for_org
from .tally_export import build_tally_sales_xml
from .turso import TursoPipelineClient

EXPORT_ROW_CAP = 100_000
TOO_MANY_ROWS = "This export has more than 100,000 rows; narrow the filters and try again"
_PAGE = 5_000          # rows per query when an export pages through a list function

_ENTRY_TYPE_LABEL = {"SALE": "Sale", "PAYMENT": "Payment", "RETURN": "Return", "REFUND": "Refund", "OPENING": "Opening balance",
                     "ADJUSTMENT": "Adjustment"}
_SALE_STATUS_LABEL = {"paid": "Paid", "partly_paid": "Partly paid", "unpaid": "Unpaid", "void": "Void"}
_GOODS_STATUS_LABEL = {"held": "Held", "partially_released": "Partially released", "released": "Released"}


@dataclass
class Export:
    kind: str
    filename: str
    header: list[str]
    rows: list[list[Any]]
    filters: dict[str, Any] = field(default_factory=dict)


# ------------------------------------------------------------------------------------------------------------------ helpers

def _yes_no(value: Any) -> str:
    return "Yes" if value else "No"


def _used_filters(filters: dict[str, Any]) -> list[str]:
    """The names of the filters that were actually applied (a value that is set, true or non-empty), never their values."""
    return sorted(key for key, value in filters.items() if value not in (None, "", False))


def _money(minor: Any, currency: str) -> Any:
    return "" if minor is None else minor_to_decimal(int(minor), currency)


def _qty(milli: Any) -> Any:
    return "" if milli is None else milli_to_decimal(int(milli))


def _too_many() -> HTTPException:
    return HTTPException(status_code=422, detail=TOO_MANY_ROWS)


async def _all_rows(fetch: Callable[[int, int], Awaitable[dict[str, Any]]], page_size: int = _PAGE) -> list[dict[str, Any]]:
    """Every row of a paged list function: pages until `total` is reached, refusing at once (before reading the rest) when the total is
    past the cap. `fetch(limit, offset)` returns the list route's `{data, total, ...}` envelope."""
    first = await fetch(page_size, 0)
    total = int(first.get("total") or 0)
    if total > EXPORT_ROW_CAP:
        raise _too_many()
    rows = list(first["data"])
    while len(rows) < total:
        page = await fetch(page_size, len(rows))
        if not page["data"]:
            break
        rows.extend(page["data"])
    return rows


async def _stamp(db: TursoPipelineClient, org_id: int) -> str:
    return await today_for_org(db, org_id)


# ----------------------------------------------------------------------------------------------------------------- customers

async def customers(
    db: TursoPipelineClient, org_id: int, *, q: str | None = None, only_owing: bool = False, overdue: bool = False,
    include_walk_in: bool = False, price_list_names: bool = True,
) -> Export:
    """Customers with what they owe: the customer list's rows (same filters, same order), plus e-mail and price list name."""
    currency, _ = await accounts._org_settings(db, org_id)
    page = await accounts.list_customer_accounts(
        db, org_id, q=q, only_owing=only_owing, overdue=overdue, include_walk_in=include_walk_in, limit=EXPORT_ROW_CAP + 1, offset=0)
    if int(page["total"]) > EXPORT_ROW_CAP:
        raise _too_many()
    extra = {int(r["id"]): r for r in await db.query(
        "SELECT c.id, c.email, p.name AS price_list_name FROM clients c "
        "LEFT JOIN price_lists p ON p.org_id = c.org_id AND p.id = c.price_list_id WHERE c.org_id = ?", [org_id])}
    rows = []
    for row in page["data"]:
        more = extra.get(int(row["client_id"])) or {}
        owes_overdue = int(row["overdue_minor"]) > 0
        rows.append([
            row["name"], phone_cell(row.get("phone") or ""), more.get("email") or "", (more.get("price_list_name") or "") if price_list_names else "",
            currency, _money(row["balance_minor"], currency), _money(row["overdue_minor"], currency),
            row["oldest_overdue_days"] if owes_overdue else "", row.get("last_payment_date") or "", row.get("last_entry_date") or "",
        ])
    header = ["Customer", "Phone", "Email", "Price list", "Currency", "Balance", "Overdue", "Oldest overdue (days)", "Last payment", "Last activity"]
    return Export("customers", f"customers-{await _stamp(db, org_id)}.csv", header, rows,
                  {"q": q, "only_owing": only_owing, "overdue": overdue, "include_walk_in": include_walk_in})


# ---------------------------------------------------------------------------------------------------------------- statement

def _lines_text(lines: list[dict[str, Any]]) -> str:
    parts = []
    for line in lines:
        quantity = line.get("quantity")
        text = str(line.get("description") or "").strip()
        if quantity not in (None, 1, 1.0):
            text += f" x{float(quantity):g}"
        parts.append(text)
    return ", ".join(p for p in parts if p)


def _settled_by_text(entries: list[dict[str, Any]]) -> dict[int, str]:
    """{entry id: text} for every entry of a computed statement: a bill lists the receipts that settled it, a receipt (or a return)
    lists the bills it settled: "R-0001 600.00; R-0004 100.00"."""
    settled_by: dict[int, list[str]] = {}
    for entry in entries:
        if entry.get("status") != "active":
            continue
        for part in entry.get("settles") or []:
            amount = minor_to_decimal(int(part["amount_minor"]), entry.get("currency"))
            settled_by.setdefault(int(part["entry_id"]), []).append(f"{entry.get('reference_no') or '#' + str(entry['id'])} {amount}")
    text: dict[int, str] = {}
    for entry in entries:
        if entry.get("direction") == "DEBIT":
            text[int(entry["id"])] = "; ".join(settled_by.get(int(entry["id"]), []))
        else:
            text[int(entry["id"])] = "; ".join(
                f"{p.get('reference_no') or '#' + str(p['entry_id'])} {minor_to_decimal(int(p['amount_minor']), entry.get('currency'))}"
                for p in entry.get("settles") or [])
    return text


async def statement(db: TursoPipelineClient, org_id: int, client_id: int, date_from: str | None = None, date_to: str | None = None) -> Export:
    """One customer's statement entries (the statement route's rows for the same range), one line per entry. Bills carry the amount
    in `Bill amount`; receipts, returns in `Paid / returned`; a voided entry keeps its amount and its `Void` status (filter it out to
    sum). Tax columns appear when the statement carries tax. 404 for a customer of another organization."""
    stmt = await accounts.get_customer_statement(db, org_id, client_id, date_from, date_to)
    entries = stmt["entries"]
    if len(entries) > EXPORT_ROW_CAP:
        raise _too_many()
    # "Settled by" text comes from the customer's whole history: a receipt dated after the range can still have settled a bill in it.
    full = entries if not (date_from or date_to) else (await accounts.get_customer_statement(db, org_id, client_id))["entries"]
    by_text = _settled_by_text(full)
    taxed = "tax" in stmt
    rows = []
    for e in entries:
        currency = e.get("currency") or stmt["currency"]
        debit = e["direction"] == "DEBIT"
        active = e["status"] == "active"
        row = [
            e["entry_date"], e.get("reference_no") or "", _ENTRY_TYPE_LABEL.get(e["entry_type"], e["entry_type"]), _lines_text(e.get("lines") or []),
            e.get("method") or "", e.get("due_date") or "", currency,
            _money(e["amount_minor"], currency) if debit else "", "" if debit else _money(e["amount_minor"], currency),
            _money(e["running_balance_minor"], currency),
            _money(e["settled_minor"], currency) if debit and active else "", _money(e["remaining_minor"], currency) if debit and active else "",
            by_text.get(int(e["id"]), ""), "Active" if active else "Void", _yes_no(e.get("overdue")),
        ]
        if taxed:
            row += [_money(e.get("subtotal_minor"), currency), _money(e.get("tax_minor"), currency)]
        row.append(e.get("note") or "")
        rows.append(row)
    header = ["Date", "Reference", "Type", "Description", "Method", "Due date", "Currency", "Bill amount", "Paid / returned", "Running balance",
              "Settled", "Remaining", "Settled by", "Status", "Overdue"]
    if taxed:
        header += ["Subtotal", "Tax"]
    header.append("Note")
    name = f"statement-{stmt['client']['name']}-{date_to or await _stamp(db, org_id)}.csv"
    return Export("statement", name, header, rows, {"from": date_from, "to": date_to})


# ------------------------------------------------------------------------------------------------------------------- sales

def _extract_tag(note: str | None, tag: str) -> str:
    """Extract a tag like 'Outlet: North' or 'Salesperson: Alice' from a sale note."""
    if not note:
        return ""
    pattern = re.compile(rf"(?:^|·|\s){tag}:\s*([^·]+)", re.IGNORECASE)
    match = pattern.search(note)
    return match.group(1).strip() if match else ""


async def sales_register(
    db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None, client_id: int | None = None,
    status: str | None = None, payment_method: str | None = None, overdue: bool = False, include_void: bool = False,
    q: str | None = None, sort: str = "date_desc",
) -> Export:
    """The sales register with the filters of GET /sales and no paging."""
    # Settlement filters settle every candidate on each call, so they are fetched in one go (the total check still runs first).
    by_settlement = status in ("paid", "partly_paid", "unpaid") or overdue

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await sales.list_sales(
            db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
            overdue=overdue, include_void=include_void, q=q, sort=sort, limit=limit, offset=offset)

    data = await _all_rows(fetch, EXPORT_ROW_CAP + 1 if by_settlement else _PAGE)
    taxed = any("tax_minor" in r for r in data) or (await sale_tax.load_settings(db, org_id)).enabled
    rows = []
    for r in data:
        cur = r["currency"]
        row = [
            r["entry_date"], r["reference_no"], r["client_name"], r["items_summary"], r["line_count"], cur, _money(r["amount_minor"], cur)]
        if taxed:
            row += [_money(r.get("subtotal_minor"), cur), _money(r.get("tax_minor"), cur)]
        row += [
            _money(r["settled_minor"], cur), _money(r["remaining_minor"], cur), _SALE_STATUS_LABEL.get(r["status"], r["status"]),
            _yes_no(r["overdue"]), r["due_date"] or "", "Cash sale" if r["is_cash_sale"] else "Credit sale", r["method"] or "", r["note"] or ""]
        rows.append(row)
    header = ["Date", "Bill no", "Customer", "Items", "Lines", "Currency", "Amount"]
    if taxed:
        header += ["Subtotal", "Tax"]
    header += ["Paid", "Remaining", "Status", "Overdue", "Due date", "Type", "Payment method", "Note"]
    return Export("sales", f"sales-{await _stamp(db, org_id)}.csv", header, rows, {
        "date_from": date_from, "date_to": date_to, "client_id": client_id, "status": status, "payment_method": payment_method,
        "overdue": overdue, "include_void": include_void, "q": q, "sort": sort if sort != "date_desc" else None})


async def daybook(
    db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None, client_id: int | None = None,
    status: str | None = None, payment_method: str | None = None, overdue: bool = False, include_void: bool = False,
    q: str | None = None, sort: str = "date_desc",
) -> Export:
    """Comprehensive Daybook export with tax splits (CGST/SGST/IGST), outlet, and salesperson for CA audit and filing."""
    by_settlement = status in ("paid", "partly_paid", "unpaid") or overdue

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await sales.list_sales(
            db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
            overdue=overdue, include_void=include_void, q=q, sort=sort, limit=limit, offset=offset)

    data = await _all_rows(fetch, EXPORT_ROW_CAP + 1 if by_settlement else _PAGE)

    # Fetch client tax_ids (GSTIN)
    client_ids = list({int(r["client_id"]) for r in data if r.get("client_id")})
    client_tax_ids: dict[int, str] = {}
    if client_ids:
        marks = ", ".join("?" * len(client_ids))
        c_rows = await db.query(f"SELECT id, meta_json FROM clients WHERE org_id = ? AND id IN ({marks})", [org_id, *client_ids])
        for cr in c_rows:
            meta: dict[str, Any] = {}
            raw_meta = cr.get("meta_json")
            if isinstance(raw_meta, str):
                try:
                    meta = json.loads(raw_meta)
                except Exception:
                    meta = {}
            elif isinstance(raw_meta, dict):
                meta = raw_meta
            tax_id = meta.get("tax_id") or meta.get("gstin") or ""
            client_tax_ids[int(cr["id"])] = str(tax_id)

    rows = []
    for r in data:
        cur = r["currency"]
        note = r.get("note") or ""
        outlet = _extract_tag(note, "Outlet")
        salesperson = _extract_tag(note, "Salesperson")
        c_tax_id = client_tax_ids.get(int(r.get("client_id") or 0), "")

        total_minor = int(r.get("amount_minor") or 0)
        tax_minor = int(r.get("tax_minor") or 0)
        subtotal_minor = int(r.get("subtotal_minor") or (total_minor - tax_minor))

        is_interstate = bool(re.search(r"Inter-State", note, re.IGNORECASE))
        if tax_minor > 0:
            if is_interstate:
                cgst_str = "0.00"
                sgst_str = "0.00"
                igst_str = _money(tax_minor, cur)
            else:
                cgst_m = tax_minor // 2
                sgst_m = tax_minor - cgst_m
                cgst_str = _money(cgst_m, cur)
                sgst_str = _money(sgst_m, cur)
                igst_str = "0.00"
        else:
            cgst_str = "0.00"
            sgst_str = "0.00"
            igst_str = "0.00"

        row = [
            r["entry_date"],
            r["reference_no"],
            r["client_name"],
            c_tax_id,
            outlet,
            salesperson,
            cur,
            _money(subtotal_minor, cur),
            _money(tax_minor, cur),
            cgst_str,
            sgst_str,
            igst_str,
            _money(total_minor, cur),
            _money(r.get("settled_minor") or 0, cur),
            _money(r.get("remaining_minor") or 0, cur),
            r.get("method") or ("Cash" if r.get("is_cash_sale") else "Credit"),
            _SALE_STATUS_LABEL.get(r["status"], r["status"]),
            note,
        ]
        rows.append(row)

    header = [
        "Date", "Bill No", "Customer", "Customer GSTIN", "Outlet", "Salesperson", "Currency",
        "Taxable Subtotal", "Total Tax", "CGST", "SGST", "IGST", "Invoice Total",
        "Paid Amount", "Balance Due", "Payment Method", "Status", "Note"
    ]
    return Export("daybook", f"daybook-{await _stamp(db, org_id)}.csv", header, rows, {
        "date_from": date_from, "date_to": date_to, "client_id": client_id, "status": status, "payment_method": payment_method,
        "overdue": overdue, "include_void": include_void, "q": q, "sort": sort if sort != "date_desc" else None})


async def tally_sales_export(
    db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None, client_id: int | None = None,
    status: str | None = None, payment_method: str | None = None, overdue: bool = False, include_void: bool = False,
    q: str | None = None, sort: str = "date_desc",
) -> tuple[str, str, int, dict[str, Any]]:
    """Build Tally XML sales import string. Returns (filename, xml_content, rows_count, filters)."""
    by_settlement = status in ("paid", "partly_paid", "unpaid") or overdue

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await sales.list_sales(
            db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
            overdue=overdue, include_void=include_void, q=q, sort=sort, limit=limit, offset=offset)

    data = await _all_rows(fetch, EXPORT_ROW_CAP + 1 if by_settlement else _PAGE)
    org = await db.one("SELECT name, currency FROM orgs WHERE id = ?", [org_id])
    org_name = (org or {}).get("name") or "Organization"
    cur = (org or {}).get("currency") or "INR"

    xml_content = build_tally_sales_xml(org_name, cur, data)
    filename = f"tally-sales-{await _stamp(db, org_id)}.xml"
    filters = {"date_from": date_from, "date_to": date_to, "client_id": client_id, "status": status,
               "payment_method": payment_method, "overdue": overdue, "include_void": include_void, "q": q}
    return filename, xml_content, len(data), filters


# ---------------------------------------------------------------------------------------------------------------- payments

async def payments_received(
    db: TursoPipelineClient, org_id: int, *, date_from: str | None = None, date_to: str | None = None, method: str | None = None,
    q: str | None = None,
) -> Export:
    """Money received through customer accounts (the filters of GET /customer-accounts/payments)."""
    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await account_payments.list_account_payments(
            db, org_id, limit=limit, offset=offset, date_from=date_from, date_to=date_to, method=method, q=q)

    data = await _all_rows(fetch)
    rows = [[
        r["entry_date"], r["reference_no"], r["client_name"], r["method"], r["currency"], _money(r["amount_minor"], r["currency"]),
        "; ".join(f"{s.get('reference_no') or '#' + str(s['entry_id'])} {minor_to_decimal(int(s['amount_minor']), r['currency'])}"
                  for s in r.get("settles") or []),
        r["note"]] for r in data]
    header = ["Date", "Receipt no", "Customer", "Method", "Currency", "Amount", "Settles", "Note"]
    return Export("payments", f"payments-received-{await _stamp(db, org_id)}.csv", header, rows,
                  {"date_from": date_from, "date_to": date_to, "method": method, "q": q})


# ------------------------------------------------------------------------------------------------------------------- items

async def items(
    db: TursoPipelineClient, org_id: int, *, show_cost: bool, inventory_enabled: bool, q: str | None = None, sku: str | None = None,
    barcode: str | None = None, category: str | None = None, archived: bool = False, track_stock: bool | None = None,
    stock: str | None = None,
) -> Export:
    """The price book (the filters of GET /items). The cost column exists only when `show_cost`; stock only with the inventory module."""
    currency, _ = await accounts._org_settings(db, org_id)

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await retail_items.list_items(
            db, org_id, inventory_enabled=inventory_enabled, q=q, sku=sku, barcode=barcode, category=category, archived=archived,
            track_stock=track_stock, stock=stock, limit=limit, offset=offset)

    data = await _all_rows(fetch)
    rows = []
    for r in data:
        row = [r["name"], r["sku"] or "", r["barcode"] or "", r["category"] or "", r["unit"] or "", currency, _money(r["price_minor"], currency)]
        if show_cost:
            row.append(_money(r["cost_price_minor"], currency))
        row += [number_cell(f"{r['tax_rate']:g}") if r["tax_rate"] is not None else "", _yes_no(r["track_stock"])]
        if inventory_enabled:
            row.append(_qty(r["stock_on_hand_milli"]))
        row += [_qty(r["reorder_level_milli"]), "Archived" if r["archived_at"] else "Active"]
        rows.append(row)
    header = ["Item", "SKU", "Barcode", "Category", "Unit", "Currency", "Price"]
    if show_cost:
        header.append("Cost")
    header += ["Tax rate (%)", "Tracks stock"]
    if inventory_enabled:
        header.append("Stock on hand")
    header += ["Reorder level", "Status"]
    return Export("items", f"items-{await _stamp(db, org_id)}.csv", header, rows, {
        "q": q, "sku": sku, "barcode": barcode, "category": category, "archived": archived, "track_stock": track_stock, "stock": stock})


# ------------------------------------------------------------------------------------------------------------------- stock

def _stock_value_minor(on_hand_milli: int, cost_minor: int | None) -> int | None:
    """Same rule as GET /stock/summary: only positive stock with a known cost counts, rounded half up to a minor unit."""
    if cost_minor is None or on_hand_milli <= 0:
        return None
    return (on_hand_milli * cost_minor + 500) // 1000


async def stock(
    db: TursoPipelineClient, org_id: int, *, show_cost: bool, q: str | None = None, category: str | None = None,
    stock_filter: str | None = None,
) -> Export:
    """Stock on hand of the items that track stock (the filters of the stock screen). Unit cost and value only when `show_cost`."""
    currency, _ = await accounts._org_settings(db, org_id)

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await retail_items.list_items(
            db, org_id, inventory_enabled=True, q=q, category=category, track_stock=True, stock=stock_filter, limit=limit, offset=offset)

    data = await _all_rows(fetch)
    rows = []
    for r in data:
        on_hand = int(r["stock_on_hand_milli"] or 0)
        reorder = r["reorder_level_milli"]
        low = reorder is not None and on_hand <= int(reorder)
        row = [r["name"], r["sku"] or "", r["category"] or "", r["unit"] or "", _qty(on_hand), _qty(reorder), _yes_no(low),
               "Archived" if r["archived_at"] else "Active"]
        if show_cost:
            row += [currency, _money(r["cost_price_minor"], currency), _money(_stock_value_minor(on_hand, r["cost_price_minor"]), currency)]
        rows.append(row)
    header = ["Item", "SKU", "Category", "Unit", "Stock on hand", "Reorder level", "Low stock", "Status"]
    if show_cost:
        header += ["Currency", "Unit cost", "Stock value"]
    return Export("stock", f"stock-{await _stamp(db, org_id)}.csv", header, rows, {"q": q, "category": category, "stock": stock_filter})


# ------------------------------------------------------------------------------------------------------------------ price list

async def price_list(
    db: TursoPipelineClient, org_id: int, price_list_id: int, *, q: str | None = None, category: str | None = None,
    only_overridden: bool = False, archived: bool = False,
) -> Export:
    """The prices of one price list (the filters of GET /price-lists/{id}/items). 404 for a list of another organization."""
    listing = await price_lists.get_price_list(db, org_id, price_list_id)
    currency, _ = await accounts._org_settings(db, org_id)

    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await price_lists.list_price_list_items(
            db, org_id, price_list_id, q=q, category=category, only_overridden=only_overridden, archived=archived, limit=limit, offset=offset)

    data = await _all_rows(fetch)
    rows = [[r["name"], r["sku"] or "", r["category"] or "", r["unit"] or "", currency, _money(r["base_price_minor"], currency),
             _money(r["price_minor"], currency), _money(r["effective_price_minor"], currency)] for r in data]
    header = ["Item", "SKU", "Category", "Unit", "Currency", "Base price", "List price", "Effective price"]
    return Export("price_list", f"price-list-{listing['name']}-{await _stamp(db, org_id)}.csv", header, rows,
                  {"q": q, "category": category, "only_overridden": only_overridden, "archived": archived})


# --------------------------------------------------------------------------------------------------------------------- goods

async def goods(db: TursoPipelineClient, org_id: int, *, client_id: int | None = None, status: str = "held", q: str | None = None) -> Export:
    """Goods held for customers (the filters of GET /goods-ledger)."""
    async def fetch(limit: int, offset: int) -> dict[str, Any]:
        return await goods_ledger.list_holdings(db, org_id, client_id=client_id, status=status, q=q, limit=limit, offset=offset)

    data = await _all_rows(fetch)
    rows = [[r["entry_date"], r["client_name"], r["description"], r["unit"], _qty(r["quantity_milli"]), _qty(r["released_milli"]),
             _qty(r["held_milli"]), _GOODS_STATUS_LABEL.get(r["status"], r["status"]), r["ticket_ref"], r["note"]] for r in data]
    header = ["Received", "Customer", "Description", "Unit", "Received qty", "Released qty", "Held qty", "Status", "Ticket", "Note"]
    return Export("goods", f"goods-held-{await _stamp(db, org_id)}.csv", header, rows,
                  {"client_id": client_id, "status": status if status != "held" else None, "q": q})


# ------------------------------------------------------------------------------------------------------------------ delivery

async def deliver(db: TursoPipelineClient, org_id: int, export: Export) -> StreamingResponse:
    """Audit the export (one `data.exported` event: kind, rows, filter KEYS only; never a name, an amount or a filter value) and
    return it as a CSV download."""
    uow = UnitOfWork(db, org_id)
    uow.event("data.exported", entity_type="orgs", entity_id=org_id,
              payload={"kind": export.kind, "rows": len(export.rows), "filters": _used_filters(export.filters)})
    await uow.commit()
    return csv_response(export.filename, export.header, export.rows)


async def deliver_xml(
    db: TursoPipelineClient, org_id: int, filename: str, content: str, rows_count: int, filters: dict[str, Any]
) -> Response:
    """Audit the Tally XML export and return it as an XML download."""
    uow = UnitOfWork(db, org_id)
    uow.event("data.exported", entity_type="orgs", entity_id=org_id,
              payload={"kind": "tally_xml", "rows": rows_count, "filters": _used_filters(filters)})
    await uow.commit()
    return Response(
        content=content.encode("utf-8"),
        media_type="application/xml; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe_filename(filename)}"', "Cache-Control": "no-store"},
    )
