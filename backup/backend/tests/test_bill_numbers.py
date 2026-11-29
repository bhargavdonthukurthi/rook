"""Configurable bill / receipt / return number prefixes (docs/retail-api-contract.md, "Bill numbers"): the defaults are exactly the old
S- / R- / RT-, a custom prefix starts its own sequence, validation, switching prefixes mid-way, gapless unique numbers, voids keep their
number, and the three sequences are independent."""
from __future__ import annotations

import json

import pytest

from app import credit_terms, customer_accounts
from app.schemas import OrganizationPayload

TODAY = "2026-03-15"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def call(world, org, method: str, path: str, user: int | None = None, **kwargs):
    return await world.request(method, base(org) + path, user or org.owner_id, **kwargs)


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await call(world, org, "POST", "/clients", json={"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def fresh(world, org) -> int:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])
    return await new_client(world, org)


async def sale(world, org, client_id: int, amount: int = 100, **extra) -> dict:
    response = await call(world, org, "POST", f"/customer-accounts/{client_id}/sales", json={"entry_date": "2026-03-10", "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def pay(world, org, client_id: int, amount: int = 10) -> dict:
    response = await call(world, org, "POST", f"/customer-accounts/{client_id}/payments",
                          json={"entry_date": TODAY, "amount_minor": amount, "method": "cash"})
    assert response.status_code == 200, response.text
    return response.json()


async def put_org(world, org, user: int | None = None, **settings):
    current = (await call(world, org, "GET", "")).json()
    keep = {k: v for k, v in current.items() if k in OrganizationPayload.model_fields and v is not None and k != "meta_json"
            and not k.startswith("account_sales_")}
    return await world.request("PUT", base(org), user or org.owner_id, json={**keep, **settings})


async def prefixes(world, org) -> tuple[str, str, str]:
    body = (await call(world, org, "GET", "")).json()
    return body["account_sale_prefix"], body["account_receipt_prefix"], body["account_return_prefix"]


# ------------------------------------------------------------------------------------------------------------ the defaults

async def test_the_defaults_are_the_numbers_it_always_had(world):
    a = world.a
    client = await fresh(world, a)
    assert await prefixes(world, a) == ("S-", "R-", "RT-")
    done = await sale(world, a, client, 500, paid_now_minor=100)
    assert done["sale"]["reference_no"] == "S-000001" and done["payment"]["reference_no"] == "R-000001"
    assert (await pay(world, a, client))["reference_no"] == "R-000002"
    returned = await call(world, a, "POST", f"/customer-accounts/{client}/returns",
                          json={"entry_date": TODAY, "amount_minor": 50, "refund_now": True})
    assert returned.status_code == 200, returned.text
    assert returned.json()["return"]["reference_no"] == "RT-000001" and returned.json()["refund"]["reference_no"] == "RF-000001"


# ---------------------------------------------------------------------------------------------------------- custom prefixes

async def test_custom_prefixes_apply_to_sales_receipts_and_returns_only(world):
    a = world.a
    client = await fresh(world, a)
    response = await put_org(world, a, account_sale_prefix="INV/", account_receipt_prefix="RCPT-", account_return_prefix="CN-")
    assert response.status_code == 200, response.text
    assert (response.json()["account_sale_prefix"], response.json()["account_receipt_prefix"], response.json()["account_return_prefix"]) \
        == ("INV/", "RCPT-", "CN-")
    done = await sale(world, a, client, 500, paid_now_minor=100)
    assert done["sale"]["reference_no"] == "INV/000001" and done["payment"]["reference_no"] == "RCPT-000001"
    assert (await pay(world, a, client))["reference_no"] == "RCPT-000002"
    returned = await call(world, a, "POST", f"/customer-accounts/{client}/returns",
                          json={"entry_date": TODAY, "amount_minor": 50, "refund_now": True})
    assert returned.json()["return"]["reference_no"] == "CN-000001"
    assert returned.json()["refund"]["reference_no"] == "RF-000001"                    # refunds keep their fixed prefix
    opening = await call(world, a, "POST", f"/customer-accounts/{await new_client(world, a, 'Other')}/opening-balance",
                         json={"entry_date": "2026-03-01", "amount_minor": 70})
    assert opening.json()["reference_no"] == "OB-000001"


async def test_one_prefix_can_change_alone_and_the_others_keep_their_numbers(world):
    a = world.a
    client = await fresh(world, a)
    await sale(world, a, client)
    await pay(world, a, client)
    assert (await put_org(world, a, account_sale_prefix="BILL-")).status_code == 200
    assert await prefixes(world, a) == ("BILL-", "R-", "RT-")
    assert (await sale(world, a, client))["sale"]["reference_no"] == "BILL-000001"
    assert (await pay(world, a, client))["reference_no"] == "R-000002"


async def test_switching_the_prefix_starts_its_own_sequence_and_switching_back_continues_the_old_one(world):
    a = world.a
    client = await fresh(world, a)
    assert [(await sale(world, a, client))["sale"]["reference_no"] for _ in range(3)] == ["S-000001", "S-000002", "S-000003"]
    await put_org(world, a, account_sale_prefix="INV-")
    assert [(await sale(world, a, client))["sale"]["reference_no"] for _ in range(2)] == ["INV-000001", "INV-000002"]
    await put_org(world, a, account_sale_prefix="S-")
    assert (await sale(world, a, client))["sale"]["reference_no"] == "S-000004"       # max existing + 1, nothing renumbered
    rows = await world.db.query("SELECT reference_no FROM account_entries WHERE org_id = ? AND entry_type = 'SALE' ORDER BY id", [a.org_id])
    assert [r["reference_no"] for r in rows] == ["S-000001", "S-000002", "S-000003", "INV-000001", "INV-000002", "S-000004"]


async def test_a_prefix_without_a_dash_never_reads_an_existing_dash_number_as_negative(world):
    a = world.a
    client = await fresh(world, a)
    await sale(world, a, client)                                                      # S-000001
    await put_org(world, a, account_sale_prefix="S")
    assert (await sale(world, a, client))["sale"]["reference_no"] == "S000001"
    assert (await sale(world, a, client))["sale"]["reference_no"] == "S000002"


async def test_numbers_are_unique_and_gapless_under_repeated_writes(world):
    a = world.a
    client = await fresh(world, a)
    await put_org(world, a, account_sale_prefix="B-")
    made = [(await sale(world, a, client, 10 + i))["sale"]["reference_no"] for i in range(12)]
    assert made == [f"B-{n:06d}" for n in range(1, 13)]
    stored = await world.db.query("SELECT reference_no FROM account_entries WHERE org_id = ? AND entry_type = 'SALE'", [a.org_id])
    assert len({r["reference_no"] for r in stored}) == len(stored) == 12


async def test_a_void_keeps_its_number_and_the_next_bill_does_not_reuse_it(world):
    a = world.a
    client = await fresh(world, a)
    await put_org(world, a, account_sale_prefix="V-")
    first, second = (await sale(world, a, client))["sale"], (await sale(world, a, client))["sale"]
    voided = await call(world, a, "POST", f"/customer-accounts/entries/{second['id']}/void", json={"reason": "mistake"})
    assert voided.status_code == 200 and voided.json()["reference_no"] == "V-000002"
    assert (await sale(world, a, client))["sale"]["reference_no"] == "V-000003"
    assert first["reference_no"] == "V-000001"


async def test_receipts_and_returns_count_independently_of_sales(world):
    a = world.a
    client = await fresh(world, a)
    await put_org(world, a, account_sale_prefix="A-", account_receipt_prefix="B-", account_return_prefix="C-")
    await sale(world, a, client, 1000)
    await sale(world, a, client, 1000)
    assert (await pay(world, a, client))["reference_no"] == "B-000001"
    assert (await sale(world, a, client))["sale"]["reference_no"] == "A-000003"
    assert (await pay(world, a, client))["reference_no"] == "B-000002"
    returned = await call(world, a, "POST", f"/customer-accounts/{client}/returns", json={"entry_date": TODAY, "amount_minor": 5})
    assert returned.json()["return"]["reference_no"] == "C-000001"


async def test_an_explicit_reference_number_still_counts_when_it_has_the_prefix(world):
    a = world.a
    client = await fresh(world, a)
    await put_org(world, a, account_sale_prefix="E-")
    await sale(world, a, client, 100, reference_no="E-000010")
    await sale(world, a, client, 100, reference_no="HAND-1")
    assert (await sale(world, a, client))["sale"]["reference_no"] == "E-000011"


async def test_another_org_keeps_its_own_prefixes(world):
    a, b = world.a, world.b
    await fresh(world, a)
    await put_org(world, a, account_sale_prefix="ONLY-A-")
    assert await prefixes(world, b) == ("S-", "R-", "RT-")


# ---------------------------------------------------------------------------------------------------------------- validation

@pytest.mark.parametrize("field,value,message", [
    ("account_sale_prefix", "", credit_terms.PREFIX_LENGTH),
    ("account_sale_prefix", "   ", credit_terms.PREFIX_LENGTH),
    ("account_sale_prefix", "ABCDEFGHIJK", credit_terms.PREFIX_LENGTH),
    ("account_sale_prefix", "S_", credit_terms.PREFIX_CHARACTERS),
    ("account_sale_prefix", "S 1-", credit_terms.PREFIX_CHARACTERS),
    ("account_receipt_prefix", "R#", credit_terms.PREFIX_CHARACTERS),
    ("account_receipt_prefix", "₹-", credit_terms.PREFIX_CHARACTERS),
    ("account_sale_prefix", "S-1", credit_terms.PREFIX_ENDING),
    ("account_return_prefix", "2026", credit_terms.PREFIX_ENDING),
    ("account_sale_prefix", "RF-", credit_terms.PREFIX_RESERVED),
    ("account_receipt_prefix", "ob-", credit_terms.PREFIX_RESERVED),
    ("account_return_prefix", "AD-", credit_terms.PREFIX_RESERVED),
    ("account_sale_prefix", "R-", credit_terms.PREFIX_DIFFERENT),         # the receipt prefix today
    ("account_receipt_prefix", "rt-", credit_terms.PREFIX_DIFFERENT),     # case-insensitive: RT- is the return prefix today
    ("account_return_prefix", "S-", credit_terms.PREFIX_DIFFERENT),
])
async def test_invalid_prefixes_are_rejected_with_a_plain_message(world, field, value, message):
    a = world.a
    response = await put_org(world, a, **{field: value})
    assert response.status_code == 422 and response.json()["detail"] == message, response.text
    assert await prefixes(world, a) == ("S-", "R-", "RT-")


async def test_the_accepted_characters_and_edge_lengths(world):
    a = world.a
    assert (await put_org(world, a, account_sale_prefix="Ab/9-", account_receipt_prefix="0123456789"[:9] + "/", account_return_prefix="x")).status_code == 200
    assert await prefixes(world, a) == ("Ab/9-", "012345678/", "x")
    assert (await put_org(world, a, account_sale_prefix="  Pad-  ")).status_code == 200
    assert (await prefixes(world, a))[0] == "Pad-"                                     # trimmed


async def test_two_prefixes_can_be_swapped_in_one_request(world):
    a = world.a
    response = await put_org(world, a, account_sale_prefix="R-", account_receipt_prefix="S-")
    assert response.status_code == 200, response.text
    assert await prefixes(world, a) == ("R-", "S-", "RT-")


async def test_a_null_prefix_leaves_it_alone(world):
    a = world.a
    assert (await put_org(world, a, account_sale_prefix=None)).status_code == 200
    assert await prefixes(world, a) == ("S-", "R-", "RT-")


async def test_only_owner_and_admin_change_prefixes(world):
    a = world.a
    for user, expected in ((a.owner_id, 200), (a.admin_id, 200), (a.member_id, 403), (a.viewer_id, 403), (a.cashier_id, 403)):
        assert (await put_org(world, a, user, account_sale_prefix="OK-")).status_code == expected, user


async def test_a_prefix_change_is_an_event_and_a_resend_is_not(world):
    a = world.a
    await put_org(world, a, account_sale_prefix="EV-")
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await put_org(world, a, account_sale_prefix="EV-")
    again = await world.db.query("SELECT payload_json FROM events WHERE id > ? AND event_type = 'org.settings_changed'", [before])
    assert len(again) == 1 and "retail_settings" not in (again[0]["payload_json"] or "")
    last = await world.db.query("SELECT payload_json FROM events WHERE event_type = 'org.settings_changed' AND payload_json LIKE '%EV-%'")
    assert json.loads(last[0]["payload_json"]) == {"retail_settings": {"account_sale_prefix": "EV-"}}


async def test_the_cashier_can_read_the_prefixes_with_the_organization(world):
    a = world.a
    response = await call(world, a, "GET", "", a.cashier_id)
    assert response.status_code == 200 and response.json()["account_sale_prefix"] == "S-"
