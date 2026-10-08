import pytest
from app import domain
from app.schemas import CompensationPayload, EmployeePayload


@pytest.mark.asyncio
async def test_timesheet_cost_vs_billing_separation(world):
    # 1. Setup employee with hourly compensation = ₹300 (30,000 minor units)
    emp = await domain.save_employee(world.db, world.a.org_id, EmployeePayload.model_validate({
        "name": "Site Worker 1",
        "joining_date": "2026-01-01",
        "worker_type": "employee",
    }))
    await domain.save_compensation(world.db, world.a.org_id, emp["id"], CompensationPayload.model_validate({
        "pay_type": "hourly",
        "rate": 300,
        "overtime_multiplier": 1.5,
        "effective_from": "2026-01-01",
    }))

    # 2. Worker logs 8 hours on Project A, client billing rate = ₹600 (60,000 minor units)
    res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.member_id, json={
        "employee_id": emp["id"],
        "project_id": world.a.project_id,
        "work_date": "2026-01-15",
        "total_hours": 8.0,
        "is_billable": True,
        "billing_rate_minor": 60000,
        "notes": "Foundation excavation",
    })
    assert res.status_code == 200, res.text
    ts = res.json()
    assert ts["employee_id"] == emp["id"]
    assert ts["total_hours"] == 8.0
    assert ts["regular_hours"] == 8.0
    assert ts["overtime_hours"] == 0.0

    # Read as admin: verify cost vs billing rate snapshot separation
    admin_res = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts['id']}", world.a.admin_id)
    assert admin_res.status_code == 200
    admin_ts = admin_res.json()
    assert admin_ts["cost_rate_minor"] == 30000
    assert admin_ts["cost_rate"] == 300.0
    assert admin_ts["cost_amount_minor"] == 240000  # 8 * 30,000
    assert admin_ts["cost_amount"] == 2400.0

    assert admin_ts["billing_rate_minor"] == 60000
    assert admin_ts["billing_rate"] == 600.0
    assert admin_ts["billable_amount_minor"] == 480000  # 8 * 60,000
    assert admin_ts["billable_amount"] == 4800.0

    # 3. Increase employee compensation to ₹450/hr effective Feb 1
    await domain.save_compensation(world.db, world.a.org_id, emp["id"], CompensationPayload.model_validate({
        "pay_type": "hourly",
        "rate": 450,
        "overtime_multiplier": 1.5,
        "effective_from": "2026-02-01",
    }))

    # Verify historical timesheet entry snapshot remains strictly untouched (₹2,400 cost)
    hist_res = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts['id']}", world.a.admin_id)
    assert hist_res.json()["cost_rate_minor"] == 30000
    assert hist_res.json()["cost_amount_minor"] == 240000


@pytest.mark.asyncio
async def test_timesheet_overtime_calculation(world):
    # Employee with hourly rate = ₹200 (20,000 minor), OT multiplier = 1.5 -> OT rate = ₹300 (30,000 minor)
    emp = await domain.save_employee(world.db, world.a.org_id, EmployeePayload.model_validate({
        "name": "Overtime Worker",
        "joining_date": "2026-01-01",
    }))
    await domain.save_compensation(world.db, world.a.org_id, emp["id"], CompensationPayload.model_validate({
        "pay_type": "hourly",
        "rate": 200,
        "overtime_multiplier": 1.5,
        "effective_from": "2026-01-01",
    }))

    # 10 hours entered with no explicit regular/overtime breakdown
    res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.admin_id, json={
        "employee_id": emp["id"],
        "project_id": world.a.project_id,
        "work_date": "2026-01-20",
        "total_hours": 10.0,
        "is_billable": True,
        "billing_rate_minor": 50000,  # ₹500/hr client rate -> OT client rate = ₹750/hr (75,000 minor)
    })
    assert res.status_code == 200
    ts = res.json()
    assert ts["regular_hours"] == 8.0
    assert ts["overtime_hours"] == 2.0

    # Worker cost: (8 * 20000) + (2 * 30000) = 160000 + 60000 = 220,000 minor (₹2,200)
    assert ts["cost_rate_minor"] == 20000
    assert ts["cost_overtime_rate_minor"] == 30000
    assert ts["cost_amount_minor"] == 220000
    assert ts["cost_amount"] == 2200.0

    # Client billable: (8 * 50000) + (2 * 75000) = 400000 + 150000 = 550,000 minor (₹5,500)
    assert ts["billing_rate_minor"] == 50000
    assert ts["billing_overtime_rate_minor"] == 75000
    assert ts["billable_amount_minor"] == 550000
    assert ts["billable_amount"] == 5500.0


@pytest.mark.asyncio
async def test_timesheet_workflow_lifecycle(world):
    # Create draft
    create_res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.member_id, json={
        "employee_id": world.a.employee_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-22",
        "total_hours": 8.0,
    })
    assert create_res.status_code == 200
    ts_id = create_res.json()["id"]
    assert create_res.json()["status"] == "DRAFT"

    # Member submits timesheet
    sub_res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.member_id, json={
        "timesheet_ids": [ts_id],
        "status": "SUBMITTED",
    })
    assert sub_res.status_code == 200
    assert sub_res.json()["updated"] == 1

    ts = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id)).json()
    assert ts["status"] == "SUBMITTED"
    assert ts["submitted_at"] is not None

    # Member cannot approve timesheet
    mem_app = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.member_id, json={
        "timesheet_ids": [ts_id],
        "status": "APPROVED",
    })
    assert mem_app.status_code == 403

    # Admin rejects with reason
    rej_res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.admin_id, json={
        "timesheet_ids": [ts_id],
        "status": "REJECTED",
        "rejection_reason": "Missing work log description",
    })
    assert rej_res.status_code == 200
    ts_rej = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id)).json()
    assert ts_rej["status"] == "REJECTED"
    assert ts_rej["rejection_reason"] == "Missing work log description"

    # Member edits and re-submits
    edit_res = await world.request("PUT", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.member_id, json={
        "employee_id": world.a.employee_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-22",
        "total_hours": 8.0,
        "notes": "Detailed electrical installation log added",
    })
    assert edit_res.status_code == 200
    assert edit_res.json()["notes"] == "Detailed electrical installation log added"

    await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.member_id, json={
        "timesheet_ids": [ts_id],
        "status": "SUBMITTED",
    })

    # Admin approves
    app_res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.admin_id, json={
        "timesheet_ids": [ts_id],
        "status": "APPROVED",
    })
    assert app_res.status_code == 200
    ts_app = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id)).json()
    assert ts_app["status"] == "APPROVED"
    assert ts_app["approved_at"] is not None

    # Non-admin cannot silently edit approved timesheet
    edit_app = await world.request("PUT", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.member_id, json={
        "employee_id": world.a.employee_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-22",
        "total_hours": 4.0,
    })
    assert edit_app.status_code == 403

    # Lock timesheet (e.g. invoiced or payroll closed)
    await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets/status", world.a.admin_id, json={
        "timesheet_ids": [ts_id],
        "status": "LOCKED",
    })
    ts_lock = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id)).json()
    assert ts_lock["status"] == "LOCKED"

    # Even admin cannot modify locked timesheet
    edit_lock = await world.request("PUT", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id, json={
        "employee_id": world.a.employee_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-22",
        "total_hours": 9.0,
    })
    assert edit_lock.status_code == 400


@pytest.mark.asyncio
async def test_timesheet_privacy_cost_masking(world):
    # Timesheet with internal cost and billing rates
    res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.admin_id, json={
        "employee_id": world.a.employee_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-25",
        "total_hours": 8.0,
        "billing_rate_minor": 60000,
    })
    ts_id = res.json()["id"]

    # When viewed by Member: cost fields are masked (None)
    mem_res = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.member_id)
    assert mem_res.status_code == 200
    mem_ts = mem_res.json()
    assert mem_ts["cost_rate"] is None
    assert mem_ts["cost_rate_minor"] is None
    assert mem_ts["cost_amount"] is None
    assert mem_ts["cost_amount_minor"] is None
    assert mem_ts["cost_pay_type"] is None
    # Billable rate is still visible
    assert mem_ts["billing_rate_minor"] == 60000
    assert mem_ts["billable_amount_minor"] == 480000

    # When viewed by Admin: cost fields are visible
    adm_res = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.admin_id)
    assert adm_res.status_code == 200
    adm_ts = adm_res.json()
    assert adm_ts["cost_rate_minor"] is not None
    assert adm_ts["cost_amount_minor"] is not None


@pytest.mark.asyncio
async def test_timesheets_summary_analytics(world):
    # Non-billable internal training shift
    await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.admin_id, json={
        "employee_id": world.a.employee_id,
        "work_date": "2026-01-28",
        "total_hours": 4.0,
        "is_billable": False,
        "billing_category": "training",
    })

    # Summary call
    res = await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/summary", world.a.admin_id)
    assert res.status_code == 200
    s = res.json()
    assert s["entries_count"] >= 1
    assert s["total_hours"] >= 4.0
    assert s["non_billable_hours"] >= 4.0
    assert "status_breakdown" in s
    assert s["cost_amount"] is not None  # Admin sees cost

    # Member summary call: cost_amount is None
    mem_s = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/timesheets/summary", world.a.member_id)).json()
    assert mem_s["cost_amount"] is None
    assert mem_s["cost_amount_minor"] is None


@pytest.mark.asyncio
async def test_edit_timesheet_hours_with_id_payload(world):
    """Editing hours for an existing timesheet (which sends the existing id) succeeds."""
    post_res = await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/timesheets", world.a.member_id, json={
        "employee_id": world.a.employee_id,
        "work_date": "2026-03-01",
        "total_hours": 8.0,
        "regular_hours": 8.0,
        "is_billable": True,
        "billing_category": "standard",
        "notes": "Initial day hours",
    })
    assert post_res.status_code == 200, post_res.text
    ts_id = post_res.json()["id"]

    # PUT request with id in payload (as sent by Flutter frontend)
    put_res = await world.request("PUT", f"/api/v1/organizations/{world.a.org_id}/timesheets/{ts_id}", world.a.member_id, json={
        "id": ts_id,
        "employee_id": world.a.employee_id,
        "work_date": "2026-03-01",
        "total_hours": 9.5,
        "regular_hours": 8.0,
        "overtime_hours": 1.5,
        "is_billable": True,
        "billing_category": "standard",
        "notes": "Updated day hours",
        "location": "Site A",
        "meta_json": {},
    })
    assert put_res.status_code == 200, put_res.text
    updated = put_res.json()
    assert updated["id"] == ts_id
    assert updated["total_hours"] == 9.5
    assert updated["regular_hours"] == 8.0
    assert updated["overtime_hours"] == 1.5
    assert updated["notes"] == "Updated day hours"
