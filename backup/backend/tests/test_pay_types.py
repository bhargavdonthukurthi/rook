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


@pytest.mark.parametrize("pay_type", ["commission", "hybrid"])
@pytest.mark.asyncio
async def test_commission_and_hybrid_pay_a_fixed_base_plus_fixed_and_percentage_extras(world, pay_type):
    emp_id = await _employee(world, "Cora Commission", salary=100.0)
    await _agreement(
        world,
        emp_id,
        pay_type=pay_type,
        rate_minor=500_000,
        components=[
            CompensationComponentPayload(name="Sales commission", component_type="EARNING", amount_minor=100_000),
            CompensationComponentPayload(name="Target bonus", component_type="EARNING", amount_minor=0, percentage=10),
            CompensationComponentPayload(name="Insurance", component_type="DEDUCTION", amount_minor=0, percentage=2),
        ],
    )
    slip, exceptions = await _payslip(world, emp_id)
    assert not [e for e in exceptions if e["employee_id"] == emp_id and "PAY_TYPE" in e["type"]]
    assert slip["basic_salary_minor"] == 500_000
    assert slip["allowances_minor"] == 100_000 + 50_000  # fixed amount + 10% of base
    assert slip["statutory_deductions_minor"] == 10_000  # 2% of base
    assert slip["gross_pay_minor"] == 650_000


@pytest.mark.asyncio
async def test_percentage_extras_on_a_monthly_salary_are_a_share_of_the_base(world):
    emp_id = await _employee(world, "Perry Percent", salary=100.0)
    await _agreement(
        world,
        emp_id,
        pay_type="monthly_salary",
        rate_minor=400_000,
        components=[CompensationComponentPayload(name="Housing", component_type="EARNING", amount_minor=0, percentage=25)],
    )
    slip, _ = await _payslip(world, emp_id)
    assert slip["allowances_minor"] == 100_000


@pytest.mark.asyncio
async def test_piece_rate_pays_the_rate_for_every_piece_logged_and_approved(world):
    emp_id = await _employee(world, "Pia Piece", salary=100.0)
    await _agreement(world, emp_id, pay_type="piece_rate", rate_minor=500)
    await _approved_hours(world, emp_id, "2026-10-12", total=20.0, regular=20.0)
    await _approved_hours(world, emp_id, "2026-10-13", total=20.0, regular=20.0)
    await _approved_hours(world, emp_id, "2026-10-14", total=10.0, regular=10.0)
    slip, _ = await _payslip(world, emp_id)
    assert slip["basic_salary_minor"] == 50 * 500
    assert slip["gross_pay_minor"] == 25_000
    assert [line for line in slip["line_items"] if line["unit"] == "PIECES"][0]["quantity"] == 50.0


@pytest.mark.asyncio
async def test_piece_rate_with_nothing_logged_pays_nothing(world):
    emp_id = await _employee(world, "Pete Piece", salary=100.0)
    await _agreement(world, emp_id, pay_type="piece_rate", rate_minor=500)
    slip, _ = await _payslip(world, emp_id)
    assert slip["gross_pay_minor"] == 0


@pytest.mark.asyncio
async def test_fixed_project_fee_is_paid_once_in_the_run_containing_the_end_date(world):
    emp_id = await _employee(world, "Fred Fixed", salary=100.0)
    await _agreement(world, emp_id, pay_type="project_fixed", rate_minor=900_000, effective_to="2026-10-20")
    slip, exceptions = await _payslip(world, emp_id)
    assert slip["basic_salary_minor"] == 900_000
    assert not [e for e in exceptions if e["type"] == "PROJECT_FEE_NO_END_DATE"]


@pytest.mark.asyncio
async def test_fixed_project_fee_is_not_paid_in_a_run_before_the_end_date(world):
    emp_id = await _employee(world, "Fay Fixed", salary=100.0)
    await _agreement(world, emp_id, pay_type="project_fixed", rate_minor=900_000, effective_to="2026-12-31")
    slip, _ = await _payslip(world, emp_id)
    assert slip["basic_salary_minor"] == 0


@pytest.mark.asyncio
async def test_fixed_project_fee_without_an_end_date_pays_nothing_and_says_why(world):
    emp_id = await _employee(world, "Finn Fixed", salary=100.0)
    await _agreement(world, emp_id, pay_type="project_fixed", rate_minor=900_000)
    slip, exceptions = await _payslip(world, emp_id)
    flagged = [e for e in exceptions if e["type"] == "PROJECT_FEE_NO_END_DATE" and e["employee_id"] == emp_id]
    assert len(flagged) == 1
    assert slip["basic_salary_minor"] == 0


# 2026-10-18 is a Sunday; 2026-10-19 is a Monday.
async def _sunday_agreement(world, emp_id: int, multiplier: float | None, **fields):
    meta = {"sunday_multiplier": multiplier} if multiplier else {}
    return await _agreement(world, emp_id, meta_json=meta, **fields)


def _lines(slip: dict, prefix: str) -> list[dict]:
    return [line for line in slip["line_items"] if line["name"].startswith(prefix)]


@pytest.mark.asyncio
async def test_hourly_sunday_work_is_paid_at_the_sunday_multiplier_instead_of_regular(world):
    emp_id = await _employee(world, "Sami Sunday", salary=100.0, employment_type="HOURLY")
    await _sunday_agreement(world, emp_id, 2.0, pay_type="hourly", rate_minor=10000)
    await _approved_hours(world, emp_id, "2026-10-19", total=8.0, regular=8.0)  # Monday
    await _approved_hours(world, emp_id, "2026-10-18", total=8.0, regular=0.0, overtime=8.0)  # Sunday
    slip, _ = await _payslip(world, emp_id)
    sunday = _lines(slip, "Sunday Pay")
    assert len(sunday) == 1
    assert sunday[0]["amount_minor"] == 8 * 10000 * 2
    assert sunday[0]["multiplier"] == 2.0
    # Monday at the normal rate; Sunday not also paid as overtime.
    assert slip["gross_pay_minor"] == 8 * 10000 + 8 * 10000 * 2
    assert not _lines(slip, "Overtime")


@pytest.mark.asyncio
async def test_without_a_sunday_multiplier_sunday_is_paid_as_before(world):
    emp_id = await _employee(world, "Nora Normal", salary=100.0, employment_type="HOURLY")
    await _sunday_agreement(world, emp_id, None, pay_type="hourly", rate_minor=10000)
    await _approved_hours(world, emp_id, "2026-10-18", total=8.0, regular=8.0)
    slip, _ = await _payslip(world, emp_id)
    assert not _lines(slip, "Sunday Pay")
    assert slip["gross_pay_minor"] == 8 * 10000


@pytest.mark.asyncio
async def test_daily_worker_gets_the_multiplier_on_the_day_rate_for_a_sunday(world):
    emp_id = await _employee(world, "Dina Daily", salary=100.0)
    await _sunday_agreement(world, emp_id, 1.5, pay_type="daily", rate_minor=20000)
    await _approved_hours(world, emp_id, "2026-10-18", total=8.0, regular=8.0)
    slip, _ = await _payslip(world, emp_id)
    sunday = _lines(slip, "Sunday Pay")
    assert len(sunday) == 1
    assert sunday[0]["amount_minor"] == 30000
    assert sunday[0]["unit"] == "DAYS"


@pytest.mark.asyncio
async def test_monthly_salary_gets_a_sunday_premium_on_top_and_no_double_overtime(world):
    emp_id = await _employee(world, "Mona Monthly", salary=100.0)
    await _sunday_agreement(world, emp_id, 2.0, pay_type="monthly_salary", rate_minor=1_600_000)
    await _approved_hours(world, emp_id, "2026-10-18", total=5.0, regular=0.0, overtime=5.0)
    slip, _ = await _payslip(world, emp_id)
    sunday = _lines(slip, "Sunday Pay")
    assert len(sunday) == 1
    assert sunday[0]["quantity"] == 5.0
    assert sunday[0]["amount_minor"] > 0
    assert slip["basic_salary_minor"] == 1_600_000
    assert not _lines(slip, "Overtime")
    assert slip["gross_pay_minor"] == 1_600_000 + sunday[0]["amount_minor"]


async def _timesheet_cost(world, emp_id: int, date: str, hours: float) -> int:
    org, owner = world.a.org_id, world.a.owner_id
    created = await world.request(
        "POST",
        f"/api/v1/organizations/{org}/timesheets",
        owner,
        json=TimesheetPayload(
            employee_id=emp_id, work_date=date, total_hours=hours, regular_hours=hours, overtime_hours=0.0
        ).model_dump(),
    )
    assert created.status_code == 200, created.text
    return created.json()["cost_amount_minor"]


@pytest.mark.asyncio
async def test_profitability_costs_sunday_work_at_the_sunday_multiplier(world):
    emp_id = await _employee(world, "Cass Cost", salary=100.0, employment_type="HOURLY")
    await _sunday_agreement(world, emp_id, 2.0, pay_type="hourly", rate_minor=10000)
    assert await _timesheet_cost(world, emp_id, "2026-10-19", 8.0) == 8 * 10000  # Monday
    assert await _timesheet_cost(world, emp_id, "2026-10-18", 8.0) == 8 * 10000 * 2  # Sunday


@pytest.mark.asyncio
async def test_profitability_cost_is_unchanged_on_sunday_without_a_multiplier(world):
    emp_id = await _employee(world, "Neil Normal", salary=100.0, employment_type="HOURLY")
    await _sunday_agreement(world, emp_id, None, pay_type="hourly", rate_minor=10000)
    assert await _timesheet_cost(world, emp_id, "2026-10-18", 8.0) == 8 * 10000
