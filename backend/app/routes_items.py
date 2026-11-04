"""Routes for the retail 'items' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from . import domain, price_lists, retail_items, retail_stock
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute
from .retail_items import ItemImportPayload, ItemPayload

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/items"
READ = org_context(roles=domain.READ_ROLES, modules=("price_book",), strict_modules=True)
SELL = org_context(roles=domain.RETAIL_READ_ROLES, modules=("price_book",), strict_modules=True)    # reads the cashier needs at the till
EDIT = org_context(roles=domain.EDIT_ROLES, modules=("price_book",), strict_modules=True)
MANAGE = org_context(roles=domain.MANAGE_ROLES, modules=("price_book",), strict_modules=True)


def _hide_cost(ctx: OrgContext, items: list[dict[str, Any]]) -> None:
    """A cashier or viewer never sees what an item costs: the key stays (response shapes do not change by role) with a null value."""
    if not domain.can_see_cost(ctx.role):
        for item in items:
            item["cost_price_minor"] = None


async def _inventory_on(ctx: OrgContext) -> bool:
    """Stock figures are only shown when the inventory module is switched on and in the plan."""
    enabled = await ctx.enabled_modules()
    return "inventory" in enabled and retail_stock.inventory_entitled(ctx.plan_id)


# Static paths are declared before /items/{item_id} so "categories", "suggest-sku" and "import" are never read as ids.

@router.get(BASE, tags=["items"])
async def list_items(
    org_id: int, request: Request,
    q: str | None = None, sku: str | None = None, barcode: str | None = None, category: str | None = None,
    archived: bool = False, track_stock: bool | None = None, stock: Literal["low", "negative"] | None = None,
    limit: int = Query(default=retail_items.PAGE_DEFAULT, ge=1, le=retail_items.PAGE_MAX), offset: int = Query(default=0, ge=0),
    price_list_id: int | None = Query(default=None, ge=1), client_id: int | None = Query(default=None, ge=1),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(SELL),
) -> dict[str, Any]:
    db = db_for(request)
    page = await retail_items.list_items(
        db, org_id, inventory_enabled=await _inventory_on(ctx), q=q, sku=sku, barcode=barcode, category=category,
        archived=archived, track_stock=track_stock, stock=stock, limit=limit, offset=offset)
    if price_list_id is not None or client_id is not None:       # opt-in: without these the response is exactly as before
        await price_lists.apply_price_resolution(db, org_id, page["data"], price_list_id=price_list_id, client_id=client_id)
    _hide_cost(ctx, page["data"])
    return page


@router.get(BASE + "/categories", tags=["items"])
async def list_item_categories(
    org_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(SELL),
) -> list[str]:
    return await retail_items.list_item_categories(db_for(request), org_id)


@router.get(BASE + "/suggest-sku", tags=["items"])
async def suggest_item_sku(
    org_id: int, request: Request,
    category: str | None = Query(default=None, max_length=100), name: str | None = Query(default=None, max_length=200),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, str]:
    return {"sku": await retail_items.suggest_item_sku(db_for(request), org_id, category=category, name=name)}


@router.post(BASE, tags=["items"])
async def create_item(
    org_id: int, payload: ItemPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(EDIT),
) -> dict[str, Any]:
    return await retail_items.create_item(db_for(request), org_id, payload, inventory_enabled=await _inventory_on(ctx))


@router.post(BASE + "/import", tags=["items"])
async def import_items(
    org_id: int, payload: ItemImportPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(EDIT),
) -> dict[str, Any]:
    return await retail_items.import_items(db_for(request), org_id, payload, user_id=user["id"])


@router.get(BASE + "/{item_id}", tags=["items"])
async def get_item(
    org_id: int, item_id: int, request: Request,
    price_list_id: int | None = Query(default=None, ge=1), client_id: int | None = Query(default=None, ge=1),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(SELL),
) -> dict[str, Any]:
    db = db_for(request)
    item = await retail_items.get_item(db, org_id, item_id, inventory_enabled=await _inventory_on(ctx))
    if price_list_id is not None or client_id is not None:       # opt-in, same fields as GET /items
        await price_lists.apply_price_resolution(db, org_id, [item], price_list_id=price_list_id, client_id=client_id)
    _hide_cost(ctx, [item])
    return item


@router.put(BASE + "/{item_id}", tags=["items"])
async def update_item(
    org_id: int, item_id: int, payload: ItemPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(EDIT),
) -> dict[str, Any]:
    return await retail_items.update_item(db_for(request), org_id, item_id, payload, inventory_enabled=await _inventory_on(ctx))


@router.post(BASE + "/{item_id}/archive", tags=["items"])
async def archive_item(
    org_id: int, item_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await retail_items.archive_item(db_for(request), org_id, item_id, inventory_enabled=await _inventory_on(ctx))


@router.post(BASE + "/{item_id}/restore", tags=["items"])
async def restore_item(
    org_id: int, item_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await retail_items.restore_item(db_for(request), org_id, item_id, inventory_enabled=await _inventory_on(ctx))


@router.delete(BASE + "/{item_id}", status_code=204, tags=["items"])
async def delete_item(
    org_id: int, item_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
):
    await retail_items.delete_item(db_for(request), org_id, item_id)
    return Response(status_code=204)
