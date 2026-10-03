"""Master End-to-End System Life-Cycle Integration Test for Phase 7.

Validates the complete cross-module business lifecycle:
1. Organization setup with currency and business preset
2. Employee compensation profiles (Salaried with components & Hourly with overtime)
3. Projects, Client Contracts (Schedule of Values), and Subcontractor Commitments
4. Approved Change Orders (Variations) expanding Revised Contract Value
5. Work records: Timesheets submitted, approved, costed with overtime
6. Direct Categorized Project Expenses & Approved Out-of-pocket Expense Claims
7. Salary Advances with payroll recovery mechanics
8. Contract Progress Claim Invoicing with Retention Withheld & Timesheet locking
9. Settled Client Cash Collections against issued invoices
10. Automated Payroll Run: Gross pay, overtime hours, advance deduction, reimbursement payout, and atomic disbursal ledger postings
11. Real-time Project Costing & Financial Profitability Engine audit
12. Organization-wide Portfolio Profitability Ledger audit
"""
from __future__ import annotations

import pytest
from app.schemas import (
    AdvancePayload,
    ChangeOrderPayload,
    ChangeOrderStatusPayload,
    CompensationComponentPayload,
    CompensationPayload,
    ContractItemPayload,
    ContractPayload,
    DocumentPayload,
    EmployeePayload,
    ExpensePayload,
    LineItemPayload,
    PaymentPayload,
    PayrollPayPayload,
    PayrollRunPayload,
    ProjectPayload,
    ReimbursementPayload,
    TimesheetPayload,
    TimesheetStatusPayload,
)


@pytest.mark.asyncio
async def test_full_business_operating_lifecycle(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # -------------------------------------------------------------------------
    # STEP 1: Set up Employees (Hourly Electrician & Salaried Project Engineer)
    # -------------------------------------------------------------------------
    # Employee 1: Carlos Gomez (Hourly Field Worker)
    emp1_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Carlos Gomez",
            email="carlos.gomez@example.com",
            joining_date="2026-01-15",
            department="Electrical",
            worker_type="employee",
            salary=40.0,
        ).model_dump(),
    )
    assert emp1_res.status_code == 200
    carlos_id = emp1_res.json()["id"]

    # Carlos Compensation: Hourly rate $40/hr ($4,000 minor), Overtime $60/hr ($6,000 minor)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{carlos_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="hourly",
            rate_minor=4000,
            currency="₹",
            overtime_rate_minor=6000,
            effective_from="2026-01-15",
        ).model_dump(),
    )

    # Employee 2: Sarah Chen (Salaried Lead Engineer)
    emp2_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(
            name="Sarah Chen",
            email="sarah.chen@example.com",
            joining_date="2026-01-01",
            department="Engineering",
            worker_type="employee",
            salary=6000.0,
        ).model_dump(),
    )
    assert emp2_res.status_code == 200
    sarah_id = emp2_res.json()["id"]

    # Sarah Compensation: $6,000/mo base, $1,000 HRA component, $300 PF deduction
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{sarah_id}/compensations",
        owner_id,
        json=CompensationPayload(
            pay_type="monthly_salary",
            rate_minor=600000,
            currency="₹",
            effective_from="2026-01-01",
            components=[
                CompensationComponentPayload(
                    name="HRA Allowance",
                    component_type="EARNING",
                    amount_minor=100000,
                ),
                CompensationComponentPayload(
                    name="Provident Fund",
                    component_type="DEDUCTION",
                    amount_minor=30000,
                ),
            ],
        ).model_dump(),
    )

    # -------------------------------------------------------------------------
    # STEP 2: Create Project & Client Contract with Schedule of Values (SOV)
    # -------------------------------------------------------------------------
    proj_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/projects",
        owner_id,
        json=ProjectPayload(
            name="Metro Airport Terminal Expansion",
            contract_value=100000.0,
            start_date="2026-02-01",
            status="Active",
            client_id=world.a.client_id,
        ).model_dump(),
    )
    assert proj_res.status_code == 200
    project_id = proj_res.json()["id"]

    # Client Contract ($100,000 baseline, 10% retention, PROGRESS_SOV model)
    contract_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts",
        owner_id,
        json=ContractPayload(
            project_id=project_id,
            client_id=world.a.client_id,
            contract_number="CTR-AIRPORT-001",
            title="Airport Electrical & Power Systems",
            contract_type="CLIENT",
            billing_model="PROGRESS_SOV",
            original_value_minor=10000000,  # $100,000.00
            currency="₹",
            retention_percent=10.0,
            start_date="2026-02-01",
        ).model_dump(),
    )
    assert contract_res.status_code == 200
    contract_id = contract_res.json()["id"]

    # Add Schedule of Values line items
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts/{contract_id}/items",
        owner_id,
        json=ContractItemPayload(
            item_number="SOV-01",
            description="Primary Substation & Switchgear",
            item_type="SOV",
            quantity=1.0,
            unit_rate_minor=6000000,  # $60,000
            total_amount_minor=6000000,
        ).model_dump(),
    )
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts/{contract_id}/items",
        owner_id,
        json=ContractItemPayload(
            item_number="SOV-02",
            description="Distribution Cabling & Racks",
            item_type="SOV",
            quantity=1.0,
            unit_rate_minor=4000000,  # $40,000
            total_amount_minor=4000000,
        ).model_dump(),
    )

    # -------------------------------------------------------------------------
    # STEP 3: Change Order / Variation (Approved -> Expands Revised Contract Value)
    # -------------------------------------------------------------------------
    co_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts/{contract_id}/change-orders",
        owner_id,
        json=ChangeOrderPayload(
            change_order_number="CO-001",
            title="Emergency Backup Generator Feeder",
            amount_minor=1500000,  # $15,000.00
            description="Add 500kVA generator connection",
        ).model_dump(),
    )
    assert co_res.status_code == 200
    co_id = co_res.json()["id"]

    # Approve Change Order
    app_co_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts/{contract_id}/change-orders/{co_id}/status",
        owner_id,
        json=ChangeOrderStatusPayload(status="APPROVED").model_dump(),
    )
    assert app_co_res.status_code == 200

    # -------------------------------------------------------------------------
    # STEP 4: Subcontractor Commitment
    # -------------------------------------------------------------------------
    sub_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/contracts",
        owner_id,
        json=ContractPayload(
            project_id=project_id,
            contract_number="SUB-HVAC-001",
            title="Ducting & Thermal Insulation Package",
            contract_type="SUBCONTRACTOR",
            billing_model="FIXED_PRICE",
            original_value_minor=2000000,  # $20,000.00
            currency="₹",
            start_date="2026-02-10",
        ).model_dump(),
    )
    assert sub_res.status_code == 200

    # -------------------------------------------------------------------------
    # STEP 5: Work Logging: Timesheet with Overtime
    # -------------------------------------------------------------------------
    # Carlos logs 10 hours (8 regular @ $40 + 2 overtime @ $60 = $320 + $120 = $440 -> 44,000 minor)
    ts_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets",
        owner_id,
        json=TimesheetPayload(
            employee_id=carlos_id,
            project_id=project_id,
            work_date="2026-02-15",
            total_hours=10.0,
            is_billable=True,
            notes="Substation primary cabling and testing",
        ).model_dump(),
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
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/timesheets/status",
        owner_id,
        json=TimesheetStatusPayload(timesheet_ids=[ts_id], status="APPROVED").model_dump(),
    )

    # -------------------------------------------------------------------------
    # STEP 6: Direct Project Expenses & Employee Reimbursement Claim
    # -------------------------------------------------------------------------
    # Direct Material expense ($12,000)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/projects/{project_id}/expenses",
        owner_id,
        json=ExpensePayload(
            type="Material",
            amount=12000.0,
            date_logged="2026-02-12",
            description="Copper busbars and distribution panels",
        ).model_dump(),
    )
    # Direct Equipment expense ($3,500)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/projects/{project_id}/expenses",
        owner_id,
        json=ExpensePayload(
            type="Equipment",
            amount=3500.0,
            date_logged="2026-02-14",
            description="Boom lift and scissor lift weekly rental",
        ).model_dump(),
    )

    # Sarah files an approved project reimbursement claim ($850 -> 85,000 minor)
    claim_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{sarah_id}/reimbursements",
        owner_id,
        json=ReimbursementPayload(
            project_id=project_id,
            category="SUPPLIES",
            amount_minor=85000,
            expense_date="2026-02-16",
            description="Digital insulation resistance meter & safety gloves",
        ).model_dump(),
    )
    assert claim_res.status_code == 200
    claim_id = claim_res.json()["id"]

    # Submit and approve claim
    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/submit", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/approve", owner_id)

    # -------------------------------------------------------------------------
    # STEP 7: Salary Advance Issued
    # -------------------------------------------------------------------------
    # Carlos takes a $1,200 (120,000 minor) advance with NEXT_PAYROLL recovery
    adv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{carlos_id}/advances",
        owner_id,
        json=AdvancePayload(
            advance_type="SALARY",
            amount_minor=120000,
            recovery_method="NEXT_PAYROLL",
            notes="Emergency tools & personal advance",
        ).model_dump(),
    )
    assert adv_res.status_code == 200
    adv_id = adv_res.json()["id"]

    # Disburse advance
    await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv_id}/disburse", owner_id)

    # -------------------------------------------------------------------------
    # STEP 8: Contract Progress Claim Invoicing with Retention
    # -------------------------------------------------------------------------
    # Generate progress invoice:
    # Line 1: SOV-01 Progress 50% = $30,000.00
    # Line 2: SOV-02 Progress 25% = $10,000.00
    # Gross Total = $40,000.00
    # Retention 10% Withheld = $4,000.00
    # Net Balance Due = $36,000.00
    inv_payload = DocumentPayload(
        kind="invoice",
        project_id=project_id,
        client_id=world.a.client_id,
        issue_date="2026-02-20",
        due_date="2026-03-20",
        retention_percent=10.0,
        status="approved",
        items=[
            LineItemPayload(
                description="SOV-01 50% Progress: Primary Substation & Switchgear",
                quantity=1,
                unit_price=30000.0,
            ),
            LineItemPayload(
                description="SOV-02 25% Progress: Distribution Cabling & Racks",
                quantity=1,
                unit_price=10000.0,
            ),
        ],
    )
    inv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/documents",
        owner_id,
        json=inv_payload.model_dump(),
    )
    assert inv_res.status_code == 200
    invoice_id = inv_res.json()["id"]

    # -------------------------------------------------------------------------
    # STEP 9: Client Cash Collection Settled
    # -------------------------------------------------------------------------
    # Client settles the $36,000 invoice via wire transfer
    pay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments",
        owner_id,
        json=PaymentPayload(
            amount=36000.0,
            payment_date="2026-02-25",
            method="Bank Transfer",
            notes="Full settlement of Claim #1 less 10% retention",
        ).model_dump(),
    )
    assert pay_res.status_code == 200

    # -------------------------------------------------------------------------
    # STEP 10: Automated Payroll Run & Disbursal Ledger Posting
    # -------------------------------------------------------------------------
    # Create payroll run for February 2026
    run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json=PayrollRunPayload(
            title="February 2026 Operations Payroll",
            period_start="2026-02-01",
            period_end="2026-02-28",
            pay_date="2026-02-28",
            currency="₹",
        ).model_dump(),
    )
    assert run_res.status_code == 200
    run_id = run_res.json()["id"]

    # Calculate payroll
    calc_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
        owner_id,
    )
    assert calc_res.status_code == 200
    calc_data = calc_res.json()
    assert calc_data["status"] == "CALCULATED"

    # Inspect payslips
    payslips_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/payslips?run_id={run_id}",
        owner_id,
    )
    assert payslips_res.status_code == 200
    payslips = payslips_res.json()

    # Carlos: Hourly worker with timesheet hours & advance deduction
    carlos_ps = next(p for p in payslips if p["employee_id"] == carlos_id)
    assert carlos_ps["regular_hours"] == 8.0
    assert carlos_ps["overtime_hours"] == 2.0
    assert carlos_ps["overtime_pay_minor"] == 12000  # 2h * $60 = $120 -> 12,000 minor
    assert carlos_ps["advance_deduction_minor"] == 120000  # Full advance balance
    assert carlos_ps["total_deductions_minor"] == 44000  # Capped at gross pay ($320 + $120 = $440)
    assert carlos_ps["net_pay_minor"] == 0

    # Sarah: Salaried worker with HRA component, PF deduction, and Reimbursement payout
    sarah_ps = next(p for p in payslips if p["employee_id"] == sarah_id)
    assert sarah_ps["basic_salary_minor"] == 600000  # $6,000
    assert sarah_ps["allowances_minor"] == 100000    # $1,000 HRA
    assert sarah_ps["statutory_deductions_minor"] == 30000  # $300 PF
    assert sarah_ps["reimbursements_minor"] == 85000  # $850 Out-of-pocket claim
    # Net Pay = 600000 + 100000 - 30000 + 85000 = 755,000 minor ($7,550.00)
    assert sarah_ps["net_pay_minor"] == 755000

    # Approve and Disburse Payroll
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/approve", owner_id)
    pay_run_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs/{run_id}/pay",
        owner_id,
        json=PayrollPayPayload(
            payment_reference="SALARY-WIRE-FEB26",
            paid_date="2026-02-28",
        ).model_dump(),
    )
    assert pay_run_res.status_code == 200

    # Verify Sarah's claim is marked PAID
    claim_check = await world.request("GET", f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}", owner_id)
    assert claim_check.json()["status"] == "PAID"

    # Verify Employee Ledger reflects audit transactions
    ledger_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/employees/{sarah_id}/ledger",
        owner_id,
    )
    assert ledger_res.status_code == 200
    sarah_entries = ledger_res.json()
    entry_types = [e["entry_type"] for e in sarah_entries]
    assert "REIMBURSEMENT_PAID" in entry_types
    assert "PAYROLL_NET_PAY" in entry_types

    # -------------------------------------------------------------------------
    # STEP 11: Real-time Project Costing & Financial Profitability Audit
    # -------------------------------------------------------------------------
    prof_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/projects/{project_id}/profitability",
        owner_id,
    )
    assert prof_res.status_code == 200
    p = prof_res.json()

    # Verify Multi-source Cost Breakdown:
    # Timesheet labor: $440.00
    # Direct Material expense: $12,000.00
    # Direct Equipment expense: $3,500.00
    # Employee project reimbursement: $850.00
    # Subcontractor contract commitment: $20,000.00
    # Incurred Job Cost = $16,790.00
    assert p["cost_breakdown"]["labor"] == 440.0
    assert p["cost_breakdown"]["materials"] == 12000.0
    assert p["cost_breakdown"]["equipment"] == 3500.0
    assert p["cost_breakdown"]["reimbursements"] == 850.0
    assert p["subcontractor_commitments"] == 20000.0
    assert p["cost"] == 16790.0
    assert p["cost_minor"] == 1679000

    # Verify Labor Hours Breakdown:
    assert p["labor_hours"]["total_hours"] == 10.0
    assert p["labor_hours"]["regular_hours"] == 8.0
    assert p["labor_hours"]["overtime_hours"] == 2.0

    # Verify Revenue, Cash Realization, and Retention:
    assert p["revenue"] == 40000.0
    assert p["cash_collected"] == 36000.0
    assert p["retention_held"] == 4000.0
    assert p["cash_realization_percent"] == 90.0

    # Verify Revised Contract Value & Variations:
    # Original $100,000 + Approved Variation $15,000 = $115,000
    assert p["contract_value"] == 100000.0
    assert p["revised_contract_value"] == 115000.0

    # Verify Profit & Margins:
    # Invoiced Profit = $40,000 - $16,790 = $23,210.00
    # Invoiced Gross Margin % = ($23,210 / $40,000) * 100 = 58.03%
    # Projected EAC Profit = $115,000 - $16,790 = $98,210.00
    # Projected EAC Margin % = ($98,210 / $115,000) * 100 = 85.4%
    assert p["profit"] == 23210.0
    assert round(p["gross_margin_percent"], 2) == 58.03
    assert p["projected_profit"] == 98210.0
    assert round(p["projected_margin_percent"], 2) == 85.4

    # Verify Velocity & Risk Flags:
    # Cost Burn Rate % = ($16,790 / $115,000) * 100 = 14.6%
    assert round(p["cost_burn_rate_percent"], 2) == 14.6
    assert p["is_over_budget"] is False
    assert p["is_at_risk"] is False

    # -------------------------------------------------------------------------
    # STEP 12: Organization Portfolio Profitability Ledger Audit
    # -------------------------------------------------------------------------
    port_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/projects/profitability-summary",
        owner_id,
    )
    assert port_res.status_code == 200
    portfolio = port_res.json()

    # Organization-wide metrics include the newly created project
    assert portfolio["total_projects"] >= 1
    assert portfolio["portfolio_revised_contract_value"] >= 115000.0
    assert portfolio["portfolio_revenue"] >= 40000.0
    assert portfolio["portfolio_cost"] >= 16790.0

    # Project item in portfolio ledger
    matching = [item for item in portfolio["projects"] if item["id"] == project_id]
    assert len(matching) == 1
    proj_item = matching[0]
    assert proj_item["name"] == "Metro Airport Terminal Expansion"
    assert proj_item["revised_contract_value"] == 115000.0
    assert proj_item["revenue"] == 40000.0
    assert proj_item["cost"] == 16790.0
    assert proj_item["profit"] == 23210.0
    assert proj_item["is_over_budget"] is False
    assert proj_item["is_at_risk"] is False
