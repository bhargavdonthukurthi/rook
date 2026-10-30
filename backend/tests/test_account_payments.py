"""Money received through customer accounts (GET /customer-accounts/payments): ordering, paging, filters, voids, cash sales, settles, roles, tenancy."""
from __future__ import annotations

import pytest

from app import customer_accounts

TODAY = "2026-03-15"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def received(world, org, query: str = "", user: int | None = None) -> dict:
    response = await get(world, org, f"/customer-accounts/payments{query}", user)
    assert response.status_code == 200, response.text
    return response.json()


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await post(world, org, "/clients", {"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int, day: str = "2026-03-01", **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", {"entry_date": day, "amount_minor": amount, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def pay(world, org, client_id: int, amount: int, day: str = "2026-03-10", method: str = "cash", **extra) -> dict:
    response = await post(world, org, f"/customer-accounts/{client_id}/payments", {"entry_date": day, "amount_minor": amount, "method": method, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def void(world, org, entry_id: int):
    response = await post(world, org, f"/customer-accounts/entries/{entry_id}/void", {"reason": "mistake"})
    assert response.status_code == 200, response.text


async def clear_ledger(world, org) -> None:
    """The world seeds one old credit sale per org; tests that need an empty ledger remove it."""
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


# ------------------------------------------------------------------------------------------------------ shape and ordering

async def test_an_empty_ledger_gives_an_empty_page(world):
    a = world.a
    await clear_ledger(world, a)
    assert await received(world, a) == {"data": [], "total": 0, "limit": 50, "offset": 0}


async def test_rows_carry_the_contract_fields(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    bill = (await sale(world, a, client, 5000, "2026-03-01"))["sale"]
    payment = await pay(world, a, client, 3000, "2026-03-10", "upi", note="part payment")
    (row,) = (await received(world, a))["data"]
    assert row == {
        "id": payment["id"], "client_id": client, "client_name": "Ravi", "amount_minor": 3000, "currency": payment["currency"],
        "entry_date": "2026-03-10", "method": "upi", "reference_no": payment["reference_no"], "note": "part payment",
        "related_entry_id": None,
        "settles": [{"entry_id": bill["id"], "reference_no": bill["reference_no"], "entry_date": "2026-03-01", "amount_minor": 3000}],
    }
    assert row["currency"]


async def test_newest_first_by_date_then_id(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    older = (await pay(world, a, client, 100, "2026-03-01"))["id"]
    newest = (await pay(world, a, client, 200, "2026-03-12"))["id"]
    same_day_first = (await pay(world, a, client, 300, "2026-03-05"))["id"]
    same_day_second = (await pay(world, a, client, 400, "2026-03-05"))["id"]
    body = await received(world, a)
    assert [r["id"] for r in body["data"]] == [newest, same_day_second, same_day_first, older]
    assert body["total"] == 4


async def test_only_payment_entries_are_listed(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await sale(world, a, client, 5000)
    await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-02", "amount_minor": 100})
    await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2026-01-01", "amount_minor": 700})
    kept = (await pay(world, a, client, 250))["id"]
    assert [r["id"] for r in (await received(world, a))["data"]] == [kept]


# -------------------------------------------------------------------------------------------------------------- paging

async def test_paging_walks_the_whole_list_once(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    ids = [(await pay(world, a, client, 100 + i, f"2026-03-{i + 1:02d}"))["id"] for i in range(5)]
    expected = list(reversed(ids))
    first = await received(world, a, "?limit=2")
    assert (first["total"], first["limit"], first["offset"]) == (5, 2, 0) and [r["id"] for r in first["data"]] == expected[:2]
    second = await received(world, a, "?limit=2&offset=2")
    assert [r["id"] for r in second["data"]] == expected[2:4] and second["offset"] == 2
    last = await received(world, a, "?limit=2&offset=4")
    assert [r["id"] for r in last["data"]] == expected[4:]
    assert (await received(world, a, "?limit=2&offset=10"))["data"] == []


@pytest.mark.parametrize("query", ["?limit=0", "?limit=201", "?offset=-1", "?limit=abc"])
async def test_bad_paging_is_422(world, query):
    assert (await get(world, world.a, f"/customer-accounts/payments{query}")).status_code == 422


async def test_the_default_limit_is_fifty_and_the_maximum_is_two_hundred(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    for i in range(51):
        await pay(world, a, client, 1 + i, "2026-03-01")
    assert len((await received(world, a))["data"]) == 50
    big = await received(world, a, "?limit=200")
    assert len(big["data"]) == 51 and big["total"] == 51 and big["limit"] == 200


# ------------------------------------------------------------------------------------------------------------- filters

async def test_date_filters_are_inclusive(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    days = {d: (await pay(world, a, client, 100, d))["id"] for d in ("2026-02-28", "2026-03-01", "2026-03-10", "2026-03-31")}
    ids = lambda body: [r["id"] for r in body["data"]]  # noqa: E731
    assert ids(await received(world, a, "?date_from=2026-03-01&date_to=2026-03-10")) == [days["2026-03-10"], days["2026-03-01"]]
    assert ids(await received(world, a, "?date_from=2026-03-10")) == [days["2026-03-31"], days["2026-03-10"]]
    assert ids(await received(world, a, "?date_to=2026-03-01")) == [days["2026-03-01"], days["2026-02-28"]]
    assert (await received(world, a, "?date_from=2026-03-10&date_to=2026-03-10"))["total"] == 1


@pytest.mark.parametrize("query", [
    "?date_from=2026-13-01", "?date_to=2026-02-31", "?date_from=yesterday", "?date_from=2026-3-1", "?date_from=2026-03-10&date_to=2026-03-01",
])
async def test_bad_dates_and_inverted_ranges_are_422(world, query):
    assert (await get(world, world.a, f"/customer-accounts/payments{query}")).status_code == 422


async def test_the_method_filter_matches_one_method_regardless_of_case(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    cash = (await pay(world, a, client, 100, "2026-03-01", "cash"))["id"]
    upi = (await pay(world, a, client, 100, "2026-03-02", "upi"))["id"]
    await pay(world, a, client, 100, "2026-03-03", "card")
    assert [r["id"] for r in (await received(world, a, "?method=upi"))["data"]] == [upi]
    assert [r["id"] for r in (await received(world, a, "?method=CASH"))["data"]] == [cash]
    assert (await received(world, a, "?method=bank"))["total"] == 0


async def test_q_matches_the_customer_name_or_the_reference_and_escapes_wildcards(world):
    a = world.a
    await clear_ledger(world, a)
    ravi = await new_client(world, a, "Ravi Traders")
    mina = await new_client(world, a, "Mina 100%")
    by_name = (await pay(world, a, ravi, 100, "2026-03-01"))["id"]
    by_ref = (await pay(world, a, mina, 200, "2026-03-02", reference_no="CHQ-7781"))["id"]
    assert [r["id"] for r in (await received(world, a, "?q=ravi"))["data"]] == [by_name]
    assert [r["id"] for r in (await received(world, a, "?q=chq-77"))["data"]] == [by_ref]
    assert [r["id"] for r in (await received(world, a, "?q=100%25"))["data"]] == [by_ref]   # a literal percent sign
    assert (await received(world, a, "?q=%25"))["total"] == 1                               # not "match everything"
    assert (await received(world, a, "?q=nobody"))["data"] == []
    assert (await received(world, a, "?q=%20%20"))["total"] == 2                            # blank means no filter
    combined = await received(world, a, "?q=ravi&method=upi")
    assert combined["total"] == 0


# ---------------------------------------------------------------------------------------------------- voids and cash sales

async def test_a_voided_payment_is_not_listed_and_not_counted(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    mistake = (await pay(world, a, client, 900, "2026-03-05"))["id"]
    kept = (await pay(world, a, client, 100, "2026-03-04"))["id"]
    await void(world, a, mistake)
    body = await received(world, a)
    assert [r["id"] for r in body["data"]] == [kept] and body["total"] == 1


async def test_cash_sale_payments_are_listed_and_settle_their_sale(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Walk-in Mina")
    result = await sale(world, a, client, 2500, "2026-03-14", paid_now_minor=2500, method="upi")
    bill, payment = result["sale"], result["payment"]
    (row,) = (await received(world, a))["data"]
    assert row["id"] == payment["id"] and row["amount_minor"] == 2500 and row["method"] == "upi"
    assert row["related_entry_id"] == bill["id"] and row["note"] == "Cash sale"
    assert row["settles"] == [{"entry_id": bill["id"], "reference_no": bill["reference_no"], "entry_date": "2026-03-14", "amount_minor": 2500}]


async def test_voiding_a_cash_sale_removes_its_payment_from_the_list(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    result = await sale(world, a, client, 2500, "2026-03-14", paid_now_minor=2500)
    other = (await pay(world, a, client, 50, "2026-03-01"))["id"]
    assert (await received(world, a))["total"] == 2
    await void(world, a, result["sale"]["id"])
    assert [r["id"] for r in (await received(world, a))["data"]] == [other]


async def test_settles_follow_the_statement_when_one_payment_covers_two_bills(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    first = (await sale(world, a, client, 1000, "2026-03-01"))["sale"]
    second = (await sale(world, a, client, 1000, "2026-03-02"))["sale"]
    payment = await pay(world, a, client, 1500, "2026-03-10")
    (row,) = (await received(world, a))["data"]
    statement = (await get(world, a, f"/customer-accounts/{client}/statement")).json()
    on_statement = next(e for e in statement["entries"] if e["id"] == payment["id"])
    assert row["settles"] == on_statement["settles"]
    assert [(s["entry_id"], s["amount_minor"]) for s in row["settles"]] == [(first["id"], 1000), (second["id"], 500)]


async def test_settles_are_computed_from_the_whole_history_not_only_the_page(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    bill = (await sale(world, a, client, 1000, "2026-03-01"))["sale"]
    early = (await pay(world, a, client, 400, "2026-03-02"))["id"]
    late = (await pay(world, a, client, 400, "2026-03-03"))["id"]
    page = await received(world, a, "?limit=1")            # only the later payment is on the page
    assert [r["id"] for r in page["data"]] == [late]
    assert page["data"][0]["settles"] == [{"entry_id": bill["id"], "reference_no": bill["reference_no"], "entry_date": "2026-03-01", "amount_minor": 400}]
    assert early != late


async def test_a_payment_that_settles_nothing_has_an_empty_settles_list(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    await pay(world, a, client, 700)
    assert (await received(world, a))["data"][0]["settles"] == []


# ---------------------------------------------------------------------------------------------------- roles and tenancy

async def test_a_viewer_can_read_the_list(world):
    a = world.a
    assert (await get(world, a, "/customer-accounts/payments", a.viewer_id)).status_code == 200


async def test_payments_is_a_static_route_not_a_client_id(world):
    a = world.a
    response = await get(world, a, "/customer-accounts/payments")
    assert response.status_code == 200 and set(response.json()) == {"data", "total", "limit", "offset"}


async def test_the_list_records_no_event(world):
    a = world.a
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await received(world, a)
    assert (await world.db.one("SELECT COUNT(*) AS n FROM events WHERE id > ?", [before]))["n"] == 0


async def test_another_orgs_payments_never_appear(world):
    a, b = world.a, world.b
    await clear_ledger(world, a)
    await clear_ledger(world, b)
    mine = await new_client(world, a, "Mine")
    theirs = await new_client(world, b, "Only In B")
    own = (await pay(world, a, mine, 111, "2026-03-01"))["id"]
    await pay(world, b, theirs, 7777, "2026-03-02", reference_no="THEIRS-1")
    body = await received(world, a)
    assert [r["id"] for r in body["data"]] == [own] and body["total"] == 1
    assert "Only In B" not in str(body) and "7777" not in str(body) and "THEIRS-1" not in str(body)
    assert (await received(world, a, "?q=theirs"))["total"] == 0
    assert (await received(world, b))["total"] == 1


async def test_a_disabled_customer_accounts_module_blocks_the_list(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'customer_accounts'", [a.org_id])
    assert (await get(world, a, "/customer-accounts/payments")).status_code in (403, 404)
