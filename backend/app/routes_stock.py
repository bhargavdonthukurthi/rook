"""Routes for the retail 'stock' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import Field, field_validator

from . import domain
from .context import OrgContext, current_user, db_for, org_context
from .events import Latest, UnitOfWork
from .idempotency import IdempotentRoute
from .schemas import APIModel

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

STOCK_MODULES = ("inventory", "price_book")
MOVEMENT_REASONS = ("opening", "purchase", "sale", "return", "adjustment", "void_restore")
MAX_MILLI = 1_000_000_000_000  # a thousand million units: keeps sums far from the 64-bit limit

_MOVEMENT_SELECT = (
    "SELECT m.id, m.item_id, i.name AS item_name, m.quantity_milli, m.reason, m.reference_type, m.reference_id, "
    "m.unit_cost_minor, m.note, m.movement_date, m.created_by_user_id, m.created_at "
    "FROM stock_movements m JOIN items i ON i.id = m.item_id AND i.org_id = m.org_id"
)


def _check_date(value: str, label: str) -> str:
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"{label} must be a date in YYYY-MM-DD format") from None
    if parsed.isoformat() != value:
        raise HTTPException(status_code=422, detail=f"{label} must be a date in YYYY-MM-DD format")
    return value


class StockMovementPayload(APIModel):
    item_id: int = Field(gt=0)
    quantity_milli: int = Field(ge=-MAX_MILLI, le=MAX_MILLI)
    reason: Literal["opening", "purchase", "adjustment", "return"]
    unit_cost_minor: int | None = Field(default=None, ge=0)
    note: str = Field(default="", max_length=500)
    movement_date: str | None = None

    @field_validator("quantity_milli")
    @classmethod
    def _non_zero(cls, value: int) -> int:
        if value == 0:
            raise ValueError("quantity_milli cannot be zero")
        return value

    @field_validator("note")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()

    @field_validator("movement_date")
    @classmethod
    def _valid_date(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError
        except ValueError:
            raise ValueError("movement_date must be a date in YYYY-MM-DD format") from None
        return value


@router.get("/api/v1/organizations/{org_id}/stock-movements", tags=["inventory"])
async def list_stock_movements(
    org_id: int, request: Request,
    item_id: int | None = None, reason: str | None = None, date_from: str | None = None, date_to: str | None = None,
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=STOCK_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    if reason is not None and reason not in MOVEMENT_REASONS:
        raise HTTPException(status_code=422, detail=f"reason must be one of {', '.join(MOVEMENT_REASONS)}")
    where, args = ["m.org_id = ?"], [org_id]
    if item_id is not None:
        where.append("m.item_id = ?")
        args.append(item_id)
    if reason is not None:
        where.append("m.reason = ?")
        args.append(reason)
    if date_from:
        where.append("m.movement_date >= ?")
        args.append(_check_date(date_from, "date_from"))
    if date_to:
        where.append("m.movement_date <= ?")
        args.append(_check_date(date_to, "date_to"))
    condition = " AND ".join(where)
    db = db_for(request)
    total = await db.one(f"SELECT COUNT(*) AS n FROM stock_movements m WHERE {condition}", args)
    rows = await db.query(
        f"{_MOVEMENT_SELECT} WHERE {condition} ORDER BY m.movement_date DESC, m.id DESC LIMIT ? OFFSET ?", [*args, limit, offset])
    return {"data": rows, "total": int((total or {}).get("n") or 0), "limit": limit, "offset": offset}


@router.post("/api/v1/organizations/{org_id}/stock-movements", tags=["inventory"])
async def record_stock_movement(
    org_id: int, payload: StockMovementPayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=STOCK_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    db = db_for(request)
    item = await domain.verify_child(db, org_id, "items", payload.item_id)
    if not int(item.get("track_stock") or 0):
        raise HTTPException(status_code=422, detail="This item does not track stock; turn on stock tracking for it first")
    movement_date = payload.movement_date or datetime.now(UTC).date().isoformat()
    uow = UnitOfWork(db, org_id)
    uow.add(
        "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, reference_type, reference_id, unit_cost_minor, note, "
        "movement_date, created_by_user_id) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)",
        [org_id, payload.item_id, payload.quantity_milli, payload.reason, payload.unit_cost_minor, payload.note, movement_date,
         user["id"]])
    uow.event("stock.adjusted", entity_type="stock_movements", entity_id=Latest("stock_movements"),
              payload={"item_id": payload.item_id, "quantity_milli": payload.quantity_milli, "reason": payload.reason})
    results = await uow.commit()
    row = await db.one(f"{_MOVEMENT_SELECT} WHERE m.org_id = ? AND m.id = ?", [org_id, int(results[0].last_insert_id)])
    return row or {}


@router.get("/api/v1/organizations/{org_id}/stock/summary", tags=["inventory"])
async def stock_summary(
    org_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=STOCK_MODULES, strict_modules=True)),
) -> dict[str, int]:
    rows = await db_for(request).query(
        "SELECT i.id, i.cost_price_minor, i.reorder_level_milli, COALESCE(SUM(m.quantity_milli), 0) AS on_hand "
        "FROM items i LEFT JOIN stock_movements m ON m.org_id = i.org_id AND m.item_id = i.id "
        "WHERE i.org_id = ? AND i.track_stock = 1 AND i.archived_at IS NULL GROUP BY i.id", [org_id])
    low = negative = value = 0
    for row in rows:
        on_hand = int(row["on_hand"])
        reorder = row.get("reorder_level_milli")
        if reorder is not None and on_hand <= int(reorder):
            low += 1
        if on_hand < 0:
            negative += 1
        cost = row.get("cost_price_minor")
        if cost is not None and on_hand > 0:
            value += (on_hand * int(cost) + 500) // 1000   # quantity is thousandths: round half up
    return {"tracked_items": len(rows), "low_stock_count": low, "negative_count": negative, "stock_value_minor": value}
