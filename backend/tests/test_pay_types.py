"""Pay-type behaviour in agreements and payroll: no double-paid base pay, annual pay in twelve parts,
overtime derived for annual pay, and an explicit warning for pay types payroll does not calculate."""
from __future__ import annotations

import pytest
from app.schemas import (
    CompensationComponentPayload,
    CompensationPayload,
    EmployeePayload,
    PayrollRunPayload,
    TimesheetPayload,
    TimesheetStatusPayload,
)


async def _employee(world, name: str, **fields) -> int:
    res = await world.request(
        "POST",
        f"/api/v1/organizations/{world.a.org_id}/employees",
        world.a.owner_id,
        json=EmployeePayload(
            name=name,
            email=f"{name.split()[0].lower()}@example.com",
            joining_date="2026-01-01",
            **fields,
        ).model_dump(),
    )
    assert res.status_code == 200, res.text
    return res.json()["id"]


async def _agreement(world, emp_id: int, **fields) -> dict:
    res = await world.request(
        "POST",
        f"/api/v1/organizations/{world.a.org_id}/employees/{emp_id}/compensations",
        world.a.owner_id,
        json=CompensationPayload(
            currency="AED", effective_from="2026-01-01", **fields
        ).model_dump(),
    )
    assert res.status_code == 200, res.text
    return res.json()


async def _approved_hours(world, emp_id: int, date: str, total: float, regular: float, overtime: float = 0.0):
    org, owner = world.a.org_id, world.a.owner_id
    res = await world.request(
        "POST",
        f"/api/v1/organizations/{org}/timesheets",
        owner,
        json=TimesheetPayload(
            employee_id=emp_id,
            work_date=date,
            total_hours=total,
            regular_hours=regular,
            overtime_hours=overtime,
        ).model_dump(),
    )
    assert res.status_code == 200, res.text
    ts_id = res.json()["id"]
    for status in ("SUBMITTED", "APPROVED"):
        step = await world.request(
            "POST",
            f"/api/v1/organizations/{org}/timesheets/status",
            owner,
            json=TimesheetStatusPayload(timesheet_ids=[ts_id], status=status).model_dump(),
        )
        assert step.status_code == 200, step.text


async def _payslip(world, emp_id: int) -> tuple[dict, list[dict]]:
    org, owner = world.a.org_id, world.a.owner_id
    run = await world.request(
        "POST",
        f"/api/v1/organizations/{org}/payroll-runs",
        owner,
        json=PayrollRunPayload(
            title="October 2026",
            period_start="2026-10-01",
            period_end="2026-10-31",
            pay_date="2026-11-05",
            currency="AED",
        ).model_dump(),
    )
    assert run.status_code == 200, run.text
    run_id = run.json()["id"]
    calc = await world.request(
        "POST", f"/api/v1/organizations/{org}/payroll-runs/{run_id}/calculate", owner
    )
    assert calc.status_code == 200, calc.text
    slips = await world.request(
        "GET",
        f"/api/v1/organizations/{org}/payslips?run_id={run_id}&employee_id={emp_id}",
        owner,
    )
    assert slips.status_code == 200, slips.text
    assert len(slips.json()) == 1
    return slips.json()[0], calc.json().get("exceptions", [])


@pytest.mark.asyncio
async def test_hourly_worker_created_with_a_rate_is_not_also_paid_the_rate_as_an_allowance(world):
    emp_id = await _employee(world, "Hamid Hourly", salary=100.0, employment_type="HOURLY")
    await _approved_hours(world, emp_id, "2026-10-15", total=8.0, regular=8.0)
    slip, _ = await _payslip(world, emp_id)
    assert slip["allowances_minor"] == 0
    assert slip["gross_pay_minor"] == 8 * 10000


@pytest.mark.asyncio
async def test_monthly_salary_with_a_leftover_hourly_rate_component_is_not_paid_twice(world):
    emp_id = await _employee(world, "Maya Monthly", salary=100.0)
    await _agreement(
        world,
        emp_id,
        pay_type="monthly_salary",
        rate_minor=10000,
        components=[
            CompensationComponentPayload(
                name="Hourly Rate", component_type="EARNING", amount_minor=10000
            )
        ],
    )
    slip, _ = await _payslip(world, emp_id)
    assert slip["basic_salary_minor"] == 10000
    assert slip["allowances_minor"] == 0
    assert slip["gross_pay_minor"] == 10000


@pytest.mark.asyncio
async def test_a_real_allowance_is_still_paid(world):
    emp_id = await _employee(world, "Alma Allowance", salary=100.0)
    await _agreement(
        world,
        emp_id,
        pay_type="monthly_salary",
        rate_minor=10000,
        components=[
            CompensationComponentPayload(
                name="Travel", component_type="EARNING", amount_minor=2500
            )
        ],
    )
    slip, _ = await _payslip(world, emp_id)
    assert slip["allowances_minor"] == 2500
    assert slip["gross_pay_minor"] == 12500


@pytest.mark.asyncio
async def test_auto_created_base_component_is_marked_as_base_pay(world):
    emp_id = await _employee(world, "Basil Base", salary=100.0)
    res = await world.request(
        "GET",
        f"/api/v1/organizations/{world.a.org_id}/employees/{emp_id}/compensations",
        world.a.owner_id,
    )
    assert res.status_code == 200
    component = res.json()[0]["components"][0]
    assert component["meta_json"].get("base_pay") is True


@pytest.mark.asyncio
async def test_annual_salary_is_paid_in_twelve_parts(world):
    emp_id = await _employee(world, "Anwar Annual", salary=100.0)
    await _agreement(world, emp_id, pay_type="annual_salary", rate_minor=7_200_000)
    slip, _ = await _payslip(world, emp_id)
    assert slip["basic_salary_minor"] == 600_000
    assert slip["gross_pay_minor"] == 600_000


@pytest.mark.asyncio
async def test_annual_salary_overtime_rate_is_derived_from_working_hours_in_a_year(world):
    emp_id = await _employee(world, "Olive Overtime", salary=100.0)
    agreement = await _agreement(
        world,
        emp_id,
        pay_type="annual_salary",
        rate_minor=2_080_000,
        overtime_multiplier=1.5,
        standard_hours_per_week=40.0,
    )
    # 2,080,000 / (40 h x 52 weeks) = 1,000 per hour; x 1.5
    assert agreement["overtime_rate_minor"] == 1500


@pytest.mark.parametrize("pay_type", ["piece_rate", "project_fixed", "commission", "hybrid"])
@pytest.mark.asyncio
async def test_pay_types_payroll_does_not_calculate_are_flagged_not_silent(world, pay_type):
    emp_id = await _employee(world, "Pia Piece", salary=100.0)
    await _agreement(world, emp_id, pay_type=pay_type, rate_minor=500_000)
    slip, exceptions = await _payslip(world, emp_id)
    flagged = [e for e in exceptions if e["type"] == "UNSUPPORTED_PAY_TYPE"]
    assert len(flagged) == 1
    assert flagged[0]["employee_id"] == emp_id
    assert pay_type in flagged[0]["message"]
    # The amount is unchanged (a fixed amount for the period); the warning asks for a manual check.
    assert slip["basic_salary_minor"] == 500_000
