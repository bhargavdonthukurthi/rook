"""Sales register and analytics (GET /sales, /sales/summary, /sales/{entry_id}): rows, settlement parity with the statement, filters, sorting,
paging, search, voids, cash sales, summary math, currencies, roles, module gating and tenancy."""
from __future__ import annotations

import pytest

from app import customer_accounts, sales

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


async def listing(world, org, query: str = "", user: int | None = None) -> dict:
    response = await get(world, org, f"/sales{query}", user)
    assert response.status_code == 200, response.text
    return response.json()


async def summary(world, org, query: str = "", user: int | None = None) -> dict:
    response = await get(world, org, f"/sales/summary{query}", user)
    assert response.status_code == 200, response.text
    return response.json()


async def new_client(world, org, name: str = "Ravi") -> int:
    response = await post(world, org, "/clients", {"name": name})
    assert response.status_code < 300, response.text
    return response.json()["id"]


async def sale(world, org, client_id: int, amount: int | None = None, day: str = "2026-03-01", **extra) -> dict:
    body = {"entry_date": day, **extra}
    if amount is not None:
        body["amount_minor"] = amount
    response = await post(world, org, f"/customer-accounts/{client_id}/sales", body)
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


async def new_item(world, org, name: str, cost: int | None) -> int:
    result = await world.db.execute(
        "INSERT INTO items (org_id, name, sku, price_minor, cost_price_minor) VALUES (?, ?, ?, 500, ?)", [org.org_id, name, f"SKU-{name}", cost])
    return int(result.last_insert_id)


def ids(body: dict) -> list[int]:
    return [row["id"] for row in body["data"]]


async def scenario(world) -> dict:
    """Org A with two customers and seven sales (today is 2026-03-15):

    S1 Ravi 03-02 1300 credit, due 03-10, Ravi pays 600 on 03-10 (oldest first: S1 is partly paid)  -> partly_paid, overdue
    S2 Ravi 03-02  900 cash sale paid in full by upi                                               -> paid
    S3 Mina 03-05 2000 cash sale, 500 paid now in cash, due 03-12                                    -> partly_paid, overdue
    S4 Mina 03-15  500 credit, due 03-20                                                             -> unpaid
    S5 Mina 02-20 2000 credit, due 03-01                                                             -> unpaid, overdue
    S6 Ravi 03-03  400 voided
    S7 Ravi 03-04  300 stored in USD (another currency)                                              -> unpaid, own scale
    """
    a = world.a
    await clear_ledger(world, a)
    widget = await new_item(world, a, "Widget", 300)
    gadget = await new_item(world, a, "Gadget", None)
    ravi = await new_client(world, a, "Ravi")
    mina = await new_client(world, a, "Mina")
    s1 = (await sale(world, a, ravi, None, "2026-03-02", due_date="2026-03-10", lines=[
        {"description": "Widget", "quantity": 2, "unit_price_minor": 500, "item_id": widget},
        {"description": "Bag", "quantity": 3, "unit_price_minor": 100}]))["sale"]
    s2 = await sale(world, a, ravi, None, "2026-03-02", due_date="2026-03-02", paid_now_minor=900, method="upi", lines=[
        {"description": "Gadget", "quantity": 1, "unit_price_minor": 700, "item_id": gadget},
        {"description": "bag", "quantity": 2, "unit_price_minor": 100}])
    s3 = await sale(world, a, mina, 2000, "2026-03-05", due_date="2026-03-12", paid_now_minor=500, method="cash")
    s4 = (await sale(world, a, mina, None, "2026-03-15", due_date="2026-03-20", lines=[
        {"description": "Widget", "quantity": 1, "unit_price_minor": 500, "item_id": widget}]))["sale"]
    s5 = (await sale(world, a, mina, None, "2026-02-20", due_date="2026-03-01", lines=[
        {"description": "Widget", "quantity": 4, "unit_price_minor": 500, "item_id": widget}]))["sale"]
    s6 = (await sale(world, a, ravi, 400, "2026-03-03", due_date="2026-03-03"))["sale"]
    s7 = (await sale(world, a, ravi, 300, "2026-03-04", due_date="2026-03-30"))["sale"]
    await void(world, a, s6["id"])
    await world.db.execute("UPDATE account_entries SET currency = 'USD' WHERE org_id = ? AND id = ?", [a.org_id, s7["id"]])
    payment = await pay(world, a, ravi, 600, "2026-03-10")
    return {"ravi": ravi, "mina": mina, "widget": widget, "gadget": gadget, "payment": payment,
            "s1": s1["id"], "s2": s2["sale"]["id"], "s3": s3["sale"]["id"], "s4": s4["id"], "s5": s5["id"], "s6": s6["id"], "s7": s7["id"],
            "s2_payment": s2["payment"]["id"], "s3_payment": s3["payment"]["id"], "s1_ref": s1["reference_no"]}


# ------------------------------------------------------------------------------------------------------ shape and rows

async def test_an_empty_ledger_gives_an_empty_page_and_a_zero_summary(world):
    a = world.a
    await clear_ledger(world, a)
    assert await listing(world, a) == {"data": [], "total": 0, "limit": 50, "offset": 0}
    body = await summary(world, a)
    assert (body["sales_count"], body["sales_total_minor"], body["average_sale_minor"], body["paid_minor"], body["credit_minor"]) == (0, 0, 0, 0, 0)
    assert body["margin"] == {"known_cost_revenue_minor": 0, "known_cost_cogs_minor": 0, "margin_minor": 0, "coverage_percent": 0.0}
    assert body["by_method"] == [] and body["top_customers"] == [] and body["top_items"] == {"by_revenue": [], "by_quantity": []}


async def test_rows_carry_the_contract_fields(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    bill = (await sale(world, a, client, None, "2026-03-01", due_date="2026-03-20", note="first", lines=[
        {"description": "Rice", "quantity": 2, "unit_price_minor": 500}, {"description": "Oil", "quantity": 1, "unit_price_minor": 250},
        {"description": "Salt", "quantity": 1, "unit_price_minor": 50}, {"description": "Tea", "quantity": 1, "unit_price_minor": 50}]))["sale"]
    (row,) = (await listing(world, a))["data"]
    assert row == {
        "id": bill["id"], "reference_no": bill["reference_no"], "client_id": client, "client_name": "Ravi", "entry_date": "2026-03-01",
        "due_date": "2026-03-20", "amount_minor": 1350, "currency": bill["currency"], "settled_minor": 0, "remaining_minor": 1350,
        "status": "unpaid", "overdue": False, "is_cash_sale": False, "method": None, "line_count": 4, "items_summary": "Rice, Oil +2 more",
        "note": "first", "created_by_user_id": a.owner_id,
    }


async def test_an_entry_without_lines_has_an_empty_summary_and_one_or_two_lines_list_all_names(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    plain = (await sale(world, a, client, 700, "2026-03-01"))["sale"]
    two = (await sale(world, a, client, None, "2026-03-02", lines=[
        {"description": "A", "quantity": 1, "unit_price_minor": 10}, {"description": "B", "quantity": 1, "unit_price_minor": 10}]))["sale"]
    rows = {r["id"]: r for r in (await listing(world, a))["data"]}
    assert rows[plain["id"]]["line_count"] == 0 and rows[plain["id"]]["items_summary"] == ""
    assert rows[two["id"]]["line_count"] == 2 and rows[two["id"]]["items_summary"] == "A, B"


async def test_only_sale_entries_are_listed(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    bill = (await sale(world, a, client, 5000))["sale"]
    await pay(world, a, client, 100)
    await post(world, a, f"/customer-accounts/{client}/returns", {"entry_date": "2026-03-02", "amount_minor": 100})
    await post(world, a, f"/customer-accounts/{client}/opening-balance", {"entry_date": "2026-01-01", "amount_minor": 700})
    assert ids(await listing(world, a)) == [bill["id"]]


# ------------------------------------------------------------------------------ status, cash sales, settlement parity

async def test_status_classification_and_the_status_filter(world):
    s = await scenario(world)
    a = world.a
    rows = {r["id"]: r for r in (await listing(world, a, "?include_void=true"))["data"]}
    assert {k: rows[s[k]]["status"] for k in ("s1", "s2", "s3", "s4", "s5", "s6", "s7")} == {
        "s1": "partly_paid", "s2": "paid", "s3": "partly_paid", "s4": "unpaid", "s5": "unpaid", "s6": "void", "s7": "unpaid"}
    assert ids(await listing(world, a, "?status=paid")) == [s["s2"]]
    assert ids(await listing(world, a, "?status=partly_paid")) == [s["s3"], s["s1"]]
    assert ids(await listing(world, a, "?status=unpaid")) == [s["s4"], s["s7"], s["s5"]]
    voided = await listing(world, a, "?status=void")
    assert ids(voided) == [s["s6"]] and voided["total"] == 1 and voided["data"][0]["remaining_minor"] == 0 and voided["data"][0]["settled_minor"] == 0
    assert (await listing(world, a, "?status=paid&include_void=true"))["total"] == 1


async def test_a_bad_status_or_sort_is_422(world):
    for query in ("?status=late", "?sort=newest"):
        assert (await get(world, world.a, f"/sales{query}")).status_code == 422


async def test_cash_sales_are_classified_and_carry_the_payment_method(world):
    s = await scenario(world)
    rows = {r["id"]: r for r in (await listing(world, world.a))["data"]}
    assert (rows[s["s2"]]["is_cash_sale"], rows[s["s2"]]["method"]) == (True, "upi")
    assert (rows[s["s3"]]["is_cash_sale"], rows[s["s3"]]["method"]) == (True, "cash")       # paid 500 of 2000 now: still a cash sale
    assert (rows[s["s1"]]["is_cash_sale"], rows[s["s1"]]["method"]) == (False, None)         # a later ordinary payment does not make one
    assert rows[s["s2"]]["settled_minor"] == 900 and rows[s["s2"]]["status"] == "paid"


async def test_settlement_equals_the_customer_statement_whatever_the_paging(world):
    s = await scenario(world)
    a = world.a
    on_statement: dict[int, dict] = {}
    for client in (s["ravi"], s["mina"]):
        for entry in (await get(world, a, f"/customer-accounts/{client}/statement")).json()["entries"]:
            on_statement[entry["id"]] = entry
    assert on_statement[s["s1"]]["settled_minor"] == 600       # the payment settled the oldest sale first
    assert on_statement[s["s2"]]["settled_minor"] == 900       # the cash sale settled itself and left the pool alone
    full = (await listing(world, a, "?include_void=true"))["data"]
    paged: list[dict] = []
    for offset in range(len(full)):
        paged += (await listing(world, a, f"?include_void=true&limit=1&offset={offset}"))["data"]
    filtered = (await listing(world, a, "?status=unpaid"))["data"] + (await listing(world, a, "?overdue=true"))["data"]
    for row in [*full, *paged, *filtered]:
        entry = on_statement[row["id"]]
        if row["status"] != "void":
            assert (row["settled_minor"], row["remaining_minor"], row["overdue"]) == (entry["settled_minor"], entry["remaining_minor"], entry["overdue"])
    assert paged == full


async def test_a_payment_settles_oldest_first_across_sales_of_one_customer(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    first = (await sale(world, a, client, 1000, "2026-03-01"))["sale"]["id"]
    second = (await sale(world, a, client, 1000, "2026-03-02"))["sale"]["id"]
    await pay(world, a, client, 1500, "2026-03-10")
    rows = {r["id"]: r for r in (await listing(world, a))["data"]}
    assert (rows[first]["status"], rows[first]["settled_minor"]) == ("paid", 1000)
    assert (rows[second]["status"], rows[second]["settled_minor"], rows[second]["remaining_minor"]) == ("partly_paid", 500, 500)


async def test_overdue_filter(world):
    s = await scenario(world)
    a = world.a
    assert ids(await listing(world, a, "?overdue=true")) == [s["s3"], s["s1"], s["s5"]]
    rows = {r["id"]: r for r in (await listing(world, a))["data"]}
    assert [rows[s[k]]["overdue"] for k in ("s1", "s2", "s3", "s4", "s5", "s7")] == [True, False, True, False, True, False]
    assert ids(await listing(world, a, "?overdue=true&status=unpaid")) == [s["s5"]]
    assert (await listing(world, a, "?overdue=false"))["total"] == 6


# --------------------------------------------------------------------------------------------------- voids

async def test_voided_sales_are_excluded_unless_asked_for(world):
    s = await scenario(world)
    a = world.a
    assert s["s6"] not in ids(await listing(world, a))
    with_void = await listing(world, a, "?include_void=true")
    assert with_void["total"] == 7 and s["s6"] in ids(with_void)
    row = next(r for r in with_void["data"] if r["id"] == s["s6"])
    assert row["status"] == "void" and row["overdue"] is False


async def test_voiding_a_cash_sale_keeps_it_a_cash_sale_in_the_void_view(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    cash = (await sale(world, a, client, 2500, "2026-03-14", paid_now_minor=2500, method="upi"))["sale"]["id"]
    await void(world, a, cash)
    assert (await listing(world, a))["total"] == 0
    (row,) = (await listing(world, a, "?status=void"))["data"]
    assert (row["id"], row["status"], row["is_cash_sale"], row["method"], row["settled_minor"]) == (cash, "void", True, "upi", 0)


# --------------------------------------------------------------------------------------------- sort and paging

async def test_sorting(world):
    s = await scenario(world)
    a = world.a
    assert ids(await listing(world, a)) == [s["s4"], s["s3"], s["s7"], s["s2"], s["s1"], s["s5"]]
    assert ids(await listing(world, a, "?sort=date_desc")) == ids(await listing(world, a))
    assert ids(await listing(world, a, "?sort=date_asc")) == [s["s5"], s["s1"], s["s2"], s["s7"], s["s3"], s["s4"]]
    assert ids(await listing(world, a, "?sort=amount_desc")) == [s["s3"], s["s5"], s["s1"], s["s2"], s["s4"], s["s7"]]
    assert ids(await listing(world, a, "?sort=amount_asc")) == [s["s7"], s["s4"], s["s2"], s["s1"], s["s3"], s["s5"]]
    assert ids(await listing(world, a, "?status=unpaid&sort=amount_desc")) == [s["s5"], s["s4"], s["s7"]]     # a derived filter sorts the same way
    assert ids(await listing(world, a, "?status=unpaid&sort=date_asc")) == [s["s5"], s["s7"], s["s4"]]


async def test_paging_walks_the_whole_list_once_with_a_total(world):
    s = await scenario(world)
    a = world.a
    expected = [s["s4"], s["s3"], s["s7"], s["s2"], s["s1"], s["s5"]]
    first = await listing(world, a, "?limit=2")
    assert (first["total"], first["limit"], first["offset"]) == (6, 2, 0) and ids(first) == expected[:2]
    assert ids(await listing(world, a, "?limit=2&offset=2")) == expected[2:4]
    assert ids(await listing(world, a, "?limit=2&offset=4")) == expected[4:]
    assert (await listing(world, a, "?limit=2&offset=10"))["data"] == []
    unpaid = await listing(world, a, "?status=unpaid&limit=2&offset=1")
    assert unpaid["total"] == 3 and ids(unpaid) == [s["s7"], s["s5"]]


@pytest.mark.parametrize("query", ["?limit=0", "?limit=201", "?offset=-1", "?limit=abc", "?client_id=0"])
async def test_bad_paging_is_422(world, query):
    assert (await get(world, world.a, f"/sales{query}")).status_code == 422


async def test_the_default_limit_is_fifty_and_the_maximum_is_two_hundred(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    for i in range(51):
        await sale(world, a, client, 1 + i, "2026-03-01")
    assert len((await listing(world, a))["data"]) == 50
    big = await listing(world, a, "?limit=200")
    assert len(big["data"]) == 51 and big["total"] == 51 and big["limit"] == 200


# ----------------------------------------------------------------------------------------------------- filters

async def test_date_filters_are_inclusive(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    days = {d: (await sale(world, a, client, 100, d))["sale"]["id"] for d in ("2026-02-28", "2026-03-01", "2026-03-10", "2026-03-31")}
    assert ids(await listing(world, a, "?date_from=2026-03-01&date_to=2026-03-10")) == [days["2026-03-10"], days["2026-03-01"]]
    assert ids(await listing(world, a, "?date_from=2026-03-10")) == [days["2026-03-31"], days["2026-03-10"]]
    assert ids(await listing(world, a, "?date_to=2026-03-01")) == [days["2026-03-01"], days["2026-02-28"]]
    assert (await listing(world, a, "?date_from=2026-03-10&date_to=2026-03-10"))["total"] == 1


@pytest.mark.parametrize("query,detail", [
    ("?date_from=2026-13-01", "from month"), ("?date_to=2026-02-31", "to day"),   # then the parser's own wording
    ("?date_from=yesterday", "from must be a date in YYYY-MM-DD format"), ("?date_from=2026-3-1", "from must be a date in YYYY-MM-DD format"),
    ("?date_from=2026-03-10&date_to=2026-03-01", "from cannot be after to"),
])
@pytest.mark.parametrize("path", ["/sales", "/sales/summary"])
async def test_bad_dates_and_inverted_ranges_are_422_with_the_documented_detail(world, path, query, detail):
    response = await get(world, world.a, path + query)
    assert response.status_code == 422 and response.json()["detail"].startswith(detail)


async def test_client_filter(world):
    s = await scenario(world)
    a = world.a
    assert ids(await listing(world, a, f"?client_id={s['mina']}")) == [s["s4"], s["s3"], s["s5"]]
    assert ids(await listing(world, a, f"?client_id={s['ravi']}&status=paid")) == [s["s2"]]
    assert (await listing(world, a, f"?client_id={world.b.client_id}"))["total"] == 0


async def test_payment_method_filter_matches_cash_sales_regardless_of_case(world):
    s = await scenario(world)
    a = world.a
    assert ids(await listing(world, a, "?payment_method=UPI")) == [s["s2"]]
    assert ids(await listing(world, a, "?payment_method=cash")) == [s["s3"]]
    assert (await listing(world, a, "?payment_method=bank"))["total"] == 0
    assert (await listing(world, a, "?payment_method=%20"))["total"] == 6          # blank means no filter


async def test_q_matches_customer_name_or_reference_and_escapes_wildcards(world):
    a = world.a
    await clear_ledger(world, a)
    ravi = await new_client(world, a, "Ravi Traders")
    mina = await new_client(world, a, "Mina 100%")
    under = await new_client(world, a, "Un_der")
    other = await new_client(world, a, "Unxder")
    by_name = (await sale(world, a, ravi, 100, "2026-03-01"))["sale"]["id"]
    by_ref = (await sale(world, a, mina, 200, "2026-03-02", reference_no="INV-7781"))["sale"]["id"]
    u1 = (await sale(world, a, under, 300, "2026-03-03"))["sale"]["id"]
    await sale(world, a, other, 400, "2026-03-04")
    assert ids(await listing(world, a, "?q=ravi")) == [by_name]
    assert ids(await listing(world, a, "?q=inv-77")) == [by_ref]
    assert ids(await listing(world, a, "?q=100%25")) == [by_ref]               # a literal percent sign
    assert (await listing(world, a, "?q=%25"))["total"] == 1                   # not "match everything"
    assert ids(await listing(world, a, "?q=un_der")) == [u1]                    # an underscore is not "any character"
    assert (await listing(world, a, "?q=nobody"))["data"] == []
    assert (await listing(world, a, "?q=%20%20"))["total"] == 4                # blank means no filter
    assert (await listing(world, a, "?q=ravi&client_id=%d" % mina))["total"] == 0


# ----------------------------------------------------------------------------------------------------- detail

async def test_detail_of_a_partly_paid_credit_sale(world):
    s = await scenario(world)
    a = world.a
    response = await get(world, a, f"/sales/{s['s1']}")
    assert response.status_code == 200, response.text
    body = response.json()
    row = next(r for r in (await listing(world, a))["data"] if r["id"] == s["s1"])
    assert {k: body[k] for k in row} == row                                       # the row fields are the list row
    assert body["lines"] == [
        {"description": "Widget", "quantity": 2.0, "unit_price_minor": 500, "amount_minor": 1000, "item_id": s["widget"],
         "covered_minor": 600, "coverage": "partial"},
        {"description": "Bag", "quantity": 3.0, "unit_price_minor": 100, "amount_minor": 300, "item_id": None, "covered_minor": 0, "coverage": "open"}]
    assert body["settled_by"] == [{
        "id": s["payment"]["id"], "reference_no": s["payment"]["reference_no"], "entry_date": "2026-03-10", "method": "cash",
        "amount_minor": 600, "payment_amount_minor": 600, "is_linked": False}]
    assert body["linked_payment"] is None and body["void"] is None


async def test_detail_of_a_cash_sale_names_its_linked_payment(world):
    s = await scenario(world)
    body = (await get(world, world.a, f"/sales/{s['s2']}")).json()
    assert body["is_cash_sale"] is True and body["status"] == "paid"
    assert body["linked_payment"]["id"] == s["s2_payment"] and body["linked_payment"]["method"] == "upi" and body["linked_payment"]["amount_minor"] == 900
    assert [(p["id"], p["amount_minor"], p["is_linked"]) for p in body["settled_by"]] == [(s["s2_payment"], 900, True)]
    assert all(line["coverage"] == "covered" for line in body["lines"])


async def test_detail_of_a_void_sale_carries_the_void_information(world):
    s = await scenario(world)
    body = (await get(world, world.a, f"/sales/{s['s6']}")).json()
    assert body["status"] == "void" and body["void"]["reason"] == "mistake" and body["void"]["voided_at"]
    assert body["settled_by"] == [] and body["linked_payment"] is None and body["settled_minor"] == 0


async def test_detail_matches_the_statement_for_every_sale(world):
    s = await scenario(world)
    a = world.a
    for client in (s["ravi"], s["mina"]):
        for entry in (await get(world, a, f"/customer-accounts/{client}/statement")).json()["entries"]:
            if entry["entry_type"] != "SALE":
                continue
            body = (await get(world, a, f"/sales/{entry['id']}")).json()
            if entry["status"] == "active":
                assert (body["settled_minor"], body["remaining_minor"], body["overdue"]) == (entry["settled_minor"], entry["remaining_minor"], entry["overdue"])
            assert [(l["covered_minor"], l["coverage"]) for l in body["lines"]] == [(l["covered_minor"], l["coverage"]) for l in entry["lines"]]


async def test_detail_is_404_for_other_entry_types_missing_ids_and_other_orgs(world):
    s = await scenario(world)
    a, b = world.a, world.b
    assert (await get(world, a, f"/sales/{s['payment']['id']}")).status_code == 404            # a PAYMENT
    assert (await get(world, a, f"/sales/{s['s2_payment']}")).status_code == 404               # a cash sale's payment
    assert (await get(world, a, "/sales/999999999")).status_code == 404
    foreign = await get(world, b, f"/sales/{s['s1']}")                                          # A's sale through B
    assert foreign.status_code == 404 and foreign.json()["detail"] == "Resource not found"
    assert (await get(world, a, "/sales/not-a-number")).status_code == 422


# ----------------------------------------------------------------------------------------------------- summary

async def test_summary_math(world):
    s = await scenario(world)
    body = await summary(world, world.a)
    assert (body["date_from"], body["date_to"], body["as_of"]) == ("2026-03-01", "2026-03-15", TODAY)
    assert body["currency"]
    # S1 1300 + S2 900 + S3 2000 + S4 500 (S5 is in February, S6 void, S7 USD)
    assert (body["sales_count"], body["sales_total_minor"], body["average_sale_minor"]) == (4, 4700, 1175)
    assert (body["cash_sales_total_minor"], body["credit_sales_total_minor"]) == (2900, 1800)
    assert (body["paid_minor"], body["credit_minor"]) == (2000, 2700)                   # 600 + 900 + 500 + 0 settled; 700 + 0 + 1500 + 500 open
    assert body["paid_minor"] + body["credit_minor"] == body["sales_total_minor"]
    assert (body["voided_count"], body["other_currency_count"]) == (1, 1)


async def test_the_average_rounds_half_up(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a)
    for amount in (100, 101):
        await sale(world, a, client, amount, "2026-03-02")
    assert (await summary(world, a))["average_sale_minor"] == 101          # 100.5 -> 101


async def test_summary_by_day_is_dense_for_the_range(world):
    await scenario(world)
    body = await summary(world, world.a)
    days = body["by_day"]
    assert [d["date"] for d in days] == [f"2026-03-{n:02d}" for n in range(1, 16)]
    assert {d["date"]: (d["count"], d["total_minor"]) for d in days if d["count"]} == {"2026-03-02": (2, 2200), "2026-03-05": (1, 2000), "2026-03-15": (1, 500)}
    assert sum(d["total_minor"] for d in days) == body["sales_total_minor"]
    custom = await summary(world, world.a, "?date_from=2026-02-18&date_to=2026-02-22")
    assert [d["date"] for d in custom["by_day"]] == ["2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22"]
    assert (custom["sales_count"], custom["sales_total_minor"], custom["by_day"][2]["total_minor"]) == (1, 2000, 2000)


async def test_summary_by_method_lists_only_methods_present(world):
    await scenario(world)
    body = await summary(world, world.a)
    assert body["by_method"] == [{"method": "upi", "count": 1, "total_minor": 900}, {"method": "cash", "count": 1, "total_minor": 500}]
    assert (await summary(world, world.a, "?date_from=2026-03-05&date_to=2026-03-05"))["by_method"] == [{"method": "cash", "count": 1, "total_minor": 500}]


async def test_summary_top_customers(world):
    s = await scenario(world)
    body = await summary(world, world.a)
    assert body["top_customers"] == [
        {"client_id": s["mina"], "name": "Mina", "sales_count": 2, "sales_total_minor": 2500},
        {"client_id": s["ravi"], "name": "Ravi", "sales_count": 2, "sales_total_minor": 2200}]


async def test_summary_top_items_group_by_item_id_else_description_ignoring_case(world):
    s = await scenario(world)
    body = await summary(world, world.a)
    assert body["top_items"]["by_revenue"] == [
        {"item_id": s["widget"], "name": "Widget", "quantity": 3.0, "revenue_minor": 1500},
        {"item_id": s["gadget"], "name": "Gadget", "quantity": 1.0, "revenue_minor": 700},
        {"item_id": None, "name": "Bag", "quantity": 5.0, "revenue_minor": 500}]               # "Bag" and "bag" are one group
    assert [i["name"] for i in body["top_items"]["by_quantity"]] == ["Bag", "Widget", "Gadget"]


async def test_summary_top_lists_are_capped_at_five(world):
    a = world.a
    await clear_ledger(world, a)
    for n in range(7):
        client = await new_client(world, a, f"Customer {n}")
        await sale(world, a, client, None, "2026-03-02", lines=[{"description": f"Thing {n}", "quantity": 1, "unit_price_minor": 100 + n}])
    body = await summary(world, a)
    assert len(body["top_customers"]) == 5 and len(body["top_items"]["by_revenue"]) == 5 and len(body["top_items"]["by_quantity"]) == 5
    assert [i["name"] for i in body["top_items"]["by_revenue"]] == [f"Thing {n}" for n in (6, 5, 4, 3, 2)]


async def test_summary_margin_uses_only_lines_with_a_known_cost(world):
    await scenario(world)
    margin = (await summary(world, world.a))["margin"]
    # Widget (cost 300): 2 + 1 sold for 1500 -> cost 900. Gadget has no cost; "Bag" lines have no item; S3 has no lines.
    assert margin == {"known_cost_revenue_minor": 1500, "known_cost_cogs_minor": 900, "margin_minor": 600, "coverage_percent": 31.9}


async def test_margin_cost_is_the_current_cost_of_the_item(world):
    s = await scenario(world)
    await world.db.execute("UPDATE items SET cost_price_minor = 400 WHERE org_id = ? AND id = ?", [world.a.org_id, s["widget"]])
    margin = (await summary(world, world.a))["margin"]
    assert (margin["known_cost_cogs_minor"], margin["margin_minor"]) == (1200, 300)


async def test_summary_today_and_month_to_date_blocks_ignore_the_range(world):
    await scenario(world)
    body = await summary(world, world.a, "?date_from=2026-02-01&date_to=2026-02-28")
    assert (body["sales_count"], body["sales_total_minor"]) == (1, 2000)
    assert body["today"] == {"date": TODAY, "sales_count": 1, "sales_total_minor": 500}
    assert body["month_to_date"] == {"date_from": "2026-03-01", "date_to": TODAY, "sales_count": 4, "sales_total_minor": 4700}


async def test_other_currency_sales_are_only_counted_never_mixed_in(world):
    s = await scenario(world)
    body = await summary(world, world.a, "?date_from=2026-03-04&date_to=2026-03-04")
    assert (body["sales_count"], body["sales_total_minor"], body["other_currency_count"], body["paid_minor"], body["credit_minor"]) == (0, 0, 1, 0, 0)
    assert s["s7"] not in [t["client_id"] for t in body["top_customers"]]
    row = next(r for r in (await listing(world, world.a))["data"] if r["id"] == s["s7"])
    assert row["currency"] == "USD" and row["amount_minor"] == 300             # the list still shows it, with its own currency


async def test_summary_range_limits(world):
    a = world.a
    longest = await summary(world, a, "?date_from=2026-01-01&date_to=2027-01-01")
    assert len(longest["by_day"]) == 366
    too_long = await get(world, a, "/sales/summary?date_from=2026-01-01&date_to=2027-01-02")
    assert too_long.status_code == 422 and too_long.json()["detail"] == "The date range cannot be longer than 366 days"


async def test_summary_defaults_to_this_month_so_far_and_to_today_for_an_open_end(world):
    a = world.a
    assert [(await summary(world, a))[k] for k in ("date_from", "date_to")] == ["2026-03-01", TODAY]
    body = await summary(world, a, "?date_from=2026-03-10")
    assert (body["date_from"], body["date_to"]) == ("2026-03-10", TODAY)
    body = await summary(world, a, "?date_to=2026-02-12")
    assert (body["date_from"], body["date_to"]) == ("2026-02-01", "2026-02-12")


async def test_a_summary_over_too_many_sales_is_422(world, monkeypatch):
    await scenario(world)
    monkeypatch.setattr(sales, "MAX_SCAN", 3)
    response = await get(world, world.a, "/sales/summary")
    assert response.status_code == 422 and response.json()["detail"] == "Too many sales in this range; choose a shorter date range"
    assert (await summary(world, world.a, "?date_from=2026-03-05&date_to=2026-03-31"))["sales_count"] == 2


# ------------------------------------------------------------------------------- routes, roles, modules and tenancy

async def test_summary_is_a_static_route_not_an_entry_id(world):
    response = await get(world, world.a, "/sales/summary")
    assert response.status_code == 200 and "sales_count" in response.json()


async def test_a_viewer_can_read_all_three_routes(world):
    a = world.a
    s = await scenario(world)
    assert (await get(world, a, "/sales", a.viewer_id)).status_code == 200
    assert (await get(world, a, "/sales/summary", a.viewer_id)).status_code == 200
    assert (await get(world, a, f"/sales/{s['s1']}", a.viewer_id)).status_code == 200


async def test_the_sales_routes_record_no_event(world):
    a = world.a
    s = await scenario(world)
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    await listing(world, a)
    await summary(world, a)
    await get(world, a, f"/sales/{s['s1']}")
    assert (await world.db.one("SELECT COUNT(*) AS n FROM events WHERE id > ?", [before]))["n"] == 0


@pytest.mark.parametrize("module_id", ["sales", "customer_accounts"])
async def test_a_disabled_module_blocks_every_sales_route(world, module_id):
    a = world.a
    s = await scenario(world)
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [a.org_id, module_id])
    for path in ("/sales", "/sales/summary", f"/sales/{s['s1']}"):
        response = await get(world, a, path)
        assert response.status_code == 403 and module_id in response.json()["detail"], path


async def test_another_orgs_sales_never_appear(world):
    a, b = world.a, world.b
    await clear_ledger(world, a)
    await clear_ledger(world, b)
    mine = await new_client(world, a, "Mine")
    theirs = await new_client(world, b, "Only In B")
    own = (await sale(world, a, mine, 111, "2026-03-01"))["sale"]["id"]
    foreign = (await sale(world, b, theirs, 7777, "2026-03-02", reference_no="THEIRS-1"))["sale"]["id"]
    body = await listing(world, a)
    assert ids(body) == [own] and body["total"] == 1
    assert "Only In B" not in str(body) and "7777" not in str(body) and "THEIRS-1" not in str(body)
    assert (await listing(world, a, "?q=theirs"))["total"] == 0
    assert (await listing(world, a, f"?client_id={theirs}"))["total"] == 0
    stats = await summary(world, a)
    assert (stats["sales_count"], stats["sales_total_minor"]) == (1, 111) and "Only In B" not in str(stats)
    assert (await get(world, a, f"/sales/{foreign}")).status_code == 404
    assert (await listing(world, b))["total"] == 1
