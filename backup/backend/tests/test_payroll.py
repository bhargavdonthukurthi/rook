from __future__ import annotations

import pytest
from app.schemas import (
    AdvancePayload,
    CompensationPayload,
    CompensationComponentPayload,
    EmployeeLeavePayload,
    EmployeePayload,
    LoanPayload,
    PayRateRulePayload,
    PayrollPayPayload,
    PayrollRunCalculatePayload,
    PayrollRunPayload,
    ProjectPayload,
    ReimbursementPayload,
    TimesheetPayload,
    TimesheetStatusPayload,
)


@pytest.mark.asyncio
async def test_payroll_calculation_with_salary_and_overtime(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # 1. Create Salaried Employee (₹60,000/mo -> 6,000,000 minor)
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Aarav Sharma",
            email="aarav@example.com",
            joining_date="2026-01-01",
            salary=60000.0,
        ).model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 2. Add an effective-dated compensation with HRA allowance and explicit overtime rate
    comp_payload = CompensationPayload(
        pay_type="monthly_salary",
        rate_minor=6000000,
        currency="₹",
        overtime_rate_minor=50000,  # ₹500/hr overtime
        effective_from="2026-01-01",
        components=[
            CompensationComponentPayload(
                name="House Rent Allowance",
                component_type="EARNING",
                amount_minor=1500000,  # ₹15,000
            ),
            CompensationComponentPayload(
                name="Provident Fund",
                component_type="DEDUCTION",
                amount_minor=200000,  # ₹2,000
            ),
        ],
    )
    comp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=comp_payload.model_dump(),
    )
    assert comp_res.status_code == 200, comp_res.text

    # 3. Log timesheet with 10 hours of overtime in October 2026
    ts_payload = TimesheetPayload(
        employee_id=emp_id,
        work_date="2026-10-15",
        total_hours=18.0,
        regular_hours=8.0,
        overtime_hours=10.0,
    )
    ts_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=ts_payload.model_dump(),
    )
    assert ts_res.status_code == 200
    ts_id = ts_res.json()["id"]

    # Submit and approve timesheet
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts_id], status="SUBMITTED").model_dump(),
    )
    appr_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts_id], status="APPROVED").model_dump(),
    )
    assert appr_res.status_code == 200

    # 4. Create Payroll Run for October 2026
    run_payload = PayrollRunPayload(
        title="October 2026 Payroll",
        period_start="2026-10-01",
        period_end="2026-10-31",
        pay_date="2026-11-05",
        currency="₹",
    )
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=run_payload.model_dump(),
    )
    assert run_res.status_code == 200, run_res.text
    run = run_res.json()
    run_id = run["id"]
    assert run["status"] == "DRAFT"

    # 5. Trigger Calculation
    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200, calc_res.text
    calc_run = calc_res.json()
    assert calc_run["status"] == "CALCULATED"
    assert calc_run["employees_count"] >= 1

    # 6. Verify generated payslip for Aarav
    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    assert ps_res.status_code == 200
    payslips = ps_res.json()
    assert len(payslips) == 1
    ps = payslips[0]

    # Verification of financial math:
    # Basic = ₹60,000 (6,000,000 minor)
    # HRA = ₹15,000 (1,500,000 minor)
    # Overtime = 10 hrs * ₹500/hr = ₹5,000 (500,000 minor)
    # Gross = 6,000,000 + 1,500,000 + 500,000 = 8,000,000 minor (₹80,000)
    # Deductions = PF ₹2,000 (200,000 minor)
    # Net Pay = 8,000,000 - 200,000 = 7,800,000 minor (₹78,000)
    assert ps["basic_salary_minor"] == 6000000
    assert ps["allowances_minor"] == 1500000
    assert ps["overtime_pay_minor"] == 500000
    assert ps["gross_pay_minor"] == 8000000
    assert ps["statutory_deductions_minor"] == 200000
    assert ps["net_pay_minor"] == 7800000


@pytest.mark.asyncio
async def test_payroll_with_advance_loan_and_reimbursement_payout(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # 1. Create Employee
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Deepa Patel",
            email="deepa@example.com",
            joining_date="2026-01-01",
            salary=50000.0,
        ).model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 2. Disburse Advance: ₹10,000 (NEXT_PAYROLL)
    adv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json=AdvancePayload(
            advance_type="SALARY",
            amount_minor=1000000,
            recovery_method="NEXT_PAYROLL",
            notes="Advance for festival",
        ).model_dump(),
    )
    adv_id = adv_res.json()["id"]
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}/disburse",
        owner_id,
    )

    # 3. Disburse Loan: ₹60,000, 12 months, ₹5,000 EMI
    loan_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/loans",
        owner_id,
        json=LoanPayload(
            principal_minor=6000000,
            term_months=12,
            monthly_installment_minor=500000,
            notes="Vehicle maintenance",
        ).model_dump(),
    )
    loan_id = loan_res.json()["id"]
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan_id}/disburse",
        owner_id,
    )

    # 4. Create and Approve Reimbursement: ₹4,000 via PAYROLL
    reim_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/reimbursements",
        owner_id,
        json=ReimbursementPayload(
            expense_date="2026-10-12",
            category="TRAVEL",
            amount_minor=400000,
            description="Client meeting travel expenses",
        ).model_dump(),
    )
    claim_id = reim_res.json()["id"]
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/submit",
        owner_id,
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/approve",
        owner_id,
    )

    # 5. Create Payroll Run for October 2026
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Payroll Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    # 6. Calculate
    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    # 7. Check Payslip
    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    ps = ps_res.json()[0]

    # Gross = ₹50,000 (5,000,000 minor)
    # Advance Deduction = ₹10,000 (1,000,000 minor)
    # Loan EMI = ₹5,000 (500,000 minor)
    # Total Deductions = 1,500,000 minor
    # Reimbursement = ₹4,000 (400,000 minor)
    # Net Pay = 5,000,000 - 1,500,000 + 400,000 = 3,900,000 minor (₹39,000)
    assert ps["gross_pay_minor"] == 5000000
    assert ps["advance_deduction_minor"] == 1000000
    assert ps["loan_deduction_minor"] == 500000
    assert ps["total_deductions_minor"] == 1500000
    assert ps["reimbursements_minor"] == 400000
    assert ps["net_pay_minor"] == 3900000

    # 8. Approve Payroll Run
    appr_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/approve",
        owner_id,
    )
    assert appr_res.status_code == 200
    assert appr_res.json()["status"] == "APPROVED"

    # 9. Pay / Disburse Payroll Run
    pay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/pay",
        owner_id,
        json=PayrollPayPayload(
            payment_reference="HDFC-BATCH-9942",
            paid_date="2026-11-05",
            notes="Monthly salary disbursement batch",
        ).model_dump(),
    )
    assert pay_res.status_code == 200
    assert pay_res.json()["status"] == "PAID"

    # 10. Verify Entity Side Effects:
    # A. Advance is fully settled
    check_adv = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}",
        owner_id,
    )
    assert check_adv.json()["status"] == "REPAID"
    assert check_adv.json()["repaid_amount_minor"] == 1000000

    # B. Loan EMI reduced balance
    check_loan = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/loans/{loan_id}",
        owner_id,
    )
    assert check_loan.json()["total_repaid_minor"] == 500000
    assert check_loan.json()["balance_minor"] == 5500000

    # C. Reimbursement marked PAID
    check_reim = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}",
        owner_id,
    )
    assert check_reim.json()["status"] == "PAID"

    # D. Employee ledger contains audit transactions
    ledger_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger",
        owner_id,
    )
    assert ledger_res.status_code == 200
    entries = ledger_res.json()
    entry_types = [e["entry_type"] for e in entries]
    assert "ADVANCE_REPAYMENT" in entry_types
    assert "LOAN_REPAYMENT" in entry_types
    assert "REIMBURSEMENT_PAID" in entry_types
    assert "PAYROLL_NET_PAY" in entry_types


@pytest.mark.asyncio
async def test_payroll_immutability_and_cancellation(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create run
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="September 2026 Test Run",
            period_start="2026-09-01",
            period_end="2026-09-30",
            pay_date="2026-10-05",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    # Calculate
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )

    # Cancel
    cancel_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/cancel",
        owner_id,
    )
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "CANCELLED"

    # Delete
    del_res = await world.request(
        "DELETE",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}",
        owner_id,
    )
    assert del_res.status_code == 204


@pytest.mark.asyncio
async def test_payroll_monthly_salary_missing_timesheet_exception_not_deducted(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create monthly salaried employee (AED 4,000)
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Salim Khan",
            email="salim@example.com",
            joining_date="2026-01-01",
            salary=4000.0,
        ).model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # Compensation agreement
    comp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="monthly_salary",
            rate_minor=400000,
            currency="AED",
            standard_hours_per_day=8.0,
            standard_hours_per_week=40.0,
            effective_from="2026-01-01",
        ).model_dump(),
    )
    assert comp_res.status_code == 200

    # Worker only logs 8 hours (1 day) in entire month of October 2026 (expected 22 days = 176 hrs)
    ts_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(
            employee_id=emp_id,
            work_date="2026-10-05",
            total_hours=8.0,
            regular_hours=8.0,
            overtime_hours=0.0,
        ).model_dump(),
    )
    ts_id = ts_res.json()["id"]
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts_id], status="SUBMITTED").model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts_id], status="APPROVED").model_dump(),
    )

    # Run October Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Monthly Salary Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200
    run_data = calc_res.json()

    # Verify exception is emitted for missing timesheet hours
    assert "exceptions" in run_data
    exc = [x for x in run_data["exceptions"] if x.get("type") == "MISSING_TIMESHEET_HOURS" and x.get("employee_id") == emp_id]
    assert len(exc) == 1
    assert "expected hours not accounted for" in exc[0]["message"]
    assert exc[0]["missing_hours"] == 168.0

    # Verify base salary is NOT deducted: AED 4,000 remains intact
    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    ps = ps_res.json()[0]
    assert ps["basic_salary_minor"] == 400000
    assert ps["gross_pay_minor"] == 400000
    assert ps["net_pay_minor"] == 400000


@pytest.mark.asyncio
async def test_payroll_monthly_with_lop_and_custom_divisor(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create employee (AED 4,000/mo)
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Zainab Al-Maktoum",
            email="zainab@example.com",
            joining_date="2026-01-01",
            salary=4000.0,
        ).model_dump(),
    )
    emp_id = emp_res.json()["id"]

    # Compensation with configurable LOP divisor: 20 days
    comp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="monthly_with_lop",
            rate_minor=400000,
            currency="AED",
            standard_hours_per_day=8.0,
            effective_from="2026-01-01",
            meta_json={"lop_divisor": 20},
        ).model_dump(),
    )
    assert comp_res.status_code == 200

    # Create approved unpaid leave for 2 days
    leave_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/leaves",
        owner_id,
        json=EmployeeLeavePayload(
            leave_type="UNPAID",
            start_date="2026-10-12",
            end_date="2026-10-13",
            days_count=2.0,
            hours_count=16.0,
            status="APPROVED",
            reason="Family emergency - unpaid",
        ).model_dump(),
    )
    assert leave_res.status_code == 200

    # Run October Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 LOP Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    ps = ps_res.json()[0]

    # Math:
    # Base: AED 4,000 (400,000 minor)
    # Divisor = 20 -> Daily deduction = AED 200 (20,000 minor)
    # LOP = 2 days * AED 200 = AED 400 (40,000 minor)
    # Gross = 400,000, Total Deductions = 40,000, Net Pay = 360,000 minor (AED 3,600)
    assert ps["gross_pay_minor"] == 400000
    assert ps["total_deductions_minor"] == 40000
    assert ps["net_pay_minor"] == 360000

    # Verify line items traceability
    lop_item = next(item for item in ps["line_items"] if item["category"] == "DEDUCTION")
    assert lop_item["unit"] == "DAYS"
    assert lop_item["quantity"] == 2.0
    assert lop_item["base_rate_minor"] == 20000
    assert lop_item["effective_rate_minor"] == 20000
    assert "Configurable LOP Divisor (20)" in lop_item["rule_used"]


@pytest.mark.asyncio
async def test_payroll_hourly_with_project_rate_override_and_ot(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create hourly worker: AED 20/hr base
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Ahmed Al-Nuaimi",
            email="ahmed@example.com",
            joining_date="2026-01-01",
            salary=0,
        ).model_dump(),
    )
    emp_id = emp_res.json()["id"]

    # Hourly agreement: AED 20/hr (2,000 minor)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="hourly",
            rate_minor=2000,
            currency="AED",
            effective_from="2026-01-01",
        ).model_dump(),
    )

    # Create project: Dubai Mall
    proj_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/projects",
        owner_id,
        json=ProjectPayload(
            name="Dubai Mall Project",
            start_date="2026-01-01",
        ).model_dump(),
    )
    proj_id = proj_res.json()["id"]

    # Add PayRateRule for this Worker on Dubai Mall: AED 25/hr (2,500 minor)
    rule_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/pay-rate-rules",
        owner_id,
        json=PayRateRulePayload(
            rule_type="WORKER_PROJECT",
            employee_id=emp_id,
            project_id=proj_id,
            rate_minor=2500,
            currency="AED",
            effective_from="2026-01-01",
            notes="Dubai Mall site premium rate",
        ).model_dump(),
    )
    assert rule_res.status_code == 200

    # Timesheet 1: Base project / general: 10 hrs worked (8 reg + 2 OT)
    ts1_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(
            employee_id=emp_id,
            work_date="2026-10-14",
            total_hours=10.0,
            regular_hours=8.0,
            overtime_hours=2.0,
        ).model_dump(),
    )
    ts1_id = ts1_res.json()["id"]

    # Timesheet 2: Dubai Mall: 4 hrs worked (4 reg)
    ts2_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(
            employee_id=emp_id,
            project_id=proj_id,
            work_date="2026-10-15",
            total_hours=4.0,
            regular_hours=4.0,
            overtime_hours=0.0,
        ).model_dump(),
    )
    ts2_id = ts2_res.json()["id"]

    # Submit and approve both
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts1_id, ts2_id], status="SUBMITTED").model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts1_id, ts2_id], status="APPROVED").model_dump(),
    )

    # Run October Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Hourly Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    ps = ps_res.json()[0]

    # Math:
    # TS1 (General): 8 reg * AED 20 = AED 160 (16,000 minor)
    # TS1 (OT 1.5x): 2 OT * (AED 20 * 1.5 = AED 30) = AED 60 (6,000 minor)
    # TS2 (Dubai Mall): 4 reg * AED 25 = AED 100 (10,000 minor)
    # Total Gross = 160 + 60 + 100 = AED 320 (32,000 minor)
    assert ps["gross_pay_minor"] == 32000
    assert ps["net_pay_minor"] == 32000

    # Verify line items traceability
    items = ps["line_items"]
    dm_item = next(i for i in items if "Dubai" in i["name"] or f"#{proj_id}" in i["name"])
    assert dm_item["quantity"] == 4.0
    assert dm_item["effective_rate_minor"] == 2500
    assert dm_item["rate_source"] == "WORKER_PROJECT_OVERRIDE"

    ot_item = next(i for i in items if "Overtime" in i["name"])
    assert ot_item["quantity"] == 2.0
    assert ot_item["multiplier"] == 1.5
    assert ot_item["effective_rate_minor"] == 3000


@pytest.mark.asyncio
async def test_payroll_daily_qualification_and_proportional(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Worker 1: Threshold method (AED 200/day, >=8h full, >=4h half)
    emp1_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Ravi Kumar",
            email="ravi@example.com",
            joining_date="2026-01-01",
            salary=0,
        ).model_dump(),
    )
    emp1_id = emp1_res.json()["id"]

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp1_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="daily",
            rate_minor=20000,  # AED 200/day
            currency="AED",
            effective_from="2026-01-01",
            meta_json={
                "daily_method": "THRESHOLD",
                "daily_full_threshold": 8.0,
                "daily_half_threshold": 4.0,
            },
        ).model_dump(),
    )

    # Worker 1 logs: Day 1 = 9h (full day), Day 2 = 5h (half day) -> 1.5 days
    ts1 = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(employee_id=emp1_id, work_date="2026-10-10", total_hours=9.0, regular_hours=9.0).model_dump(),
    )).json()["id"]
    ts2 = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(employee_id=emp1_id, work_date="2026-10-11", total_hours=5.0, regular_hours=5.0).model_dump(),
    )).json()["id"]

    # Worker 2: Proportional method (AED 200/day, standard day 8h)
    emp2_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Vikram Singh",
            email="vikram@example.com",
            joining_date="2026-01-01",
            salary=0,
        ).model_dump(),
    )
    emp2_id = emp2_res.json()["id"]

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp2_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="daily",
            rate_minor=20000,
            currency="AED",
            standard_hours_per_day=8.0,
            effective_from="2026-01-01",
            meta_json={"daily_method": "PROPORTIONAL"},
        ).model_dump(),
    )

    # Worker 2 logs: 6h out of 8h -> 6/8 = 0.75 days
    ts3 = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(employee_id=emp2_id, work_date="2026-10-10", total_hours=6.0, regular_hours=6.0).model_dump(),
    )).json()["id"]

    # Submit and approve all 3 timesheets
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts1, ts2, ts3], status="SUBMITTED").model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts1, ts2, ts3], status="APPROVED").model_dump(),
    )

    # Run Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Daily Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    # Worker 1: 1.5 days * AED 200 = AED 300 (30,000 minor)
    ps1 = (await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp1_id}",
        owner_id,
    )).json()[0]
    assert ps1["gross_pay_minor"] == 30000
    assert ps1["line_items"][0]["quantity"] == 1.5
    assert ps1["line_items"][0]["unit"] == "DAYS"

    # Worker 2: 0.75 days * AED 200 = AED 150 (15,000 minor)
    ps2 = (await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp2_id}",
        owner_id,
    )).json()[0]
    assert ps2["gross_pay_minor"] == 15000
    assert ps2["line_items"][0]["quantity"] == 0.75
    assert ps2["line_items"][0]["unit"] == "DAYS"


@pytest.mark.asyncio
async def test_payroll_shift_model_wages(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Worker paid per shift: Day AED 180 (18,000 minor), Night AED 220 (22,000 minor)
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Fatima Noor",
            email="fatima@example.com",
            joining_date="2026-01-01",
            salary=0,
        ).model_dump(),
    )
    emp_id = emp_res.json()["id"]

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="shift",
            rate_minor=18000,
            currency="AED",
            effective_from="2026-01-01",
            meta_json={
                "shift_rates": {
                    "DAY": 18000,
                    "NIGHT": 22000,
                }
            },
        ).model_dump(),
    )

    # 4 Day Shifts + 2 Night Shifts
    ts_ids = []
    for day in range(1, 5):
        r = await world.request(
            "POST",
            f"/api/v1/organizations/{org_id}/timesheets",
            owner_id,
            json=TimesheetPayload(
                employee_id=emp_id,
                work_date=f"2026-10-0{day}",
                total_hours=8.0,
                regular_hours=8.0,
                meta_json={"shift_type": "DAY"},
            ).model_dump(),
        )
        ts_ids.append(r.json()["id"])

    for day in range(5, 7):
        r = await world.request(
            "POST",
            f"/api/v1/organizations/{org_id}/timesheets",
            owner_id,
            json=TimesheetPayload(
                employee_id=emp_id,
                work_date=f"2026-10-0{day}",
                total_hours=8.0,
                regular_hours=8.0,
                meta_json={"shift_type": "NIGHT"},
            ).model_dump(),
        )
        ts_ids.append(r.json()["id"])

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=ts_ids, status="SUBMITTED").model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=ts_ids, status="APPROVED").model_dump(),
    )

    # Run Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Shift Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    ps = ps_res.json()[0]

    # Math:
    # 4 day shifts * AED 180 = AED 720 (72,000 minor)
    # 2 night shifts * AED 220 = AED 440 (44,000 minor)
    # Total = AED 1,160 (116,000 minor)
    assert ps["gross_pay_minor"] == 116000
    assert ps["net_pay_minor"] == 116000

    day_item = next(i for i in ps["line_items"] if "Day" in i["name"])
    assert day_item["quantity"] == 4.0
    assert day_item["unit"] == "SHIFTS"
    assert day_item["effective_rate_minor"] == 18000

    night_item = next(i for i in ps["line_items"] if "Night" in i["name"])
    assert night_item["quantity"] == 2.0
    assert night_item["unit"] == "SHIFTS"
    assert night_item["effective_rate_minor"] == 22000


@pytest.mark.asyncio
async def test_payroll_admin_override_unapproved_timesheets(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Worker paid hourly AED 20
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Rashid Mansoor",
            email="rashid@example.com",
            joining_date="2026-01-01",
            salary=0,
        ).model_dump(),
    )
    emp_id = emp_res.json()["id"]

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="hourly",
            rate_minor=2000,
            currency="AED",
            effective_from="2026-01-01",
        ).model_dump(),
    )

    # Worker logs 12 hours across 2 timesheets (both left in SUBMITTED status - NOT approved)
    ts1 = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(employee_id=emp_id, work_date="2026-10-18", total_hours=8.0, regular_hours=8.0).model_dump(),
    )).json()["id"]
    ts2 = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(employee_id=emp_id, work_date="2026-10-19", total_hours=4.0, regular_hours=4.0).model_dump(),
    )).json()["id"]

    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts1, ts2], status="SUBMITTED").model_dump(),
    )

    # Run Payroll
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Override Test Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    run_id = run_res.json()["id"]

    # 1. Calculation without override:
    # Unapproved timesheets MUST NOT be included; exception UNAPPROVED_HOURS must be raised
    calc_res1 = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res1.status_code == 200
    run1 = calc_res1.json()
    unapp_exc = [x for x in run1.get("exceptions", []) if x.get("type") == "UNAPPROVED_HOURS" and x.get("employee_id") == emp_id]
    assert len(unapp_exc) == 1
    assert unapp_exc[0]["hours"] == 12.0

    ps1 = (await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )).json()[0]
    assert ps1["gross_pay_minor"] == 0  # 0 because unapproved time is excluded!

    # 2. Calculation WITH Admin Override:
    calc_res2 = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
        json=PayrollRunCalculatePayload(
            override_entry_ids=[ts1, ts2],
            override_reason="Site supervisor confirmed hours; project manager on leave",
        ).model_dump(),
    )
    assert calc_res2.status_code == 200
    run2 = calc_res2.json()

    # Verify override is recorded in run metadata
    assert "overrides" in run2
    assert len(run2["overrides"]) == 1
    assert run2["overrides"][0]["reason"] == "Site supervisor confirmed hours; project manager on leave"
    assert set(run2["overrides"][0]["entry_ids"]) == {ts1, ts2}

    # Verify payslip now includes the 12 hours: 12h * AED 20 = AED 240 (24,000 minor)
    ps2 = (await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )).json()[0]
    assert ps2["gross_pay_minor"] == 24000
    assert ps2["net_pay_minor"] == 24000

    # Verify that underlying timesheets WERE NOT SILENTLY AUTO-APPROVED!
    # They should still have status = 'SUBMITTED' in the timesheets table
    ts1_data = (await world.request("GET", f"/api/v1/organizations/{org_id}/timesheets?employee_id={emp_id}", owner_id)).json()
    for t in ts1_data:
        assert t["status"] == "SUBMITTED"


@pytest.mark.asyncio
async def test_monthly_salary_prorated_by_hours(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Base salary $1,000 / month (100,000 minor)
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Vikram Sethi",
            email="vikram@example.com",
            joining_date="2026-01-01",
            salary=1000.0,
        ).model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # Compensation with pay_type="monthly_timesheet_hours"
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="monthly_timesheet_hours",
            rate_minor=100000,
            currency="USD",
            effective_from="2026-01-01",
        ).model_dump(),
    )

    # Log 10 days of 8 hours regular timesheets (80 hours total) in Oct 2026
    ts_ids = []
    for day in range(1, 11):
        ts_res = await world.request(
            "POST",
            f"/api/v1/organizations/{org_id}/timesheets",
            owner_id,
            json=TimesheetPayload(
                employee_id=emp_id,
                work_date=f"2026-10-{day:02d}",
                total_hours=8.0,
                regular_hours=8.0,
                overtime_hours=0.0,
            ).model_dump(),
        )
        assert ts_res.status_code == 200
        ts_ids.append(ts_res.json()["id"])

    # Submit and approve timesheets
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=ts_ids, status="SUBMITTED").model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=ts_ids, status="APPROVED").model_dump(),
    )

    # Run Payroll for Oct 1 to Oct 31, 2026 (22 Mon-Fri workdays -> 176 standard hours)
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="October 2026 Prorated Run",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="USD",
        ).model_dump(),
    )
    assert run_res.status_code == 200
    run_id = run_res.json()["id"]

    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200

    ps_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner_id,
    )
    assert ps_res.status_code == 200
    ps = ps_res.json()[0]

    # Expected: 80 hours * (100,000 / 176) = 80 * 568.1818 = 45455 minor ($454.55)
    hourly_rate = 100000 / 176.0
    expected_basic = int(round(80.0 * hourly_rate))
    assert ps["basic_salary_minor"] == expected_basic
    assert ps["gross_pay_minor"] == expected_basic
    assert ps["net_pay_minor"] == expected_basic

    item = next(i for i in ps["line_items"] if "Monthly Salary by Hours" in i["name"])
    assert item["quantity"] == 80.0
    assert item["unit"] == "HOURS"
    assert item["amount_minor"] == expected_basic


