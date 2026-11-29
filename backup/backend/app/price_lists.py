"""Price lists (retail `price_book` module): named lists such as Retail, Wholesale or Staff that override item prices.

Contract: docs/retail-api-contract.md. Items keep their single base `price_minor` (the implicit default list); a price list holds an
override per item and every item without a row falls back to the base price. A customer may have one default list
(`clients.price_list_id`). Money is integer minor units in the organization currency. Every query is scoped by `org_id`; every write
goes through a UnitOfWork with its event.
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException
from pydantic import Field, ValidationError, field_validator

from . import domain
from .events import Latest, UnitOfWork
from .retail_items import _fold, _like_pattern, _row_errors
from .schemas import APIModel, MetaJsonMixin
from .turso import TursoPipelineClient

ITEMS_MAX_ROWS = 500
PAGE_DEFAULT = 50
PAGE_MAX = 200

NAME_TAKEN = "A price list with this name already exists"
ARCHIVED_LIST_READONLY = "This price list is archived; restore it to change its prices"
ARCHIVED_LIST_NOT_ASSIGNABLE = "An archived price list cannot be assigned to a customer"
LIST_IN_USE = "This price list is assigned to customers; unassign them or archive it instead"

_LIST_KEYS = ("id", "name", "description", "archived_at", "item_count", "assigned_customer_count", "meta_json", "created_at", "updated_at")

# Counts are derived (never cached). `item_count` is the number of active items that have a price in the list.
_LIST_SELECT = (
    "SELECT p.*, "
    "(SELECT COUNT(*) FROM price_list_items pi JOIN items i ON i.org_id = pi.org_id AND i.id = pi.item_id "
    "WHERE pi.org_id = p.org_id AND pi.price_list_id = p.id AND i.archived_at IS NULL) AS item_count, "
    "(SELECT COUNT(*) FROM clients c WHERE c.org_id = p.org_id AND c.price_list_id = p.id) AS assigned_customer_count "
    "FROM price_lists p"
)


# ----------------------------------------------------------------------------- schemas

class PriceListPayload(MetaJsonMixin):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)

    @field_validator("name", "description", mode="before")
    @classmethod
    def _trim(cls, value: Any) -> Any:
        if value is None:
            return ""
        return value.strip() if isinstance(value, str) else value


class PriceListRow(APIModel):
    """One row of a bulk price update. `price_minor: null` removes the item's override (it falls back to the base price)."""
    item_id: int | None = Field(default=None, ge=1)
    sku: str | None = Field(default=None, max_length=100)
    price_minor: int | None = Field(ge=0, le=10**13)          # required: an explicit null is how an override is removed

    @field_validator("sku", mode="before")
    @classmethod
    def _trim_sku(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip() or None
        return value


class PriceListItemsPayload(APIModel):
    # Rows stay raw objects so that one bad row becomes a per-row error in the report instead of failing the whole request.
    rows: list[dict[str, Any]] = Field(
        min_length=1, max_length=ITEMS_MAX_ROWS,
        json_schema_extra={"items": {
            "type": "object",
            "properties": {
                "item_id": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
                "sku": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                "price_minor": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
            },
            "required": ["price_minor"],
        }},
    )
    dry_run: bool = True


class CustomerPriceListPayload(APIModel):
    price_list_id: int | None = Field(ge=1)                    # required: an explicit null clears the customer's list


# ----------------------------------------------------------------------------- helpers

def _is_unique_violation(exc: Exception) -> bool:
    return "UNIQUE constraint failed" in str(exc)


def _shape(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}
    out["item_count"] = int(row.get("item_count") or 0)
    out["assigned_customer_count"] = int(row.get("assigned_customer_count") or 0)
    return {key: out.get(key) for key in _LIST_KEYS}


async def _fetch(db: TursoPipelineClient, org_id: int, price_list_id: int) -> dict[str, Any]:
    row = await db.one(f"{_LIST_SELECT} WHERE p.org_id = ? AND p.id = ?", [org_id, price_list_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    return _shape(row)


async def _check_name(db: TursoPipelineClient, org_id: int, name: str, *, exclude_id: int | None = None) -> None:
    """Friendly 409 before the partial unique index (active lists only, case-insensitive) would reject the write."""
    row = await db.one(
        "SELECT id FROM price_lists WHERE org_id = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL AND id <> ?",
        [org_id, name, exclude_id or 0])
    if row:
        raise HTTPException(status_code=409, detail=NAME_TAKEN)


# ----------------------------------------------------------------------------- lists

async def list_price_lists(
    db: TursoPipelineClient, org_id: int, *, q: str | None = None, include_archived: bool = False,
    limit: int = PAGE_DEFAULT, offset: int = 0,
) -> dict[str, Any]:
    where = ["p.org_id = ?"]
    params: list[Any] = [org_id]
    if not include_archived:
        where.append("p.archived_at IS NULL")
    if q and q.strip():
        pattern = _like_pattern(q.strip())
        where.append("(p.name LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')")
        params += [pattern] * 2
    clause = " WHERE " + " AND ".join(where)
    total_row = await db.one(f"SELECT COUNT(*) AS n FROM price_lists p{clause}", params)
    rows = await db.query(
        f"{_LIST_SELECT}{clause} ORDER BY p.archived_at IS NOT NULL, p.name COLLATE NOCASE ASC, p.id ASC LIMIT ? OFFSET ?",
        [*params, limit, offset])
    return {"data": [_shape(r) for r in rows], "total": int((total_row or {}).get("n") or 0), "limit": limit, "offset": offset}


async def get_price_list(db: TursoPipelineClient, org_id: int, price_list_id: int) -> dict[str, Any]:
    return await _fetch(db, org_id, price_list_id)


async def create_price_list(db: TursoPipelineClient, org_id: int, payload: PriceListPayload) -> dict[str, Any]:
    await _check_name(db, org_id, payload.name)
    uow = UnitOfWork(db, org_id)
    uow.add("INSERT INTO price_lists (org_id, name, description, meta_json) VALUES (?, ?, ?, ?)",
            [org_id, payload.name, payload.description, json.dumps(payload.meta_json)])
    uow.event("price_list.created", entity_type="price_lists", entity_id=Latest("price_lists"), payload={"name": payload.name})
    try:
        results = await uow.commit()
    except Exception as exc:                                    # lost a race with the unique index
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail=NAME_TAKEN) from exc
        raise
    return await _fetch(db, org_id, int(results[0].last_insert_id))


async def update_price_list(db: TursoPipelineClient, org_id: int, price_list_id: int, payload: PriceListPayload) -> dict[str, Any]:
    current = await _fetch(db, org_id, price_list_id)
    if current["archived_at"] is None:                          # an archived list is outside the unique index; restore re-checks
        await _check_name(db, org_id, payload.name, exclude_id=price_list_id)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE price_lists SET name = ?, description = ?, meta_json = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [payload.name, payload.description, json.dumps(payload.meta_json), price_list_id, org_id])
    uow.event("price_list.updated", entity_type="price_lists", entity_id=price_list_id, payload={"name": payload.name})
    try:
        await uow.commit()
    except Exception as exc:
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail=NAME_TAKEN) from exc
        raise
    return await _fetch(db, org_id, price_list_id)


async def archive_price_list(db: TursoPipelineClient, org_id: int, price_list_id: int) -> dict[str, Any]:
    await _fetch(db, org_id, price_list_id)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE price_lists SET archived_at = COALESCE(archived_at, datetime('now')), updated_at = datetime('now') "
            "WHERE id = ? AND org_id = ?", [price_list_id, org_id])
    uow.event("price_list.archived", entity_type="price_lists", entity_id=price_list_id)
    await uow.commit()
    return await _fetch(db, org_id, price_list_id)


async def restore_price_list(db: TursoPipelineClient, org_id: int, price_list_id: int) -> dict[str, Any]:
    current = await _fetch(db, org_id, price_list_id)
    if current["archived_at"] is not None:
        await _check_name(db, org_id, current["name"], exclude_id=price_list_id)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE price_lists SET archived_at = NULL, updated_at = datetime('now') WHERE id = ? AND org_id = ?", [price_list_id, org_id])
    uow.event("price_list.restored", entity_type="price_lists", entity_id=price_list_id)
    try:
        await uow.commit()
    except Exception as exc:
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail=NAME_TAKEN) from exc
        raise
    return await _fetch(db, org_id, price_list_id)


async def delete_price_list(db: TursoPipelineClient, org_id: int, price_list_id: int) -> None:
    """Delete the list and its prices. Refused (409) while any customer has it as their default list: archive it instead."""
    current = await _fetch(db, org_id, price_list_id)
    unassigned = "NOT EXISTS (SELECT 1 FROM clients WHERE org_id = ? AND price_list_id = ?)"
    uow = UnitOfWork(db, org_id)
    # Both deletes carry the guard in SQL so a customer assigned between the check and the delete still blocks it; the event is
    # written only if the list row went.
    uow.add(f"DELETE FROM price_list_items WHERE org_id = ? AND price_list_id = ? AND {unassigned}",
            [org_id, price_list_id, org_id, price_list_id])
    uow.add(f"DELETE FROM price_lists WHERE id = ? AND org_id = ? AND {unassigned}", [price_list_id, org_id, org_id, price_list_id])
    uow.event("price_list.deleted", entity_type="price_lists", entity_id=price_list_id,
              payload={"name": current["name"], "prices": current["item_count"]}, only_if_last_step_changed=True)
    results = await uow.commit()
    if results[1].affected_rows == 0:
        raise HTTPException(status_code=409, detail=LIST_IN_USE)


# ----------------------------------------------------------------------------- prices of one list

async def list_price_list_items(
    db: TursoPipelineClient, org_id: int, price_list_id: int, *, q: str | None = None, category: str | None = None,
    only_overridden: bool = False, archived: bool = False, limit: int = PAGE_DEFAULT, offset: int = 0,
) -> dict[str, Any]:
    """Every item of the org with this list's price next to its base price. `price_minor` is the list's own price (null when the
    item falls back to the base price); `effective_price_minor` is what a sale in this list would use."""
    await _fetch(db, org_id, price_list_id)
    join = "FROM items i LEFT JOIN price_list_items pi ON pi.org_id = i.org_id AND pi.item_id = i.id AND pi.price_list_id = ?"
    where = ["i.org_id = ?", "i.archived_at IS NOT NULL" if archived else "i.archived_at IS NULL"]
    params: list[Any] = [org_id]
    if q and q.strip():
        pattern = _like_pattern(q.strip())
        where.append("(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\' OR i.category LIKE ? ESCAPE '\\')")
        params += [pattern] * 4
    if category is not None:
        where.append("i.category = ?")
        params.append(category.strip())
    if only_overridden:
        where.append("pi.id IS NOT NULL")
    clause = " WHERE " + " AND ".join(where)
    total_row = await db.one(f"SELECT COUNT(*) AS n {join}{clause}", [price_list_id, *params])
    rows = await db.query(
        "SELECT i.id AS item_id, i.name, i.sku, i.barcode, i.unit, i.category, i.archived_at, i.price_minor AS base_price_minor, "
        "pi.price_minor AS price_minor, COALESCE(pi.price_minor, i.price_minor) AS effective_price_minor, "
        f"CASE WHEN pi.id IS NULL THEN 'base' ELSE 'list' END AS source {join}{clause} "
        "ORDER BY i.name COLLATE NOCASE ASC, i.id ASC LIMIT ? OFFSET ?",
        [price_list_id, *params, limit, offset])
    return {"data": rows, "total": int((total_row or {}).get("n") or 0), "limit": limit, "offset": offset}


async def _in_chunks(db: TursoPipelineClient, org_id: int, select: str, column_sql: str, values: list[Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for start in range(0, len(values), 200):
        chunk = values[start:start + 200]
        marks = ", ".join("?" for _ in chunk)
        rows += await db.query(f"{select} AND {column_sql} IN ({marks})", [org_id, *chunk])
    return rows


async def update_price_list_items(db: TursoPipelineClient, org_id: int, price_list_id: int, payload: PriceListItemsPayload) -> dict[str, Any]:
    """Validate (always) and, unless `dry_run`, upsert a batch of prices in one atomic unit of work. With any row error and `dry_run`
    false nothing is written and a 422 carries the report."""
    current = await _fetch(db, org_id, price_list_id)
    if current["archived_at"] is not None:
        raise HTTPException(status_code=409, detail=ARCHIVED_LIST_READONLY)

    errors: list[dict[str, Any]] = []
    parsed: list[PriceListRow | None] = []
    for index, raw in enumerate(payload.rows):
        try:
            row = PriceListRow.model_validate(raw)
        except ValidationError as exc:
            parsed.append(None)
            errors += _row_errors(index, exc)
            continue
        if row.item_id is None and row.sku is None:
            errors.append({"index": index, "field": "item_id", "message": "Give an item_id or a sku"})
            parsed.append(None)
        elif row.item_id is not None and row.sku is not None:
            errors.append({"index": index, "field": "sku", "message": "Give either item_id or sku, not both"})
            parsed.append(None)
        else:
            parsed.append(row)

    valid = [r for r in parsed if r is not None]
    select = "SELECT id, sku, archived_at FROM items WHERE org_id = ?"
    by_id = {int(r["id"]): r for r in await _in_chunks(db, org_id, select, "id", sorted({r.item_id for r in valid if r.item_id is not None}))}
    by_sku = {_fold(str(r["sku"])): r for r in await _in_chunks(
        db, org_id, select, "sku COLLATE NOCASE", sorted({r.sku for r in valid if r.sku is not None}))}
    matched = sorted({int(r["id"]) for r in (*by_id.values(), *by_sku.values())})
    overrides = {int(r["item_id"]): int(r["price_minor"]) for r in await _in_chunks(
        db, org_id, "SELECT item_id, price_minor FROM price_list_items WHERE org_id = ? AND price_list_id = %d" % price_list_id,
        "item_id", matched)}

    seen: dict[int, int] = {}
    plan: list[tuple[str, int | None, int | None]] = []                 # per row: (action, item id, price)
    for index, row in enumerate(parsed):
        if row is None:
            plan.append(("error", None, None))
            continue
        field = "item_id" if row.item_id is not None else "sku"
        item = by_id.get(row.item_id) if row.item_id is not None else by_sku.get(_fold(row.sku or ""))
        if item is None:
            errors.append({"index": index, "field": field, "message": "Unknown item" if field == "item_id" else "Unknown SKU"})
            plan.append(("error", None, None))
            continue
        item_id = int(item["id"])
        if item_id in seen:
            errors.append({"index": index, "field": field, "message": f"Duplicate row for this item (also row {seen[item_id]})"})
            plan.append(("error", item_id, None))
            continue
        seen[item_id] = index
        existing = overrides.get(item_id)
        if row.price_minor is None:
            plan.append(("unchanged" if existing is None else "remove", item_id, None))
        elif item["archived_at"] is not None:
            errors.append({"index": index, "field": field, "message": "Item is archived"})
            plan.append(("error", item_id, None))
        elif existing is None:
            plan.append(("create", item_id, row.price_minor))
        else:
            plan.append(("unchanged" if existing == row.price_minor else "update", item_id, row.price_minor))

    errors.sort(key=lambda e: e["index"])
    counts = {"create": 0, "update": 0, "remove": 0, "unchanged": 0}
    for action, _, _ in plan:
        if action in counts:
            counts[action] += 1
    report = {"dry_run": payload.dry_run, "created": counts["create"], "updated": counts["update"], "removed": counts["remove"],
              "unchanged": counts["unchanged"], "errors": errors,
              "results": [{"index": i, "action": action, "item_id": item_id} for i, (action, item_id, _) in enumerate(plan)]}
    if payload.dry_run:
        return report
    if errors:
        raise HTTPException(status_code=422, detail={**report, "dry_run": False})

    uow = UnitOfWork(db, org_id)
    for action, item_id, price in plan:
        if action in ("create", "update"):
            uow.add("INSERT INTO price_list_items (org_id, price_list_id, item_id, price_minor) VALUES (?, ?, ?, ?) "
                    "ON CONFLICT(org_id, price_list_id, item_id) DO UPDATE SET price_minor = excluded.price_minor, updated_at = datetime('now')",
                    [org_id, price_list_id, item_id, price])
        elif action == "remove":
            uow.add("DELETE FROM price_list_items WHERE org_id = ? AND price_list_id = ? AND item_id = ?", [org_id, price_list_id, item_id])
    if counts["create"] or counts["update"] or counts["remove"]:
        uow.add("UPDATE price_lists SET updated_at = datetime('now') WHERE id = ? AND org_id = ?", [price_list_id, org_id])
    uow.event("price_list.items_updated", entity_type="price_lists", entity_id=price_list_id,
              payload={"created": counts["create"], "updated": counts["update"], "removed": counts["remove"],
                       "unchanged": counts["unchanged"], "rows": len(plan)})
    await uow.commit(atomic=True)
    return report | {"dry_run": False}


# ----------------------------------------------------------------------------- customers

def _assignment(row: dict[str, Any]) -> dict[str, Any]:
    return {"client_id": int(row["client_id"]), "client_name": row["client_name"],
            "price_list_id": int(row["price_list_id"]) if row.get("price_list_id") is not None else None,
            "price_list_name": row.get("price_list_name"), "price_list_archived": row.get("price_list_archived_at") is not None}


_ASSIGNMENT_SELECT = (
    "SELECT c.id AS client_id, c.name AS client_name, c.price_list_id AS price_list_id, p.name AS price_list_name, "
    "p.archived_at AS price_list_archived_at FROM clients c "
    "LEFT JOIN price_lists p ON p.org_id = c.org_id AND p.id = c.price_list_id"
)


async def _fetch_assignment(db: TursoPipelineClient, org_id: int, client_id: int) -> dict[str, Any]:
    row = await db.one(f"{_ASSIGNMENT_SELECT} WHERE c.org_id = ? AND c.id = ?", [org_id, client_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    return _assignment(row)


async def list_assignments(
    db: TursoPipelineClient, org_id: int, *, client_id: int | None = None, price_list_id: int | None = None, q: str | None = None,
    limit: int = PAGE_DEFAULT, offset: int = 0,
) -> dict[str, Any]:
    """Customers and their default price list. Without `client_id` only customers that have a list are returned; with it, that
    one customer is returned even when it has none (`price_list_id: null`)."""
    where = ["c.org_id = ?"]
    params: list[Any] = [org_id]
    if client_id is not None:
        await domain.verify_child(db, org_id, "clients", client_id)
        where.append("c.id = ?")
        params.append(client_id)
    else:
        where.append("c.price_list_id IS NOT NULL")
    if price_list_id is not None:
        await domain.verify_child(db, org_id, "price_lists", price_list_id)
        where.append("c.price_list_id = ?")
        params.append(price_list_id)
    if q and q.strip():
        where.append("c.name LIKE ? ESCAPE '\\'")
        params.append(_like_pattern(q.strip()))
    clause = " WHERE " + " AND ".join(where)
    total_row = await db.one(f"SELECT COUNT(*) AS n FROM clients c{clause}", params)
    rows = await db.query(f"{_ASSIGNMENT_SELECT}{clause} ORDER BY c.name COLLATE NOCASE ASC, c.id ASC LIMIT ? OFFSET ?", [*params, limit, offset])
    return {"data": [_assignment(r) for r in rows], "total": int((total_row or {}).get("n") or 0), "limit": limit, "offset": offset}


async def assign_customer_price_list(db: TursoPipelineClient, org_id: int, client_id: int, price_list_id: int | None) -> dict[str, Any]:
    """Set (or, with null, clear) a customer's default price list. Both ids must belong to the org; an archived list cannot be set."""
    client = await domain.verify_child(db, org_id, "clients", client_id)
    if price_list_id is not None:
        target = await domain.verify_child(db, org_id, "price_lists", price_list_id)
        if target["archived_at"] is not None:
            raise HTTPException(status_code=409, detail=ARCHIVED_LIST_NOT_ASSIGNABLE)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE clients SET price_list_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?", [price_list_id, org_id, client_id])
    uow.event("price_list.customer_assigned", entity_type="clients", entity_id=client_id,
              payload={"price_list_id": price_list_id, "previous_price_list_id": client.get("price_list_id")})
    await uow.commit()
    return await _fetch_assignment(db, org_id, client_id)


# ----------------------------------------------------------------------------- price resolution

async def resolve_price_list_id(
    db: TursoPipelineClient, org_id: int, *, price_list_id: int | None = None, client_id: int | None = None,
) -> int | None:
    """The active price list to price with, or None for base prices. An explicit `price_list_id` wins over the customer's default
    (`client_id`); both must belong to the org (404 otherwise). An archived list resolves to None (base prices)."""
    chosen: int | None = None
    if client_id is not None:
        client = await domain.verify_child(db, org_id, "clients", client_id)
        if client.get("price_list_id") is not None:
            chosen = int(client["price_list_id"])
    if price_list_id is not None:
        chosen = int((await domain.verify_child(db, org_id, "price_lists", price_list_id))["id"])
    if chosen is None:
        return None
    active = await db.one("SELECT id FROM price_lists WHERE org_id = ? AND id = ? AND archived_at IS NULL", [org_id, chosen])
    return int(active["id"]) if active else None


async def apply_price_resolution(
    db: TursoPipelineClient, org_id: int, items: list[dict[str, Any]], *, price_list_id: int | None = None, client_id: int | None = None,
) -> list[dict[str, Any]]:
    """Add `effective_price_minor`, `price_source` ('list'|'base') and `price_list_id` (the list actually used, or null) to each item
    in place. Only called when the caller asked for resolution; plain item responses never carry these keys."""
    resolved = await resolve_price_list_id(db, org_id, price_list_id=price_list_id, client_id=client_id)
    overrides: dict[int, int] = {}
    if resolved is not None and items:
        item_ids = [int(item["id"]) for item in items]
        for start in range(0, len(item_ids), 200):
            chunk = item_ids[start:start + 200]
            marks = ", ".join("?" for _ in chunk)
            for row in await db.query(
                f"SELECT item_id, price_minor FROM price_list_items WHERE org_id = ? AND price_list_id = ? AND item_id IN ({marks})",
                [org_id, resolved, *chunk],
            ):
                overrides[int(row["item_id"])] = int(row["price_minor"])
    for item in items:
        override = overrides.get(int(item["id"]))
        item["effective_price_minor"] = override if override is not None else item["price_minor"]
        item["price_source"] = "list" if override is not None else "base"
        item["price_list_id"] = resolved
    return items
