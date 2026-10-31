import pytest
from app import domain
from app.schemas import (
    ContractItemPayload,
    ContractPayload,
    PaymentApplicationLineItemPayload,
    PaymentApplicationPayload,
)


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
