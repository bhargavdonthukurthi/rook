from __future__ import annotations

import pytest
from app import domain
from app.schemas import CompensationComponentPayload, CompensationPayload, EmployeePayload


@pytest.mark.asyncio
async def test_employee_worker_attributes(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # 1. Create a manager employee
    manager_payload = EmployeePayload(
        name="Lead Manager",
        email="lead@example.com",
        worker_type="employee",
        employee_code="MGR-001",
        employment_type="FULL_TIME",
        work_location="Headquarters",
        address="100 Tech Park, Bangalore",
        salary=120000,
        joining_date="2024-01-01",
    )
    res_mgr = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json=manager_payload.model_dump())
    assert res_mgr.status_code == 200, res_mgr.text
    manager = res_mgr.json()
    assert manager["worker_type"] == "employee"
    assert manager["employee_code"] == "MGR-001"
    assert manager["employment_type"] == "FULL_TIME"
    assert manager["work_location"] == "Headquarters"
    assert manager["address"] == "100 Tech Park, Bangalore"

    # 2. Create a subcontractor worker reporting to the manager
    sub_payload = EmployeePayload(
        name="Subcontractor Welder",
        email="welder@example.com",
        worker_type="subcontractor",
        employee_code="SUB-101",
        employment_type="CONTRACT",
        manager_id=manager["id"],
        work_location="Site Alpha",
        address="Site Camp, Sector 4",
        joining_date="2025-02-01",
        leaving_date="2025-08-31",
        compensation=CompensationPayload(
            pay_type="hourly",
            rate=500,
            overtime_rate=750,
            overtime_multiplier=1.5,
            effective_from="2025-02-01",
            notes="Initial subcontractor site rate",
            components=[
                CompensationComponentPayload(
                    component_type="EARNING",
                    name="Base Hourly Wage",
                    amount=500,
                    frequency="RECURRING",
                ),
                CompensationComponentPayload(
                    component_type="REIMBURSEMENT",
                    name="Site Travel Allowance",
                    amount=150,
                    frequency="RECURRING",
                ),
            ],
        ),
    )
    res_sub = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json=sub_payload.model_dump())
    assert res_sub.status_code == 200, res_sub.text
    sub = res_sub.json()
    assert sub["worker_type"] == "subcontractor"
    assert sub["employee_code"] == "SUB-101"
    assert sub["employment_type"] == "CONTRACT"
    assert sub["manager_id"] == manager["id"]
    assert sub["leaving_date"] == "2025-08-31"

    # Verify initial compensation was saved and components were linked
    res_comp = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{sub['id']}/compensations", owner_id)
    assert res_comp.status_code == 200, res_comp.text
    comps = res_comp.json()
    assert len(comps) == 1
    assert comps[0]["pay_type"] == "hourly"
    assert comps[0]["rate"] == 500
    assert comps[0]["rate_minor"] == 50000
    assert comps[0]["overtime_rate"] == 750
    assert len(comps[0]["components"]) == 2
    comp_names = {c["name"] for c in comps[0]["components"]}
    assert "Base Hourly Wage" in comp_names
    assert "Site Travel Allowance" in comp_names


@pytest.mark.asyncio
async def test_compensation_effective_dated_resolution(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create employee
    emp_payload = EmployeePayload(name="Field Engineer", joining_date="2025-01-01")
    res_emp = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json=emp_payload.model_dump())
    assert res_emp.status_code == 200
    emp_id = res_emp.json()["id"]

    # 1. H1 Compensation: Jan 1, 2025 to Jun 30, 2025 -> 40,000 / mo
    comp_h1 = CompensationPayload(
        pay_type="monthly_salary",
        rate=40000,
        effective_from="2025-01-01",
        effective_to="2025-06-30",
        notes="H1 Salary",
        components=[
            CompensationComponentPayload(component_type="EARNING", name="Basic", amount=30000),
            CompensationComponentPayload(component_type="EARNING", name="HRA", amount=10000),
        ],
    )
    res_h1 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", owner_id, json=comp_h1.model_dump())
    assert res_h1.status_code == 200, res_h1.text

    # 2. H2 Compensation: Jul 1, 2025 onwards -> 48,000 / mo
    comp_h2 = CompensationPayload(
        pay_type="monthly_salary",
        rate=48000,
        effective_from="2025-07-01",
        notes="Promotion to Senior Field Engineer",
        components=[
            CompensationComponentPayload(component_type="EARNING", name="Basic", amount=36000),
            CompensationComponentPayload(component_type="EARNING", name="HRA", amount=12000),
            CompensationComponentPayload(component_type="DEDUCTION", name="Provident Fund", amount=3000),
        ],
    )
    res_h2 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", owner_id, json=comp_h2.model_dump())
    assert res_h2.status_code == 200, res_h2.text

    # 3. Query active for March 15, 2025 -> Must resolve H1 (40,000)
    res_march = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations/active?date=2025-03-15", owner_id)
    assert res_march.status_code == 200
    comp_march = res_march.json()
    assert comp_march["rate"] == 40000
    assert comp_march["effective_from"] == "2025-01-01"
    assert len(comp_march["components"]) == 2

    # 4. Query active for August 1, 2025 -> Must resolve H2 (48,000)
    res_aug = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations/active?date=2025-08-01", owner_id)
    assert res_aug.status_code == 200
    comp_aug = res_aug.json()
    assert comp_aug["rate"] == 48000
    assert comp_aug["effective_from"] == "2025-07-01"
    assert len(comp_aug["components"]) == 3

    # 5. Query active for 2024-12-01 (before employment) -> Must be empty
    res_prev = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations/active?date=2024-12-01", owner_id)
    assert res_prev.status_code == 200
    assert res_prev.json() == {}


@pytest.mark.asyncio
async def test_cross_tenant_compensation_isolation(world):
    # Org A employee
    emp_a_id = world.a.employee_id
    comp_a_id = world.a.comp_id
    owner_b = world.b.owner_id
    org_b = world.b.org_id

    # 1. Org B tries to list Org A's employee compensations -> 404
    res = await world.request("GET", f"/api/v1/organizations/{org_b}/employees/{emp_a_id}/compensations", owner_b)
    assert res.status_code == 404

    # 2. Org B tries to get active compensation for Org A's employee -> 404
    res = await world.request("GET", f"/api/v1/organizations/{org_b}/employees/{emp_a_id}/compensations/active", owner_b)
    assert res.status_code == 404

    # 3. Org B tries to update Org A's compensation -> 404
    res = await world.request("PUT", f"/api/v1/organizations/{org_b}/employees/{emp_a_id}/compensations/{comp_a_id}", owner_b, json={
        "pay_type": "hourly", "rate": 100, "effective_from": "2026-01-01",
    })
    assert res.status_code == 404

    # 4. Org B tries to delete Org A's compensation -> 404
    res = await world.request("DELETE", f"/api/v1/organizations/{org_b}/employees/{emp_a_id}/compensations/{comp_a_id}", owner_b)
    assert res.status_code == 404


@pytest.mark.asyncio
async def test_compensation_delete_and_audit(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    emp_id = world.a.employee_id

    # Create compensation to delete
    payload = CompensationPayload(
        pay_type="daily",
        rate=2500,
        effective_from="2026-05-01",
        components=[CompensationComponentPayload(component_type="EARNING", name="Daily Stipiend", amount=2500)],
    )
    res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", owner_id, json=payload.model_dump())
    assert res.status_code == 200
    comp_id = res.json()["id"]

    # Delete compensation
    del_res = await world.request("DELETE", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations/{comp_id}", owner_id)
    assert del_res.status_code == 204

    # Verify components and record are gone
    chk = await world.db.one("SELECT * FROM employee_compensation WHERE id = ?", [comp_id])
    assert chk is None
    chk_comps = await world.db.query("SELECT * FROM compensation_components WHERE compensation_id = ?", [comp_id])
    assert len(chk_comps) == 0

    # Verify audit event compensation.deleted was recorded
    ev = await world.db.one("SELECT * FROM events WHERE org_id = ? AND event_type = 'compensation.deleted' AND entity_id = ?", [org_id, str(comp_id)])
    assert ev is not None
