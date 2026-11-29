"""Customer credit terms (credit days, credit limit) and the organization's limit policy (docs/retail-api-contract.md, "Credit terms and
limits"): response shapes that do not change for customers without terms, setting and clearing terms, due date precedence, the off / warn
/ block policy on sales (owner/admin override, cash sales counting only their unpaid part, the equal-to-limit boundary), the read-only
credit check, other currencies, roles, tenancy and events."""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app import customer_accounts, credit_terms
from app.schemas import OrganizationPayload

TODAY = "2026-03-15"
OVER = "This sale would take the customer over their credit limit"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def call(world, org, method: str, path: str, user: int | None = None, **kwargs):
    return await world.request(method, base(org) + path, user or org.owner_id, **kwargs)


async def new_client(world, org, name: str = "Ravi", **extra) -> int:
    response = await call(world, org, "POST", "/clients", json={"name": name, **extra})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def set_terms(world, org, client_id: int, user: int | None = None, **body):
    return await call(world, org, "PUT", f"/customer-accounts/{client_id}/credit-terms", user, json=body)


async def set_policy(world, org, policy: str) -> None:
    await world.db.execute("UPDATE orgs SET credit_limit_policy = ? WHERE id = ?", [policy, org.org_id])


async def sale_response(world, org, client_id: int, amount: int, user: int | None = None, day: str = "2026-03-10", **extra):
    return await call(world, org, "POST", f"/customer-accounts/{client_id}/sales", user,
                      json={"entry_date": day, "amount_minor": amount, **extra})


async def sale(world, org, client_id: int, amount: int, user: int | None = None, **extra) -> dict:
    response = await sale_response(world, org, client_id, amount, user, **extra)
    assert response.status_code == 200, response.text
    return response.json()


async def statement(world, org, client_id: int, user: int | None = None) -> dict:
    response = await call(world, org, "GET", f"/customer-accounts/{client_id}/statement", user)
    assert response.status_code == 200, response.text
    return response.json()


async def accounts(world, org, query: str = "") -> dict:
    response = await call(world, org, "GET", f"/customer-accounts{query}")
    assert response.status_code == 200, response.text
    return response.json()


async def check(world, org, client_id: int, amount: int, user: int | None = None):
    return await call(world, org, "GET", f"/customer-accounts/{client_id}/credit-check?amount_minor={amount}", user)


async def events(world, event_type: str) -> list[dict]:
    rows = await world.db.query("SELECT entity_id, payload_json, created_by_user_id FROM events WHERE event_type = ? ORDER BY id", [event_type])
    return [{**row, "payload": json.loads(row["payload_json"] or "{}")} for row in rows]


# ------------------------------------------------------------------------------------------------ shapes without terms

async def test_responses_are_unchanged_for_customers_without_terms(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    done = await sale(world, a, client, 1000, paid_now_minor=200)
    assert set(done) == {"sale", "payment"}                                       # no credit_warning key
    st = await statement(world, a, client)
    assert set(st["client"]) == {"id", "name", "phone", "email"}
    listing = await accounts(world, a)
    row = next(r for r in listing["data"] if r["client_id"] == client)
    assert set(row) == {"client_id", "name", "phone", "balance_minor", "overdue_minor", "oldest_overdue_days", "last_payment_date",
                        "last_entry_date"}
    assert set(listing["summary"]) == {"total_owed_minor", "customers_owing", "overdue_minor"}


async def test_the_policy_alone_changes_no_response_shape(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await set_policy(world, a, "block")
    assert set((await sale(world, a, client, 1000))) == {"sale", "payment"}      # no limit on this customer: nothing to check
    assert set((await statement(world, a, client))["client"]) == {"id", "name", "phone", "email"}
    assert "customers_over_limit" not in (await accounts(world, a))["summary"]


# --------------------------------------------------------------------------------------------------- set and clear terms

async def test_terms_are_set_read_back_and_cleared(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 300)
    response = await set_terms(world, a, client, a.admin_id, credit_days=30, credit_limit_minor=1000)
    assert response.status_code == 200, response.text
    assert response.json() == {"client_id": client, "credit_days": 30, "credit_limit_minor": 1000, "credit_used_minor": 300,
                               "credit_available_minor": 700, "over_limit": False}
    client_block = (await statement(world, a, client))["client"]
    assert client_block == {"id": client, "name": "Ravi", "phone": "", "email": "", "credit_days": 30, "credit_limit_minor": 1000,
                            "credit_used_minor": 300, "credit_available_minor": 700, "over_limit": False}
    row = next(r for r in (await accounts(world, a))["data"] if r["client_id"] == client)
    assert row["credit_limit_minor"] == 1000 and row["credit_available_minor"] == 700 and row["over_limit"] is False
    # only the key sent changes
    again = await set_terms(world, a, client, credit_limit_minor=None)
    assert again.json()["credit_days"] == 30 and again.json()["credit_limit_minor"] is None and again.json()["credit_available_minor"] is None
    assert again.json()["over_limit"] is False
    cleared = await set_terms(world, a, client, credit_days=None, credit_limit_minor=None)
    assert cleared.status_code == 200 and cleared.json()["credit_days"] is None
    assert set((await statement(world, a, client))["client"]) == {"id", "name", "phone", "email"}     # back to the original shape


async def test_a_limit_of_zero_is_a_limit_and_null_is_none(world):
    a = world.a
    client = await new_client(world, a)
    assert (await set_terms(world, a, client, credit_limit_minor=0)).json()["credit_limit_minor"] == 0
    assert (await check(world, a, client, 1)).json()["over_by_minor"] == 1


@pytest.mark.parametrize("body", [{"credit_days": 3651}, {"credit_days": -1}, {"credit_limit_minor": -1}, {"credit_days": "x"}, {},
                                  {"credit_limit_minor": 10**13 + 1}, {"credit_days": 1, "extra": 1}])
async def test_invalid_terms_are_rejected(world, body):
    a = world.a
    client = await new_client(world, a)
    assert (await set_terms(world, a, client, **body)).status_code == 422
    assert (await call(world, a, "PUT", f"/customer-accounts/{client}/credit-terms", json={"credit_days": 3650, "credit_limit_minor": 0})).status_code == 200


async def test_the_walk_in_customer_has_no_credit_terms(world):
    a = world.a
    walk_in = (await call(world, a, "POST", "/customer-accounts/walk-in")).json()["client_id"]
    response = await set_terms(world, a, walk_in, credit_limit_minor=100)
    assert response.status_code == 422 and response.json()["detail"] == credit_terms.WALK_IN_NO_TERMS


async def test_editing_the_customer_keeps_the_terms(world):
    a = world.a
    client = await new_client(world, a)
    await set_terms(world, a, client, credit_days=14, credit_limit_minor=5000)
    edited = await call(world, a, "PUT", f"/clients/{client}", json={"name": "Ravi Kumar", "meta_json": {"note": "x"}})
    assert edited.status_code == 200, edited.text
    st = (await statement(world, a, client))["client"]
    assert st["name"] == "Ravi Kumar" and st["credit_days"] == 14 and st["credit_limit_minor"] == 5000


async def test_setting_terms_records_an_event_with_before_and_after(world):
    a = world.a
    client = await new_client(world, a)
    await set_terms(world, a, client, a.admin_id, credit_days=10, credit_limit_minor=700)
    await set_terms(world, a, client, a.owner_id, credit_limit_minor=None)
    first, second = await events(world, "account.credit_terms_set")
    assert first["entity_id"] == client and first["created_by_user_id"] == a.admin_id
    assert first["payload"] == {"client_id": client, "before": {"credit_days": None, "credit_limit_minor": None},
                                "after": {"credit_days": 10, "credit_limit_minor": 700}}
    assert second["payload"]["before"] == {"credit_days": 10, "credit_limit_minor": 700}
    assert second["payload"]["after"] == {"credit_days": 10, "credit_limit_minor": None}


async def test_terms_roles_and_tenancy(world):
    a, b = world.a, world.b
    client = await new_client(world, a)
    for user, expected in ((a.owner_id, 200), (a.admin_id, 200), (a.member_id, 403), (a.viewer_id, 403), (a.cashier_id, 403)):
        assert (await set_terms(world, a, client, user, credit_days=5)).status_code == expected, user
    foreign = await world.request("PUT", base(b) + f"/customer-accounts/{client}/credit-terms", b.owner_id, json={"credit_days": 5})
    assert foreign.status_code == 404                                                # a's customer through b's own organization
    other_org = await world.request("PUT", base(a) + f"/customer-accounts/{client}/credit-terms", b.owner_id, json={"credit_days": 5})
    assert other_org.status_code in (403, 404)                                       # b's owner on a's organization


async def test_a_member_cannot_clear_or_raise_a_limit_to_get_around_the_block_policy(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=900)
    for body in ({"credit_limit_minor": None}, {"credit_limit_minor": 10**6}, {"credit_days": 5}):
        response = await set_terms(world, a, client, a.member_id, **body)
        assert response.status_code == 403, (body, response.text)
    stored = await world.db.one("SELECT credit_days, credit_limit_minor FROM clients WHERE id = ?", [client])
    assert stored["credit_limit_minor"] == 1000 and stored["credit_days"] is None
    refused = await sale_response(world, a, client, 500, a.member_id, day=TODAY)
    assert refused.status_code == 409 and refused.json()["detail"] == OVER
    # an owner or admin can still change the limit
    assert (await set_terms(world, a, client, a.admin_id, credit_limit_minor=None)).status_code == 200


async def test_concurrent_terms_writes_never_lose_an_update(world):
    a = world.a
    client = await new_client(world, a)
    await set_terms(world, a, client, credit_days=10, credit_limit_minor=500)
    stale = await world.db.one("SELECT * FROM clients WHERE org_id = ? AND id = ?", [a.org_id, client])      # what a slow request read
    await set_terms(world, a, client, credit_limit_minor=900)                                               # somebody else wins
    # the same key from the stale snapshot is a conflict, writes nothing and records no event
    events_before = len(await events(world, "account.credit_terms_set"))
    with pytest.raises(HTTPException) as lost:
        await credit_terms.set_terms(world.db, a.org_id, stale, credit_terms.CreditTermsPayload(credit_limit_minor=100))
    assert lost.value.status_code == 409 and lost.value.detail == credit_terms.TERMS_CHANGED
    assert credit_terms.TERMS_CHANGED == "These credit terms were just changed; reload and try again"
    assert len(await events(world, "account.credit_terms_set")) == events_before
    row = await world.db.one("SELECT credit_days, credit_limit_minor FROM clients WHERE id = ?", [client])
    assert row["credit_limit_minor"] == 900
    # a different key from the stale snapshot is written alone: the other column keeps the newer value
    await credit_terms.set_terms(world.db, a.org_id, stale, credit_terms.CreditTermsPayload(credit_days=20))
    row = await world.db.one("SELECT credit_days, credit_limit_minor FROM clients WHERE id = ?", [client])
    assert row["credit_days"] == 20 and row["credit_limit_minor"] == 900
    # NULL compares too: clearing a value somebody else already cleared is not a silent success
    await set_terms(world, a, client, credit_days=None)
    with pytest.raises(HTTPException):
        await credit_terms.set_terms(world.db, a.org_id, {**stale, "credit_days": 20}, credit_terms.CreditTermsPayload(credit_days=7))


# ------------------------------------------------------------------------------------------------------ due date precedence

async def due_of(world, org, client_id: int) -> str:
    done = await sale(world, org, client_id, 100, day="2026-03-01")
    return done["sale"]["due_date"]


async def test_due_date_uses_the_column_then_the_legacy_meta_then_the_org_default(world):
    a = world.a
    await clear_ledger(world, a)
    await world.db.execute("UPDATE orgs SET default_due_days = 15 WHERE id = ?", [a.org_id])
    plain = await new_client(world, a, "Plain")
    assert await due_of(world, a, plain) == "2026-03-16"                              # org default
    legacy = await new_client(world, a, "Legacy", meta_json={"credit_days": 7})
    assert await due_of(world, a, legacy) == "2026-03-08"                             # legacy meta_json.credit_days
    column = await new_client(world, a, "Column", meta_json={"credit_days": 7})
    await set_terms(world, a, column, credit_days=45)
    assert await due_of(world, a, column) == "2026-04-15"                             # the column wins over the legacy key
    zero = await new_client(world, a, "Zero")
    await set_terms(world, a, zero, credit_days=0)
    assert await due_of(world, a, zero) == "2026-03-01"                               # 0 days is a value, not "unset"
    await set_terms(world, a, column, credit_days=None)
    assert await due_of(world, a, column) == "2026-03-08"                             # cleared: back to the legacy key


async def test_an_explicit_due_date_still_wins(world):
    a = world.a
    client = await new_client(world, a)
    await set_terms(world, a, client, credit_days=45)
    done = await sale(world, a, client, 100, day="2026-03-01", due_date="2026-03-02")
    assert done["sale"]["due_date"] == "2026-03-02"


# ----------------------------------------------------------------------------------------------------------------- policy

async def limited_client(world, org, limit: int = 1000, owed: int = 0, name: str = "Anita") -> int:
    client = await new_client(world, org, name)
    await set_terms(world, org, client, credit_limit_minor=limit)
    if owed:
        await sale(world, org, client, owed)
    return client


async def test_policy_off_ignores_the_limit(world):
    a = world.a
    await clear_ledger(world, a)
    client = await limited_client(world, a, 1000)
    done = await sale(world, a, client, 5000)
    assert "credit_warning" not in done
    assert (await statement(world, a, client))["client"]["over_limit"] is True       # the figures still say so


async def test_policy_warn_lets_the_sale_through_and_says_how_far_over(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "warn")
    client = await limited_client(world, a, 1000, owed=400)
    inside = await sale(world, a, client, 600)                                        # lands exactly on the limit
    assert "credit_warning" not in inside
    over = await sale(world, a, client, 250)
    assert over["credit_warning"] == {"limit_minor": 1000, "balance_after_minor": 1250, "over_by_minor": 250}
    assert over["sale"]["amount_minor"] == 250                                        # recorded all the same


async def test_policy_block_refuses_a_sale_over_the_limit_and_allows_equal(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=400)
    refused = await sale_response(world, a, client, 601)
    assert refused.status_code == 409 and refused.json()["detail"] == OVER
    assert (await sale_response(world, a, client, 600)).status_code == 200            # balance 1000 = the limit: allowed
    assert (await statement(world, a, client))["summary"]["balance_due_minor"] == 1000
    assert (await sale_response(world, a, client, 1)).status_code == 409              # now one unit more is over
    stored = await world.db.query("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ? AND client_id = ? AND entry_type = 'SALE'",
                                  [a.org_id, client])
    assert stored[0]["n"] == 2                                                        # the refused sales left nothing behind


async def test_owner_and_admin_can_override_a_block_and_it_is_recorded(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=900)
    done = await sale_response(world, a, client, 500, a.admin_id, override_credit_limit=True)
    assert done.status_code == 200, done.text
    assert "credit_warning" not in done.json()
    done = await sale_response(world, a, client, 100, a.owner_id, override_credit_limit=True)
    assert done.status_code == 200
    first, second = [e for e in await events(world, "account.sale_recorded") if "credit_limit_override" in e["payload"]]
    assert first["payload"]["credit_limit_override"] == {"limit_minor": 1000, "balance_after_minor": 1400, "over_by_minor": 400}
    assert first["created_by_user_id"] == a.admin_id and second["created_by_user_id"] == a.owner_id
    # the flag on a sale that is within the limit records nothing
    fine = await limited_client(world, a, 1000, name="Fine")
    await sale(world, a, fine, 100, a.owner_id, override_credit_limit=True)
    last = (await events(world, "account.sale_recorded"))[-1]
    assert "credit_limit_override" not in last["payload"]


async def test_member_and_cashier_cannot_override_a_block(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=900)
    for user in (a.member_id, a.cashier_id):
        for extra in ({}, {"override_credit_limit": True}):
            response = await sale_response(world, a, client, 500, user, day=TODAY, **extra)
            assert response.status_code == 409 and response.json()["detail"] == OVER, (user, extra, response.text)
    assert (await sale_response(world, a, client, 100, a.cashier_id, day=TODAY)).status_code == 200      # within the limit: fine for a cashier


async def test_a_cash_sale_counts_only_its_unpaid_part(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=900)
    assert (await sale_response(world, a, client, 800, paid_now_minor=600)).status_code == 409        # 200 on credit: 1100 > 1000
    ok = await sale_response(world, a, client, 800, paid_now_minor=700)                               # 100 on credit: exactly 1000
    assert ok.status_code == 200, ok.text
    fully_paid = await sale_response(world, a, client, 5000, paid_now_minor=5000)                     # nothing on credit: never refused
    assert fully_paid.status_code == 200


async def test_payments_returns_and_opening_balances_are_never_limited(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 100)
    opening = await call(world, a, "POST", f"/customer-accounts/{client}/opening-balance", json={"entry_date": "2026-03-01", "amount_minor": 9000})
    assert opening.status_code == 200
    payment = await call(world, a, "POST", f"/customer-accounts/{client}/payments",
                         json={"entry_date": TODAY, "amount_minor": 50, "method": "cash"})
    assert payment.status_code == 200
    # still over the limit after the payment: a new credit sale is refused, a cash sale for the full amount is not
    assert (await sale_response(world, a, client, 10)).status_code == 409
    assert (await sale_response(world, a, client, 10, paid_now_minor=10)).status_code == 200


async def test_a_customer_in_credit_may_buy_up_to_limit_plus_credit(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000)
    await call(world, a, "POST", f"/customer-accounts/{client}/payments", json={"entry_date": TODAY, "amount_minor": 500, "method": "cash"})
    body = (await check(world, a, client, 1500)).json()
    assert body["balance_minor"] == -500 and body["balance_after_minor"] == 1000 and body["over_by_minor"] == 0 and body["allowed"] is True
    assert (await statement(world, a, client))["client"]["credit_used_minor"] == 0
    assert (await sale_response(world, a, client, 1501)).status_code == 409


async def test_other_currency_entries_do_not_count_toward_the_limit(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=300)
    currency = (await call(world, a, "GET", "")).json()["currency"]
    other = "USD" if currency != "USD" else "EUR"
    await world.db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no) "
        "VALUES (?, ?, 'OPENING', 'DEBIT', 99999, ?, '2026-03-01', 'OB-FOREIGN')", [a.org_id, client, other])
    body = (await check(world, a, client, 700)).json()
    assert body["balance_minor"] == 300 and body["over_by_minor"] == 0
    assert (await sale_response(world, a, client, 700)).status_code == 200
    assert (await statement(world, a, client))["client"]["credit_used_minor"] == 1000


async def test_a_voided_sale_frees_the_limit(world):
    a = world.a
    await clear_ledger(world, a)
    await set_policy(world, a, "block")
    client = await limited_client(world, a, 1000, owed=900)
    entry = (await statement(world, a, client))["entries"][0]["id"]
    await call(world, a, "POST", f"/customer-accounts/entries/{entry}/void", json={"reason": "wrong"})
    assert (await sale_response(world, a, client, 1000)).status_code == 200


# ---------------------------------------------------------------------------------------------------------- credit check

async def test_credit_check_reports_the_outcome_under_each_policy(world):
    a = world.a
    await clear_ledger(world, a)
    client = await limited_client(world, a, 1000, owed=400)
    expected = {"limit_minor": 1000, "balance_minor": 400, "balance_after_minor": 1100, "over_by_minor": 100}
    for policy, allowed in (("off", True), ("warn", True), ("block", False)):
        await set_policy(world, a, policy)
        response = await check(world, a, client, 700)
        assert response.status_code == 200 and response.json() == {**expected, "policy": policy, "allowed": allowed}
    await set_policy(world, a, "block")
    assert (await check(world, a, client, 600)).json()["allowed"] is True            # equal to the limit
    assert (await check(world, a, client, 0)).json()["balance_after_minor"] == 400


async def test_credit_check_without_a_limit_allows_everything(world):
    a = world.a
    await set_policy(world, a, "block")
    client = await new_client(world, a, "NoLimit")
    body = (await check(world, a, client, 123456)).json()
    assert body["limit_minor"] is None and body["over_by_minor"] == 0 and body["allowed"] is True and body["policy"] == "block"


async def test_credit_check_roles_validation_and_tenancy(world):
    a, b = world.a, world.b
    client = await limited_client(world, a, 1000)
    for user in (a.owner_id, a.admin_id, a.member_id, a.viewer_id, a.cashier_id):
        assert (await check(world, a, client, 10, user)).status_code == 200, user
    assert (await call(world, a, "GET", f"/customer-accounts/{client}/credit-check")).status_code == 422
    assert (await check(world, a, client, -1)).status_code == 422
    assert (await world.request("GET", base(b) + f"/customer-accounts/{client}/credit-check?amount_minor=1", b.owner_id)).status_code == 404


async def test_the_credit_check_changes_nothing(world):
    a = world.a
    client = await limited_client(world, a, 1000)
    before = (await world.db.one("SELECT COUNT(*) AS n FROM events"))["n"]
    await check(world, a, client, 10)
    assert (await world.db.one("SELECT COUNT(*) AS n FROM events"))["n"] == before


# ------------------------------------------------------------------------------------------------------ list and summary

async def test_the_list_flags_customers_over_their_limit(world):
    a = world.a
    await clear_ledger(world, a)
    over = await limited_client(world, a, 100, owed=500, name="Over")
    under = await limited_client(world, a, 1000, owed=500, name="Under")
    plain = await new_client(world, a, "Plain")
    listing = await accounts(world, a)
    assert listing["summary"]["customers_over_limit"] == 1
    rows = {r["client_id"]: r for r in listing["data"]}
    assert rows[over]["over_limit"] is True and rows[over]["credit_available_minor"] == 0 and rows[over]["credit_used_minor"] == 500
    assert rows[under]["over_limit"] is False and rows[under]["credit_available_minor"] == 500
    assert "over_limit" not in rows[plain] and "credit_limit_minor" not in rows[plain]
    only = await accounts(world, a, "?over_limit=true")
    assert [r["client_id"] for r in only["data"]] == [over] and only["total"] == 1
    assert (await accounts(world, a, "?over_limit=false"))["total"] == (await accounts(world, a))["total"]


# ------------------------------------------------------------------------------------------------------- policy setting

async def put_org(world, org, user: int | None = None, **settings):
    current = (await call(world, org, "GET", "")).json()
    keep = {k: v for k, v in current.items() if k in OrganizationPayload.model_fields and v is not None and k != "meta_json"
            and not k.startswith("account_sales_")}
    return await world.request("PUT", base(org), user or org.owner_id, json={**keep, **settings})


async def test_the_policy_is_set_through_the_organization_update(world):
    a = world.a
    assert (await call(world, a, "GET", "")).json()["credit_limit_policy"] == "off"
    response = await put_org(world, a, credit_limit_policy="block")
    assert response.status_code == 200, response.text
    assert response.json()["credit_limit_policy"] == "block"
    assert (await put_org(world, a, a.admin_id, credit_limit_policy=" WARN ")).json()["credit_limit_policy"] == "warn"
    for bad in ("strict", "", "blocked"):
        refused = await put_org(world, a, credit_limit_policy=bad)
        assert refused.status_code == 422 and refused.json()["detail"] == credit_terms.POLICY_INVALID, bad
    assert (await put_org(world, a, a.member_id, credit_limit_policy="off")).status_code == 403
    assert (await call(world, a, "GET", "")).json()["credit_limit_policy"] == "warn"


async def test_resending_the_organization_unchanged_changes_and_records_nothing_about_credit(world):
    a = world.a
    await put_org(world, a, credit_limit_policy="block")
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    assert (await put_org(world, a, credit_limit_policy="block")).status_code == 200
    rows = await world.db.query("SELECT payload_json FROM events WHERE id > ? AND event_type = 'org.settings_changed'", [before])
    assert len(rows) == 1 and "retail_settings" not in (rows[0]["payload_json"] or "")
    assert (await put_org(world, a, credit_limit_policy="warn")).status_code == 200
    last = await world.db.query("SELECT payload_json FROM events WHERE event_type = 'org.settings_changed' ORDER BY id DESC LIMIT 1")
    assert json.loads(last[0]["payload_json"]) == {"retail_settings": {"credit_limit_policy": "warn"}}


async def test_the_policy_and_terms_of_another_org_are_separate(world):
    a, b = world.a, world.b
    await set_policy(world, a, "block")
    assert (await world.request("GET", base(b), b.owner_id)).json()["credit_limit_policy"] == "off"
    client = await limited_client(world, b, 10, owed=0, name="Elsewhere")
    assert (await sale_response(world, b, client, 1000)).status_code == 200            # b's policy is off
