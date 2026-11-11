"""Price book (retail `price_book` module): items, categories, archive/restore/delete and bulk import.

Contract: docs/retail-api-contract.md. Money is integer minor units in the organization currency, quantities are integer
thousandths (`*_milli`). Every query is scoped by `org_id`; every write goes through a UnitOfWork with its event.
"""
from __future__ import annotations

import json
import re
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import HTTPException
from pydantic import Field, TypeAdapter, ValidationError, field_validator

from . import retail_stock
from .events import LAST_INSERT, Latest, UnitOfWork
from .org_time import today_for_org
from .schemas import APIModel, MetaJsonMixin
from .turso import TursoPipelineClient

IMPORT_MAX_ROWS = 500
PAGE_DEFAULT = 50
PAGE_MAX = 200

# On-hand stock is derived (never cached): the sum of the append-only movements of the item.
_STOCK_SUM = "(SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id)"

_SHAPE_KEYS = (
    "id", "name", "sku", "barcode", "unit", "category", "price_minor", "cost_price_minor", "tax_rate", "track_stock",
    "reorder_level_milli", "archived_at", "stock_on_hand_milli", "meta_json", "created_at", "updated_at",
)


# ----------------------------------------------------------------------------- schemas

class ItemPayload(MetaJsonMixin):
    name: str = Field(min_length=1, max_length=200)
    sku: str | None = Field(default=None, max_length=100)
    barcode: str | None = Field(default=None, max_length=100)
    unit: str = Field(default="each", max_length=30)
    category: str = Field(default="", max_length=100)
    price_minor: int = Field(ge=0, le=10**13)
    cost_price_minor: int | None = Field(default=None, ge=0, le=10**13)
    tax_rate: float | None = Field(default=None, ge=0, le=100)
    track_stock: bool = False
    reorder_level_milli: int | None = Field(default=None, ge=0, le=10**13)

    @field_validator("name", "sku", "barcode", "unit", "category", mode="before")
    @classmethod
    def _trim(cls, value: Any, info) -> Any:
        if value is None:
            value = ""
        if isinstance(value, str):
            value = value.strip()
            if info.field_name in ("sku", "barcode"):
                return value or None          # empty sku/barcode are "none", never a value that could collide
            if info.field_name == "unit":
                return value or "each"
        return value


class ItemImportRow(ItemPayload):
    """An import row is an item plus an optional opening stock: a decimal quantity in the item's unit (up to 3 decimals)."""
    opening_stock: Decimal | None = Field(default=None, ge=0, lt=Decimal(10**9), decimal_places=3)


_RAW_ROWS = TypeAdapter(Annotated[list[dict[str, Any]], Field(min_length=1, max_length=IMPORT_MAX_ROWS)])


class ItemImportPayload(APIModel):
    # Declared as `list[ItemImportRow]` so OpenAPI documents `rows` as an array of the named ItemImportRow object (a single object schema
    # with a named ref, no allOf), but the rows are KEPT RAW: the validator below runs the list / object / length checks on plain objects and
    # never the row model, so a bad row stays a per-row error in the report instead of failing the whole request with a 422.
    rows: list[ItemImportRow] = Field(min_length=1, max_length=IMPORT_MAX_ROWS)
    dry_run: bool = True
    on_duplicate: Literal["update", "skip"] = "update"

    @field_validator("rows", mode="wrap")
    @classmethod
    def _keep_rows_raw(cls, value: Any, handler: Any) -> Any:
        return _RAW_ROWS.validate_python(value)


# ----------------------------------------------------------------------------- helpers

def _fold(value: str) -> str:
    """Case-fold the way SQLite's NOCASE collation does (ASCII only), so Python-side matching agrees with the unique index."""
    return "".join(ch.lower() if ch < "\x80" else ch for ch in value)


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _like_pattern(text: str) -> str:
    return "%" + _escape_like(text) + "%"


def _shape(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["track_stock"] = bool(row.get("track_stock"))
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}
    raw = row.get("stock_on_hand_milli")
    out["stock_on_hand_milli"] = int(raw) if raw is not None and out["track_stock"] else None
    if out.get("tax_rate") is not None:
        out["tax_rate"] = float(out["tax_rate"])
    return {key: out.get(key) for key in _SHAPE_KEYS}


def _select(inventory_enabled: bool) -> str:
    stock = f"{_STOCK_SUM} AS stock_on_hand_milli" if inventory_enabled else "NULL AS stock_on_hand_milli"
    return f"SELECT i.*, {stock} FROM items i"


async def _fetch(db: TursoPipelineClient, org_id: int, item_id: int, inventory_enabled: bool) -> dict[str, Any]:
    row = await db.one(f"{_select(inventory_enabled)} WHERE i.org_id = ? AND i.id = ?", [org_id, item_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    return _shape(row)


def _is_unique_violation(exc: Exception) -> bool:
    return "UNIQUE constraint failed" in str(exc)


async def _check_unique(db: TursoPipelineClient, org_id: int, sku: str | None, barcode: str | None, *, exclude_id: int | None = None) -> None:
    """Friendly 409s before the partial unique indexes would reject the write."""
    if sku is not None:
        row = await db.one("SELECT id FROM items WHERE org_id = ? AND sku = ? COLLATE NOCASE AND id <> ?", [org_id, sku, exclude_id or 0])
        if row:
            raise HTTPException(status_code=409, detail=f"SKU '{sku}' is already used by another item")
    if barcode is not None:
        row = await db.one("SELECT id FROM items WHERE org_id = ? AND barcode = ? AND id <> ?", [org_id, barcode, exclude_id or 0])
        if row:
            raise HTTPException(status_code=409, detail=f"Barcode '{barcode}' is already used by another item")


_COLUMNS = ("name", "sku", "barcode", "unit", "category", "price_minor", "cost_price_minor", "tax_rate", "track_stock",
            "reorder_level_milli", "meta_json")


def _values(payload: ItemPayload) -> list[Any]:
    return [payload.name, payload.sku, payload.barcode, payload.unit, payload.category, payload.price_minor,
            payload.cost_price_minor, payload.tax_rate, 1 if payload.track_stock else 0, payload.reorder_level_milli,
            json.dumps(payload.meta_json)]


_INSERT_SQL = (
    "INSERT INTO items (org_id, name, sku, barcode, unit, category, price_minor, cost_price_minor, tax_rate, track_stock, "
    "reorder_level_milli, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)
_UPDATE_SQL = (
    "UPDATE items SET name = ?, sku = ?, barcode = ?, unit = ?, category = ?, price_minor = ?, cost_price_minor = ?, "
    "tax_rate = ?, track_stock = ?, reorder_level_milli = ?, meta_json = ?, updated_at = datetime('now') "
    "WHERE id = ? AND org_id = ?"
)


def _import_update(item: ItemPayload, item_id: int, org_id: int) -> tuple[str, list[Any]]:
    """An import row updates only the fields it carries (name and price always): a file without a stock, cost or reorder
    column must not untrack an item or wipe its reorder level and metadata. An explicit `null` still clears a field."""
    columns = dict(zip(_COLUMNS, _values(item), strict=True))
    chosen = ["name", "price_minor", *(c for c in _COLUMNS if c in item.model_fields_set and c not in ("name", "price_minor"))]
    assignments = ", ".join(f"{column} = ?" for column in chosen)
    return (f"UPDATE items SET {assignments}, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [*(columns[c] for c in chosen), item_id, org_id])


# ----------------------------------------------------------------------------- queries

async def list_items(
    db: TursoPipelineClient, org_id: int, *, inventory_enabled: bool, q: str | None = None, sku: str | None = None,
    barcode: str | None = None, category: str | None = None, archived: bool = False, track_stock: bool | None = None,
    stock: str | None = None, limit: int = PAGE_DEFAULT, offset: int = 0,
) -> dict[str, Any]:
    if stock is not None and not inventory_enabled:
        raise HTTPException(status_code=422, detail="The stock filter needs the inventory module")
    where = ["i.org_id = ?"]
    params: list[Any] = [org_id]
    where.append("i.archived_at IS NOT NULL" if archived else "i.archived_at IS NULL")
    order_by = "ORDER BY i.name COLLATE NOCASE ASC, i.id ASC"
    order_params: list[Any] = []
    if q and q.strip():
        cleaned_q = q.strip()
        escaped_q = _escape_like(cleaned_q)
        name_sub = f"%{escaped_q}%"
        prefix = f"{escaped_q}%"
        word_start = f"% {escaped_q}%"

        # Short queries (<= 2 chars): require prefix match on SKU/barcode/category so generic SKU prefixes
        # (e.g. ITM-0001) containing "T" don't match when a user types "T" looking for items starting with T.
        if len(cleaned_q) <= 2:
            where.append(
                "(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\' OR i.category LIKE ? ESCAPE '\\')"
            )
            params += [name_sub, prefix, prefix, prefix]
        else:
            where.append(
                "(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\' OR i.category LIKE ? ESCAPE '\\')"
            )
            params += [name_sub, name_sub, name_sub, name_sub]

        # Relevance ranking:
        # 0: name starts with q (e.g. "Thermocol")
        # 1: sku starts with q
        # 2: word in name starts with q (e.g. "White Thermocol")
        # 3: name contains q
        # 4: sku contains q
        order_by = (
            "ORDER BY CASE "
            "WHEN i.name LIKE ? ESCAPE '\\' THEN 0 "
            "WHEN i.sku LIKE ? ESCAPE '\\' THEN 1 "
            "WHEN i.name LIKE ? ESCAPE '\\' THEN 2 "
            "WHEN i.name LIKE ? ESCAPE '\\' THEN 3 "
            "WHEN i.sku LIKE ? ESCAPE '\\' THEN 4 "
            "ELSE 5 END ASC, "
            "i.name COLLATE NOCASE ASC, i.id ASC"
        )
        order_params = [prefix, prefix, word_start, name_sub, name_sub]
    if sku is not None and sku.strip():
        where.append("i.sku = ? COLLATE NOCASE")
        params.append(sku.strip())
    if barcode is not None and barcode.strip():
        where.append("i.barcode = ?")
        params.append(barcode.strip())
    if category is not None:
        where.append("i.category = ?")
        params.append(category.strip())
    if track_stock is not None:
        where.append("i.track_stock = ?")
        params.append(1 if track_stock else 0)
    if stock == "low":
        where.append(f"i.track_stock = 1 AND i.reorder_level_milli IS NOT NULL AND {_STOCK_SUM} <= i.reorder_level_milli")
    elif stock == "negative":
        where.append(f"i.track_stock = 1 AND {_STOCK_SUM} < 0")
    clause = " WHERE " + " AND ".join(where)
    total_row = await db.one(f"SELECT COUNT(*) AS n FROM items i{clause}", params)
    rows = await db.query(
        f"{_select(inventory_enabled)}{clause} {order_by} LIMIT ? OFFSET ?",
        [*params, *order_params, limit, offset])
    return {"data": [_shape(r) for r in rows], "total": int((total_row or {}).get("n") or 0), "limit": limit, "offset": offset}


async def list_item_categories(db: TursoPipelineClient, org_id: int) -> list[str]:
    rows = await db.query(
        "SELECT DISTINCT category FROM items WHERE org_id = ? AND category <> '' ORDER BY category COLLATE NOCASE ASC, category ASC",
        [org_id])
    return [str(r["category"]) for r in rows]


SKU_DEFAULT_PREFIX = "ITM"
SKU_PREFIX_LETTERS = 3
SKU_DIGITS = 4


def sku_prefix(category: str | None) -> str:
    """First up to three ASCII letters of the category, uppercased; "ITM" when the category has none."""
    letters = "".join(ch for ch in (category or "") if ch.isascii() and ch.isalpha())[:SKU_PREFIX_LETTERS].upper()
    return letters or SKU_DEFAULT_PREFIX


async def suggest_item_sku(db: TursoPipelineClient, org_id: int, *, category: str | None = None, name: str | None = None) -> str:
    """Next free `PREFIX-0001` style SKU for this org. Read-only: nothing is reserved, so a concurrent writer can still take it
    (the item write answers 409 and the caller asks again). Archived items keep their SKUs, so they count. `name` is accepted for
    forward compatibility and does not influence the suggestion yet."""
    prefix = sku_prefix(category)
    # The prefix is letters only, so it holds no LIKE wildcard; LIKE is ASCII case-insensitive like the unique index.
    rows = await db.query("SELECT sku FROM items WHERE org_id = ? AND sku LIKE ?", [org_id, prefix + "-%"])
    pattern = re.compile(rf"^{prefix}-(\d{{1,12}})$", re.IGNORECASE)
    highest = 0
    for row in rows:
        found = pattern.match(str(row["sku"]))
        if found:
            highest = max(highest, int(found.group(1)))
    while True:
        highest += 1
        candidate = f"{prefix}-{highest:0{SKU_DIGITS}d}"
        if not await db.one("SELECT id FROM items WHERE org_id = ? AND sku = ? COLLATE NOCASE", [org_id, candidate]):
            return candidate


async def get_item(db: TursoPipelineClient, org_id: int, item_id: int, *, inventory_enabled: bool) -> dict[str, Any]:
    return await _fetch(db, org_id, item_id, inventory_enabled)


# ----------------------------------------------------------------------------- writes

async def create_item(db: TursoPipelineClient, org_id: int, payload: ItemPayload, *, inventory_enabled: bool) -> dict[str, Any]:
    await _check_unique(db, org_id, payload.sku, payload.barcode)
    uow = UnitOfWork(db, org_id)
    uow.add(_INSERT_SQL, [org_id, *_values(payload)])
    uow.event("item.created", entity_type="items", entity_id=Latest("items"),
              payload={"name": payload.name, "sku": payload.sku, "price_minor": payload.price_minor})
    try:
        results = await uow.commit()
    except Exception as exc:                                    # lost a race with the unique index
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail="SKU or barcode is already used by another item") from exc
        raise
    return await _fetch(db, org_id, int(results[0].last_insert_id), inventory_enabled)


async def update_item(db: TursoPipelineClient, org_id: int, item_id: int, payload: ItemPayload, *, inventory_enabled: bool) -> dict[str, Any]:
    await _fetch(db, org_id, item_id, False)
    await _check_unique(db, org_id, payload.sku, payload.barcode, exclude_id=item_id)
    uow = UnitOfWork(db, org_id)
    uow.add(_UPDATE_SQL, [*_values(payload), item_id, org_id])
    uow.event("item.updated", entity_type="items", entity_id=item_id,
              payload={"name": payload.name, "sku": payload.sku, "price_minor": payload.price_minor})
    try:
        await uow.commit()
    except Exception as exc:
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail="SKU or barcode is already used by another item") from exc
        raise
    return await _fetch(db, org_id, item_id, inventory_enabled)


async def archive_item(db: TursoPipelineClient, org_id: int, item_id: int, *, inventory_enabled: bool) -> dict[str, Any]:
    await _fetch(db, org_id, item_id, False)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE items SET archived_at = COALESCE(archived_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [item_id, org_id])
    uow.event("item.archived", entity_type="items", entity_id=item_id)
    await uow.commit()
    return await _fetch(db, org_id, item_id, inventory_enabled)


async def restore_item(db: TursoPipelineClient, org_id: int, item_id: int, *, inventory_enabled: bool) -> dict[str, Any]:
    await _fetch(db, org_id, item_id, False)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE items SET archived_at = NULL, updated_at = datetime('now') WHERE id = ? AND org_id = ?", [item_id, org_id])
    uow.event("item.restored", entity_type="items", entity_id=item_id)
    await uow.commit()
    return await _fetch(db, org_id, item_id, inventory_enabled)


def _item_reference_patterns(item_id: int) -> list[str]:
    """LIKE patterns that find `"itemId": <id>` inside items_json and nothing longer (id 5 never matches 50): the number is always
    followed by `,` or `}`. Both spacings json.dumps can produce are covered."""
    return [f'%"itemId"{space}{item_id}{end}%' for space in (": ", ":") for end in (",", "}")]


DELETE_HAS_MOVEMENTS = "This item has stock movements and cannot be deleted; archive it instead"
DELETE_IS_REFERENCED = "This item is used on sales or invoices and cannot be deleted; archive it instead"


async def delete_item(db: TursoPipelineClient, org_id: int, item_id: int) -> None:
    await _fetch(db, org_id, item_id, False)
    patterns = _item_reference_patterns(item_id)
    like = " OR ".join("items_json LIKE ?" for _ in patterns)
    if await db.one("SELECT 1 AS x FROM stock_movements WHERE org_id = ? AND item_id = ? LIMIT 1", [org_id, item_id]):
        raise HTTPException(status_code=409, detail=DELETE_HAS_MOVEMENTS)
    if (await db.one(f"SELECT 1 AS x FROM account_entries WHERE org_id = ? AND ({like}) LIMIT 1", [org_id, *patterns])
            or await db.one(f"SELECT 1 AS x FROM documents WHERE org_id = ? AND ({like}) LIMIT 1", [org_id, *patterns])):
        raise HTTPException(status_code=409, detail=DELETE_IS_REFERENCED)
    uow = UnitOfWork(db, org_id)
    # The item's prices in price lists go with it, under the same guards so a refused delete leaves them alone.
    uow.add(
        "DELETE FROM price_list_items WHERE org_id = ? AND item_id = ? "
        "AND NOT EXISTS (SELECT 1 FROM stock_movements WHERE org_id = ? AND item_id = ?) "
        f"AND NOT EXISTS (SELECT 1 FROM account_entries WHERE org_id = ? AND ({like})) "
        f"AND NOT EXISTS (SELECT 1 FROM documents WHERE org_id = ? AND ({like}))",
        [org_id, item_id, org_id, item_id, org_id, *patterns, org_id, *patterns])
    # Guarded in SQL so a movement or sale recorded between the checks and the delete still blocks it; the event is written only if a row went.
    uow.add(
        "DELETE FROM items WHERE id = ? AND org_id = ? "
        "AND NOT EXISTS (SELECT 1 FROM stock_movements WHERE org_id = ? AND item_id = ?) "
        f"AND NOT EXISTS (SELECT 1 FROM account_entries WHERE org_id = ? AND ({like})) "
        f"AND NOT EXISTS (SELECT 1 FROM documents WHERE org_id = ? AND ({like}))",
        [item_id, org_id, org_id, item_id, org_id, *patterns, org_id, *patterns])
    uow.event("item.deleted", entity_type="items", entity_id=item_id, only_if_last_step_changed=True)
    results = await uow.commit()
    if results[1].affected_rows == 0:
        raise HTTPException(status_code=409, detail=DELETE_HAS_MOVEMENTS)


# ----------------------------------------------------------------------------- import

async def _fetch_in(db: TursoPipelineClient, org_id: int, column_sql: str, values: list[str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for start in range(0, len(values), 200):
        chunk = values[start:start + 200]
        marks = ", ".join("?" for _ in chunk)
        rows += await db.query(
            f"SELECT id, name, sku, barcode, archived_at FROM items WHERE org_id = ? AND {column_sql} IN ({marks})", [org_id, *chunk])
    return rows


def _row_errors(index: int, exc: ValidationError) -> list[dict[str, Any]]:
    out = []
    for err in exc.errors():
        field = ".".join(str(part) for part in err.get("loc", ()))
        out.append({"index": index, "field": field, "message": str(err.get("msg", "Invalid value"))})
    return out


OPENING_STOCK_NOTE = "Opening stock (import)"
OPENING_STOCK_IGNORED = {
    "inventory_off": "Opening stock was ignored: the inventory module is off",
    "skipped": "Opening stock was ignored: this item already exists and was skipped",
    "untracked": "Opening stock was ignored: this row says the item does not track stock",
    "has_movements": "Opening stock was ignored: this item already has stock movements",
}


async def _items_with_movements(db: TursoPipelineClient, org_id: int, item_ids: list[int]) -> set[int]:
    found: set[int] = set()
    for start in range(0, len(item_ids), 200):
        chunk = item_ids[start:start + 200]
        rows = await db.query(
            f"SELECT DISTINCT item_id FROM stock_movements WHERE org_id = ? AND item_id IN ({', '.join('?' for _ in chunk)})",
            [org_id, *chunk])
        found |= {int(r["item_id"]) for r in rows}
    return found


_OPENING_MOVEMENT_SQL = (
    "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, reference_type, reference_id, unit_cost_minor, note, "
    "movement_date, created_by_user_id) SELECT ?, ?, ?, 'opening', NULL, NULL, "
    # the row's cost, else the item's own (an update row without a cost column leaves the item's cost, and the opening value must follow it)
    "COALESCE(?, (SELECT cost_price_minor FROM items WHERE org_id = ? AND id = ?)), ?, ?, ? "
    "WHERE NOT EXISTS (SELECT 1 FROM stock_movements WHERE org_id = ? AND item_id = ?)"     # one opening per item: a re-import never doubles it
)


async def import_items(db: TursoPipelineClient, org_id: int, payload: ItemImportPayload, *, user_id: int | None = None) -> dict[str, Any]:
    """Validate (always) and, unless `dry_run`, write a batch of items in one atomic unit of work. With any row error and
    `dry_run` false nothing is written and a 422 carries the report. A row with `opening_stock` also records an `opening` stock
    movement when the inventory module is on and the item has no movements yet (otherwise the quantity is ignored with a warning)."""
    errors: list[dict[str, Any]] = []
    parsed: list[ItemImportRow | None] = []
    for index, raw in enumerate(payload.rows):
        try:
            parsed.append(ItemImportRow.model_validate(raw))
        except ValidationError as exc:
            parsed.append(None)
            errors += _row_errors(index, exc)

    valid = [p for p in parsed if p is not None]
    skus = sorted({p.sku for p in valid if p.sku})
    barcodes = sorted({p.barcode for p in valid if p.barcode})
    names = sorted({p.name for p in valid if not p.sku})
    existing_by_sku: dict[str, dict[str, Any]] = {}
    for row in await _fetch_in(db, org_id, "sku COLLATE NOCASE", skus):
        existing_by_sku[_fold(str(row["sku"]))] = row
    existing_by_name: dict[str, dict[str, Any]] = {}
    for row in sorted(await _fetch_in(db, org_id, "name COLLATE NOCASE", names), key=lambda r: (r["archived_at"] is not None, r["id"])):
        existing_by_name.setdefault(_fold(str(row["name"])), row)     # an active item wins over an archived one of the same name
    barcode_owner: dict[str, int] = {str(r["barcode"]): int(r["id"]) for r in await _fetch_in(db, org_id, "barcode", barcodes)}

    seen_sku: dict[str, int] = {}
    seen_barcode: dict[str, int] = {}
    seen_name: dict[str, int] = {}
    plan: list[tuple[str, dict[str, Any] | None]] = []             # per row: (action, matched existing row)
    for index, item in enumerate(parsed):
        if item is None:
            plan.append(("error", None))
            continue
        before = len(errors)
        match = existing_by_sku.get(_fold(item.sku)) if item.sku else existing_by_name.get(_fold(item.name))
        if item.sku:
            key = _fold(item.sku)
            if key in seen_sku:
                errors.append({"index": index, "field": "sku", "message": f"Duplicate SKU in this file (also row {seen_sku[key]})"})
            seen_sku.setdefault(key, index)
        else:
            key = _fold(item.name)
            if key in seen_name:
                errors.append({"index": index, "field": "name",
                               "message": f"Duplicate name without a SKU in this file (also row {seen_name[key]})"})
            seen_name.setdefault(key, index)
        if item.barcode:
            if item.barcode in seen_barcode:
                errors.append({"index": index, "field": "barcode", "message": f"Duplicate barcode in this file (also row {seen_barcode[item.barcode]})"})
            seen_barcode.setdefault(item.barcode, index)
        skipped = match is not None and payload.on_duplicate == "skip"
        if item.barcode and not skipped:
            owner = barcode_owner.get(item.barcode)
            if owner is not None and (match is None or owner != int(match["id"])):
                errors.append({"index": index, "field": "barcode", "message": "Barcode is already used by another item"})
        if len(errors) > before:
            plan.append(("error", match))
        elif match is None:
            plan.append(("create", None))
        else:
            plan.append(("skip" if skipped else "update", match))

    errors.sort(key=lambda e: e["index"])
    counts = {"create": 0, "update": 0, "skip": 0}
    for action, _ in plan:
        if action in counts:
            counts[action] += 1

    # Opening stock: decided per row, only when some row carries one (otherwise nothing below runs and the report is unchanged).
    opening_rows = {i for i, item in enumerate(parsed) if item is not None and item.opening_stock is not None and plan[i][0] != "error"}
    warnings: list[dict[str, Any]] = []
    opening: dict[int, int] = {}                                        # row index -> quantity in milli to record
    if opening_rows:
        inventory_on = await retail_stock.inventory_enabled(db, org_id)
        has_movements = await _items_with_movements(
            db, org_id, sorted({int(plan[i][1]["id"]) for i in opening_rows if plan[i][1] is not None and plan[i][0] == "update"}))
        for index in sorted(opening_rows):
            item = parsed[index]
            assert item is not None and item.opening_stock is not None
            milli = int(item.opening_stock * 1000)
            action, match = plan[index]
            if milli == 0:
                continue
            reason = None
            if not inventory_on:
                reason = "inventory_off"
            elif action == "skip":
                reason = "skipped"
            elif "track_stock" in item.model_fields_set and not item.track_stock:
                reason = "untracked"
            elif action == "update" and match is not None and int(match["id"]) in has_movements:
                reason = "has_movements"
            if reason:
                warnings.append({"index": index, "field": "opening_stock", "message": OPENING_STOCK_IGNORED[reason]})
                continue
            opening[index] = milli
            if "track_stock" not in item.model_fields_set:
                parsed[index] = item.model_copy(update={"track_stock": True})       # opening stock makes the item stock-tracked
    results: list[dict[str, Any]] = [
        {"index": i, "action": action, "item_id": int(match["id"]) if match is not None and action in ("update", "skip") else None}
        for i, (action, match) in enumerate(plan)]
    report = {"dry_run": payload.dry_run, "created": counts["create"], "updated": counts["update"], "skipped": counts["skip"],
              "errors": errors, "results": results}
    if opening_rows:
        report = {**report, "opening_stock_set": len(opening), "warnings": warnings}
    if payload.dry_run:
        return report
    if errors:
        raise HTTPException(status_code=422, detail={**report, "dry_run": False})

    uow = UnitOfWork(db, org_id)
    create_steps: dict[int, int] = {}
    movement_date = await today_for_org(db, org_id) if opening else ""
    for index, (action, match) in enumerate(plan):
        item = parsed[index]
        assert item is not None
        item_ref: Any = None
        if action == "create":
            create_steps[index] = uow.add(_INSERT_SQL, [org_id, *_values(item)])
            item_ref = LAST_INSERT                                          # the movement follows its item's insert directly
        elif action == "update":
            assert match is not None
            sql, args = _import_update(item, int(match["id"]), org_id)
            uow.add(sql, args)
            item_ref = int(match["id"])
        if index in opening:
            uow.add(_OPENING_MOVEMENT_SQL, [org_id, item_ref, opening[index], item.cost_price_minor, org_id, item_ref, OPENING_STOCK_NOTE,
                                            movement_date, user_id, org_id, item_ref])
    event_payload = {"created": counts["create"], "updated": counts["update"], "skipped": counts["skip"],
                     "rows": len(plan), "on_duplicate": payload.on_duplicate}
    if opening_rows:
        event_payload["opening_stock_set"] = len(opening)
    uow.event("items.imported", entity_type="items", payload=event_payload)
    try:
        committed = await uow.commit(atomic=True)
    except Exception as exc:
        if _is_unique_violation(exc):
            raise HTTPException(status_code=409, detail="A SKU or barcode in this file was taken by another change; nothing was imported") from exc
        raise
    for index, step in create_steps.items():
        results[index]["item_id"] = int(committed[step].last_insert_id)
    return {**report, "dry_run": False, "results": results}
