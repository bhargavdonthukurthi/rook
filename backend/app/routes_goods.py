"""Routes for the retail 'goods' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response

from . import domain, goods_ledger
from .context import OrgContext, current_user, db_for, org_context
from .goods_ledger import GoodsReceiptPayload, GoodsReleasePayload, GoodsUpdatePayload
from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/goods-ledger"
_MODULES = ("goods_ledger", "clients")


@router.get(BASE, tags=["goods"])
async def list_goods_entries(
    org_id: int, request: Request,
    client_id: int | None = None,
    status: str = Query("held", pattern="^(held|released|all)$"),
    q: str | None = Query(None, max_length=200),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.RETAIL_READ_ROLES, modules=_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    return await goods_ledger.list_holdings(
        db_for(request), org_id, client_id=client_id, status=status, q=q, limit=limit, offset=offset)


@router.get(BASE + "/summary", tags=["goods"])
async def goods_summary(
    org_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.RETAIL_READ_ROLES, modules=_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    return await goods_ledger.summary(db_for(request), org_id)


@router.post(BASE + "/receipts", tags=["goods"])
async def receive_goods(
    org_id: int, payload: GoodsReceiptPayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.COUNTER_ROLES, modules=_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    return await goods_ledger.receive(db_for(request), org_id, int(user["id"]), payload)


@router.post(BASE + "/{goods_entry_id}/releases", tags=["goods"])
async def release_goods(
    org_id: int, goods_entry_id: int, payload: GoodsReleasePayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.COUNTER_ROLES, modules=_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    return await goods_ledger.release(db_for(request), org_id, int(user["id"]), goods_entry_id, payload)


@router.put(BASE + "/{goods_entry_id}", tags=["goods"])
async def update_goods_entry(
    org_id: int, goods_entry_id: int, payload: GoodsUpdatePayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=_MODULES, strict_modules=True)),
) -> dict[str, Any]:
    return await goods_ledger.update(db_for(request), org_id, goods_entry_id, payload)


@router.delete(BASE + "/{goods_entry_id}", status_code=204, tags=["goods"])
async def delete_goods_entry(
    org_id: int, goods_entry_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=_MODULES, strict_modules=True)),
):
    await goods_ledger.delete(db_for(request), org_id, goods_entry_id)
    return Response(status_code=204)
