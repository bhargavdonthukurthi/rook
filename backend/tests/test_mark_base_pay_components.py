"""scripts/mark_base_pay_components.py: flags legacy base-rate mirror components, only on --apply, scoped by org."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from app.schemas import CompensationComponentPayload, CompensationPayload, EmployeePayload

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from mark_base_pay_components import find_base_pay_components, mark_base_pay_components  # noqa: E402


async def _employee_with_component(world, org, name: str, component_name: str, amount_minor: int, rate_minor: int = 10000) -> int:
    """An employee on a monthly agreement whose only component is a plain (unflagged) EARNING. Returns the component id."""
    emp = await world.request(
        "POST", f"/api/v1/organizations/{org.org_id}/employees", org.owner_id,
        json=EmployeePayload(name=name, email=f"{name.split()[0].lower()}@example.com", joining_date="2026-01-01").model_dump())
    assert emp.status_code == 200, emp.text
    emp_id = emp.json()["id"]
    res = await world.request(
        "POST", f"/api/v1/organizations/{org.org_id}/employees/{emp_id}/compensations", org.owner_id,
        json=CompensationPayload(
            currency="AED", effective_from="2026-01-01", pay_type="monthly_salary", rate_minor=rate_minor,
            components=[CompensationComponentPayload(name=component_name, component_type="EARNING", amount_minor=amount_minor)],
        ).model_dump())
    assert res.status_code == 200, res.text
    rows = await world.db.query(
        "SELECT id FROM compensation_components WHERE org_id = ? AND compensation_id = ? AND name = ?",
        [org.org_id, res.json()["id"], component_name])
    assert len(rows) == 1
    return rows[0]["id"]


async def _meta(world, org_id: int, component_id: int) -> dict:
    row = await world.db.one("SELECT meta_json FROM compensation_components WHERE id = ? AND org_id = ?", [component_id, org_id])
    return json.loads(row["meta_json"] or "{}")


@pytest.mark.asyncio
async def test_dry_run_lists_a_mirror_component_and_changes_nothing(world):
    comp = await _employee_with_component(world, world.a, "Dana Dry", "Hourly Rate", 10000)
    before = await world.db.query("SELECT * FROM compensation_components ORDER BY id")
    rows = await find_base_pay_components(world.db, world.a.org_id)
    mine = [r for r in rows if r["component_id"] == comp]
    assert len(mine) == 1
    assert mine[0]["org_id"] == world.a.org_id
    assert mine[0]["amount_minor"] == 10000 and mine[0]["rate_minor"] == 10000
    assert mine[0]["pay_type"] == "monthly_salary"
    assert await world.db.query("SELECT * FROM compensation_components ORDER BY id") == before


@pytest.mark.asyncio
async def test_apply_flags_the_mirror_and_keeps_amount_and_other_meta(world):
    comp = await _employee_with_component(world, world.a, "Alex Apply", "Basic Salary", 10000)
    await world.db.execute(
        "UPDATE compensation_components SET meta_json = ? WHERE id = ? AND org_id = ?",
        [json.dumps({"note": "legacy"}), comp, world.a.org_id])
    rows = await find_base_pay_components(world.db, world.a.org_id)
    assert await mark_base_pay_components(world.db, rows) == len(rows)
    assert await _meta(world, world.a.org_id, comp) == {"note": "legacy", "base_pay": True}
    row = await world.db.one("SELECT name, amount_minor, component_type FROM compensation_components WHERE id = ?", [comp])
    assert (row["name"], row["amount_minor"], row["component_type"]) == ("Basic Salary", 10000, "EARNING")


@pytest.mark.asyncio
async def test_a_real_allowance_named_salary_with_a_different_amount_is_untouched(world):
    comp = await _employee_with_component(world, world.a, "Sally Salary", "  SALARY ", 2500)
    rows = await find_base_pay_components(world.db, world.a.org_id)
    assert comp not in [r["component_id"] for r in rows]
    await mark_base_pay_components(world.db, rows)
    assert "base_pay" not in await _meta(world, world.a.org_id, comp)


@pytest.mark.asyncio
async def test_non_base_names_and_non_earnings_are_ignored(world):
    travel = await _employee_with_component(world, world.a, "Tara Travel", "Travel", 10000)
    ded = await _employee_with_component(world, world.a, "Dev Deduct", "Basic Salary", 10000)
    await world.db.execute(
        "UPDATE compensation_components SET component_type = 'DEDUCTION' WHERE id = ? AND org_id = ?", [ded, world.a.org_id])
    ids = [r["component_id"] for r in await find_base_pay_components(world.db, world.a.org_id)]
    assert travel not in ids and ded not in ids


@pytest.mark.asyncio
async def test_an_already_flagged_component_is_not_listed(world):
    comp = await _employee_with_component(world, world.a, "Flo Flagged", "Hourly Rate", 10000)
    await world.db.execute(
        "UPDATE compensation_components SET meta_json = ? WHERE id = ? AND org_id = ?",
        [json.dumps({"base_pay": True}), comp, world.a.org_id])
    assert comp not in [r["component_id"] for r in await find_base_pay_components(world.db, world.a.org_id)]


@pytest.mark.asyncio
async def test_org_scope_leaves_other_orgs_untouched_and_no_scope_covers_all(world):
    a_comp = await _employee_with_component(world, world.a, "Ann Alpha", "Hourly Rate", 10000)
    b_comp = await _employee_with_component(world, world.b, "Ben Beta", "Hourly Rate", 10000)
    scoped = await find_base_pay_components(world.db, world.a.org_id)
    assert {r["org_id"] for r in scoped} == {world.a.org_id}
    await mark_base_pay_components(world.db, scoped)
    assert (await _meta(world, world.a.org_id, a_comp)).get("base_pay") is True
    assert "base_pay" not in await _meta(world, world.b.org_id, b_comp)
    everyone = await find_base_pay_components(world.db)
    assert [(r["org_id"], r["component_id"]) for r in everyone if r["component_id"] == b_comp] == [(world.b.org_id, b_comp)]
    await mark_base_pay_components(world.db, everyone)
    assert (await _meta(world, world.b.org_id, b_comp)).get("base_pay") is True


@pytest.mark.asyncio
async def test_apply_is_idempotent(world):
    comp = await _employee_with_component(world, world.a, "Ivy Idem", "Monthly Salary", 10000)
    first = await find_base_pay_components(world.db)
    assert comp in [r["component_id"] for r in first]
    await mark_base_pay_components(world.db, first)
    snapshot = await world.db.query("SELECT * FROM compensation_components ORDER BY id")
    assert await find_base_pay_components(world.db) == []
    assert await mark_base_pay_components(world.db, []) == 0
    assert await world.db.query("SELECT * FROM compensation_components ORDER BY id") == snapshot
