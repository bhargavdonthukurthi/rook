from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app import domain
from app.events import UnitOfWork
from app.migrations import migrate
from app.schemas import PayrollRunPayload


def run_body(**changes):
    return {
        "title": "Scoped October payroll",
        "period_start": "2026-10-01",
        "period_end": "2026-10-31",
        "pay_date": "2026-11-05",
        "currency": "₹",
        **changes,
    }


async def create(world, **changes):
    return await world.request(
        "POST", f"/api/v1/organizations/{world.a.org_id}/payroll-runs",
        world.a.owner_id, json=run_body(**changes),
    )


async def update(world, run_id, **changes):
    return await world.request(
        "PUT", f"/api/v1/organizations/{world.a.org_id}/payroll-runs/{run_id}",
        world.a.owner_id, json=run_body(**changes),
    )


async def calculate(world, run_id):
    return await world.request(
        "POST", f"/api/v1/organizations/{world.a.org_id}/payroll-runs/{run_id}/calculate",
        world.a.owner_id,
    )


@pytest.mark.asyncio
async def test_scope_create_read_update_and_legacy_null(world):
    base = f"/api/v1/organizations/{world.a.org_id}/payroll-runs"
    omitted = await create(world)
    assert omitted.status_code == 200, omitted.text
    assert omitted.json()["employee_ids"] is None
    assert "employee_ids_json" not in omitted.json()
    explicit_null = await create(world, employee_ids=None)
    assert explicit_null.status_code == 200, explicit_null.text
    assert explicit_null.json()["employee_ids"] is None

    ids = [world.a.disposable_employee_id, world.a.employee_id, world.a.employee_id]
    selected = await create(world, employee_ids=ids)
    assert selected.status_code == 200, selected.text
    run_id = selected.json()["id"]
    expected = sorted(set(ids))
    assert selected.json()["employee_ids"] == expected
    assert (await world.request("GET", f"{base}/{run_id}", world.a.viewer_id)).json()["employee_ids"] == expected
    assert any(r["id"] == run_id and r["employee_ids"] == expected for r in
               (await world.request("GET", base, world.a.viewer_id)).json())
    stored = await world.db.one("SELECT employee_ids_json FROM payroll_runs WHERE id = ?", [run_id])
    assert json.loads(stored["employee_ids_json"]) == expected

    preserved = await update(world, run_id, title="Renamed")
    assert preserved.status_code == 200, preserved.text
    assert preserved.json()["employee_ids"] == expected
    reset = await update(world, run_id, employee_ids=None)
    assert reset.status_code == 200, reset.text
    assert reset.json()["employee_ids"] is None
    assert (await world.db.one("SELECT employee_ids_json FROM payroll_runs WHERE id = ?", [run_id]))["employee_ids_json"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", [[], [0], [-1], [True], [False], [1.0], ["1"]])
async def test_invalid_payload_scope_rejected(world, bad):
    response = await create(world, employee_ids=bad)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_selected_ids_must_all_be_eligible_without_identity_leak(world):
    invalid = {
        "foreign": world.b.employee_id,
        "contractor": world.a.disposable_employee_id,
        "inactive": world.a.disposable_employee_id,
        "future": world.a.disposable_employee_id,
    }
    for kind, bad_id in invalid.items():
        await world.db.execute(
            "UPDATE employees SET worker_type = 'employee', status = 'Active', joining_date = '2026-01-01', leaving_date = NULL "
            "WHERE org_id = ? AND id = ?", [world.a.org_id, world.a.disposable_employee_id])
        if kind == "contractor":
            await world.db.execute("UPDATE employees SET worker_type = 'contractor' WHERE id = ?", [bad_id])
        elif kind == "inactive":
            await world.db.execute("UPDATE employees SET status = 'Inactive' WHERE id = ?", [bad_id])
        elif kind == "future":
            await world.db.execute("UPDATE employees SET joining_date = '2026-11-01' WHERE id = ?", [bad_id])
        response = await create(world, employee_ids=[world.a.employee_id, bad_id])
        assert response.status_code == 400, (kind, response.text)
        assert str(bad_id) not in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("malformed", ["[true]", "null", "[]", "{\"employee_ids\": [1]}"])
async def test_malformed_persisted_scope_fails_closed(world, malformed):
    response = await create(world, employee_ids=[world.a.employee_id])
    run_id = response.json()["id"]
    await world.db.execute("UPDATE payroll_runs SET employee_ids_json = ? WHERE id = ?", [malformed, run_id])
    with pytest.raises(Exception):
        await domain.get_payroll_run(world.db, world.a.org_id, run_id)
    with pytest.raises(Exception):
        await domain.list_payroll_runs(world.db, world.a.org_id)
    with pytest.raises(Exception):
        await domain.save_payroll_run(world.db, world.a.org_id, PayrollRunPayload.model_validate(run_body()), run_id=run_id)
    with pytest.raises(Exception):
        await domain.calculate_payroll_run(world.db, world.a.org_id, run_id)
    assert await world.db.query("SELECT id FROM payslips WHERE payroll_run_id = ?", [run_id]) == []


@pytest.mark.asyncio
async def test_selected_zero_hour_salary_and_recalculation(world):
    # The seeded salaried employee has no October time entries; the colleague is also eligible.
    response = await create(world, employee_ids=[world.a.employee_id])
    assert response.status_code == 200, response.text
    run_id = response.json()["id"]
    first = await calculate(world, run_id)
    assert first.status_code == 200, first.text
    assert first.json()["employees_count"] == 1
    slips = await world.db.query("SELECT employee_id, basic_salary_minor FROM payslips WHERE payroll_run_id = ?", [run_id])
    assert len(slips) == 1 and slips[0]["employee_id"] == world.a.employee_id
    assert slips[0]["basic_salary_minor"] > 0
    second = await calculate(world, run_id)
    assert second.status_code == 200, second.text
    assert second.json()["employee_ids"] == [world.a.employee_id]
    assert (await world.db.query("SELECT employee_id FROM payslips WHERE payroll_run_id = ?", [run_id])) == [
        {"employee_id": world.a.employee_id}]


@pytest.mark.asyncio
async def test_eligibility_change_blocks_replacement_and_approved_paid_mutation(world):
    response = await create(world, employee_ids=[world.a.employee_id])
    run_id = response.json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    old_slips = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
    old_run = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
    await world.db.execute("UPDATE employees SET status = 'Inactive' WHERE id = ?", [world.a.employee_id])
    rejected = await calculate(world, run_id)
    assert rejected.status_code == 400
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == old_slips
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == old_run
    for protected in (world.a.approved_run_id,):
        assert (await update(world, protected, employee_ids=None)).status_code == 400
        assert (await calculate(world, protected)).status_code == 400
    paid = await world.request(
        "POST", f"/api/v1/organizations/{world.a.org_id}/payroll-runs/{world.a.approved_run_id}/pay",
        world.a.owner_id, json={"payment_reference": "PAY-TEST"})
    assert paid.status_code == 200, paid.text
    assert (await update(world, world.a.approved_run_id, employee_ids=None)).status_code == 400
    assert (await calculate(world, world.a.approved_run_id)).status_code == 400


@pytest.mark.asyncio
async def test_update_revalidates_saved_scope_against_new_period(world):
    response = await create(world, employee_ids=[world.a.employee_id])
    run_id = response.json()["id"]
    before = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
    invalid = await update(world, run_id, period_start="2025-10-01", period_end="2025-10-31")
    assert invalid.status_code == 400
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == before


@pytest.mark.asyncio
async def test_capabilities_uses_payroll_list_guards(world):
    url = f"/api/v1/organizations/{world.a.org_id}/payroll-runs/capabilities"
    assert (await world.request("GET", url, world.a.viewer_id)).json() == {"employee_scope": True}
    assert (await world.request("GET", url, None)).status_code == 401
    assert (await world.request("GET", url, world.b.owner_id)).status_code in (403, 404)
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'employees'", [world.a.org_id])
    assert (await world.request("GET", url, world.a.owner_id)).status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    {"employee_ids": None}, {"period_end": "2026-10-30"}, {"currency": "USD"},
    {"pay_date": "2026-11-06"},
])
async def test_changed_calculation_inputs_invalidate_payslips_and_totals(world, change):
    response = await create(world, employee_ids=[world.a.employee_id], meta_json={"keep": "yes"})
    run_id = response.json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    await world.db.execute("UPDATE payroll_runs SET meta_json = ? WHERE id = ?", [
        json.dumps({"keep": "yes", "exceptions": [{"old": True}], "overrides": [{"old": True}]}), run_id])
    changed = await update(world, run_id, meta_json={"keep": "yes"}, **change)
    assert changed.status_code == 200, changed.text
    data = changed.json()
    assert data["status"] == "DRAFT"
    assert data["employees_count"] == 0
    for field in ("total_gross_minor", "total_deductions_minor", "total_reimbursements_minor", "total_net_minor"):
        assert data[field] == 0
    assert data["exceptions"] == [] and data["overrides"] == []
    assert json.loads(data["meta_json"])["keep"] == "yes"
    assert await world.db.query("SELECT id FROM payslips WHERE payroll_run_id = ?", [run_id]) == []
    approve = await world.request(
        "POST", f"/api/v1/organizations/{world.a.org_id}/payroll-runs/{run_id}/approve",
        world.a.owner_id,
    )
    assert approve.status_code == 400


@pytest.mark.asyncio
async def test_title_notes_update_keeps_calculation(world):
    response = await create(world, employee_ids=[world.a.employee_id])
    run_id = response.json()["id"]
    calculated = (await calculate(world, run_id)).json()
    await world.db.execute("UPDATE payroll_runs SET meta_json = ? WHERE id = ?", [
        json.dumps({"keep": "yes", "exceptions": [{"old": True}], "overrides": [{"old": True}]}), run_id])
    slips = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
    renamed = await update(world, run_id, title="Renamed", notes="Payroll note", meta_json={})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["status"] == "CALCULATED"
    assert renamed.json()["total_net_minor"] == calculated["total_net_minor"]
    assert renamed.json()["exceptions"] == [{"old": True}]
    assert renamed.json()["overrides"] == [{"old": True}]
    assert json.loads(renamed.json()["meta_json"])["keep"] == "yes"
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == slips


@pytest.mark.asyncio
@pytest.mark.parametrize("transactional", [False, True])
@pytest.mark.parametrize("operation", ["replace", "invalidate"])
async def test_failed_payroll_replacement_or_invalidation_rolls_back(world, transactional, operation):
    world.db.transactional_batches = transactional
    response = await create(world, employee_ids=[world.a.employee_id])
    run_id = response.json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    old_run = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
    old_slips = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
    old_events = await world.db.query("SELECT * FROM events WHERE org_id = ?", [world.a.org_id])
    if operation == "replace":
        await world.db.execute("CREATE TRIGGER fail_replacement BEFORE INSERT ON payslips BEGIN SELECT RAISE(ABORT, 'injected'); END")
        with pytest.raises(Exception, match="injected"):
            await domain.calculate_payroll_run(world.db, world.a.org_id, run_id)
    else:
        await world.db.execute("CREATE TRIGGER fail_invalidation BEFORE UPDATE ON payroll_runs BEGIN SELECT RAISE(ABORT, 'injected'); END")
        with pytest.raises(Exception, match="injected"):
            await domain.save_payroll_run(world.db, world.a.org_id, PayrollRunPayload.model_validate(
                run_body(currency="USD")), run_id=run_id)
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == old_run
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == old_slips
    assert await world.db.query("SELECT * FROM events WHERE org_id = ?", [world.a.org_id]) == old_events


@pytest.mark.asyncio
async def test_scope_migration_reruns_and_old_runs_decode_null(world):
    await world.db.execute("DELETE FROM schema_migrations WHERE version = 28")
    await migrate(world.db)
    await migrate(world.db)
    versions = await world.db.query("SELECT version FROM schema_migrations WHERE version = 28")
    assert len(versions) == 1
    old = await domain.get_payroll_run(world.db, world.a.org_id, world.a.run_id)
    assert old["employee_ids"] is None


def inject_before_commit(monkeypatch, event_type, concurrent_action):
    """Pause one payroll write after its read/plan but before its transaction begins."""
    real_commit = UnitOfWork.commit
    injected = False

    async def interleaved(self, *, atomic=False):
        nonlocal injected
        if not injected and any(event["event_type"] == event_type for event in self._events):
            injected = True
            await concurrent_action()
        return await real_commit(self, atomic=atomic)

    monkeypatch.setattr(UnitOfWork, "commit", interleaved)


@pytest.mark.asyncio
@pytest.mark.parametrize("transactional", [False, True])
async def test_stale_calculation_cannot_restore_old_scope_after_edit(world, monkeypatch, transactional):
    world.db.transactional_batches = transactional
    org_id = world.a.org_id
    run_id = (await create(world, employee_ids=[world.a.employee_id])).json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    after_edit = {}

    async def edit_scope():
        edited = await domain.save_payroll_run(
            world.db, org_id, PayrollRunPayload.model_validate(
                run_body(employee_ids=[world.a.disposable_employee_id])), run_id=run_id)
        assert edited["status"] == "DRAFT"
        after_edit["run"] = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
        after_edit["slips"] = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
        after_edit["events"] = await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id])

    inject_before_commit(monkeypatch, "payroll.run_calculated", edit_scope)
    with pytest.raises(HTTPException) as exc:
        await domain.calculate_payroll_run(world.db, org_id, run_id)
    assert exc.value.status_code == 409
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == after_edit["run"]
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == after_edit["slips"]
    assert await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id]) == after_edit["events"]


@pytest.mark.asyncio
@pytest.mark.parametrize("transactional", [False, True])
async def test_omitted_scope_stale_save_cannot_overwrite_new_selection(world, monkeypatch, transactional):
    world.db.transactional_batches = transactional
    org_id = world.a.org_id
    run_id = (await create(world, employee_ids=[world.a.employee_id])).json()["id"]
    after_edit = {}

    async def edit_scope():
        await domain.save_payroll_run(
            world.db, org_id, PayrollRunPayload.model_validate(
                run_body(title="Current edit", employee_ids=[world.a.disposable_employee_id])), run_id=run_id)
        after_edit["run"] = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
        after_edit["events"] = await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id])

    inject_before_commit(monkeypatch, "payroll.run_updated", edit_scope)
    with pytest.raises(HTTPException) as exc:
        await domain.save_payroll_run(
            world.db, org_id, PayrollRunPayload.model_validate(run_body(title="Stale edit")), run_id=run_id)
    assert exc.value.status_code == 409
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == after_edit["run"]
    assert await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id]) == after_edit["events"]


@pytest.mark.asyncio
@pytest.mark.parametrize("transactional", [False, True])
async def test_stale_approval_cannot_approve_invalidated_run(world, monkeypatch, transactional):
    world.db.transactional_batches = transactional
    org_id = world.a.org_id
    run_id = (await create(world, employee_ids=[world.a.employee_id])).json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    after_edit = {}

    async def invalidate():
        await domain.save_payroll_run(
            world.db, org_id, PayrollRunPayload.model_validate(run_body(currency="USD")), run_id=run_id)
        after_edit["run"] = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
        after_edit["slips"] = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
        after_edit["events"] = await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id])

    inject_before_commit(monkeypatch, "payroll.run_approved", invalidate)
    with pytest.raises(HTTPException) as exc:
        await domain.approve_payroll_run(world.db, org_id, run_id, user_id=world.a.owner_id)
    assert exc.value.status_code == 409
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == after_edit["run"]
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == after_edit["slips"]
    assert await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id]) == after_edit["events"]


@pytest.mark.asyncio
@pytest.mark.parametrize("transactional", [False, True])
@pytest.mark.parametrize("promote_to_paid", [False, True])
async def test_stale_invalidation_cannot_revert_approved_or_paid_run(
    world, monkeypatch, transactional, promote_to_paid,
):
    world.db.transactional_batches = transactional
    org_id = world.a.org_id
    run_id = (await create(world, employee_ids=[world.a.employee_id])).json()["id"]
    assert (await calculate(world, run_id)).status_code == 200
    promoted = {}

    async def approve_then_optionally_pay():
        await domain.approve_payroll_run(world.db, org_id, run_id, user_id=world.a.owner_id)
        if promote_to_paid:
            from app.schemas import PayrollPayPayload
            await domain.pay_payroll_run(
                world.db, org_id, run_id, PayrollPayPayload(payment_reference="PAY-RACE"),
                user_id=world.a.owner_id,
            )
        promoted["run"] = await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id])
        promoted["slips"] = await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id])
        promoted["events"] = await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id])
        promoted["ledger"] = await world.db.query("SELECT * FROM employee_ledger WHERE org_id = ?", [org_id])

    inject_before_commit(monkeypatch, "payroll.run_updated", approve_then_optionally_pay)
    with pytest.raises(HTTPException) as exc:
        await domain.save_payroll_run(
            world.db, org_id, PayrollRunPayload.model_validate(run_body(currency="USD")), run_id=run_id)
    assert exc.value.status_code == 409
    assert await world.db.one("SELECT * FROM payroll_runs WHERE id = ?", [run_id]) == promoted["run"]
    assert await world.db.query("SELECT * FROM payslips WHERE payroll_run_id = ?", [run_id]) == promoted["slips"]
    assert await world.db.query("SELECT * FROM events WHERE org_id = ?", [org_id]) == promoted["events"]
    assert await world.db.query("SELECT * FROM employee_ledger WHERE org_id = ?", [org_id]) == promoted["ledger"]
