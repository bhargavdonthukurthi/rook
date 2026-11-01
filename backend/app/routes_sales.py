"""Routes for the retail 'sales' module (see docs/retail-api-contract.md, section "Sales"). Included from main.py.

Read only: a sale is recorded through POST /customer-accounts/{client_id}/sales. Strict module gating: `sales` and `customer_accounts`."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from . import domain, sales
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/sales"
_MODULES = ("sales", "customer_accounts")


def _ctx(roles: set[str]):
    return Depends(org_context(roles=roles, modules=_MODULES, strict_modules=True))


@router.get(BASE, tags=["sales"])
async def list_sales(
    org_id: int, request: Request,
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    client_id: int | None = Query(default=None, ge=1), status: str | None = Query(default=None, pattern="^(paid|partly_paid|unpaid|void)$"),
    payment_method: str | None = Query(default=None, max_length=40), overdue: bool = False, include_void: bool = False,
    q: str | None = Query(default=None, max_length=200), sort: str = Query(default="date_desc", pattern="^(date_desc|date_asc|amount_desc|amount_asc)$"),
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await sales.list_sales(
        db_for(request), org_id, date_from=date_from, date_to=date_to, client_id=client_id, status=status, payment_method=payment_method,
        overdue=overdue, include_void=include_void, q=q, sort=sort, limit=limit, offset=offset)


# Static path: declared before `/{entry_id}` so "summary" can never be read as an entry id.
@router.get(BASE + "/summary", tags=["sales"])
async def get_sales_summary(
    org_id: int, request: Request, date_from: str | None = Query(default=None, max_length=10),
    date_to: str | None = Query(default=None, max_length=10),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    summary = await sales.get_sales_summary(db_for(request), org_id, date_from, date_to)
    if not domain.can_see_cost(ctx.role):
        summary["margin"] = None        # margin is cost based: hidden from the cashier and the viewer (the key stays, null)
    return summary


@router.get(BASE + "/{entry_id}", tags=["sales"])
async def get_sale(
    org_id: int, entry_id: int, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await sales.get_sale(db_for(request), org_id, entry_id)
