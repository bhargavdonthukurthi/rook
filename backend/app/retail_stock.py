"""Stock hooks shared by customer-account sales and invoices (retail inventory module).

The three `stage_*` functions only append statements and an event to the caller's UnitOfWork: nothing is written until the
caller commits, so the movements commit (or fail) together with the document that caused them.

Rules (docs/retail-api-contract.md and the approved plan):
- Do nothing unless the `inventory` module is enabled for the org (checked against org_modules, never raising).
- Only items with `track_stock = 1` that belong to `org_id` move stock. Lines without an `item_id`, with an item from another
  org, or with an untracked item are ignored.
- One movement per item per document (lines for the same item are summed). Quantities are milli (round(q * 1000)); a tracked
  line with more than 3 decimals is a 422.
- The reference is either a known id or a lookup `(SELECT id FROM {table} WHERE org_id = ? AND {column} = ? [AND extra = ?]
  ORDER BY id DESC LIMIT 1)` resolved inside the same batch for a row inserted in the same unit of work. The lookup form is
  `INSERT ... SELECT ... FROM (subselect)`, so a reference that does not resolve inserts nothing rather than an unprotected
  NULL-reference row. Never LAST_INSERT: it only points at the first insert of the unit of work.
- The partial unique index uq_stock_movements_ref (org_id, reference_type, reference_id, item_id, reason) stops a double
  deduction or double restore: movements are `INSERT OR IGNORE`, so a repeated call is a no-op instead of an error.
- Voiding restores from the movements that were actually recorded (not from current lines, not from the module flag) and
  skips when `void_restore` rows already exist for the reference.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from fastapi import HTTPException

from .events import Latest, UnitOfWork
from .turso import TursoPipelineClient

REFERENCE_TABLES = frozenset({"documents", "account_entries"})
_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_INSERT_COLUMNS = ("(org_id, item_id, quantity_milli, reason, reference_type, reference_id, "
                   "unit_cost_minor, note, movement_date, created_by_user_id)")


@dataclass(frozen=True)
class StockReference:
    """The document a movement belongs to: a known id, or a lookup resolved inside the same batch for a row that is
    inserted in the same unit of work, as `(SELECT id FROM {table} WHERE org_id = ? AND {column} = ?)`.

    `where` adds extra equality filters to the lookup (e.g. `(("kind", "invoice"),)`) when the column alone is not unique."""

    type: str  # "account_entry" or "document"
    id: int | None = None
    lookup: tuple[str, str, Any] | None = None  # (table, column, value)
    where: tuple[tuple[str, Any], ...] = ()


def _lookup_parts(reference: StockReference) -> tuple[str, str, list[Any]]:
    """For a lookup reference: (table, `col = ? AND ...` conditions, their argument values). Table and columns are whitelisted."""
    assert reference.lookup is not None
    table, column, value = reference.lookup
    filters = [(column, value), *reference.where]
    if table not in REFERENCE_TABLES or not all(_IDENTIFIER.match(name) for name, _ in filters):
        raise ValueError(f"Unsupported stock reference lookup {reference.lookup!r}")
    conditions = " AND ".join(f"{name} = ?" for name, _ in filters)
    return table, conditions, [val for _, val in filters]


async def _resolve_reference_id(db: TursoPipelineClient, org_id: int, reference: StockReference) -> int | None:
    if reference.id is not None:
        return int(reference.id)
    if reference.lookup is None:
        return None
    table, conditions, values = _lookup_parts(reference)
    row = await db.one(f"SELECT id FROM {table} WHERE org_id = ? AND {conditions} ORDER BY id DESC LIMIT 1", [org_id, *values])
    return int(row["id"]) if row else None


def inventory_entitled(plan_id: str | None) -> bool:
    """Whether the organization's plan includes the inventory module. The one rule both the item routes and the stock hooks use."""
    from . import domain      # imported late: domain imports this module
    return "inventory" in (domain.entitled_modules(str(plan_id or "")) | domain.BASE_MODULE_IDS)


async def inventory_enabled(db: TursoPipelineClient, org_id: int) -> bool:
    """The inventory module is switched on for the org AND in its plan (the same rule as `routes_items._inventory_on`)."""
    row = await db.one(
        "SELECT o.plan_id AS plan_id FROM org_modules m JOIN orgs o ON o.id = m.org_id "
        "WHERE m.org_id = ? AND m.module_id = 'inventory' AND m.enabled = 1", [org_id])
    return row is not None and inventory_entitled(row["plan_id"])


MAX_QUANTITY = Decimal(10**9)
_MILLI_TOLERANCE = Decimal("0.000001")     # absorbs float noise in the sent number, never a real 4th decimal place


def quantity_to_milli(quantity: Any) -> int:
    """Decimal line quantity to integer thousandths. More than 3 decimals is a 422 (never silently rounded); the quantity must be
    finite and at most 10^9 in size. Done in Decimal on the number's shortest text form, so large quantities do not lose precision."""
    try:
        if isinstance(quantity, bool):
            raise InvalidOperation
        exact = Decimal(str(quantity))
    except (TypeError, ValueError, InvalidOperation):
        raise HTTPException(status_code=422, detail="Quantity must be a number") from None
    if not exact.is_finite():
        raise HTTPException(status_code=422, detail="Quantity must be a finite number")
    if abs(exact) > MAX_QUANTITY:
        raise HTTPException(status_code=422, detail="Quantity is out of range")
    scaled = exact * 1000
    milli = scaled.to_integral_value(rounding=ROUND_HALF_UP)
    if abs(scaled - milli) > _MILLI_TOLERANCE:
        raise HTTPException(status_code=422, detail="Quantity of a stock-tracked item can have at most 3 decimal places")
    return int(milli)


async def _tracked_totals(db: TursoPipelineClient, org_id: int, lines: list[dict[str, Any]]) -> dict[int, int]:
    """Summed milli quantity per tracked item of this org (first-seen order), or {} when inventory is off or nothing applies."""
    wanted: list[tuple[int, Any]] = []
    for line in lines:
        raw = line.get("item_id")
        if raw is None or isinstance(raw, bool):
            continue
        try:
            wanted.append((int(raw), line.get("quantity")))
        except (TypeError, ValueError):
            continue
    if not wanted or not await inventory_enabled(db, org_id):
        return {}
    ids = sorted({item_id for item_id, _ in wanted})
    rows = await db.query(
        f"SELECT id FROM items WHERE org_id = ? AND track_stock = 1 AND id IN ({', '.join('?' * len(ids))})", [org_id, *ids])
    tracked = {int(row["id"]) for row in rows}
    totals: dict[int, int] = {}
    for item_id, quantity in wanted:
        if item_id in tracked:
            totals[item_id] = totals.get(item_id, 0) + quantity_to_milli(quantity)
    return totals


def _stage_movement(
    uow: UnitOfWork, org_id: int, *, item_id: int, quantity_milli: int, reason: str, reference: StockReference,
    reference_id: int | None, movement_date: str, user_id: int | None,
) -> None:
    if reference_id is not None or reference.lookup is None:
        uow.add(
            f"INSERT OR IGNORE INTO stock_movements {_INSERT_COLUMNS} VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?, ?)",
            [org_id, item_id, quantity_milli, reason, reference.type, reference_id, movement_date, user_id])
        return
    table, conditions, values = _lookup_parts(reference)
    uow.add(
        f"INSERT OR IGNORE INTO stock_movements {_INSERT_COLUMNS} "
        f"SELECT ?, ?, ?, ?, ?, r.id, NULL, '', ?, ? "
        f"FROM (SELECT id FROM {table} WHERE org_id = ? AND {conditions} ORDER BY id DESC LIMIT 1) r",
        [org_id, item_id, quantity_milli, reason, reference.type, movement_date, user_id, org_id, *values])


def _stage_event(uow: UnitOfWork, event_type: str, reference: StockReference, reference_id: int | None,
                 moved: dict[int, int], *, guarded: bool = False) -> None:
    uow.event(event_type, entity_type="stock_movements", entity_id=Latest("stock_movements"), payload={
        "reference_type": reference.type, "reference_id": reference_id,
        "items": [{"item_id": item_id, "quantity_milli": quantity} for item_id, quantity in moved.items()],
    }, only_if_last_step_changed=guarded)


async def _stage_lines(
    uow: UnitOfWork, db: TursoPipelineClient, org_id: int, *, reference: StockReference, lines: list[dict[str, Any]],
    movement_date: str, user_id: int | None, sign: int, reason: str, event_type: str,
) -> None:
    totals = await _tracked_totals(db, org_id, lines)
    moved = {item_id: sign * quantity for item_id, quantity in totals.items() if quantity != 0}
    if not moved:
        return
    reference_id = reference.id
    for item_id, quantity_milli in moved.items():
        _stage_movement(uow, org_id, item_id=item_id, quantity_milli=quantity_milli, reason=reason, reference=reference,
                        reference_id=reference_id, movement_date=movement_date, user_id=user_id)
    _stage_event(uow, event_type, reference, reference_id, moved)


async def stage_sale_deduction(
    uow: UnitOfWork,
    db: TursoPipelineClient,
    org_id: int,
    *,
    reference: StockReference,
    lines: list[dict[str, Any]],
    movement_date: str,
    user_id: int | None,
) -> None:
    """Deduct stock for sold lines. Each line is `{"item_id": int | None, "quantity": float}` (quantity is the decimal
    line quantity). Reason `sale`, negative quantity. Emits `stock.deducted` once when anything moved."""
    await _stage_lines(uow, db, org_id, reference=reference, lines=lines, movement_date=movement_date, user_id=user_id,
                       sign=-1, reason="sale", event_type="stock.deducted")


async def stage_return_restock(
    uow: UnitOfWork,
    db: TursoPipelineClient,
    org_id: int,
    *,
    reference: StockReference,
    lines: list[dict[str, Any]],
    movement_date: str,
    user_id: int | None,
) -> None:
    """Put returned lines back into stock. Same line shape as a sale; reason `return`, positive quantity.
    Emits `stock.restored` when anything moved."""
    await _stage_lines(uow, db, org_id, reference=reference, lines=lines, movement_date=movement_date, user_id=user_id,
                       sign=1, reason="return", event_type="stock.restored")


async def stage_void_restore(
    uow: UnitOfWork,
    db: TursoPipelineClient,
    org_id: int,
    *,
    reference: StockReference,
    movement_date: str,
    user_id: int | None,
    only_if_last_step_changed: bool = False,
) -> None:
    """Reverse every movement recorded for this document (sale and return alike) with reason `void_restore` and the
    opposite sign (one row per item: the net of its sale and return rows). Emits `stock.restored` when anything moved. Safe
    to call when nothing was recorded, and a second call after a restore is a no-op. With `only_if_last_step_changed` the event is
    written only when the unit of work's last step changed a row (the caller's guarded void), so a concurrent double void adds no
    second `stock.restored` event."""
    reference_id = await _resolve_reference_id(db, org_id, reference)
    if reference_id is None:
        return
    rows = await db.query(
        "SELECT item_id, reason, quantity_milli FROM stock_movements WHERE org_id = ? AND reference_type = ? AND reference_id = ? "
        "ORDER BY id", [org_id, reference.type, reference_id])
    if any(row["reason"] == "void_restore" for row in rows):
        return
    net: dict[int, int] = {}
    for row in rows:
        if row["reason"] in ("sale", "return"):
            net[int(row["item_id"])] = net.get(int(row["item_id"]), 0) + int(row["quantity_milli"])
    moved = {item_id: -quantity for item_id, quantity in net.items() if quantity != 0}
    if not moved:
        return
    known = StockReference(reference.type, id=reference_id)
    for item_id, quantity_milli in moved.items():
        _stage_movement(uow, org_id, item_id=item_id, quantity_milli=quantity_milli, reason="void_restore", reference=known,
                        reference_id=reference_id, movement_date=movement_date, user_id=user_id)
    _stage_event(uow, "stock.restored", known, reference_id, moved, guarded=only_if_last_step_changed)
