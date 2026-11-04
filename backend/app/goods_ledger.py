"""Goods held for customers (retail `goods_ledger` module; docs/retail-api-contract.md, section goods_ledger).

One table, ``goods_ledger_entries``. An IN row is a holding (the shop received goods for a customer). An OUT row is a
release and points at its IN through ``parent_entry_id``. Released / held quantities and the status are derived, never
stored. Every query is scoped by ``org_id``; every write commits together with its event in one ``UnitOfWork``.
"""
from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import HTTPException
from pydantic import Field, StrictInt, field_validator

from .customer_accounts import check_counter_date
from .domain import verify_child
from .events import Latest, UnitOfWork
from .org_time import today_for_org
from .schemas import APIModel
from .turso import TursoPipelineClient

TABLE = "goods_ledger_entries"
MAX_MILLI = 10**12  # 1 billion units at 3 decimals; keeps sums far inside a 64-bit integer


def _clean_date(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        return date.fromisoformat(value.strip()).isoformat()
    except ValueError as exc:
        raise ValueError("must be a date in YYYY-MM-DD format") from exc


class _GoodsBase(APIModel):
    # Strings are trimmed before the length checks run.
    model_config = {**APIModel.model_config, "str_strip_whitespace": True}


class GoodsReceiptPayload(_GoodsBase):
    client_id: int
    description: str = Field(min_length=1, max_length=300)
    quantity_milli: StrictInt = Field(gt=0, le=MAX_MILLI)
    unit: str = Field(default="", max_length=30)
    entry_date: str | None = None
    ticket_ref: str = Field(default="", max_length=100)
    note: str = Field(default="", max_length=1000)

    @field_validator("entry_date")
    @classmethod
    def _date(cls, value: str | None) -> str | None:
        return _clean_date(value)


class GoodsReleasePayload(_GoodsBase):
    quantity_milli: StrictInt = Field(gt=0, le=MAX_MILLI)
    entry_date: str | None = None
    note: str = Field(default="", max_length=1000)

    @field_validator("entry_date")
    @classmethod
    def _date(cls, value: str | None) -> str | None:
        return _clean_date(value)


class GoodsUpdatePayload(_GoodsBase):
    description: str | None = Field(default=None, min_length=1, max_length=300)
    unit: str | None = Field(default=None, max_length=30)
    ticket_ref: str | None = Field(default=None, max_length=100)
    note: str | None = Field(default=None, max_length=1000)


# ----------------------------------------------------------------------------- reads

_RELEASED_SQL = (
    "COALESCE((SELECT SUM(o.quantity_milli) FROM goods_ledger_entries o "
    "WHERE o.org_id = g.org_id AND o.parent_entry_id = g.id AND o.direction = 'OUT'), 0)"
)
_HOLDING_SELECT = (
    "SELECT g.id, g.client_id, COALESCE(c.name, '') AS client_name, g.description, g.quantity_milli, g.unit, g.entry_date, "
    f"g.ticket_ref, g.note, g.created_at, {_RELEASED_SQL} AS released_milli "
    "FROM goods_ledger_entries g LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id"
)


def _release(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]), "parent_entry_id": int(row["parent_entry_id"]), "quantity_milli": int(row["quantity_milli"]),
        "entry_date": row["entry_date"], "note": row["note"], "created_at": row["created_at"],
    }


def _holding(row: dict[str, Any], releases: list[dict[str, Any]]) -> dict[str, Any]:
    quantity, released = int(row["quantity_milli"]), int(row["released_milli"] or 0)
    held = quantity - released
    status = "released" if held <= 0 else ("partially_released" if released > 0 else "held")
    return {
        "id": int(row["id"]), "client_id": int(row["client_id"]), "client_name": row["client_name"], "direction": "IN",
        "description": row["description"], "quantity_milli": quantity, "unit": row["unit"], "entry_date": row["entry_date"],
        "ticket_ref": row["ticket_ref"], "note": row["note"], "released_milli": released, "held_milli": held,
        "status": status, "releases": releases, "created_at": row["created_at"],
    }


async def _releases_by_parent(db: TursoPipelineClient, org_id: int, parent_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    out: dict[int, list[dict[str, Any]]] = {pid: [] for pid in parent_ids}
    if not parent_ids:
        return out
    marks = ", ".join("?" for _ in parent_ids)
    rows = await db.query(
        f"SELECT id, parent_entry_id, quantity_milli, entry_date, note, created_at FROM {TABLE} "
        f"WHERE org_id = ? AND direction = 'OUT' AND parent_entry_id IN ({marks}) ORDER BY entry_date ASC, id ASC",
        [org_id, *parent_ids],
    )
    for row in rows:
        out.setdefault(int(row["parent_entry_id"]), []).append(_release(row))
    return out


async def get_holding(db: TursoPipelineClient, org_id: int, entry_id: int) -> dict[str, Any]:
    """One holding (an IN entry of this organization) with its releases; 404 for a release id or another org's id."""
    row = await db.one(_HOLDING_SELECT + " WHERE g.id = ? AND g.org_id = ? AND g.direction = 'IN'", [entry_id, org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    releases = await _releases_by_parent(db, org_id, [entry_id])
    return _holding(row, releases[entry_id])


def _like(value: str) -> str:
    escaped = value.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


async def list_holdings(
    db: TursoPipelineClient, org_id: int, *, client_id: int | None, status: str, q: str | None, limit: int, offset: int,
) -> dict[str, Any]:
    if status not in {"held", "released", "all"}:
        raise HTTPException(status_code=422, detail="status must be one of held, released, all")
    where = ["g.org_id = ?", "g.direction = 'IN'"]
    params: list[Any] = [org_id]
    if client_id is not None:
        where.append("g.client_id = ?")
        params.append(client_id)
    if status == "held":
        where.append(f"g.quantity_milli - {_RELEASED_SQL} > 0")
    elif status == "released":
        where.append(f"g.quantity_milli - {_RELEASED_SQL} <= 0")
    term = (q or "").strip()
    if term:
        pattern = _like(term)
        where.append(
            "(LOWER(g.description) LIKE ? ESCAPE '\\' OR LOWER(g.ticket_ref) LIKE ? ESCAPE '\\' "
            "OR LOWER(g.note) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.name, '')) LIKE ? ESCAPE '\\')"
        )
        params.extend([pattern] * 4)
    clause = " WHERE " + " AND ".join(where)
    total_row = await db.one(
        "SELECT COUNT(*) AS n FROM goods_ledger_entries g LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id" + clause,
        params,
    )
    rows = await db.query(
        _HOLDING_SELECT + clause + " ORDER BY g.entry_date DESC, g.id DESC LIMIT ? OFFSET ?", [*params, limit, offset],
    )
    releases = await _releases_by_parent(db, org_id, [int(r["id"]) for r in rows])
    return {
        "data": [_holding(r, releases[int(r["id"])]) for r in rows],
        "total": int(total_row["n"]) if total_row else 0, "limit": limit, "offset": offset,
    }


async def summary(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    """Per customer: how many holdings are still open and what is held, grouped by description and unit."""
    rows = await db.query(
        _HOLDING_SELECT + f" WHERE g.org_id = ? AND g.direction = 'IN' AND g.quantity_milli - {_RELEASED_SQL} > 0 "
        "ORDER BY g.entry_date ASC, g.id ASC",
        [org_id],
    )
    clients: dict[int, dict[str, Any]] = {}
    for row in rows:
        entry = clients.setdefault(
            int(row["client_id"]),
            {"client_id": int(row["client_id"]), "client_name": row["client_name"], "open_holdings": 0, "held_lines": {}},
        )
        entry["open_holdings"] += 1
        key = (row["description"].strip().lower(), row["unit"].strip().lower())
        line = entry["held_lines"].setdefault(key, {"description": row["description"], "unit": row["unit"], "held_milli": 0})
        line["held_milli"] += int(row["quantity_milli"]) - int(row["released_milli"] or 0)
    data = [{**c, "held_lines": list(c["held_lines"].values())} for c in clients.values()]
    data.sort(key=lambda c: (c["client_name"].lower(), c["client_id"]))
    return {"data": data, "total_open_holdings": sum(c["open_holdings"] for c in data)}


# ----------------------------------------------------------------------------- writes

async def receive(db: TursoPipelineClient, org_id: int, user_id: int, payload: GoodsReceiptPayload) -> dict[str, Any]:
    await verify_child(db, org_id, "clients", payload.client_id)
    entry_date = payload.entry_date or await today_for_org(db, org_id)
    await check_counter_date(db, org_id, entry_date)
    uow = UnitOfWork(db, org_id)
    uow.add(
        f"INSERT INTO {TABLE} (org_id, client_id, direction, description, quantity_milli, unit, entry_date, ticket_ref, note, "
        "created_by_user_id) VALUES (?, ?, 'IN', ?, ?, ?, ?, ?, ?, ?)",
        [org_id, payload.client_id, payload.description, payload.quantity_milli, payload.unit, entry_date,
         payload.ticket_ref, payload.note, user_id],
    )
    uow.event("goods.received", entity_type=TABLE, entity_id=Latest(TABLE), payload={
        "client_id": payload.client_id, "description": payload.description, "quantity_milli": payload.quantity_milli,
        "unit": payload.unit, "ticket_ref": payload.ticket_ref,
    })
    results = await uow.commit()
    return await get_holding(db, org_id, int(results[0].last_insert_id))


async def release(db: TursoPipelineClient, org_id: int, user_id: int, entry_id: int, payload: GoodsReleasePayload) -> dict[str, Any]:
    holding = await get_holding(db, org_id, entry_id)  # 404: unknown, a release row, or another organization's row
    if holding["held_milli"] < payload.quantity_milli:
        raise HTTPException(
            status_code=409, detail=f"Cannot release {payload.quantity_milli}: only {max(holding['held_milli'], 0)} is still held",
        )
    entry_date = payload.entry_date or await today_for_org(db, org_id)
    await check_counter_date(db, org_id, entry_date)
    uow = UnitOfWork(db, org_id)
    # The balance check lives inside the INSERT, so two releases racing for the same stock cannot both pass: the statement
    # inserts nothing (affected_rows == 0) unless the quantity still held at that moment covers the request.
    uow.add(
        f"INSERT INTO {TABLE} (org_id, client_id, direction, parent_entry_id, description, quantity_milli, unit, entry_date, "
        "ticket_ref, note, created_by_user_id) "
        "SELECT g.org_id, g.client_id, 'OUT', g.id, '', ?, g.unit, ?, '', ?, ? "
        "FROM goods_ledger_entries g WHERE g.id = ? AND g.org_id = ? AND g.direction = 'IN' "
        f"AND g.quantity_milli - {_RELEASED_SQL} >= ?",
        [payload.quantity_milli, entry_date, payload.note, user_id, entry_id, org_id, payload.quantity_milli],
    )
    uow.event("goods.released", entity_type=TABLE, entity_id=Latest(TABLE), only_if_last_step_changed=True, payload={
        "parent_entry_id": entry_id, "client_id": holding["client_id"], "quantity_milli": payload.quantity_milli,
    })
    results = await uow.commit()
    if results[0].affected_rows == 0:
        current = await get_holding(db, org_id, entry_id)
        raise HTTPException(
            status_code=409,
            detail=f"Cannot release {payload.quantity_milli}: only {max(current['held_milli'], 0)} is still held",
        )
    return await get_holding(db, org_id, entry_id)


async def update(db: TursoPipelineClient, org_id: int, entry_id: int, payload: GoodsUpdatePayload) -> dict[str, Any]:
    holding = await get_holding(db, org_id, entry_id)
    changes: dict[str, str] = {}
    for field in ("description", "unit", "ticket_ref", "note"):
        value = getattr(payload, field)
        if value is not None and value != holding[field]:
            changes[field] = value
    if not payload.model_fields_set:
        raise HTTPException(status_code=422, detail="Nothing to update")
    locked = bool({"description", "unit"} & changes.keys())
    if locked and holding["releases"]:
        raise HTTPException(status_code=409, detail="Description and unit cannot change once goods have been released")
    if not changes:
        return holding
    sets = ", ".join(f"{name} = ?" for name in changes)
    # Changing description/unit also re-checks, inside the statement, that nothing was released in the meantime.
    guard = " AND NOT EXISTS (SELECT 1 FROM goods_ledger_entries o WHERE o.org_id = ? AND o.parent_entry_id = ?)" if locked else ""
    params: list[Any] = [*changes.values(), entry_id, org_id, *([org_id, entry_id] if locked else [])]
    uow = UnitOfWork(db, org_id)
    uow.add(
        f"UPDATE {TABLE} SET {sets}, updated_at = datetime('now') WHERE id = ? AND org_id = ? AND direction = 'IN'{guard}", params,
    )
    uow.event("goods.updated", entity_type=TABLE, entity_id=entry_id, only_if_last_step_changed=True,
              payload={"fields": sorted(changes)})
    results = await uow.commit()
    if results[0].affected_rows == 0:
        raise HTTPException(status_code=409, detail="Description and unit cannot change once goods have been released")
    return await get_holding(db, org_id, entry_id)


async def delete(db: TursoPipelineClient, org_id: int, entry_id: int) -> None:
    row = await verify_child(db, org_id, "goods_ledger_entries", entry_id)
    uow = UnitOfWork(db, org_id)
    if row["direction"] == "OUT":
        uow.add(f"DELETE FROM {TABLE} WHERE id = ? AND org_id = ? AND direction = 'OUT'", [entry_id, org_id])
        payload = {"direction": "OUT", "parent_entry_id": row["parent_entry_id"], "client_id": row["client_id"],
                   "quantity_milli": row["quantity_milli"]}
    else:
        # A holding can only go while it has no releases; the check is part of the statement so a release arriving
        # between the read and the delete cannot orphan itself.
        uow.add(
            f"DELETE FROM {TABLE} WHERE id = ? AND org_id = ? AND direction = 'IN' "
            "AND NOT EXISTS (SELECT 1 FROM goods_ledger_entries o WHERE o.org_id = ? AND o.parent_entry_id = ?)",
            [entry_id, org_id, org_id, entry_id],
        )
        payload = {"direction": "IN", "client_id": row["client_id"], "description": row["description"],
                   "quantity_milli": row["quantity_milli"]}
    uow.event("goods.deleted", entity_type=TABLE, entity_id=entry_id, only_if_last_step_changed=True, payload=payload)
    results = await uow.commit()
    if results[0].affected_rows == 0:
        raise HTTPException(status_code=409, detail="Goods that have releases cannot be deleted; delete the releases first")
