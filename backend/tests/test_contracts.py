import pytest
from app import domain
from app.schemas import (
    ChangeOrderPayload, ChangeOrderStatusPayload, ClientPayload, ContractItemPayload,
    ContractPayload, EmployeePayload, GenerateContractInvoicePayload, MilestonePayload,
    ProjectPayload, TimesheetPayload, TimesheetStatusPayload,
)


@pytest.mark.asyncio
async def test_contract_lifecycle_and_sov(world):
    org_id = world.a.org_id
    project_id = world.a.project_id
    client_id = world.a.client_id
    db = world.db

    # 1. Create a PROGRESS_SOV contract
    contract_data = await domain.save_contract(
        db, org_id,
        ContractPayload.model_validate({
            "project_id": project_id,
            "client_id": client_id,
            "contract_number": "CNT-TEST-001",
            "title": "Main Commercial Subcontract",
            "billing_model": "PROGRESS_SOV",
            "original_value_minor": 5000000,  # ₹50,000.00
            "retention_percent": 10.0,
            "status": "ACTIVE",
            "start_date": "2026-03-01",
        })
    )
    contract_id = contract_data["id"]
    assert contract_data["original_value"] == 50000.0
    assert contract_data["revised_value"] == 50000.0
    assert contract_data["approved_change_orders"] == 0.0

    # 2. Add Schedule of Values line items
    item1 = await domain.save_contract_item(
        db, org_id, contract_id,
        ContractItemPayload.model_validate({
            "item_number": "01.01",
            "description": "Foundation & Earthworks",
            "item_type": "SOV",
            "unit_of_measure": "SQM",
            "quantity": 100.0,
            "unit_rate_minor": 20000,  # ₹200.00/SQM -> ₹20,000.00 total
            "total_amount_minor": 2000000,
            "progress_percent": 25.0,
        })
    )
    assert item1["total_amount"] == 20000.0
    assert item1["progress_percent"] == 25.0

    item2 = await domain.save_contract_item(
        db, org_id, contract_id,
        ContractItemPayload.model_validate({
            "item_number": "01.02",
            "description": "Structural Framing",
            "item_type": "SOV",
            "unit_of_measure": "LS",
            "quantity": 1.0,
            "unit_rate_minor": 3000000,  # ₹30,000.00
            "total_amount_minor": 3000000,
            "progress_percent": 0.0,
        })
    )
    assert item2["total_amount"] == 30000.0

    items = await domain.list_contract_items(db, org_id, contract_id)
    assert len(items) == 2


@pytest.mark.asyncio
async def test_change_orders_workflow_and_revised_value(world):
    org_id = world.a.org_id
    project_id = world.a.project_id
    db = world.db

    contract = await domain.save_contract(
        db, org_id,
        ContractPayload.model_validate({
            "project_id": project_id,
            "contract_number": "CNT-CO-01",
            "title": "Bridge Work",
            "billing_model": "FIXED_PRICE",
            "original_value_minor": 10000000,  # ₹100,000.00
            "start_date": "2026-03-01",
        })
    )
    contract_id = contract["id"]

    # 1. Create Change Order in DRAFT
    co1 = await domain.save_change_order(
        db, org_id, contract_id,
        ChangeOrderPayload.model_validate({
            "change_order_number": "CO-001",
            "title": "Additional Piling",
            "amount_minor": 1500000,  # ₹15,000.00
            "time_extension_days": 14,
            "status": "DRAFT",
        })
    )
    co1_id = co1["id"]

    # In draft, revised value should NOT yet include this change order
    c_fetched = await domain.get_contract(db, org_id, contract_id)
    assert c_fetched["original_value"] == 100000.0
    assert c_fetched["revised_value"] == 100000.0
    assert c_fetched["approved_change_orders"] == 0.0

    # 2. Transition DRAFT -> SUBMITTED
    co1_submitted = await domain.update_change_order_status(db, org_id, co1_id, "SUBMITTED", user_id=world.a.owner_id)
    assert co1_submitted["status"] == "SUBMITTED"

    # Still unapproved
    c_fetched = await domain.get_contract(db, org_id, contract_id)
    assert c_fetched["revised_value"] == 100000.0

    # 3. Transition SUBMITTED -> APPROVED
    co1_approved = await domain.update_change_order_status(db, org_id, co1_id, "APPROVED", user_id=world.a.owner_id)
    assert co1_approved["status"] == "APPROVED"
    assert co1_approved["approved_date"] is not None

    # Now revised value must equal original_value + approved change order
    c_fetched = await domain.get_contract(db, org_id, contract_id)
    assert c_fetched["original_value"] == 100000.0
    assert c_fetched["approved_change_orders"] == 15000.0
    assert c_fetched["revised_value"] == 115000.0


@pytest.mark.asyncio
async def test_unbilled_work_and_duplicate_billing_prevention(world):
    org_id = world.a.org_id
    project_id = world.a.project_id
    client_id = world.a.client_id
    owner_id = world.a.owner_id
    db = world.db

    # 1. Create contract with 10% retention
    contract = await domain.save_contract(
        db, org_id,
        ContractPayload.model_validate({
            "project_id": project_id,
            "client_id": client_id,
            "contract_number": "CNT-BILL-01",
            "title": "Turnkey Interior Project",
            "billing_model": "HYBRID",
            "original_value_minor": 20000000,
            "retention_percent": 10.0,
            "start_date": "2026-03-01",
        })
    )
    contract_id = contract["id"]

    # 2. Create and approve a timesheet linked to this contract
    emp = await domain.save_employee(
        db, org_id,
        EmployeePayload.model_validate({"name": "Lead Electrician", "joining_date": "2026-01-01"})
    )
    ts = await domain.save_timesheet(
        db, org_id, owner_id,
        TimesheetPayload.model_validate({
            "employee_id": emp["id"],
            "project_id": project_id,
            "contract_id": contract_id,
            "work_date": "2026-03-10",
            "total_hours": 10.0,
            "billing_rate_minor": 80000,  # ₹800.00/hr -> ₹8,000.00
            "cost_rate_minor": 30000,     # Separate worker cost: ₹300.00/hr
            "is_billable": True,
        })
    )
    # Submit and Approve timesheet
    await domain.submit_timesheets(db, org_id, owner_id, [ts["id"]])
    await domain.approve_timesheets(db, org_id, owner_id, [ts["id"]])

    # 3. Create a milestone linked to this project
    ms = await domain.save_milestone(
        db, org_id, project_id,
        MilestonePayload.model_validate({
            "title": "Rough-in Inspection",
            "amount": 12000.0,
            "billing_percentage": 20.0,
            "status": "Completed",
        })
    )

    # 4. Create an SOV item with 40% progress
    sov = await domain.save_contract_item(
        db, org_id, contract_id,
        ContractItemPayload.model_validate({
            "item_number": "02.01",
            "description": "Wiring and Conduit",
            "quantity": 1.0,
            "unit_rate_minor": 5000000,  # ₹50,000.00
            "total_amount_minor": 5000000,
            "progress_percent": 40.0,    # Earned: ₹20,000.00
        })
    )

    # 5. Fetch unbilled work queue
    unbilled = await domain.get_unbilled_work(db, org_id, contract_id)
    assert len(unbilled["unbilled_timesheets"]) >= 1
    assert any(t["id"] == ts["id"] for t in unbilled["unbilled_timesheets"])
    assert len(unbilled["unbilled_milestones"]) >= 1
    assert any(m["id"] == ms["id"] for m in unbilled["unbilled_milestones"])
    assert len(unbilled["unbilled_sov_items"]) >= 1
    assert any(ci["id"] == sov["id"] for ci in unbilled["unbilled_sov_items"])

    # 6. Generate contract invoice
    # Timesheet: ₹8,000 + Milestone: ₹12,000 + SOV (40% of ₹50k): ₹20,000 = ₹40,000 total
    # 10% retention: ₹4,000
    # Balance due: ₹36,000
    invoice = await domain.generate_contract_invoice(
        db, org_id, owner_id,
        GenerateContractInvoicePayload(
            contract_id=contract_id,
            timesheet_ids=[ts["id"]],
            milestone_ids=[ms["id"]],
            contract_item_ids=[sov["id"]],
            item_progress_percentages={str(sov["id"]): 40.0},
            apply_retention=True,
        )
    )

    assert invoice["total"] == 40800.0
    assert invoice["retention_amount"] == 4080.0
    assert invoice["balance_due"] == 36720.0
    assert invoice["status"] == "draft"

    # Verify timesheet is now LOCKED and has invoice_id
    ts_refreshed = await domain.get_timesheet(db, org_id, ts["id"], is_admin=True)
    assert ts_refreshed["status"] == "LOCKED"
    assert ts_refreshed["invoice_id"] == invoice["id"]
    assert ts_refreshed["billed_at"] is not None

    # Verify milestone is Billed
    ms_refreshed = await db.one("SELECT * FROM project_milestones WHERE id = ?", [ms["id"]])
    assert ms_refreshed["status"] == "Billed"
    assert ms_refreshed["invoice_id"] == invoice["id"]

    # Verify SOV item billed amount updated
    sov_refreshed = await db.one("SELECT * FROM contract_items WHERE id = ?", [sov["id"]])
    assert sov_refreshed["billed_amount_minor"] == 2000000

    # 7. Strict duplicate billing prevention: Attempting to bill the same timesheet again must FAIL with 409
    with pytest.raises(Exception) as exc_info:
        await domain.generate_contract_invoice(
            db, org_id, owner_id,
            GenerateContractInvoicePayload(
                contract_id=contract_id,
                timesheet_ids=[ts["id"]],
            )
        )
    assert "409" in str(exc_info.value) or "already invoiced" in str(exc_info.value).lower()

    # Attempting to bill the same milestone again must FAIL with 409
    with pytest.raises(Exception) as exc_info_ms:
        await domain.generate_contract_invoice(
            db, org_id, owner_id,
            GenerateContractInvoicePayload(
                contract_id=contract_id,
                milestone_ids=[ms["id"]],
            )
        )
    assert "409" in str(exc_info_ms.value) or "already invoiced" in str(exc_info_ms.value).lower()
