"""Money received through customer accounts, as one list (GET /customer-accounts/payments; docs/retail-api-contract.md).

The Payments Received screen used to list invoice payments only. A payment recorded in Customer accounts is an account entry
(`account_entries`, entry_type PAYMENT), so it never showed up there. This read-only module lists the ACTIVE PAYMENT entries of an
organization (a cash sale's payment is one too) newest first, so the screen can show money received from both sources together.

`settles` on each row is derived exactly like the customer statement: the customer_accounts settlement code runs over the full
active history of the customers on the page (never over the page alone), so the figures equal what the statement shows.
Every query is WHERE org_id = ?.
"""
from __future__ import annotations

from typing import Any

from . import customer_accounts as accounts
from .money import DEFAULT_CURRENCY, normalize_currency
from .turso import TursoPipelineClient



def _like(value: str) -> str:
    return "%" + value.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


async def _settles_by_payment(db: TursoPipelineClient, org_id: int, client_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    """{payment entry id: settles} for the payments of these customers, from the customers' full active history."""
    if not client_ids:
        return {}
    marks = ", ".join("?" * len(client_ids))
    rows = await db.query(
        f"SELECT * FROM account_entries WHERE org_id = ? AND status = 'active' AND client_id IN ({marks}) ORDER BY entry_date, id",
        [org_id, *client_ids])
    by_client: dict[int, list[dict[str, Any]]] = {}
    for row in rows:
        by_client.setdefault(int(row["client_id"]), []).append(accounts._row_to_entry(row))
    today = await accounts._org_today(db, org_id)
    settles: dict[int, list[dict[str, Any]]] = {}
    for entries in by_client.values():
        for entry in accounts.compute_statement(entries, today)["entries"]:
            if entry["entry_type"] == "PAYMENT":
                settles[int(entry["id"])] = entry["settles"]
    return settles


async def list_account_payments(
    db: TursoPipelineClient, org_id: int, *, limit: int = 50, offset: int = 0, date_from: str | None = None,
    date_to: str | None = None, method: str | None = None, q: str | None = None,
) -> dict[str, Any]:
    """Active PAYMENT entries, newest first by (entry_date desc, id desc). Filters: inclusive dates, method (case-insensitive) and a
    text search over the customer name and the reference number."""
    accounts._check_range(date_from, date_to)
    currency, _ = await accounts._org_settings(db, org_id)
    where = ["e.org_id = ?", "e.entry_type = 'PAYMENT'", "e.status = 'active'"]
    args: list[Any] = [org_id]
    # Plain comparisons on entry_date (stored as YYYY-MM-DD) use the (org_id, entry_type, status, entry_date) index; the exclusive
    # upper bound (the day after `date_to`) keeps a stray timestamp on the last day inside the range.
    if date_from:
        where.append("e.entry_date >= ?")
        args.append(date_from)
    if date_to:
        where.append("e.entry_date < ?")
        args.append(accounts.add_days(date_to, 1))
    if method and method.strip():
        where.append("LOWER(e.method) = ?")
        args.append(method.strip().lower())
    needle = (q or "").strip()
    if needle:
        where.append("(LOWER(c.name) LIKE ? ESCAPE '\\' OR LOWER(e.reference_no) LIKE ? ESCAPE '\\')")
        args.extend([_like(needle), _like(needle)])
    source = "FROM account_entries e JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id WHERE " + " AND ".join(where)
    counted = await db.one(f"SELECT COUNT(*) AS n {source}", args)
    rows = await db.query(
        "SELECT e.id, e.client_id, c.name AS client_name, e.amount_minor, e.currency, e.entry_date, e.method, e.reference_no, "
        f"e.note, e.related_entry_id {source} ORDER BY e.entry_date DESC, e.id DESC LIMIT ? OFFSET ?", [*args, limit, offset])
    settles = await _settles_by_payment(db, org_id, sorted({int(r["client_id"]) for r in rows}))
    data = [{
        "id": int(r["id"]), "client_id": int(r["client_id"]), "client_name": r.get("client_name") or "",
        "amount_minor": int(r["amount_minor"] or 0),
        "currency": normalize_currency(r.get("currency")) or currency or DEFAULT_CURRENCY,
        "entry_date": accounts._day(r["entry_date"]), "method": r.get("method") or "", "reference_no": r.get("reference_no") or "",
        "note": r.get("note") or "", "related_entry_id": r.get("related_entry_id"),
        "settles": settles.get(int(r["id"]), []),
    } for r in rows]
    return {"data": data, "total": int((counted or {}).get("n") or 0), "limit": limit, "offset": offset}

