"""Retail module registration: ids, presets, dependencies (price_book, customer_accounts, inventory, goods_ledger, sales)."""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from app import domain
from app.migrations import CURRENT_MODULE_IDS, RETAIL_MODULE_IDS
from app.schemas import OrganizationPayload


async def _org(db, **payload):
    await db.execute("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    return await domain.create_organization(
        db, {"id": 1, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Shop", **payload})
    )


def test_retail_modules_are_registered_and_entitled():
    assert set(RETAIL_MODULE_IDS) == {"price_book", "customer_accounts", "inventory", "goods_ledger", "sales"}
    assert set(RETAIL_MODULE_IDS) <= set(CURRENT_MODULE_IDS)
    assert set(RETAIL_MODULE_IDS) <= domain.entitled_modules("trial")


def test_retail_preset_offers_price_book_customer_accounts_and_sales_but_not_stock_or_goods():
    modules = set(domain.BUSINESS_TYPE_PRESETS["retail"].modules)
    assert {"price_book", "customer_accounts", "sales", "clients", "payments", "invoices"} <= modules
    assert not modules & {"inventory", "goods_ledger"}


@pytest.mark.parametrize(
    "selected,missing",
    [
        (["dashboard", "inventory"], "price_book"),
        (["dashboard", "customer_accounts"], "clients"),
        (["dashboard", "goods_ledger"], "clients"),
        (["dashboard", "clients", "sales"], "customer_accounts"),
    ],
)
def test_a_module_cannot_be_chosen_without_what_it_needs(selected, missing):
    with pytest.raises(HTTPException) as exc:
        domain.resolve_module_selection(selected, "trial")
    assert exc.value.status_code == 422
    assert missing in exc.value.detail


def test_dependencies_satisfied_are_accepted():
    chosen = domain.resolve_module_selection(["dashboard", "price_book", "inventory", "clients", "customer_accounts"], "trial")
    assert {"price_book", "inventory", "customer_accounts"} <= chosen


async def test_retail_org_gets_the_default_retail_modules_enabled_and_the_rest_off(db):
    org = await _org(db, business_type="retail")
    enabled = set(await domain.list_org_modules(db, org["id"]))
    assert {"price_book", "customer_accounts", "sales"} <= enabled
    assert not enabled & {"inventory", "goods_ledger"}


async def test_updating_modules_enforces_dependencies(db):
    org = await _org(db, business_type="retail")
    with pytest.raises(HTTPException) as exc:
        await domain.update_org_modules(db, org["id"], ["dashboard", "inventory"])
    assert exc.value.status_code == 422
    await domain.update_org_modules(db, org["id"], ["dashboard", "price_book", "inventory"])
    assert "inventory" in set(await domain.list_org_modules(db, org["id"]))


async def test_applying_the_custom_preset_turns_every_module_on(db):
    org = await _org(db, business_type="retail")
    await domain.apply_preset(db, org["id"], "custom")
    assert set(RETAIL_MODULE_IDS) <= set(await domain.list_org_modules(db, org["id"]))
