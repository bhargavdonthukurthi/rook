import json
import pytest
from app import domain
from app.schemas import (
    OrganizationPayload,
    ProjectPayload,
    ExpensePayload,
    DocumentPayload,
    ContractPayload,
    ChangeOrderPayload,
    EmployeePayload,
    CompensationPayload,
    TimesheetPayload,
    ReimbursementPayload,
    PaymentPayload,
)

USER_ID = 1


async def _org(db, currency: str = "₹") -> int:
    user = {"id": USER_ID, "is_super_admin": 0}
    await db.execute("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'tester', 'x')")
    org = await domain.create_organization(
        db, user, OrganizationPayload.model_validate({"name": f"Org-{currency}", "currency": currency})
    )
    return int(org["id"])


async def _project(db, org_id: int, contract_value: float = 10000.0) -> dict:
    return await domain.save_project(
        db,
        org_id,
        ProjectPayload.model_validate({
            "name": "Alpha Tower",
            "contract_value": contract_value,
            "start_date": "2026-01-01",
            "status": "Active",
        }),
    )


@pytest.mark.asyncio
async def test_multi_source_cost_aggregation(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 50000.0)
    pid = project["id"]

    # 1. Direct Project Expenses (Material, Equipment, Subcontractor, Travel, Overhead, Other)
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Material", "amount": 1000.0, "date_logged": "2026-01-10", "description": "Steel beams",
    }))
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Equipment", "amount": 500.0, "date_logged": "2026-01-11", "description": "Crane rental",
    }))
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Subcontractor", "amount": 1500.0, "date_logged": "2026-01-12", "description": "HVAC specialist",
    }))
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Travel", "amount": 200.0, "date_logged": "2026-01-13", "description": "Site visit travel",
    }))
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Overhead", "amount": 300.0, "date_logged": "2026-01-14", "description": "Site office utilities",
    }))
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Labor", "amount": 400.0, "date_logged": "2026-01-15", "description": "Day-labor casual wages",
    }))

    # 2. Worker & Timesheet Labor Costs
    emp = await domain.save_employee(db, org_id, EmployeePayload.model_validate({
        "name": "Bob Builder",
        "joining_date": "2026-01-01",
    }))
    await domain.save_compensation(db, org_id, emp["id"], CompensationPayload.model_validate({
        "pay_type": "hourly",
        "rate": 50,
        "overtime_multiplier": 1.5,
        "effective_from": "2026-01-01",
    }))
    # Timesheet: 8 regular hrs (8 * ₹50 = ₹400) + 2 overtime hrs (2 * ₹75 = ₹150) = ₹550 cost = 55000 minor
    ts = await domain.save_timesheet(db, org_id, USER_ID, TimesheetPayload.model_validate({
        "employee_id": emp["id"],
        "project_id": pid,
        "work_date": "2026-01-20",
        "total_hours": 10.0,
        "regular_hours": 8.0,
        "overtime_hours": 2.0,
        "is_billable": True,
        "notes": "Foundation inspection",
    }))
    # Timesheet must be submitted and approved to be counted in financial job costs
    await domain.submit_timesheets(db, org_id, USER_ID, [ts["id"]])
    await domain.approve_timesheets(db, org_id, USER_ID, [ts["id"]])

    # 3. Employee Reimbursement (Approved Claim)
    claim = await domain.save_reimbursement(db, org_id, emp["id"], ReimbursementPayload.model_validate({
        "project_id": pid,
        "expense_date": "2026-01-22",
        "category": "SUPPLIES",
        "amount_minor": 25000,  # ₹250.00
        "description": "Safety helmets and vests",
    }))
    await domain.submit_reimbursement(db, org_id, claim["id"])
    await domain.approve_reimbursement(db, org_id, claim["id"], user_id=USER_ID)

    # Fetch profitability
    prof = await domain.project_profitability(db, org_id, pid)

    # Verify breakdown
    cb = prof["cost_breakdown"]
    assert cb["materials_minor"] == 100000     # ₹1000
    assert cb["equipment_minor"] == 50000      # ₹500
    assert cb["subcontractor_minor"] == 150000  # ₹1500
    assert cb["travel_minor"] == 20000         # ₹200
    assert cb["overhead_minor"] == 30000       # ₹300
    assert cb["direct_labor_expense_minor"] == 40000  # ₹400
    assert cb["timesheet_labor_minor"] == 55000       # ₹550
    assert cb["labor_minor"] == 95000                 # ₹400 + ₹550 = ₹950
    assert cb["reimbursements_minor"] == 25000        # ₹250

    # Total cost = 1000 + 500 + 1500 + 200 + 300 + 400 + 550 + 250 = 4700 = 470000 minor
    expected_total_minor = 100000 + 50000 + 150000 + 20000 + 30000 + 40000 + 55000 + 25000
    assert cb["total_minor"] == expected_total_minor
    assert prof["cost_minor"] == expected_total_minor
    assert prof["cost"] == 4700.0

    # Hours summary
    lh = prof["labor_hours"]
    assert lh["regular_hours"] == 8.0
    assert lh["overtime_hours"] == 2.0
    assert lh["total_hours"] == 10.0


@pytest.mark.asyncio
async def test_revenue_retention_cash_realization_and_margins(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 20000.0)  # ₹20,000 contract
    pid = project["id"]

    # Log cost: ₹5,000
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Material", "amount": 5000.0, "date_logged": "2026-02-01", "description": "Cement",
    }))

    # Create Invoice: ₹10,000 with 10% retention (₹1,000 held), balance due ₹9,000
    inv_payload = DocumentPayload.model_validate({
        "kind": "invoice",
        "project_id": pid,
        "issue_date": "2026-02-05",
        "status": "approved",
        "retention_percent": 10.0,
        "retention_status": "held",
        "items": [{"description": "Phase 1 Works", "quantity": 1, "unit_price": 10000.0}],
    })
    inv = await domain.save_document(db, org_id, USER_ID, inv_payload)

    # Record partial cash payment: ₹6,000
    await domain.add_payment(db, org_id, inv["id"], PaymentPayload.model_validate({
        "amount": 6000.0,
        "payment_date": "2026-02-10",
        "method": "Bank Transfer",
    }))

    prof = await domain.project_profitability(db, org_id, pid)

    # Invoiced revenue: ₹10,000 = 1000000 minor
    assert prof["revenue_minor"] == 1000000
    assert prof["revenue"] == 10000.0

    # Cash collected: ₹6,000 = 600000 minor
    assert prof["cash_collected_minor"] == 600000
    assert prof["cash_collected"] == 6000.0

    # Retention held: ₹1,000 = 100000 minor
    assert prof["retention_held_minor"] == 100000
    assert prof["retention_held"] == 1000.0

    # Outstanding receivable: ₹10,000 invoiced - ₹6,000 cash = ₹4,000 (includes held retention)
    # Balance due on the invoice is ₹9,000 - ₹6,000 = ₹3,000
    assert prof["outstanding_receivable_minor"] == 300000
    assert prof["outstanding_receivable"] == 3000.0

    # Profit: ₹10,000 revenue - ₹5,000 cost = ₹5,000 profit
    assert prof["profit_minor"] == 500000
    assert prof["profit"] == 5000.0

    # Gross margin %: (5,000 / 10,000) * 100 = 50.0%
    assert prof["gross_margin_percent"] == 50.0

    # Projected Profit: ₹20,000 contract - ₹5,000 cost = ₹15,000
    assert prof["projected_profit_minor"] == 1500000
    assert prof["projected_profit"] == 15000.0
    assert prof["projected_margin_percent"] == 75.0

    # Cost burn rate %: (5,000 / 20,000) * 100 = 25.0%
    assert prof["cost_burn_rate_percent"] == 25.0

    # Invoiced progress %: (10,000 / 20,000) * 100 = 50.0%
    assert prof["invoiced_progress_percent"] == 50.0

    # Cash realization %: (6,000 / 10,000) * 100 = 60.0%
    assert prof["cash_realization_percent"] == 60.0

    # Not over budget, not at risk
    assert prof["is_over_budget"] is False
    assert prof["is_at_risk"] is False


@pytest.mark.asyncio
async def test_budget_overrun_and_at_risk_alerts(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 1000.0)  # ₹1,000 contract
    pid = project["id"]

    # Log cost ₹1,200 (> ₹1,000 budget!)
    await domain.save_expense(db, org_id, pid, ExpensePayload.model_validate({
        "type": "Equipment", "amount": 1200.0, "date_logged": "2026-03-01",
    }))

    prof = await domain.project_profitability(db, org_id, pid)

    assert prof["is_over_budget"] is True
    assert prof["is_at_risk"] is True
    assert prof["cost_burn_rate_percent"] == 120.0
    assert prof["projected_profit_minor"] == -20000  # -₹200 loss


@pytest.mark.asyncio
async def test_contract_variation_orders_expand_revised_contract_value(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 10000.0)
    pid = project["id"]

    # Client contract: original ₹10,000
    contract = await domain.save_contract(db, org_id, ContractPayload.model_validate({
        "project_id": pid,
        "contract_number": "CON-2026-001",
        "title": "Master Construction Agreement",
        "contract_type": "CLIENT",
        "billing_model": "FIXED_PRICE",
        "original_value_minor": 1000000,
        "start_date": "2026-01-01",
    }))

    # Change order 1: +₹3,000 approved
    co = await domain.save_change_order(db, org_id, contract["id"], ChangeOrderPayload.model_validate({
        "change_order_number": "CO-001",
        "title": "Additional floor tiles",
        "amount_minor": 300000,
    }))
    await domain.update_change_order_status(db, org_id, co["id"], "APPROVED", user_id=USER_ID)

    prof = await domain.project_profitability(db, org_id, pid)

    # Revised contract value is now ₹13,000 = 1300000 minor
    assert prof["revised_contract_value_minor"] == 1300000
    assert prof["revised_contract_value"] == 13000.0


@pytest.mark.asyncio
async def test_portfolio_profitability_summary(db):
    org_id = await _org(db, "₹")
    p1 = await _project(db, org_id, 10000.0)
    p2 = await _project(db, org_id, 5000.0)

    # P1: ₹4,000 cost, ₹8,000 revenue
    await domain.save_expense(db, org_id, p1["id"], ExpensePayload.model_validate({
        "type": "Material", "amount": 4000.0, "date_logged": "2026-01-01",
    }))
    await domain.save_document(db, org_id, USER_ID, DocumentPayload.model_validate({
        "kind": "invoice", "project_id": p1["id"], "issue_date": "2026-01-02", "status": "approved",
        "items": [{"description": "P1 Works", "quantity": 1, "unit_price": 8000.0}],
    }))

    # P2: ₹6,000 cost (> ₹5,000 contract value -> over budget!), ₹0 revenue
    await domain.save_expense(db, org_id, p2["id"], ExpensePayload.model_validate({
        "type": "Subcontractor", "amount": 6000.0, "date_logged": "2026-01-01",
    }))

    summary = await domain.portfolio_profitability_summary(db, org_id)

    assert summary["total_projects"] == 2
    assert summary["active_projects"] == 2
    assert summary["over_budget_projects_count"] == 1
    assert summary["at_risk_projects_count"] >= 1

    # Portfolio Contract = 10,000 + 5,000 = 15,000
    assert summary["portfolio_contract_value_minor"] == 1500000
    assert summary["portfolio_contract_value"] == 15000.0

    # Portfolio Revenue = 8,000
    assert summary["portfolio_revenue_minor"] == 800000
    assert summary["portfolio_revenue"] == 8000.0

    # Portfolio Cost = 4,000 + 6,000 = 10,000
    assert summary["portfolio_cost_minor"] == 1000000
    assert summary["portfolio_cost"] == 10000.0

    # Portfolio Profit = 8,000 - 10,000 = -2,000
    assert summary["portfolio_profit_minor"] == -200000
    assert summary["portfolio_profit"] == -2000.0

    assert len(summary["projects"]) == 2
