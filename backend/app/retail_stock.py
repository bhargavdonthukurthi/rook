"""Stock hooks shared by customer-account sales and invoices (retail inventory module).

Interface fixed up front so the customer-accounts work and the inventory work can proceed in parallel. The bodies below
are no-ops until the inventory work replaces them; callers must already pass the right arguments.

Rules the real implementation follows (docs/retail-api-contract.md and the approved plan):
- Do nothing unless the `inventory` module is enabled for the org.
- Only items with `track_stock = 1` move stock. Lines without an `item_id`, or with an item from another org, are ignored.
- One movement per item per document (lines for the same item are summed). Quantities are milli (3 decimals); a tracked
  line with more than 3 decimals is a 422.
- Movements are appended to the caller's UnitOfWork, so they commit with the document. The partial unique index on
  stock_movements (org_id, reference_type, reference_id, item_id, reason) stops a double deduction.
- Voiding restores from the movements that were actually recorded (not from current lines, not from the module flag).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .events import UnitOfWork
from .turso import TursoPipelineClient


@dataclass(frozen=True)
class StockReference:
    """The document a movement belongs to: a known id, or a lookup resolved inside the same batch for a row that is
    inserted in the same unit of work, as `(SELECT id FROM {table} WHERE org_id = ? AND {column} = ?)`."""

    type: str  # "account_entry" or "document"
    id: int | None = None
    lookup: tuple[str, str, Any] | None = None  # (table, column, value)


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
    return None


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
    """Put returned lines back into stock. Same line shape as a sale; reason `return`, positive quantity."""
    return None


async def stage_void_restore(
    uow: UnitOfWork,
    db: TursoPipelineClient,
    org_id: int,
    *,
    reference: StockReference,
    movement_date: str,
    user_id: int | None,
) -> None:
    """Reverse every movement recorded for this document (sale and return alike) with reason `void_restore` and the
    opposite sign. Emits `stock.restored` when anything moved. Safe to call when nothing was recorded."""
    return None
