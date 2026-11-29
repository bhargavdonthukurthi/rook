"""Routes for the retail 'accounts' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from . import account_payments, credit_terms
from . import customer_accounts as accounts
from . import customer_import, domain
from .context import OrgContext, current_user, db_for, org_context
from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/customer-accounts"
_MODULES = ("customer_accounts", "clients")


def _ctx(roles: set[str]):
    return Depends(org_context(roles=roles, modules=_MODULES, strict_modules=True))


@router.get(BASE, tags=["customer_accounts"])
async def list_customer_accounts(
    org_id: int, request: Request, q: str | None = Query(default=None, max_length=200), only_owing: bool = False,
    overdue: bool = False, include_walk_in: bool = False, limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
    over_limit: bool = False,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await accounts.list_customer_accounts(
        db_for(request), org_id, q=q, only_owing=only_owing, overdue=overdue, include_walk_in=include_walk_in, limit=limit, offset=offset,
        over_limit=over_limit)


@router.get(BASE + "/overview", tags=["customer_accounts"])
async def get_customer_accounts_overview(
    org_id: int, request: Request, days: int = Query(default=30, ge=7, le=90),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await accounts.get_customer_accounts_overview(db_for(request), org_id, days)


# Static path: declared before the `/{client_id}/...` routes so "payments" can never be read as a client id.
@router.get(BASE + "/payments", tags=["customer_accounts"])
async def list_account_payments(
    org_id: int, request: Request, limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0),
    date_from: str | None = Query(default=None, max_length=10), date_to: str | None = Query(default=None, max_length=10),
    method: str | None = Query(default=None, max_length=40), q: str | None = Query(default=None, max_length=200),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await account_payments.list_account_payments(
        db_for(request), org_id, limit=limit, offset=offset, date_from=date_from, date_to=date_to, method=method, q=q)


@router.post(BASE + "/walk-in", tags=["customer_accounts"])
async def get_walk_in_client(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user),
                             ctx: OrgContext = _ctx(domain.COUNTER_ROLES)) -> dict[str, Any]:
    return await accounts.get_walk_in_client(db_for(request), org_id)


# Static path (POST /import cannot be read as a client id: those routes all continue after the id).
@router.post(BASE + "/import", tags=["customer_accounts"])
async def import_customers(org_id: int, payload: customer_import.CustomerImportPayload, request: Request,
                           user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.EDIT_ROLES)) -> dict[str, Any]:
    return await customer_import.import_customers(db_for(request), org_id, user["id"], payload)


@router.get(BASE + "/{client_id}/statement", tags=["customer_accounts"])
async def get_customer_statement(
    org_id: int, client_id: int, request: Request, date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"), user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await accounts.get_customer_statement(db_for(request), org_id, client_id, date_from, date_to)


@router.post(BASE + "/{client_id}/sales", tags=["customer_accounts"])
async def record_sale(org_id: int, client_id: int, payload: accounts.AccountSalePayload, request: Request,
                      user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.COUNTER_ROLES)) -> dict[str, Any]:
    return await accounts.record_sale(db_for(request), org_id, user["id"], client_id, payload)


@router.post(BASE + "/{client_id}/payments", tags=["customer_accounts"])
async def record_customer_payment(org_id: int, client_id: int, payload: accounts.AccountPaymentPayload, request: Request,
                         user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.COUNTER_ROLES)) -> dict[str, Any]:
    return await accounts.record_payment(db_for(request), org_id, user["id"], client_id, payload)


@router.get(BASE + "/{client_id}/settlement-preview", tags=["customer_accounts"])
async def preview_settlement(
    org_id: int, client_id: int, request: Request, amount_minor: int = Query(gt=0, le=accounts.MAX_MINOR),
    entry_date: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"), user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await accounts.preview_payment_settlement(db_for(request), org_id, client_id, amount_minor, entry_date)


@router.get(BASE + "/{client_id}/credit-check", tags=["customer_accounts"])
async def get_credit_check(
    org_id: int, client_id: int, request: Request, amount_minor: int = Query(ge=0, le=accounts.MAX_MINOR),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.RETAIL_READ_ROLES),
) -> dict[str, Any]:
    return await accounts.get_credit_check(db_for(request), org_id, client_id, amount_minor)


# Owner / admin only: the credit limit is what the `block` policy enforces and only an owner/admin may override it on a sale, so a
# member who could clear or raise a limit could defeat the policy.
@router.put(BASE + "/{client_id}/credit-terms", tags=["customer_accounts"])
async def set_credit_terms(org_id: int, client_id: int, payload: credit_terms.CreditTermsPayload, request: Request,
                           user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES)) -> dict[str, Any]:
    return await accounts.set_credit_terms(db_for(request), org_id, client_id, payload)


@router.post(BASE + "/{client_id}/returns", tags=["customer_accounts"])
async def record_return(org_id: int, client_id: int, payload: accounts.AccountReturnPayload, request: Request,
                        user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.COUNTER_ROLES)) -> dict[str, Any]:
    return await accounts.record_return(db_for(request), org_id, user["id"], client_id, payload)


@router.post(BASE + "/{client_id}/opening-balance", tags=["customer_accounts"])
async def set_opening_balance(org_id: int, client_id: int, payload: accounts.AccountOpeningPayload, request: Request,
                              user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.EDIT_ROLES)) -> dict[str, Any]:
    return await accounts.set_opening_balance(db_for(request), org_id, user["id"], client_id, payload)


@router.post(BASE + "/{client_id}/adjustments", tags=["customer_accounts"])
async def record_account_adjustment(org_id: int, client_id: int, payload: accounts.AccountAdjustmentPayload, request: Request,
                                    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES)) -> dict[str, Any]:
    return await accounts.record_account_adjustment(db_for(request), org_id, user["id"], client_id, payload)


@router.post(BASE + "/{client_id}/refunds", tags=["customer_accounts"])
async def record_refund(org_id: int, client_id: int, payload: accounts.AccountRefundPayload, request: Request,
                        user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES)) -> dict[str, Any]:
    return await accounts.record_refund(db_for(request), org_id, user["id"], client_id, payload)


@router.post(BASE + "/entries/{account_entry_id}/void", tags=["customer_accounts"])
async def void_account_entry(org_id: int, account_entry_id: int, payload: accounts.AccountVoidPayload, request: Request,
                             user: dict[str, Any] = Depends(current_user), ctx: OrgContext = _ctx(domain.MANAGE_ROLES)) -> dict[str, Any]:
    return await accounts.void_account_entry(db_for(request), org_id, user["id"], account_entry_id, payload)
