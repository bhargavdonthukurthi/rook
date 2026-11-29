from __future__ import annotations

import pytest
from app.tally_export import build_tally_sales_xml


@pytest.mark.asyncio
async def test_tally_xml_builder():
    sales_data = [
        {
            "id": 101,
            "entry_date": "2026-11-11",
            "reference_no": "BILL-0001",
            "client_name": "Manjunatha Traders",
            "amount_minor": 11800,
            "tax_minor": 1800,
            "subtotal_minor": 10000,
            "is_cash_sale": False,
            "note": "Outlet: Main Store · Salesperson: Alice",
            "status": "active",
        },
        {
            "id": 102,
            "entry_date": "2026-11-11",
            "reference_no": "BILL-0002",
            "client_name": "Walk-in",
            "amount_minor": 590,
            "tax_minor": 90,
            "subtotal_minor": 500,
            "is_cash_sale": True,
            "note": "Inter-State · Outlet: Counter 1",
            "status": "active",
        },
    ]
    xml = build_tally_sales_xml("Test Org", "INR", sales_data)
    assert "<TALLYREQUEST>Import Data</TALLYREQUEST>" in xml
    assert "<SVCURRENTCOMPANY>Test Org</SVCURRENTCOMPANY>" in xml
    assert "<VOUCHER VCHTYPE=\"Sales\" ACTION=\"Create\"" in xml
    assert "<VOUCHERNUMBER>BILL-0001</VOUCHERNUMBER>" in xml
    assert "<PARTYLEDGERNAME>Manjunatha Traders</PARTYLEDGERNAME>" in xml
    assert "<LEDGERNAME>Sales Account</LEDGERNAME>" in xml
    assert "<LEDGERNAME>Output CGST</LEDGERNAME>" in xml
    assert "<LEDGERNAME>Output SGST</LEDGERNAME>" in xml
    assert "<LEDGERNAME>Output IGST</LEDGERNAME>" in xml
    assert "<AMOUNT>-118.00</AMOUNT>" in xml
    assert "<AMOUNT>100.00</AMOUNT>" in xml


@pytest.mark.asyncio
async def test_daybook_and_tally_export_endpoints(world):
    a = world.a

    # Create a client
    client_res = await world.request("POST", f"/api/v1/organizations/{a.org_id}/clients", a.owner_id, json={
        "name": "Acme Retailers", "meta_json": {"tax_id": "29ABCDE1234F1Z5"}
    })
    assert client_res.status_code == 200, client_res.text
    client_id = client_res.json()["id"]

    # Record a sale
    sale_res = await world.request("POST", f"/api/v1/organizations/{a.org_id}/customer-accounts/{client_id}/sales", a.owner_id, json={
        "entry_date": "2026-11-11",
        "amount_minor": 10000,
        "note": "Outlet: Branch 1 · Salesperson: Bob",
        "paid_now_minor": 10000,
        "method": "cash",
    })
    assert sale_res.status_code == 200, sale_res.text

    # Test daybook export
    db_res = await world.request("GET", f"/api/v1/organizations/{a.org_id}/sales/export/daybook", a.owner_id)
    assert db_res.status_code == 200
    assert "text/csv" in db_res.headers["content-type"]
    assert "attachment; filename=\"daybook-" in db_res.headers["content-disposition"]
    csv_text = db_res.text
    assert "Date,Bill No,Customer,Customer GSTIN,Outlet,Salesperson" in csv_text
    assert "Acme Retailers" in csv_text
    assert "29ABCDE1234F1Z5" in csv_text
    assert "Branch 1" in csv_text
    assert "Bob" in csv_text

    # Test tally export
    tally_res = await world.request("GET", f"/api/v1/organizations/{a.org_id}/sales/export/tally", a.owner_id)
    assert tally_res.status_code == 200
    assert "application/xml" in tally_res.headers["content-type"]
    assert "attachment; filename=\"tally-sales-" in tally_res.headers["content-disposition"]
    xml_text = tally_res.text
    assert "<TALLYREQUEST>Import Data</TALLYREQUEST>" in xml_text
    assert "Acme Retailers" in xml_text
