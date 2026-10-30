"""Routes for retail price lists (see docs/retail-api-contract.md). Included from main.py. Human-only: no API-key scope."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response

from . import domain, price_lists
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute
from .price_lists import CustomerPriceListPayload, PriceListItemsPayload, PriceListPayload

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/price-lists"
CUSTOMER_PRICE_LIST = "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/price-list"
READ = org_context(roles=domain.RETAIL_READ_ROLES, modules=("price_book",), strict_modules=True)     # the cashier reads price lists
EDIT = org_context(roles=domain.EDIT_ROLES, modules=("price_book",), strict_modules=True)
MANAGE = org_context(roles=domain.MANAGE_ROLES, modules=("price_book",), strict_modules=True)
# A customer's default list lives with the customer: it needs the customer modules as well as the price book.
_CUSTOMER_MODULES = ("price_book", "customer_accounts", "clients")
CUSTOMER_READ = org_context(roles=domain.RETAIL_READ_ROLES, modules=_CUSTOMER_MODULES, strict_modules=True)
CUSTOMER_EDIT = org_context(roles=domain.EDIT_ROLES, modules=_CUSTOMER_MODULES, strict_modules=True)

# Static paths are declared before /price-lists/{price_list_id} so "assignments" is never read as an id.

@router.get(BASE, tags=["price_lists"])
async def list_price_lists(
    org_id: int, request: Request,
    q: str | None = Query(default=None, max_length=200), include_archived: bool = False,
    limit: int = Query(default=price_lists.PAGE_DEFAULT, ge=1, le=price_lists.PAGE_MAX), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await price_lists.list_price_lists(db_for(request), org_id, q=q, include_archived=include_archived, limit=limit, offset=offset)


@router.post(BASE, tags=["price_lists"])
async def create_price_list(
    org_id: int, payload: PriceListPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await price_lists.create_price_list(db_for(request), org_id, payload)


@router.get(BASE + "/assignments", tags=["price_lists"])
async def list_price_list_assignments(
    org_id: int, request: Request,
    client_id: int | None = Query(default=None, ge=1), price_list_id: int | None = Query(default=None, ge=1),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=price_lists.PAGE_DEFAULT, ge=1, le=price_lists.PAGE_MAX), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(CUSTOMER_READ),
) -> dict[str, Any]:
    return await price_lists.list_assignments(
        db_for(request), org_id, client_id=client_id, price_list_id=price_list_id, q=q, limit=limit, offset=offset)


@router.get(BASE + "/{price_list_id}", tags=["price_lists"])
async def get_price_list(
    org_id: int, price_list_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await price_lists.get_price_list(db_for(request), org_id, price_list_id)


@router.put(BASE + "/{price_list_id}", tags=["price_lists"])
async def update_price_list(
    org_id: int, price_list_id: int, payload: PriceListPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await price_lists.update_price_list(db_for(request), org_id, price_list_id, payload)


@router.post(BASE + "/{price_list_id}/archive", tags=["price_lists"])
async def archive_price_list(
    org_id: int, price_list_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await price_lists.archive_price_list(db_for(request), org_id, price_list_id)


@router.post(BASE + "/{price_list_id}/restore", tags=["price_lists"])
async def restore_price_list(
    org_id: int, price_list_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await price_lists.restore_price_list(db_for(request), org_id, price_list_id)


@router.delete(BASE + "/{price_list_id}", status_code=204, tags=["price_lists"])
async def delete_price_list(
    org_id: int, price_list_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
):
    await price_lists.delete_price_list(db_for(request), org_id, price_list_id)
    return Response(status_code=204)


@router.get(BASE + "/{price_list_id}/items", tags=["price_lists"])
async def list_price_list_items(
    org_id: int, price_list_id: int, request: Request,
    q: str | None = Query(default=None, max_length=200), category: str | None = Query(default=None, max_length=100),
    only_overridden: bool = False, archived: bool = False,
    limit: int = Query(default=price_lists.PAGE_DEFAULT, ge=1, le=price_lists.PAGE_MAX), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await price_lists.list_price_list_items(
        db_for(request), org_id, price_list_id, q=q, category=category, only_overridden=only_overridden, archived=archived,
        limit=limit, offset=offset)


@router.put(BASE + "/{price_list_id}/items", tags=["price_lists"])
async def update_price_list_items(
    org_id: int, price_list_id: int, payload: PriceListItemsPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(EDIT),
) -> dict[str, Any]:
    return await price_lists.update_price_list_items(db_for(request), org_id, price_list_id, payload)


@router.put(CUSTOMER_PRICE_LIST, tags=["price_lists"])
async def assign_customer_price_list(
    org_id: int, client_id: int, payload: CustomerPriceListPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(CUSTOMER_EDIT),
) -> dict[str, Any]:
    return await price_lists.assign_customer_price_list(db_for(request), org_id, client_id, payload.price_list_id)
