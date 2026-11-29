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


@pytest.mark.asyncio
async def test_timesheet_monthly_salary_hourly_derivation(world):
    """Employee with monthly_salary (e.g. AED 2,002.00) logging 48 regular hours

    computes derived hourly cost (~AED 554.40), NOT bloated monthly multiplier AED 96,096.00!
    """
    org_id = world.a.org_id
    admin_id = world.a.admin_id

    # 1. Create employee
    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", admin_id, json={
        "name": "Rashid Al Mansoori",
        "email": "rashid@example.com",
        "joining_date": "2026-01-01",
    })
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 2. Assign monthly salary compensation of AED 2,002.00 (200,200 minor units)
    # Standard: 40 hrs/week -> monthly hours = 40 * 52 / 12 = 173.33 hrs
    # Hourly equivalent = round(200,200 / 173.3333) = 1,155 minor units (AED 11.55/hr)
    comp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", admin_id, json={
        "pay_type": "monthly_salary",
        "rate_minor": 200200,
        "currency": "AED",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
        "effective_from": "2026-01-01",
    })
    assert comp_res.status_code == 200

    # 3. Direct domain rate resolution test for 48 regular hours:
    # Verifies resolve_timesheet_rates produces derived hourly cost amount ~AED 554.40, NOT AED 96,096.00!
    rates = await domain.resolve_timesheet_rates(
        world.db, org_id, emp_id, "2026-01-15",
        total_hours=48.0, regular_hours=48.0, overtime_hours=0.0,
    )
    (
        cost_rate_minor, pay_type, cost_ot_rate_minor,
        bill_rate, bill_ot_rate,
        reg, ot,
        cost_amount_minor, billable_amount_minor
    ) = rates

    assert cost_rate_minor == 1155
    assert pay_type == "monthly_salary"
    assert cost_amount_minor == 55440  # 48 * 1,155 = AED 554.40
    assert cost_amount_minor != 9609600  # NEVER 48 * 200,200 = AED 96,096.00!

    # 4. API verification across a full 48-hour working week (6 daily timesheets of 8 hours)
    total_cost_minor = 0
    for day in range(1, 7):
        ts_res = await world.request("POST", f"/api/v1/organizations/{org_id}/timesheets", admin_id, json={
            "employee_id": emp_id,
            "project_id": world.a.project_id,
            "work_date": f"2026-01-1{day}",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": True,
            "billing_rate_minor": 5000,
        })
        assert ts_res.status_code == 200
        ts = ts_res.json()
        assert ts["cost_rate_minor"] == 1155
        assert ts["cost_rate"] == 11.55
        assert ts["cost_pay_type"] == "monthly_salary"
        assert ts["cost_amount_minor"] == 9240  # 8 * 1,155 = AED 92.40
        assert ts["cost_amount"] == 92.40
        total_cost_minor += ts["cost_amount_minor"]

    # Total for 48 regular hours: AED 554.40 (55,440 minor), NOT AED 96,096.00!
    assert total_cost_minor == 55440
    assert total_cost_minor != 9609600


@pytest.mark.asyncio
async def test_timesheet_annual_salary_hourly_derivation(world):
    """Employee with annual_salary ($52,000) logging hours gets derived hourly cost."""
    org_id = world.a.org_id
    admin_id = world.a.admin_id

    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", admin_id, json={
        "name": "Jane Consultant",
        "joining_date": "2026-01-01",
    })
    emp_id = emp_res.json()["id"]

    # Annual: $52,000 (5,200,000 minor). Standard: 40 hrs/week -> 2,080 annual hrs
    # Hourly equivalent = 5,200,000 / 2,080 = 2,500 minor units ($25.00/hr)
    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", admin_id, json={
        "pay_type": "annual_salary",
        "rate_minor": 5200000,
        "currency": "USD",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
        "effective_from": "2026-01-01",
    })

    # Log 8 reg hours + 2 OT hours
    # Reg: 8 * 2,500 = 20,000; OT: 2 * 3,750 = 7,500 -> Total = 27,500 minor ($275.00)
    ts_res = await world.request("POST", f"/api/v1/organizations/{org_id}/timesheets", admin_id, json={
        "employee_id": emp_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-16",
        "total_hours": 10.0,
        "regular_hours": 8.0,
        "overtime_hours": 2.0,
        "is_billable": False,
    })
    assert ts_res.status_code == 200
    ts = ts_res.json()
    assert ts["cost_rate_minor"] == 2500
    assert ts["cost_overtime_rate_minor"] == 3750
    assert ts["cost_amount_minor"] == 27500
    assert ts["cost_amount"] == 275.00


@pytest.mark.asyncio
async def test_timesheet_daily_rate_hourly_derivation(world):
    """Employee with daily pay_type (AED 200/day) logging hours gets derived hourly cost."""
    org_id = world.a.org_id
    admin_id = world.a.admin_id

    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", admin_id, json={
        "name": "Daily Worker",
        "joining_date": "2026-01-01",
    })
    emp_id = emp_res.json()["id"]

    # Daily: AED 200 (20,000 minor). Standard: 8 hrs/day -> 20,000 / 8 = 2,500 minor (AED 25.00/hr)
    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", admin_id, json={
        "pay_type": "daily",
        "rate_minor": 20000,
        "currency": "AED",
        "standard_hours_per_day": 8.0,
        "effective_from": "2026-01-01",
    })

    ts_res = await world.request("POST", f"/api/v1/organizations/{org_id}/timesheets", admin_id, json={
        "employee_id": emp_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-17",
        "total_hours": 8.0,
        "regular_hours": 8.0,
        "overtime_hours": 0.0,
        "is_billable": False,
    })
    assert ts_res.status_code == 200
    ts = ts_res.json()
    assert ts["cost_rate_minor"] == 2500
    assert ts["cost_amount_minor"] == 20000
    assert ts["cost_amount"] == 200.00


@pytest.mark.asyncio
async def test_timesheet_edit_submitted_preserves_hourly_derivation(world):
    """Editing submitted timesheet preserves hourly equivalent without double-conversion."""
    org_id = world.a.org_id
    admin_id = world.a.admin_id
    member_id = world.a.member_id

    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", admin_id, json={
        "name": "Ahmed Worker",
        "joining_date": "2026-01-01",
    })
    emp_id = emp_res.json()["id"]

    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", admin_id, json={
        "pay_type": "monthly_salary",
        "rate_minor": 200200,
        "currency": "AED",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
        "effective_from": "2026-01-01",
    })

    # Create draft timesheet
    create_res = await world.request("POST", f"/api/v1/organizations/{org_id}/timesheets", member_id, json={
        "employee_id": emp_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-18",
        "total_hours": 8.0,
        "regular_hours": 8.0,
        "overtime_hours": 0.0,
    })
    ts_id = create_res.json()["id"]

    # Submit timesheet
    await world.request("POST", f"/api/v1/organizations/{org_id}/timesheets/status", member_id, json={
        "timesheet_ids": [ts_id],
        "status": "SUBMITTED",
    })

    # Member edits submitted timesheet (updates hours to 8 reg + 2 OT)
    edit_res = await world.request("PUT", f"/api/v1/organizations/{org_id}/timesheets/{ts_id}", member_id, json={
        "id": ts_id,
        "employee_id": emp_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-18",
        "total_hours": 10.0,
        "regular_hours": 8.0,
        "overtime_hours": 2.0,
        "notes": "Updated log with overtime",
    })
    assert edit_res.status_code == 200

    # View as admin to inspect cost fields
    view_res = await world.request("GET", f"/api/v1/organizations/{org_id}/timesheets/{ts_id}", admin_id)
    assert view_res.status_code == 200
    ts = view_res.json()

    # Must retain hourly rate (1,155) - NOT double-divided to 6 minor units!
    assert ts["cost_rate_minor"] == 1155
    # OT rate = 1,732 (1.5x) or 1,876 depending on multiplier
    assert ts["cost_overtime_rate_minor"] in (1732, 1733, 1876)
    expected_cost = round(8.0 * 1155 + 2.0 * ts["cost_overtime_rate_minor"])
    assert ts["cost_amount_minor"] == expected_cost


@pytest.mark.asyncio
async def test_timesheet_legacy_saved_format_converted_on_edit(world):
    """Simulate an older un-converted timesheet in the DB (cost_rate_minor = 200,200).

    When edited, it must be upgraded to the hourly equivalent (1,155).
    """
    org_id = world.a.org_id
    admin_id = world.a.admin_id
    member_id = world.a.member_id

    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", admin_id, json={
        "name": "Legacy Worker",
        "joining_date": "2026-01-01",
    })
    emp_id = emp_res.json()["id"]

    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", admin_id, json={
        "pay_type": "monthly_salary",
        "rate_minor": 200200,
        "currency": "AED",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
        "effective_from": "2026-01-01",
    })

    # Insert a timesheet directly into DB simulating the older bug: cost_rate_minor = 200200
    res = await world.db.execute(
        '''INSERT INTO timesheets (
            org_id, employee_id, project_id, work_date, total_hours, regular_hours, overtime_hours,
            cost_rate_minor, cost_pay_type, cost_overtime_rate_minor, cost_amount_minor, status
        ) VALUES (?, ?, ?, '2026-01-19', 8.0, 8.0, 0.0, 200200, 'monthly_salary', 300300, 1601600, 'SUBMITTED')''',
        [org_id, emp_id, world.a.project_id],
    )
    legacy_id = res.last_insert_id

    # Member edits this submitted timesheet
    edit_res = await world.request("PUT", f"/api/v1/organizations/{org_id}/timesheets/{legacy_id}", member_id, json={
        "id": legacy_id,
        "employee_id": emp_id,
        "project_id": world.a.project_id,
        "work_date": "2026-01-19",
        "total_hours": 8.0,
        "regular_hours": 8.0,
        "overtime_hours": 0.0,
        "notes": "Triggering edit recalculation",
    })
    assert edit_res.status_code == 200

    # Read as admin: cost_rate_minor must be converted from bloated 200200 to hourly 1155
    view_res = await world.request("GET", f"/api/v1/organizations/{org_id}/timesheets/{legacy_id}", admin_id)
    assert view_res.status_code == 200
    ts = view_res.json()
    assert ts["cost_rate_minor"] == 1155
    assert ts["cost_amount_minor"] == 8 * 1155  # 9,240 minor (AED 92.40), NOT 1,601,600!

