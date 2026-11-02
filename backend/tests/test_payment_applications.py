import httpx
import pytest
import pytest_asyncio
from app import auth, domain, main
from app.schemas import (
    ClientPayload,
    ContractItemPayload,
    ContractPayload,
    PaymentApplicationLineItemPayload,
    PaymentApplicationPayload,
    ProjectPayload,
)
from app.settings import Settings
from api_world import MemoryStorage


@pytest.mark.asyncio
async def test_payment_application_baseline_and_cumulative_lifecycle(world):
    org_id = world.a.org_id
    project_id = world.a.project_id
    client_id = world.a.client_id
    db = world.db

    # 1. Create Contract with 10% retention
    contract_data = await domain.save_contract(
        db, org_id,
        ContractPayload.model_validate({
            "project_id": project_id,
            "client_id": client_id,
            "contract_number": "CNT-NNT-001",
            "title": "Electrical Subcontract Work",
            "billing_model": "PROGRESS_SOV",
            "original_value_minor": 5030000,  # 50,300.00 AED
            "currency": "AED",
            "retention_percent": 10.0,
            "status": "ACTIVE",
            "start_date": "2026-09-01",
        })
    )
    contract_id = contract_data["id"]

    # 2. Add 2 SOV items
    item1 = await domain.save_contract_item(
        db, org_id, contract_id,
        ContractItemPayload.model_validate({
            "item_number": "1",
            "description": "ELECTRICAL ROOM (10th - 15th) Floor",
            "item_type": "SOV",
            "unit_of_measure": "No",
            "quantity": 6.0,
            "unit_rate_minor": 340000,  # 3,400.00 AED
            "total_amount_minor": 2040000,  # 20,400.00 AED
            "progress_percent": 0.0,
        })
    )
    item2 = await domain.save_contract_item(
        db, org_id, contract_id,
        ContractItemPayload.model_validate({
            "item_number": "2",
            "description": "TEL ROOM & W/M ROOM",
            "item_type": "SOV",
            "unit_of_measure": "No",
            "quantity": 13.0,
            "unit_rate_minor": 230000,  # 2,300.00 AED
            "total_amount_minor": 2990000,  # 29,900.00 AED
            "progress_percent": 0.0,
        })
    )

    # 3. Check Baseline for Application #01 (Fresh contract)
    baseline_1 = await domain.get_next_payment_application_baseline(db, org_id, contract_id)
    assert baseline_1["application_number"] == 1
    assert baseline_1["reference"].endswith("01") or "01" in baseline_1["reference"]
    assert len(baseline_1["lines"]) == 2
    assert baseline_1["lines"][0]["previous_progress_percent"] == 0.0
    assert baseline_1["lines"][0]["previous_amount_minor"] == 0
    assert baseline_1["lines"][1]["previous_progress_percent"] == 0.0

    # 4. Save Payment Application #01 (50% on item1, 70% on item2)
    # Item 1 current: 50% of 20,400 = 10,200.00 AED (1,020,000 fils)
    # Item 2 current: 70% of 29,900 = 20,930.00 AED (2,093,000 fils)
    # Subtotal current work: 31,130.00 AED (3,113,000 fils)
    # Retention 10%: 3,113.00 AED (311,300 fils)
    # Overall current: 28,017.00 AED (2,801,700 fils)
    # VAT 5%: 1,400.85 AED (140,085 fils)
    # Total: 29,417.85 AED (2,941,785 fils)
    app1_payload = PaymentApplicationPayload.model_validate({
        "project_id": project_id,
        "contract_id": contract_id,
        "application_number": 1,
        "reference": "NNT/2026/001",
        "issue_date": "2026-09-25",
        "subject": "ELECTRICAL SUBCONTRACT WORK",
        "client_name": "M/S M.A.G. international electromechanical",
        "project_name": "MAG G+15 AL FURJON",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "lines": [
            {
                "contract_item_id": item1["id"],
                "item_number": "1",
                "description": item1["description"],
                "quantity": 6.0,
                "unit_price_minor": 340000,
                "total_amount_minor": 2040000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 1020000,
                "cumulative_amount_minor": 1020000,
            },
            {
                "contract_item_id": item2["id"],
                "item_number": "2",
                "description": item2["description"],
                "quantity": 13.0,
                "unit_price_minor": 230000,
                "total_amount_minor": 2990000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 70.0,
                "overall_progress_percent": 70.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 2093000,
                "cumulative_amount_minor": 2093000,
            },
        ],
    })
    app1 = await domain.save_payment_application(db, org_id, app1_payload)
    assert app1["application_number"] == 1
    assert app1["previous_work_minor"] == 0
    assert app1["current_work_minor"] == 3113000
    assert app1["cumulative_work_minor"] == 3113000
    assert app1["retention_amount_minor"] == 311300
    assert app1["overall_current_minor"] == 2801700
    assert app1["tax_amount_minor"] == 140085
    assert app1["total_amount_minor"] == 2941785

    # 5. Check Baseline for Application #02 (Every time it will get updated!)
    # Should automatically carry over cumulative progress and amounts from App #01 into Previous!
    baseline_2 = await domain.get_next_payment_application_baseline(db, org_id, contract_id)
    assert baseline_2["application_number"] == 2
    assert len(baseline_2["lines"]) == 2
    
    # Item 1 Previous is now 50% / 10,200 AED
    line1 = next(l for l in baseline_2["lines"] if l["contract_item_id"] == item1["id"])
    assert line1["previous_progress_percent"] == 50.0
    assert line1["previous_amount_minor"] == 1020000
    assert line1["current_progress_percent"] == 0.0

    # Item 2 Previous is now 70% / 20,930 AED
    line2 = next(l for l in baseline_2["lines"] if l["contract_item_id"] == item2["id"])
    assert line2["previous_progress_percent"] == 70.0
    assert line2["previous_amount_minor"] == 2093000
    assert line2["current_progress_percent"] == 0.0

    # 6. Save Payment Application #02 with additional progress
    # Item 1: add 30% current progress (overall 80% -> 6,120 AED current)
    # Item 2: add 15% current progress (overall 85% -> 4,485 AED current)
    # Current work done subtotal: 10,605.00 AED (1,060,500 fils)
    app2_payload = PaymentApplicationPayload.model_validate({
        "project_id": project_id,
        "contract_id": contract_id,
        "application_number": 2,
        "reference": "NNT/2026/002",
        "issue_date": "2026-10-25",
        "subject": "ELECTRICAL SUBCONTRACT WORK",
        "client_name": "M/S M.A.G. international electromechanical",
        "project_name": "MAG G+15 AL FURJON",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "lines": [
            {
                "contract_item_id": item1["id"],
                "item_number": "1",
                "description": item1["description"],
                "quantity": 6.0,
                "unit_price_minor": 340000,
                "total_amount_minor": 2040000,
                "previous_progress_percent": 50.0,
                "current_progress_percent": 30.0,
                "overall_progress_percent": 80.0,
                "previous_amount_minor": 1020000,
                "current_amount_minor": 612000,
                "cumulative_amount_minor": 1632000,
            },
            {
                "contract_item_id": item2["id"],
                "item_number": "2",
                "description": item2["description"],
                "quantity": 13.0,
                "unit_price_minor": 230000,
                "total_amount_minor": 2990000,
                "previous_progress_percent": 70.0,
                "current_progress_percent": 15.0,
                "overall_progress_percent": 85.0,
                "previous_amount_minor": 2093000,
                "current_amount_minor": 448500,
                "cumulative_amount_minor": 2541500,
            },
        ],
    })
    app2 = await domain.save_payment_application(db, org_id, app2_payload)
    assert app2["application_number"] == 2
    assert app2["previous_work_minor"] == 3113000
    assert app2["current_work_minor"] == 1060500
    assert app2["cumulative_work_minor"] == 4173500
    assert app2["retention_amount_minor"] == 106050
    assert app2["overall_current_minor"] == 954450
    assert app2["tax_amount_minor"] == 47722
    assert app2["total_amount_minor"] == 1002172

    # 7. List payment applications
    apps = await domain.list_payment_applications(db, org_id, contract_id=contract_id)
    assert len(apps) == 2
    assert apps[0]["application_number"] == 1
    assert apps[1]["application_number"] == 2


@pytest_asyncio.fixture
async def org_headers(db):
    await db.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) "
        "VALUES (1, 'owner', 'owner@example.com', 'Owner', 'x', 'active')"
    )
    await db.execute(
        "INSERT INTO orgs (id, slug, name, currency, timezone, status, created_by_user_id) "
        "VALUES (1, 'test-org', 'Test Org', 'AED', 'Asia/Dubai', 'active', 1)"
    )
    await db.execute(
        "INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (1, 1, 'owner', 1)"
    )
    await domain.seed_org_modules(db, 1, domain.CURRENT_MODULE_IDS)
    settings = Settings(jwt_secret="x" * 32, environment="test", module_enforcement="enforce")
    token = auth.make_access_token(settings, 1)
    return {"Authorization": f"Bearer {token}"}


@pytest_asyncio.fixture
async def client(db):
    settings = Settings(jwt_secret="x" * 32, environment="test", module_enforcement="enforce")
    main.app.state.db = db
    main.app.state.settings = settings
    main.app.state.storage = MemoryStorage()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as ac:
        yield ac


@pytest_asyncio.fixture
async def sample_project(db, org_headers):
    client_rec = await domain.save_client(db, 1, ClientPayload.model_validate({"name": "Test Client LLC"}))
    project = await domain.save_project(db, 1, ProjectPayload.model_validate({
        "name": "Skyline Tower",
        "start_date": "2026-01-01",
        "client_id": client_rec["id"],
    }))
    return project


@pytest_asyncio.fixture
async def sample_contract(db, sample_project):
    contract = await domain.save_contract(db, 1, ContractPayload.model_validate({
        "project_id": sample_project["id"],
        "client_id": sample_project.get("client_id"),
        "contract_number": "CNT-TEST-001",
        "title": "Subcontract",
        "billing_model": "PROGRESS_SOV",
        "original_value_minor": 10000000,
        "currency": "AED",
        "retention_percent": 10.0,
        "status": "ACTIVE",
        "start_date": "2026-01-01",
    }))
    return contract


@pytest.mark.asyncio
async def test_convert_payment_application_to_invoice(client, org_headers, db, sample_project, sample_contract):
    # 1. Create baseline application
    payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 1,
        "reference": "NNT/2026/001",
        "issue_date": "2026-11-01",
        "subject": "Electrical Subcontract Progress Claim #01",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "certified",
        "lines": [
            {
                "item_number": "1",
                "description": "Cable tray installation",
                "quantity": 10,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 1000000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 500000,
                "cumulative_amount_minor": 500000
            }
        ]
    }
    create_res = await client.post(f"/api/v1/organizations/1/payment-applications", json=payload, headers=org_headers)
    assert create_res.status_code == 200
    app_id = create_res.json()["id"]

    # 2. Convert to Tax Invoice
    inv_payload = {
        "kind": "invoice",
        "recipient": "Test Client LLC",
        "project_id": sample_project["id"],
        "reference": "INV-2026-999",
        "issue_date": "2026-11-02",
        "due_date": "2026-12-02",
        "notes": "Progress Claim #01 Invoice",
        "currency": "AED",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "items": [
            {
                "description": "Progress Claim #01 - Cable tray installation",
                "quantity": 1,
                "unit_price": 5000.0,
            }
        ]
    }
    conv_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert conv_res.status_code == 200
    data = conv_res.json()
    assert data["invoice"]["kind"] == "invoice"
    assert data["invoice"]["total"] > 0
    assert data["payment_application"]["status"] == "invoiced"

    # 3. Double-invoicing must fail
    dup_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert dup_res.status_code in (409, 422)


@pytest.mark.asyncio
async def test_convert_payment_application_to_invoice_validation(client, org_headers, db, sample_project, sample_contract):
    base_payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 10,
        "reference": "NNT/2026/010",
        "issue_date": "2026-11-01",
        "subject": "Draft Claim",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "draft",
        "lines": [
            {
                "item_number": "1",
                "description": "Draft item",
                "quantity": 1,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 50000,
                "cumulative_amount_minor": 50000,
            }
        ]
    }
    # 1. Draft payment application cannot be converted -> 422
    res = await client.post("/api/v1/organizations/1/payment-applications", json=base_payload, headers=org_headers)
    assert res.status_code == 200
    draft_app_id = res.json()["id"]

    inv_payload = {
        "kind": "invoice",
        "recipient": "Test Client LLC",
        "project_id": sample_project["id"],
        "reference": "INV-2026-NEG-1",
        "issue_date": "2026-11-02",
        "notes": "Invoice notes",
        "currency": "AED",
        "items": [{"description": "Item 1", "quantity": 1, "unit_price": 500.0}],
    }
    conv_res = await client.post(f"/api/v1/organizations/1/payment-applications/{draft_app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert conv_res.status_code == 422

    # 2. Passing kind="quote" must fail with 422
    submitted_payload = {**base_payload, "application_number": 11, "reference": "NNT/2026/011", "status": "submitted"}
    res2 = await client.post("/api/v1/organizations/1/payment-applications", json=submitted_payload, headers=org_headers)
    assert res2.status_code == 200
    sub_app_id = res2.json()["id"]

    quote_payload = {**inv_payload, "kind": "quote", "reference": "Q-2026-NEG-1"}
    quote_res = await client.post(f"/api/v1/organizations/1/payment-applications/{sub_app_id}/convert-to-invoice", json=quote_payload, headers=org_headers)
    assert quote_res.status_code == 422


@pytest.mark.asyncio
async def test_update_payment_application_status(client, org_headers, sample_project, sample_contract):
    payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 20,
        "reference": "NNT/2026/020",
        "issue_date": "2026-11-01",
        "subject": "Status Test Claim",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "draft",
        "lines": [
            {
                "item_number": "1",
                "description": "Item",
                "quantity": 1,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 50000,
                "cumulative_amount_minor": 50000,
            }
        ]
    }
    create_res = await client.post("/api/v1/organizations/1/payment-applications", json=payload, headers=org_headers)
    assert create_res.status_code == 200
    app_id = create_res.json()["id"]
    assert create_res.json()["status"] == "draft"

    # 1. Transition draft -> submitted
    s1 = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "submitted"}, headers=org_headers)
    assert s1.status_code == 200
    assert s1.json()["status"] == "submitted"

    # 1b. Revert submitted -> draft (allowed when client requests revisions)
    s_rev = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "draft"}, headers=org_headers)
    assert s_rev.status_code == 200
    assert s_rev.json()["status"] == "draft"

    # Re-submit: draft -> submitted
    s_resub = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "submitted"}, headers=org_headers)
    assert s_resub.status_code == 200

    # 2. Transition submitted -> certified
    s2 = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "certified"}, headers=org_headers)
    assert s2.status_code == 200
    assert s2.json()["status"] == "certified"

    # Certified cannot directly revert to draft
    s_cert_draft = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "draft"}, headers=org_headers)
    assert s_cert_draft.status_code == 422

    # 3. Transition certified -> void
    s3 = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "void"}, headers=org_headers)
    assert s3.status_code == 200
    assert s3.json()["status"] == "void"

    # 4. Voided application cannot transition further
    s4 = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "submitted"}, headers=org_headers)
    assert s4.status_code == 400

    # 5. Invalid status name -> 422
    s5 = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/status", json={"status": "unknown_status"}, headers=org_headers)
    assert s5.status_code == 422


@pytest.mark.asyncio
async def test_update_payment_application_put_and_contract_item_reconciliation(client, org_headers, db, sample_project, sample_contract):
    # Create a contract item
    item1 = await domain.save_contract_item(
        db, 1, sample_contract["id"],
        ContractItemPayload.model_validate({
            "item_number": "1",
            "description": "Item 1 Initial",
            "item_type": "SOV",
            "unit_of_measure": "M",
            "quantity": 1.0,
            "unit_rate_minor": 100000,
            "total_amount_minor": 100000,
            "progress_percent": 0.0,
        })
    )

    # Create an initial payment application with contract item
    payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 30,
        "reference": "NNT/2026/030",
        "issue_date": "2026-11-01",
        "subject": "Initial Scope Claim",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "draft",
        "lines": [
            {
                "contract_item_id": item1["id"],
                "item_number": "1",
                "description": "Item 1 Initial",
                "quantity": 1,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 30.0,
                "overall_progress_percent": 30.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 30000,
                "cumulative_amount_minor": 30000,
            }
        ]
    }
    create_res = await client.post("/api/v1/organizations/1/payment-applications", json=payload, headers=org_headers)
    assert create_res.status_code == 200
    app_id = create_res.json()["id"]

    # Verify contract item billed amount is 30000
    cnt_res = await client.get(f"/api/v1/organizations/1/contracts/{sample_contract['id']}/items", headers=org_headers)
    assert cnt_res.status_code == 200
    item = next(it for it in cnt_res.json() if it["id"] == item1["id"])
    assert item["billed_amount_minor"] == 30000

    # Now edit via PUT: update progress to 60% (current_amount_minor: 60000)
    update_payload = {
        **payload,
        "subject": "Updated Scope Claim",
        "lines": [
            {
                "contract_item_id": item1["id"],
                "item_number": "1",
                "description": "Item 1 Updated",
                "quantity": 1,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 60.0,
                "overall_progress_percent": 60.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 60000,
                "cumulative_amount_minor": 60000,
            }
        ]
    }
    put_res = await client.put(f"/api/v1/organizations/1/payment-applications/{app_id}", json=update_payload, headers=org_headers)
    assert put_res.status_code == 200
    updated = put_res.json()
    assert updated["subject"] == "Updated Scope Claim"
    assert updated["current_work_minor"] == 60000

    # Verify contract item billed amount was reconciled (delta +30000 -> 60000 total, NOT corrupted 90000)
    cnt_res2 = await client.get(f"/api/v1/organizations/1/contracts/{sample_contract['id']}/items", headers=org_headers)
    assert cnt_res2.status_code == 200
    item2 = next(it for it in cnt_res2.json() if it["id"] == item1["id"])
    assert item2["billed_amount_minor"] == 60000


@pytest.mark.asyncio
async def test_convert_to_invoice_links_invoice_id_and_prevents_duplicate_conversion(client, org_headers, sample_project, sample_contract):
    payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 40,
        "reference": "NNT/2026/040",
        "issue_date": "2026-11-01",
        "subject": "Conversion Linkage Claim",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "certified",
        "lines": [
            {
                "item_number": "1",
                "description": "Item 1",
                "quantity": 1,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 100.0,
                "overall_progress_percent": 100.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 100000,
                "cumulative_amount_minor": 100000,
            }
        ]
    }
    create_res = await client.post("/api/v1/organizations/1/payment-applications", json=payload, headers=org_headers)
    assert create_res.status_code == 200
    app_id = create_res.json()["id"]

    inv_payload = {
        "kind": "invoice",
        "recipient": "Test Client LLC",
        "project_id": sample_project["id"],
        "reference": "INV-2026-LINK-1",
        "issue_date": "2026-11-02",
        "notes": "Invoice generated from claim",
        "currency": "AED",
        "items": [{"description": "Item 1", "quantity": 1, "unit_price": 1000.0}],
    }

    # 1. First conversion succeeds
    conv_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert conv_res.status_code == 200
    data = conv_res.json()
    invoice_id = data["invoice"]["id"]
    assert data["payment_application"]["status"] == "invoiced"
    assert data["payment_application"]["invoice_id"] == invoice_id
    assert data["payment_application"]["invoice_reference"] == "INV-2026-LINK-1"

    # 2. GET payment application returns the linked invoice_id
    get_res = await client.get(f"/api/v1/organizations/1/payment-applications/{app_id}", headers=org_headers)
    assert get_res.status_code == 200
    assert get_res.json()["invoice_id"] == invoice_id
    assert get_res.json()["invoice_reference"] == "INV-2026-LINK-1"

    # 3. Second conversion attempt fails with 409 Conflict
    dup_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert dup_res.status_code == 409


