"""CSV data exports (GET .../export): content and columns per kind, filters, cost hiding, roles (the cashier is refused), module gating,
tenancy, the audit event, formula-injection protection, currency decimals and the row cap (docs/retail-api-contract.md, "Exports")."""
from __future__ import annotations

import csv
import io
import json
import re

import pytest

from app import customer_accounts, exports

TODAY = "2026-03-15"
ROLE_DENIED = "Your organization role cannot perform this action"


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def get(world, org, path: str, user: int | None = None):
    return await world.request("GET", base(org) + path, user or org.owner_id)


async def post(world, org, path: str, body: dict, user: int | None = None):
    return await world.request("POST", base(org) + path, user or org.owner_id, json=body)


def parse(response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


async def table(world, org, path: str, user: int | None = None) -> list[dict[str, str]]:
    rows = parse(await get(world, org, path, user))
    return [dict(zip(rows[0], row, strict=True)) for row in rows[1:]]


async def header(world, org, path: str, user: int | None = None) -> list[str]:
    return parse(await get(world, org, path, user))[0]


async def new_client(world, org, name: str, **extra) -> int:
    response = await post(world, org, "/clients", {"name": name, **extra})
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


async def clear_ledger(world, org) -> None:
    await world.db.execute("DELETE FROM account_entries WHERE org_id = ?", [org.org_id])


async def events(world, org, event_type: str = "data.exported") -> list[dict]:
    rows = await world.db.query("SELECT * FROM events WHERE org_id = ? AND event_type = ? ORDER BY id", [org.org_id, event_type])
    for row in rows:
        row["payload"] = json.loads(row["payload_json"])
    return rows


ALL_PATHS = [
    "/customer-accounts/export", "/customer-accounts/payments/export", "/sales/export", "/items/export", "/stock/export",
    "/goods-ledger/export", "/customer-accounts/{client_id}/statement/export", "/price-lists/{price_list_id}/export",
]


def fill(org, path: str) -> str:
    return path.format(client_id=org.client_id, price_list_id=org.price_list_id)


async def scenario(world) -> dict:
    """Org A, empty ledger: Ravi (credit bill 1300 due 03-10, pays 600), Mina (cash sale 2000 paid 500 now, due 03-12), a voided bill."""
    a = world.a
    await clear_ledger(world, a)
    ravi = await new_client(world, a, "Ravi", phone="555-0101", email="ravi@example.com")
    mina = await new_client(world, a, "Mina")
    s1 = (await sale(world, a, ravi, None, "2026-03-02", due_date="2026-03-10", lines=[
        {"description": "Widget", "quantity": 2, "unit_price_minor": 500}, {"description": "Bag", "quantity": 3, "unit_price_minor": 100}]))["sale"]
    s3 = (await sale(world, a, mina, 2000, "2026-03-05", due_date="2026-03-12", paid_now_minor=500, method="upi"))["sale"]
    s6 = (await sale(world, a, ravi, 400, "2026-03-03", due_date="2026-03-03"))["sale"]
    await post(world, a, f"/customer-accounts/entries/{s6['id']}/void", {"reason": "mistake"})
    receipt = await pay(world, a, ravi, 600, "2026-03-10", "cash")
    return {"ravi": ravi, "mina": mina, "s1": s1, "s3": s3, "s6": s6, "receipt": receipt}


# ------------------------------------------------------------------------------------------------------- file framing

async def test_every_export_is_an_excel_friendly_csv_attachment(world):
    a = world.a
    for path in ALL_PATHS:
        response = await get(world, a, fill(a, path))
        assert response.status_code == 200, f"{path}: {response.text}"
        assert response.headers["content-type"] == "text/csv; charset=utf-8", path
        assert response.headers["content-disposition"].startswith('attachment; filename="') and response.headers["content-disposition"].endswith('.csv"'), path
        assert response.content.startswith(b"\xef\xbb\xbf"), path
        assert b"\r\n" in response.content and b"\n" not in response.content.replace(b"\r\n", b""), path
        assert response.headers["cache-control"] == "no-store", path


async def test_file_names_carry_the_kind_and_the_organizations_today(world):
    a = world.a
    names = {}
    for path in ALL_PATHS:
        disposition = (await get(world, a, fill(a, path))).headers["content-disposition"]
        names[path] = disposition.split('filename="')[1].rstrip('"')
    today = names["/customer-accounts/export"].removeprefix("customers-").removesuffix(".csv")
    assert len(today) == 10 and today[4] == "-"
    assert names["/customer-accounts/payments/export"] == f"payments-received-{today}.csv"
    assert names["/sales/export"] == f"sales-{today}.csv"
    assert names["/items/export"] == f"items-{today}.csv"
    assert names["/stock/export"] == f"stock-{today}.csv"
    assert names["/goods-ledger/export"] == f"goods-held-{today}.csv"
    assert names["/customer-accounts/{client_id}/statement/export"] == f"statement-A-Client-{today}.csv"
    assert names["/price-lists/{price_list_id}/export"] == f"price-list-A-Wholesale-{today}.csv"


# ------------------------------------------------------------------------------------------------------ seeded content

async def test_customers_export_columns_and_rows(world):
    a = world.a
    assert await header(world, a, "/customer-accounts/export") == [
        "Customer", "Phone", "Email", "Price list", "Currency", "Balance", "Overdue", "Oldest overdue (days)", "Last payment", "Last activity"]
    s = await scenario(world)
    await post(world, a, "/price-lists", {"name": "Retail Gold"})
    price_list = (await world.db.one("SELECT id FROM price_lists WHERE org_id = ? AND name = 'Retail Gold'", [a.org_id]))["id"]
    await world.request("PUT", base(a) + f"/customer-accounts/{s['ravi']}/price-list", a.owner_id, json={"price_list_id": price_list})
    rows = await table(world, a, "/customer-accounts/export")
    by_name = {r["Customer"]: r for r in rows}
    # Ravi: bill 1300 (500*2 + 100*3), voided 400 ignored, receipt 600 -> owes 7.00; overdue since the 10th (5 days)
    assert by_name["Ravi"] == {
        "Customer": "Ravi", "Phone": "555-0101", "Email": "ravi@example.com", "Price list": "Retail Gold", "Currency": "INR", "Balance": "7.00",
        "Overdue": "7.00", "Oldest overdue (days)": "5", "Last payment": "2026-03-10", "Last activity": "2026-03-10"}
    # Mina: cash sale 2000 with 500 paid now -> owes 15.00, overdue since the 12th
    assert by_name["Mina"]["Balance"] == "15.00" and by_name["Mina"]["Overdue"] == "15.00" and by_name["Mina"]["Last payment"] == "2026-03-05"
    # same order as the list route: largest balance first
    listing = (await get(world, a, "/customer-accounts")).json()["data"]
    assert [r["Customer"] for r in rows] == [r["name"] for r in listing]


async def test_customers_export_filters(world):
    a = world.a
    s = await scenario(world)
    await pay(world, a, s["mina"], 1500, "2026-03-11")                     # Mina settles in full
    assert {r["Customer"] for r in await table(world, a, "/customer-accounts/export?only_owing=true")} == {"Ravi"}
    assert {r["Customer"] for r in await table(world, a, "/customer-accounts/export?overdue=true")} == {"Ravi"}
    assert {r["Customer"] for r in await table(world, a, "/customer-accounts/export?q=min")} == {"Mina"}
    assert {r["Customer"] for r in await table(world, a, "/customer-accounts/export?q=555-0101")} == {"Ravi"}
    assert await table(world, a, "/customer-accounts/export?q=nobody-here") == []


async def test_customers_export_leaves_the_price_list_blank_when_the_price_book_is_off(world):
    a = world.a
    await world.request("PUT", base(a) + f"/customer-accounts/{a.client_id}/price-list", a.owner_id, json={"price_list_id": a.price_list_id})
    assert (await table(world, a, "/customer-accounts/export"))[0]["Price list"] == "A Wholesale"
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'price_book'", [a.org_id])
    assert (await table(world, a, "/customer-accounts/export"))[0]["Price list"] == ""


async def test_statement_export_rows_running_balance_and_settled_by(world):
    a = world.a
    s = await scenario(world)
    rows = await table(world, a, f"/customer-accounts/{s['ravi']}/statement/export")
    assert list(rows[0]) == [
        "Date", "Reference", "Type", "Description", "Method", "Due date", "Currency", "Bill amount", "Paid / returned", "Running balance",
        "Settled", "Remaining", "Settled by", "Status", "Overdue", "Note"]
    assert [r["Type"] for r in rows] == ["Sale", "Sale", "Payment"]
    bill, void, receipt = rows
    receipt_ref = s["receipt"]["payment"]["reference_no"] if "payment" in s["receipt"] else s["receipt"]["reference_no"]
    assert (bill["Date"], bill["Bill amount"], bill["Paid / returned"], bill["Running balance"]) == ("2026-03-02", "13.00", "", "13.00")
    assert bill["Description"] == "Widget x2, Bag x3"
    assert (bill["Settled"], bill["Remaining"], bill["Overdue"], bill["Status"]) == ("6.00", "7.00", "Yes", "Active")
    assert bill["Settled by"] == f"{receipt_ref} 6.00"
    assert (void["Status"], void["Bill amount"], void["Settled"], void["Remaining"]) == ("Void", "4.00", "", "")
    assert (receipt["Bill amount"], receipt["Paid / returned"], receipt["Running balance"], receipt["Method"]) == ("", "6.00", "7.00", "cash")
    assert receipt["Settled by"] == f"{bill['Reference']} 6.00"


async def test_statement_export_honours_the_range_and_still_names_later_receipts(world):
    a = world.a
    s = await scenario(world)
    rows = await table(world, a, f"/customer-accounts/{s['ravi']}/statement/export?from=2026-03-01&to=2026-03-05")
    assert [r["Type"] for r in rows] == ["Sale", "Sale"]
    receipt_ref = s["receipt"]["payment"]["reference_no"] if "payment" in s["receipt"] else s["receipt"]["reference_no"]
    assert rows[0]["Settled by"] == f"{receipt_ref} 6.00"           # the receipt is dated after the range but settled this bill
    assert await table(world, a, f"/customer-accounts/{s['ravi']}/statement/export?from=2027-01-01") == []


async def test_statement_export_has_tax_columns_only_with_tax(world):
    a = world.a
    s = await scenario(world)
    assert "Tax" not in await header(world, a, f"/customer-accounts/{s['ravi']}/statement/export")
    await world.db.execute("UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 10 WHERE id = ?", [a.org_id])
    await sale(world, a, s["mina"], None, "2026-03-06", lines=[{"description": "Taxed", "quantity": 1, "unit_price_minor": 1000}])
    rows = await table(world, a, f"/customer-accounts/{s['mina']}/statement/export")
    assert "Subtotal" in rows[0] and "Tax" in rows[0]
    taxed = next(r for r in rows if r["Description"] == "Taxed")
    assert (taxed["Subtotal"], taxed["Tax"], taxed["Bill amount"]) == ("10.00", "1.00", "11.00")
    untaxed = next(r for r in rows if r["Description"] != "Taxed")
    assert untaxed["Tax"] == ""


async def test_statement_export_of_a_foreign_or_missing_customer_is_404(world):
    a, b = world.a, world.b
    assert (await get(world, b, f"/customer-accounts/{a.client_id}/statement/export", b.owner_id)).status_code == 404
    assert (await get(world, a, "/customer-accounts/999999/statement/export")).status_code == 404


async def test_statement_export_rejects_a_bad_range(world):
    a = world.a
    response = await get(world, a, f"/customer-accounts/{a.client_id}/statement/export?from=2026-03-09&to=2026-03-01")
    assert response.status_code == 422 and response.json()["detail"] == "from cannot be after to"


async def test_sales_export_columns_rows_and_filters(world):
    a = world.a
    s = await scenario(world)
    assert await header(world, a, "/sales/export") == [
        "Date", "Bill no", "Customer", "Items", "Lines", "Currency", "Amount", "Paid", "Remaining", "Status", "Overdue", "Due date", "Type",
        "Payment method", "Note"]
    rows = await table(world, a, "/sales/export")
    assert [r["Bill no"] for r in rows] == [s["s3"]["reference_no"], s["s1"]["reference_no"]]       # newest first, void hidden
    cash, credit = rows
    assert (cash["Customer"], cash["Amount"], cash["Paid"], cash["Remaining"], cash["Status"], cash["Type"], cash["Payment method"]) == (
        "Mina", "20.00", "5.00", "15.00", "Partly paid", "Cash sale", "upi")
    assert (credit["Items"], credit["Lines"], credit["Status"], credit["Overdue"], credit["Due date"], credit["Type"], credit["Payment method"]) == (
        "Widget, Bag", "2", "Partly paid", "Yes", "2026-03-10", "Credit sale", "")
    assert [r["Status"] for r in await table(world, a, "/sales/export?include_void=true")].count("Void") == 1
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?status=void")] == [s["s6"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, f"/sales/export?client_id={s['mina']}")] == [s["s3"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?date_from=2026-03-04")] == [s["s3"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?payment_method=UPI")] == [s["s3"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?q=ravi")] == [s["s1"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?sort=date_asc")] == [s["s1"]["reference_no"], s["s3"]["reference_no"]]
    assert [r["Bill no"] for r in await table(world, a, "/sales/export?status=partly_paid&overdue=true&sort=amount_asc")] == [
        s["s1"]["reference_no"], s["s3"]["reference_no"]]
    assert await table(world, a, "/sales/export?status=paid") == []


async def test_sales_export_equals_the_register_for_the_same_filters(world):
    a = world.a
    await scenario(world)
    for query in ("", "?status=unpaid", "?overdue=true", "?include_void=true&sort=amount_desc"):
        listed = (await get(world, a, f"/sales{query}")).json()["data"]
        exported = await table(world, a, f"/sales/export{query}")
        assert [r["Bill no"] for r in exported] == [r["reference_no"] for r in listed], query


async def test_sales_export_rejects_a_bad_status_and_a_bad_range(world):
    a = world.a
    assert (await get(world, a, "/sales/export?status=bogus")).status_code == 422
    assert (await get(world, a, "/sales/export?date_from=2026-03-09&date_to=2026-03-01")).status_code == 422


async def test_sales_export_has_tax_columns_when_tax_is_on(world):
    a = world.a
    s = await scenario(world)
    assert "Tax" not in await header(world, a, "/sales/export")
    await world.db.execute("UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 10 WHERE id = ?", [a.org_id])
    assert {"Subtotal", "Tax"} <= set(await header(world, a, "/sales/export"))
    await sale(world, a, s["mina"], None, "2026-03-06", lines=[{"description": "Taxed", "quantity": 1, "unit_price_minor": 1000}])
    taxed = next(r for r in await table(world, a, "/sales/export") if r["Items"] == "Taxed")
    assert (taxed["Subtotal"], taxed["Tax"], taxed["Amount"]) == ("10.00", "1.00", "11.00")


async def test_payments_export_rows_and_filters(world):
    a = world.a
    s = await scenario(world)
    assert await header(world, a, "/customer-accounts/payments/export") == [
        "Date", "Receipt no", "Customer", "Method", "Currency", "Amount", "Settles", "Note"]
    rows = await table(world, a, "/customer-accounts/payments/export")
    assert [(r["Date"], r["Customer"], r["Method"], r["Amount"]) for r in rows] == [
        ("2026-03-10", "Ravi", "cash", "6.00"), ("2026-03-05", "Mina", "upi", "5.00")]
    assert rows[0]["Settles"] == f"{s['s1']['reference_no']} 6.00"
    assert [r["Customer"] for r in await table(world, a, "/customer-accounts/payments/export?method=UPI")] == ["Mina"]
    assert [r["Customer"] for r in await table(world, a, "/customer-accounts/payments/export?date_from=2026-03-08")] == ["Ravi"]
    assert [r["Customer"] for r in await table(world, a, "/customer-accounts/payments/export?date_to=2026-03-08")] == ["Mina"]
    assert [r["Customer"] for r in await table(world, a, "/customer-accounts/payments/export?q=mina")] == ["Mina"]


async def test_items_export_columns_rows_and_filters(world):
    a = world.a
    assert await header(world, a, "/items/export") == [
        "Item", "SKU", "Barcode", "Category", "Unit", "Currency", "Price", "Cost", "Tax rate (%)", "Tracks stock", "Stock on hand",
        "Reorder level", "Status"]
    rows = await table(world, a, "/items/export")
    assert rows == [
        {"Item": "A Stocked Widget", "SKU": "A-STK-1", "Barcode": "", "Category": "", "Unit": "each", "Currency": "INR", "Price": "25.00",
         "Cost": "10.00", "Tax rate (%)": "", "Tracks stock": "Yes", "Stock on hand": "1", "Reorder level": "5", "Status": "Active"},
        {"Item": "A Widget", "SKU": "A-SKU-1", "Barcode": "A-BAR-1", "Category": "Goods", "Unit": "each", "Currency": "INR", "Price": "25.00",
         "Cost": "", "Tax rate (%)": "", "Tracks stock": "No", "Stock on hand": "", "Reorder level": "", "Status": "Active"}]
    assert [r["Item"] for r in await table(world, a, "/items/export?q=stocked")] == ["A Stocked Widget"]
    assert [r["Item"] for r in await table(world, a, "/items/export?category=Goods")] == ["A Widget"]
    assert [r["Item"] for r in await table(world, a, "/items/export?sku=a-sku-1")] == ["A Widget"]
    assert [r["Item"] for r in await table(world, a, "/items/export?barcode=A-BAR-1")] == ["A Widget"]
    assert [r["Item"] for r in await table(world, a, "/items/export?track_stock=true")] == ["A Stocked Widget"]
    assert [r["Item"] for r in await table(world, a, "/items/export?stock=low")] == ["A Stocked Widget"]
    assert await table(world, a, "/items/export?archived=true") == []
    await world.request("POST", base(a) + f"/items/{a.retail_item_id}/archive", a.owner_id)
    archived = await table(world, a, "/items/export?archived=true")
    assert [(r["Item"], r["Status"]) for r in archived] == [("A Widget", "Archived")]


async def test_items_export_has_no_stock_column_without_the_inventory_module(world):
    a = world.a
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [a.org_id])
    assert "Stock on hand" not in await header(world, a, "/items/export")
    assert (await get(world, a, "/items/export?stock=low")).status_code == 422


async def test_cost_columns_exist_for_a_member_and_are_absent_for_a_viewer(world):
    a = world.a
    for role in ("owner", "admin", "member"):
        assert "Cost" in await header(world, a, "/items/export", a.user_for(role)), role
        stock_header = await header(world, a, "/stock/export", a.user_for(role))
        assert {"Unit cost", "Stock value"} <= set(stock_header), role
    viewer_items = parse(await get(world, a, "/items/export", a.viewer_id))
    viewer_stock = parse(await get(world, a, "/stock/export", a.viewer_id))
    assert "Cost" not in viewer_items[0] and "Unit cost" not in viewer_stock[0] and "Stock value" not in viewer_stock[0]
    # the cost figure itself is nowhere in what the viewer downloads
    assert all("10.00" not in cell for row in viewer_items + viewer_stock for cell in row)
    # the member's file does carry it
    assert any("10.00" in cell for row in parse(await get(world, a, "/items/export", a.member_id)) for cell in row)


async def test_stock_export_columns_rows_and_filters(world):
    a = world.a
    assert await header(world, a, "/stock/export") == [
        "Item", "SKU", "Category", "Unit", "Stock on hand", "Reorder level", "Low stock", "Status", "Currency", "Unit cost", "Stock value"]
    rows = await table(world, a, "/stock/export")
    assert rows == [{"Item": "A Stocked Widget", "SKU": "A-STK-1", "Category": "", "Unit": "each", "Stock on hand": "1", "Reorder level": "5",
                     "Low stock": "Yes", "Status": "Active", "Currency": "INR", "Unit cost": "10.00", "Stock value": "10.00"}]
    assert len(await table(world, a, "/stock/export?stock=low")) == 1
    assert await table(world, a, "/stock/export?stock=negative") == []
    assert await table(world, a, "/stock/export?q=nothing-matches") == []
    assert await table(world, a, "/stock/export?category=Goods") == []
    # an adjustment that makes stock negative: listed under negative, no value counted
    response = await world.request("POST", base(a) + "/stock-movements", a.owner_id, json={
        "item_id": a.stock_item_id, "quantity_milli": -2500, "reason": "adjustment"})
    assert response.status_code == 200, response.text
    negative = await table(world, a, "/stock/export?stock=negative")
    assert [(r["Stock on hand"], r["Stock value"]) for r in negative] == [("-1.5", "")]


async def test_price_list_export_columns_rows_and_filters(world):
    a = world.a
    path = f"/price-lists/{a.price_list_id}/export"
    assert await header(world, a, path) == ["Item", "SKU", "Category", "Unit", "Currency", "Base price", "List price", "Effective price"]
    rows = await table(world, a, path)
    assert [(r["Item"], r["SKU"], r["Base price"], r["List price"], r["Effective price"]) for r in rows] == [
        ("A Stocked Widget", "A-STK-1", "25.00", "", "25.00"), ("A Widget", "A-SKU-1", "25.00", "20.00", "20.00")]
    assert [r["Item"] for r in await table(world, a, path + "?only_overridden=true")] == ["A Widget"]
    assert [r["Item"] for r in await table(world, a, path + "?q=stocked")] == ["A Stocked Widget"]
    assert [r["Item"] for r in await table(world, a, path + "?category=Goods")] == ["A Widget"]
    assert await table(world, a, path + "?archived=true") == []


async def test_price_list_export_of_a_foreign_list_is_404(world):
    a, b = world.a, world.b
    assert (await get(world, b, f"/price-lists/{a.price_list_id}/export", b.owner_id)).status_code == 404


async def test_goods_export_columns_rows_and_filters(world):
    a = world.a
    assert await header(world, a, "/goods-ledger/export") == [
        "Received", "Customer", "Description", "Unit", "Received qty", "Released qty", "Held qty", "Status", "Ticket", "Note"]
    assert await table(world, a, "/goods-ledger/export") == [{
        "Received": "2026-01-10", "Customer": "A Client", "Description": "A Rice sack", "Unit": "kg", "Received qty": "10", "Released qty": "0",
        "Held qty": "10", "Status": "Held", "Ticket": "A-T1", "Note": ""}]
    response = await world.request("POST", base(a) + f"/goods-ledger/{a.goods_entry_id}/releases", a.owner_id, json={"quantity_milli": 2500})
    assert response.status_code == 200, response.text
    partial = await table(world, a, "/goods-ledger/export")
    assert [(r["Released qty"], r["Held qty"], r["Status"]) for r in partial] == [("2.5", "7.5", "Partially released")]
    await world.request("POST", base(a) + f"/goods-ledger/{a.goods_entry_id}/releases", a.owner_id, json={"quantity_milli": 7500})
    assert await table(world, a, "/goods-ledger/export") == []                                  # nothing held any more
    released = await table(world, a, "/goods-ledger/export?status=released")
    assert [r["Status"] for r in released] == ["Released"]
    assert len(await table(world, a, "/goods-ledger/export?status=all")) == 1
    assert len(await table(world, a, f"/goods-ledger/export?status=all&client_id={a.client_id}")) == 1
    assert await table(world, a, "/goods-ledger/export?status=all&q=zzz") == []
    assert (await get(world, a, "/goods-ledger/export?status=bogus")).status_code == 422


# ---------------------------------------------------------------------------------------------------------- roles

@pytest.mark.parametrize("path", ALL_PATHS)
async def test_the_cashier_is_refused_every_export(world, path):
    a = world.a
    response = await get(world, a, fill(a, path), a.cashier_id)
    assert response.status_code == 403 and response.json()["detail"] == ROLE_DENIED
    assert await events(world, a) == []


@pytest.mark.parametrize("role", ["owner", "admin", "member", "viewer"])
async def test_every_read_role_may_export(world, role):
    a = world.a
    for path in ALL_PATHS:
        assert (await get(world, a, fill(a, path), a.user_for(role))).status_code == 200, f"{role} {path}"


@pytest.mark.parametrize("path", ALL_PATHS)
async def test_anonymous_callers_get_401(world, path):
    a = world.a
    assert (await world.request("GET", base(a) + fill(a, path), None)).status_code == 401


# ------------------------------------------------------------------------------------------------------ module gating

MODULES = {
    "/customer-accounts/export": ("customer_accounts", "clients"), "/customer-accounts/payments/export": ("customer_accounts", "clients"),
    "/customer-accounts/{client_id}/statement/export": ("customer_accounts", "clients"), "/sales/export": ("sales", "customer_accounts"),
    "/items/export": ("price_book",), "/stock/export": ("inventory", "price_book"), "/price-lists/{price_list_id}/export": ("price_book",),
    "/goods-ledger/export": ("goods_ledger", "clients"),
}


@pytest.mark.parametrize("path", ALL_PATHS)
async def test_a_module_that_is_off_blocks_the_export(world, path):
    a = world.a
    for module in MODULES[path]:
        await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [a.org_id, module])
        response = await get(world, a, fill(a, path))
        assert response.status_code == 403 and module in response.text, f"{path} with {module} off: {response.status_code}"
        await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = ?", [a.org_id, module])
    assert (await get(world, a, fill(a, path))).status_code == 200
    assert len(MODULES) == len(ALL_PATHS)


# -------------------------------------------------------------------------------------------------------- tenancy

async def test_an_export_only_ever_contains_its_own_organizations_rows(world):
    a, b = world.a, world.b
    for path in ALL_PATHS:
        text = (await get(world, b, fill(b, path), b.owner_id)).content.decode("utf-8-sig")
        assert "A Client" not in text and "A Widget" not in text and "A Rice" not in text and "A Stocked" not in text, path
        assert "B " in text or path == "/customer-accounts/payments/export", path


async def test_another_organizations_exports_are_not_reachable(world):
    a, b = world.a, world.b
    for path in ALL_PATHS:
        outsider = await world.request("GET", base(a) + fill(a, path), b.owner_id)
        assert outsider.status_code in (403, 404), f"{path}: {outsider.status_code}"
        nobody = await world.request("GET", base(a) + fill(a, path), world.nobody_id)
        assert nobody.status_code in (403, 404), path


# ----------------------------------------------------------------------------------------------------------- audit

async def test_each_export_writes_one_event_with_kind_rows_and_filter_keys_only(world):
    a = world.a
    s = await scenario(world)
    cases = [
        ("/customer-accounts/export?q=ravi&only_owing=true", "customers", 1, ["only_owing", "q"]),
        (f"/customer-accounts/{s['ravi']}/statement/export?from=2026-03-01", "statement", 3, ["from"]),
        ("/sales/export?status=unpaid&date_from=2026-03-01", "sales", 0, ["date_from", "status"]),
        ("/customer-accounts/payments/export?method=cash", "payments", 1, ["method"]),
        ("/items/export", "items", 2, []),
        ("/stock/export?stock=low", "stock", 1, ["stock"]),
        (f"/price-lists/{a.price_list_id}/export?only_overridden=true", "price_list", 1, ["only_overridden"]),
        ("/goods-ledger/export?status=all", "goods", 1, ["status"]),
    ]
    seen = 0
    for path, kind, rows, keys in cases:
        response = await get(world, a, path)
        assert response.status_code == 200, f"{path}: {response.text}"
        seen += 1
        recorded = await events(world, a)
        assert len(recorded) == seen, path
        event = recorded[-1]
        assert event["payload"] == {"kind": kind, "rows": rows, "filters": keys}, path
        assert event["entity_type"] == "orgs" and event["entity_id"] == a.org_id
        assert event["actor_type"] == "user" and event["actor_id"] == a.owner_id and event["created_by_user_id"] == a.owner_id
    payloads = " ".join(e["payload_json"] for e in await events(world, a))
    for private in ("Ravi", "Mina", "ravi@example.com", "555-0101", "ravi", "Widget"):
        assert private not in payloads


async def test_a_refused_or_failed_export_writes_no_event(world):
    a = world.a
    await get(world, a, "/sales/export?status=bogus")
    await get(world, a, "/customer-accounts/999999/statement/export")
    await get(world, a, "/customer-accounts/export", a.cashier_id)
    assert await events(world, a) == []


async def test_the_event_is_catalogued():
    from app.events import EVENT_TYPES
    assert "data.exported" in EVENT_TYPES


# ----------------------------------------------------------------------------------------------- formula injection

async def test_a_formula_in_a_customer_name_is_neutralised_everywhere_it_appears(world):
    a = world.a
    await clear_ledger(world, a)
    evil = "=HYPERLINK(\"http://evil.example\",\"x\")"
    client = await new_client(world, a, evil, phone="+15550100", email="@mail")
    await sale(world, a, client, None, "2026-03-01", lines=[{"description": "-cmd|' /C calc'!A0", "quantity": 1, "unit_price_minor": 500}])
    await pay(world, a, client, 100, "2026-03-02", note="+SUM(1+1)")
    for path in ("/customer-accounts/export", "/sales/export", "/customer-accounts/payments/export", f"/customer-accounts/{client}/statement/export"):
        raw = parse(await get(world, a, path))
        cells = [cell for row in raw for cell in row]
        # the only cell that may start with "=" is a plain phone number written as a text literal (the strict pattern, nothing else)
        assert not any(cell.startswith(("=", "+", "@", "-", "\t", "\r")) and not re.fullmatch(r'="\+[0-9 ()\-]+"', cell) for cell in cells), f"{path}: {cells}"
    customers = (await table(world, a, "/customer-accounts/export"))[0]
    assert customers["Customer"] == "'" + evil and customers["Phone"] == '="+15550100"' and customers["Email"] == "'@mail"
    assert any(r["Items"] == "'-cmd|' /C calc'!A0" for r in await table(world, a, "/sales/export"))
    assert (await table(world, a, "/customer-accounts/payments/export"))[0]["Note"] == "'+SUM(1+1)"


async def test_a_phone_field_that_is_not_a_plain_number_stays_neutralised_in_the_customers_export(world):
    a = world.a
    await clear_ledger(world, a)
    for index, phone in enumerate(["+91 98765 43210", "+1+cmd|' /C calc'!A0", "=1+1", "555-0101", "+91 98765\n=1+1"]):
        await new_client(world, a, f"P{index}", phone=phone)
    got = {r["Customer"]: r["Phone"] for r in await table(world, a, "/customer-accounts/export")}
    assert got["P0"] == '="+91 98765 43210"'
    assert got["P1"] == "'+1+cmd|' /C calc'!A0" and got["P2"] == "'=1+1" and got["P3"] == "555-0101"
    assert got["P4"].startswith("'+91 98765") and '="' not in got["P4"]


async def test_the_customer_import_reads_phones_exported_by_the_customers_export(world):
    a = world.a
    await clear_ledger(world, a)
    keep = await new_client(world, a, "Keeper", phone="+91 98765 43210")
    raw = (await get(world, a, "/customer-accounts/export")).content.decode("utf-8-sig")
    exported = next(r for r in csv.DictReader(io.StringIO(raw, newline="")) if r["Customer"] == "Keeper")["Phone"]
    assert exported == '="+91 98765 43210"'                                     # what a tool reading the raw file would see
    url = f"{base(a)}/customer-accounts/import"
    # the same person under another name is matched by the phone digits, and a new customer keeps the clean number
    report = (await world.request("POST", url, a.owner_id, json={"rows": [
        {"name": "Someone else", "phone": exported}, {"name": "Newcomer", "phone": '="+44 20 7946 0958"'}], "dry_run": False})).json()
    assert [r["action"] for r in report["results"]] == ["skip", "create"] and report["results"][0]["client_id"] == keep
    stored = await world.db.one("SELECT phone FROM clients WHERE org_id = ? AND name = 'Newcomer'", [a.org_id])
    assert stored["phone"] == "+44 20 7946 0958"


@pytest.mark.parametrize("path", ["/items/export", "/stock/export"])
async def test_export_filters_have_the_same_length_limits_as_the_other_exports(world, path):
    a = world.a
    limits = [("q", 200), ("category", 100)] + ([("sku", 100), ("barcode", 100)] if path == "/items/export" else [])
    for name, limit in limits:
        assert (await get(world, a, f"{path}?{name}={'x' * limit}")).status_code == 200, (path, name)
        assert (await get(world, a, f"{path}?{name}={'x' * (limit + 1)}")).status_code == 422, (path, name)


async def test_negative_money_stays_a_number(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Overpaid")
    await pay(world, a, client, 500, "2026-03-02")                                   # an advance: the customer is in credit
    row = next(r for r in await table(world, a, "/customer-accounts/export") if r["Customer"] == "Overpaid")
    assert row["Balance"] == "-5.00"
    statement = (await table(world, a, f"/customer-accounts/{client}/statement/export"))[0]
    assert statement["Running balance"] == "-5.00"


# ------------------------------------------------------------------------------------------------- currency decimals

async def set_currency(world, org, code: str) -> None:
    await world.db.execute("UPDATE orgs SET currency = ? WHERE id = ?", [code, org.org_id])
    await world.db.execute("UPDATE account_entries SET currency = ? WHERE org_id = ?", [code, org.org_id])


@pytest.mark.parametrize("code,balance,price", [("JPY", "1234", "5000"), ("KWD", "1.234", "5.000"), ("INR", "12.34", "50.00")])
async def test_money_uses_the_currencys_decimals(world, code, balance, price):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    await sale(world, a, client, 1234, "2026-03-01")
    await world.db.execute("UPDATE items SET price_minor = 5000, cost_price_minor = 5000 WHERE org_id = ?", [a.org_id])
    await set_currency(world, a, code)
    assert (await table(world, a, "/customer-accounts/export"))[0]["Balance"] == balance
    sale_row = (await table(world, a, "/sales/export"))[0]
    assert (sale_row["Currency"], sale_row["Amount"], sale_row["Remaining"]) == (code, balance, balance)
    statement = (await table(world, a, f"/customer-accounts/{client}/statement/export"))[0]
    assert (statement["Bill amount"], statement["Running balance"]) == (balance, balance)
    items = await table(world, a, "/items/export")
    assert {(r["Price"], r["Cost"]) for r in items} == {(price, price)}
    assert {r["Base price"] for r in await table(world, a, f"/price-lists/{a.price_list_id}/export")} == {price}


async def test_a_symbol_currency_is_understood(world):
    a = world.a
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    await sale(world, a, client, 1234, "2026-03-01")
    await world.db.execute("UPDATE orgs SET currency = '₹' WHERE id = ?", [a.org_id])
    assert (await table(world, a, "/customer-accounts/export"))[0]["Balance"] == "12.34"


# ---------------------------------------------------------------------------------------------------------- row cap

async def test_the_row_cap_answers_a_plain_422_and_exports_nothing(world, monkeypatch):
    a = world.a
    monkeypatch.setattr(exports, "EXPORT_ROW_CAP", 2)
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    for day in ("2026-03-01", "2026-03-02", "2026-03-03"):
        await sale(world, a, client, 100, day)
    for name in ("Two", "Three"):
        await new_client(world, a, name)
    await world.db.execute("INSERT INTO items (org_id, name, price_minor) VALUES (?, 'Extra', 100)", [a.org_id])
    for path in ("/sales/export", "/sales/export?status=unpaid", "/customer-accounts/export", "/items/export",
                 f"/customer-accounts/{client}/statement/export"):
        response = await get(world, a, path)
        assert response.status_code == 422, path
        assert response.json() == {"detail": "This export has more than 100,000 rows; narrow the filters and try again"}, path
        assert "text/csv" not in response.headers["content-type"]
    assert await events(world, a) == []
    # a narrower filter is under the cap and works
    assert len(await table(world, a, "/sales/export?date_from=2026-03-03")) == 1
    assert exports.TOO_MANY_ROWS == "This export has more than 100,000 rows; narrow the filters and try again"


async def test_the_default_cap_is_one_hundred_thousand_rows():
    assert exports.EXPORT_ROW_CAP == 100_000


async def test_a_long_list_is_exported_across_pages_without_gaps_or_repeats(world, monkeypatch):
    a = world.a
    monkeypatch.setattr(exports, "_PAGE", 3)
    await clear_ledger(world, a)
    client = await new_client(world, a, "Ravi")
    for index in range(8):
        await sale(world, a, client, 100 + index, f"2026-03-{index + 1:02d}")
        await world.db.execute("INSERT INTO items (org_id, name, price_minor) VALUES (?, ?, 100)", [a.org_id, f"Bulk {index:02d}"])
    sales_rows = await table(world, a, "/sales/export?sort=date_asc")
    assert [r["Amount"] for r in sales_rows] == [f"{(100 + i) / 100:.2f}" for i in range(8)]
    names = [r["Item"] for r in await table(world, a, "/items/export?q=Bulk")]
    assert names == [f"Bulk {i:02d}" for i in range(8)]


# ------------------------------------------------------------------------------------------- the organization export (JSON)

async def test_the_org_export_carries_every_retail_table_and_the_retail_settings(world):
    """Settings > Data & Export describes this list: the price book, stock movements, customer account entries, goods held, price lists
    and their prices, the customer rows (with their price list) and the organization row (currency, timezone, sales tax)."""
    from app import tenant
    a = world.a
    export = await tenant.export_org(world.db, a.org_id)
    for table in ("items", "stock_movements", "account_entries", "goods_ledger_entries", "price_lists", "price_list_items", "clients", "org_modules"):
        rows = export[table]
        assert rows and export["row_counts"][table] == len(rows), table
        assert {r["org_id"] for r in rows} == {a.org_id}, table
    assert a.price_list_id in {r["id"] for r in export["price_lists"]}
    assert a.retail_item_id in {r["item_id"] for r in export["price_list_items"] if r["price_list_id"] == a.price_list_id}
    assert world.b.price_list_id not in {r["id"] for r in export["price_lists"]}
    assert {"timezone", "currency", "account_sales_tax_enabled", "account_sales_tax_rate"} <= set(export["organization"])
    assert "price_list_id" in export["clients"][0]
