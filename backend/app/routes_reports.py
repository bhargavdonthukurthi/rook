"""Routes for the retail reports and the daily close (docs/retail-api-contract.md, section "Reports and day close"). Included from main.py.

Strict module gating: `sales` and `customer_accounts` (the stock valuation also needs `inventory`). Reports are for owner, admin, member and
viewer (READ roles); the cashier gets 403 on all of them EXCEPT `GET /reports/daily-close` for TODAY (the day's totals at the till). Closing
and reopening a day are owner / admin only. Human-only: no API-key scope. `?format=csv` on the four reports downloads the same figures
(one `data.exported` event; the cashier is refused there like on the JSON route).
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from . import customer_accounts as accounts
from . import day_close, domain, exports, reports
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/reports"
_MODULES = ("sales", "customer_accounts")
_FORMAT = Query(default="json", pattern="^(json|csv)$")


def _ctx(roles: set[str], *extra_modules: str):
    return Depends(org_context(roles=roles, modules=(*_MODULES, *extra_modules), strict_modules=True))


@router.get(BASE + "/aging", tags=["reports"])
async def report_aging(
    org_id: int, request: Request, as_of: str | None = Query(default=None, max_length=10), q: str | None = Query(default=None, max_length=200),
    min_balance: int | None = Query(default=None, ge=0, le=10**13), bucket: str | None = Query(default=None, pattern="^(not_due|days_1_30|days_31_60|days_61_90|over_90)$"),
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0), format: str = _FORMAT,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.READ_ROLES),
) -> Any:
    db = db_for(request)
    if format == "csv":
        # The names of the filters used go into the data.exported event (never their values).
        return await exports.deliver(db, org_id, reports.aging_export(
            await reports.aging(db, org_id, as_of=as_of, q=q, min_balance=min_balance, bucket=bucket, limit=None),
            {"as_of": as_of, "q": q, "min_balance": min_balance, "bucket": bucket}))
    return await reports.aging(db, org_id, as_of=as_of, q=q, min_balance=min_balance, bucket=bucket, limit=limit, offset=offset)


@router.get(BASE + "/sales-by", tags=["reports"])
async def report_sales_by(
    org_id: int, request: Request, group_by: str = Query(default="item", pattern="^(item|customer|category|day|method)$"),
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0), format: str = _FORMAT,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.READ_ROLES),
) -> Any:
    db = db_for(request)
    see_cost = domain.can_see_cost(ctx.role)
    if format == "csv":
        result = await reports.sales_by(db, org_id, group_by=group_by, date_from=date_from, date_to=date_to, limit=None, see_cost=see_cost)
        return await exports.deliver(db, org_id, reports.sales_by_export(result, see_cost, {"date_from": date_from, "date_to": date_to}))
    return await reports.sales_by(db, org_id, group_by=group_by, date_from=date_from, date_to=date_to, limit=limit, see_cost=see_cost,
                                  offset=offset)


@router.get(BASE + "/stock-valuation", tags=["reports"])
async def report_stock_valuation(
    org_id: int, request: Request, group_by: str = Query(default="item", pattern="^(item|category)$"),
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0), format: str = _FORMAT,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.READ_ROLES, "inventory"),
) -> Any:
    db = db_for(request)
    see_cost = domain.can_see_cost(ctx.role)
    if format == "csv":
        result = await reports.stock_valuation(db, org_id, group_by=group_by, see_cost=see_cost, limit=None)
        return await exports.deliver(db, org_id, reports.stock_valuation_export(result, see_cost, await accounts._org_today(db, org_id)))
    return await reports.stock_valuation(db, org_id, group_by=group_by, see_cost=see_cost, limit=limit, offset=offset)


@router.get(BASE + "/tax-summary", tags=["reports"])
async def report_tax_summary(
    org_id: int, request: Request, date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    format: str = _FORMAT, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.READ_ROLES),
) -> Any:
    db = db_for(request)
    result = await reports.tax_summary(db, org_id, date_from=date_from, date_to=date_to)
    if format == "csv":
        return await exports.deliver(db, org_id, reports.tax_summary_export(result, {"date_from": date_from, "date_to": date_to}))
    return result


# -------------------------------------------------------------------------------------------------------------------- daily close

# Static path: declared before the dated `/daily-close/{close_date}/reopen` route.
@router.get(BASE + "/daily-close/history", tags=["reports"])
async def list_daily_closes(
    org_id: int, request: Request, date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.READ_ROLES),
) -> dict[str, Any]:
    return await day_close.list_closes(db_for(request), org_id, date_from=date_from, date_to=date_to, limit=limit, offset=offset)


@router.get(BASE + "/daily-close", tags=["reports"])
async def get_daily_close(
    org_id: int, request: Request, date: str | None = Query(default=None, max_length=10),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.ORG_ROLES),
) -> dict[str, Any]:
    # The cashier is allowed here and nowhere else in the reports, and only for today (the day's totals at the till).
    return await day_close.get_daily_close(db_for(request), org_id, date, role=ctx.role)


@router.post(BASE + "/daily-close", tags=["reports"])
async def post_daily_close(
    org_id: int, payload: day_close.DayClosePayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES),
) -> dict[str, Any]:
    return await day_close.close_day(db_for(request), org_id, user["id"], payload)


@router.post(BASE + "/daily-close/{close_date}/reopen", tags=["reports"])
async def post_reopen_day(
    org_id: int, close_date: str, payload: day_close.DayReopenPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES),
) -> dict[str, Any]:
    return await day_close.reopen_day(db_for(request), org_id, user["id"], close_date, payload)
