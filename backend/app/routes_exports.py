"""Routes for the retail data exports: one CSV per screen (see docs/retail-api-contract.md, section "Exports"). Included from main.py.

READ roles only (owner, admin, member, viewer): an export copies a whole list out of the app, so the cashier, who only works at the counter,
gets 403 on every one of them. Strict module gating per kind, the same modules as the list the export belongs to. Human-only: no
API-key scope. These routers must be included BEFORE the item and sales routers: `/items/export` and `/sales/export` would otherwise
be read as `/items/{item_id}` and `/sales/{entry_id}`.
"""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response, StreamingResponse

from . import domain, exports, retail_stock
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}"
_CUSTOMER_MODULES = ("customer_accounts", "clients")


def _ctx(*modules: str):
    return Depends(org_context(roles=domain.READ_ROLES, modules=modules, strict_modules=True))


@router.get(BASE + "/customer-accounts/export", tags=["exports"])
async def export_customers(
    org_id: int, request: Request, q: str | None = Query(default=None, max_length=200), only_owing: bool = False, overdue: bool = False,
    include_walk_in: bool = False, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(*_CUSTOMER_MODULES),
) -> StreamingResponse:
    db = db_for(request)
    built = await exports.customers(
        db, org_id, q=q, only_owing=only_owing, overdue=overdue, include_walk_in=include_walk_in,
        price_list_names="price_book" in await ctx.enabled_modules())
    return await exports.deliver(db, org_id, built)


# Static path: declared before the `/{client_id}/...` routes so "payments" can never be read as a client id.
@router.get(BASE + "/customer-accounts/payments/export", tags=["exports"])
async def export_account_payments(
    org_id: int, request: Request, date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    method: str | None = Query(default=None, max_length=40), q: str | None = Query(default=None, max_length=200),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(*_CUSTOMER_MODULES),
) -> StreamingResponse:
    db = db_for(request)
    return await exports.deliver(db, org_id, await exports.payments_received(db, org_id, date_from=date_from, date_to=date_to, method=method, q=q))


@router.get(BASE + "/customer-accounts/{client_id}/statement/export", tags=["exports"])
async def export_customer_statement(
    org_id: int, client_id: int, request: Request, date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"), user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = _ctx(*_CUSTOMER_MODULES),
) -> StreamingResponse:
    db = db_for(request)
    return await exports.deliver(db, org_id, await exports.statement(db, org_id, client_id, date_from, date_to))


@router.get(BASE + "/sales/export/daybook", tags=["exports"])
async def export_sales_daybook(
    org_id: int, request: Request,
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    client_id: int | None = Query(default=None, ge=1), status: str | None = Query(default=None, pattern="^(paid|partly_paid|unpaid|void)$"),
    payment_method: str | None = Query(default=None, max_length=40), overdue: bool = False, include_void: bool = False,
    q: str | None = Query(default=None, max_length=200), sort: str = Query(default="date_desc", pattern="^(date_desc|date_asc|amount_desc|amount_asc)$"),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("sales", "customer_accounts"),
) -> StreamingResponse:
    db = db_for(request)
    built = await exports.daybook(
        db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
        overdue=overdue, include_void=include_void, q=q, sort=sort)
    return await exports.deliver(db, org_id, built)


@router.get(BASE + "/sales/export/tally", tags=["exports"])
async def export_sales_tally(
    org_id: int, request: Request,
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    client_id: int | None = Query(default=None, ge=1), status: str | None = Query(default=None, pattern="^(paid|partly_paid|unpaid|void)$"),
    payment_method: str | None = Query(default=None, max_length=40), overdue: bool = False, include_void: bool = False,
    q: str | None = Query(default=None, max_length=200), sort: str = Query(default="date_desc", pattern="^(date_desc|date_asc|amount_desc|amount_asc)$"),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("sales", "customer_accounts"),
) -> Response:
    db = db_for(request)
    filename, content, rows_count, filters = await exports.tally_sales_export(
        db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
        overdue=overdue, include_void=include_void, q=q, sort=sort)
    return await exports.deliver_xml(db, org_id, filename, content, rows_count, filters)


@router.get(BASE + "/sales/export", tags=["exports"])
async def export_sales(
    org_id: int, request: Request,
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    client_id: int | None = Query(default=None, ge=1), status: str | None = Query(default=None, pattern="^(paid|partly_paid|unpaid|void)$"),
    payment_method: str | None = Query(default=None, max_length=40), overdue: bool = False, include_void: bool = False,
    q: str | None = Query(default=None, max_length=200), sort: str = Query(default="date_desc", pattern="^(date_desc|date_asc|amount_desc|amount_asc)$"),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("sales", "customer_accounts"),
) -> StreamingResponse:
    db = db_for(request)
    built = await exports.sales_register(
        db, org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
        overdue=overdue, include_void=include_void, q=q, sort=sort)
    return await exports.deliver(db, org_id, built)


@router.get(BASE + "/items/export", tags=["exports"])
async def export_items(
    org_id: int, request: Request,
    q: str | None = Query(default=None, max_length=200), sku: str | None = Query(default=None, max_length=100),
    barcode: str | None = Query(default=None, max_length=100), category: str | None = Query(default=None, max_length=100),
    archived: bool = False, track_stock: bool | None = None, stock: Literal["low", "negative"] | None = None,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("price_book"),
) -> StreamingResponse:
    db = db_for(request)
    inventory_on = "inventory" in await ctx.enabled_modules() and retail_stock.inventory_entitled(ctx.plan_id)
    built = await exports.items(
        db, org_id, show_cost=domain.can_see_cost(ctx.role), inventory_enabled=inventory_on, q=q, sku=sku, barcode=barcode,
        category=category, archived=archived, track_stock=track_stock, stock=stock)
    return await exports.deliver(db, org_id, built)


@router.get(BASE + "/stock/export", tags=["exports"])
async def export_stock(
    org_id: int, request: Request, q: str | None = Query(default=None, max_length=200), category: str | None = Query(default=None, max_length=100),
    stock: Literal["low", "negative"] | None = None,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("inventory", "price_book"),
) -> StreamingResponse:
    db = db_for(request)
    built = await exports.stock(db, org_id, show_cost=domain.can_see_cost(ctx.role), q=q, category=category, stock_filter=stock)
    return await exports.deliver(db, org_id, built)


@router.get(BASE + "/price-lists/{price_list_id}/export", tags=["exports"])
async def export_price_list_prices(
    org_id: int, price_list_id: int, request: Request,
    q: str | None = Query(default=None, max_length=200), category: str | None = Query(default=None, max_length=100),
    only_overridden: bool = False, archived: bool = False,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("price_book"),
) -> StreamingResponse:
    db = db_for(request)
    built = await exports.price_list(db, org_id, price_list_id, q=q, category=category, only_overridden=only_overridden, archived=archived)
    return await exports.deliver(db, org_id, built)


@router.get(BASE + "/goods-ledger/export", tags=["exports"])
async def export_goods_held(
    org_id: int, request: Request, client_id: int | None = None, status: str = Query("held", pattern="^(held|released|all)$"),
    q: str | None = Query(None, max_length=200),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx("goods_ledger", "clients"),
) -> StreamingResponse:
    db = db_for(request)
    return await exports.deliver(db, org_id, await exports.goods(db, org_id, client_id=client_id, status=status, q=q))
