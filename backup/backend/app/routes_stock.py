"""Routes for the retail 'stock' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import Field, field_validator, model_validator

from . import domain
from .context import OrgContext, current_user, db_for, org_context
from .events import Latest, UnitOfWork
from .idempotency import IdempotentRoute
from .org_time import today_for_org
from .schemas import APIModel

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

STOCK_MODULES = ("inventory", "price_book")
MOVEMENT_REASONS = ("opening", "purchase", "sale", "return", "adjustment", "void_restore")
MAX_MILLI = 1_000_000_000_000  # a thousand million units: keeps sums far from the 64-bit limit
MAX_UNIT_COST_MINOR = 10**13
# Reasons that can only add stock (a purchase of negative quantity is a typo, not a purchase); `adjustment` may go either way.
POSITIVE_ONLY_REASONS = ("opening", "purchase", "return")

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
    unit_cost_minor: int | None = Field(default=None, ge=0, le=MAX_UNIT_COST_MINOR)
    note: str = Field(default="", max_length=500)
    movement_date: str | None = None

    @model_validator(mode="after")
    def _sign_matches_reason(self) -> "StockMovementPayload":
        if self.reason in POSITIVE_ONLY_REASONS and self.quantity_milli < 0:
            raise ValueError(f"a {self.reason} must add stock (a positive quantity); use an adjustment to take stock out")
        return self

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
    ctx: OrgContext = Depends(org_context(roles=domain.RETAIL_READ_ROLES, modules=STOCK_MODULES, strict_modules=True)),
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
    if not domain.can_see_cost(ctx.role):
        for row in rows:
            row["unit_cost_minor"] = None       # what stock cost is hidden from the cashier and the viewer (the key stays, null)
    return {"data": rows, "total": int((total or {}).get("n") or 0), "limit": limit, "offset": offset}


@router.post("/api/v1/organizations/{org_id}/stock-movements", tags=["inventory"])
async def record_stock_movement(
    org_id: int, payload: StockMovementPayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=STOCK_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    if payload.reason == "adjustment" and ctx.role not in domain.MANAGE_ROLES:
        raise HTTPException(status_code=403, detail="Only an owner or admin can record a stock adjustment")
    db = db_for(request)
    item = await domain.verify_child(db, org_id, "items", payload.item_id)
    if not int(item.get("track_stock") or 0):
        raise HTTPException(status_code=422, detail="This item does not track stock; turn on stock tracking for it first")
    movement_date = payload.movement_date or await today_for_org(db, org_id)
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
    ctx: OrgContext = Depends(org_context(roles=domain.RETAIL_READ_ROLES, modules=STOCK_MODULES, strict_modules=True)),
) -> dict[str, int | None]:
    # One aggregate query (a single result row, whatever the number of items): per-item on-hand first, then counts and value.
    row = await db_for(request).one(
        "WITH s AS (SELECT i.cost_price_minor AS cost, i.reorder_level_milli AS reorder, i.archived_at IS NOT NULL AS archived, "
        "COALESCE(SUM(m.quantity_milli), 0) AS on_hand FROM items i "
        "LEFT JOIN stock_movements m ON m.org_id = i.org_id AND m.item_id = i.id "
        "WHERE i.org_id = ? AND i.track_stock = 1 GROUP BY i.id) "
        "SELECT "
        "COALESCE(SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END), 0) AS tracked_items, "
        "COALESCE(SUM(CASE WHEN archived = 0 AND reorder IS NOT NULL AND on_hand <= reorder THEN 1 ELSE 0 END), 0) AS low_stock_count, "
        "COALESCE(SUM(CASE WHEN archived = 0 AND on_hand < 0 THEN 1 ELSE 0 END), 0) AS negative_count, "
        "COALESCE(SUM(CASE WHEN cost IS NOT NULL AND on_hand > 0 THEN (on_hand * cost + 500) / 1000 ELSE 0 END), 0) AS stock_value_minor, "
        "COALESCE(SUM(CASE WHEN archived = 1 AND cost IS NOT NULL AND on_hand > 0 THEN (on_hand * cost + 500) / 1000 ELSE 0 END), 0) "
        "AS archived_stock_value_minor, "
        "COALESCE(SUM(CASE WHEN archived = 1 AND on_hand > 0 THEN 1 ELSE 0 END), 0) AS archived_items_with_stock "
        "FROM s", [org_id]) or {}
    summary: dict[str, int | None] = {key: int(row.get(key) or 0) for key in (
        "tracked_items", "low_stock_count", "negative_count", "stock_value_minor", "archived_stock_value_minor", "archived_items_with_stock")}
    if not domain.can_see_cost(ctx.role):
        summary["stock_value_minor"] = None             # value is cost based: hidden from the cashier and the viewer (the key stays, null)
        summary["archived_stock_value_minor"] = None
    return summary
