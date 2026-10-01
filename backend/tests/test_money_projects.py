"""Projects, milestones and expenses in integer minor units, and the reports built on them (ARCHITECTURE.md §10.3)."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from app import automation, domain
from app.migrations import migrate
from app.schemas import DocumentPayload, ExpensePayload, MilestonePayload, OrganizationPayload, ProjectPayload
from app.settings import Settings
from fake_turso import FakeTursoClient

USER_ID = 7
NOW = datetime(2026, 3, 10, tzinfo=timezone.utc)
SETTINGS = Settings(_env_file=None, jwt_secret="x" * 32)


async def _org(db, currency: str, user_id: int = USER_ID) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')", [user_id, f"u{user_id}"])
    org = await domain.create_organization(
        db, {"id": user_id, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": f"Org{user_id}", "currency": currency}))
    return org["id"]


async def _project(db, org_id, contract=1000.0, **kw) -> dict:
    return await domain.save_project(db, org_id, ProjectPayload.model_validate({"name": "P", "start_date": "2026-01-01", "contract_value": contract, **kw}))


async def _expense(db, org_id, project_id, amount) -> dict:
    return await domain.save_expense(db, org_id, project_id, ExpensePayload.model_validate({"date_logged": "2026-02-01", "amount": amount}))


@pytest.mark.parametrize("currency,contract,expected_minor", [("₹", 1234.567, 123457), ("¥", 1234.5, 1235), ("KWD", 1234.5675, 1234568)])
async def test_amounts_are_stored_in_the_organizations_minor_unit_with_a_matching_mirror(db, currency, contract, expected_minor):
    org_id = await _org(db, currency)
    project = await _project(db, org_id, contract)
    milestone = await domain.save_milestone(db, org_id, project["id"], MilestonePayload.model_validate({"title": "m", "amount": contract}))
    expense = await _expense(db, org_id, project["id"], contract)
    exponent = {"₹": 2, "¥": 0, "KWD": 3}[currency]
    for row, minor_col, decimal_col in ((project, "contract_value_minor", "contract_value"), (milestone, "amount_minor", "amount"),
                                         (expense, "amount_minor", "amount")):
        assert row[minor_col] == expected_minor
        assert row[decimal_col] == expected_minor / 10 ** exponent


async def test_updates_rewrite_both_forms(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 100)
    updated = await domain.save_project(db, org_id, ProjectPayload.model_validate(
        {"name": "P", "start_date": "2026-01-01", "contract_value": 250.5}), project["id"])
    assert (updated["contract_value_minor"], updated["contract_value"]) == (25050, 250.5)
    expense = await _expense(db, org_id, project["id"], 1.1)
    again = await domain.save_expense(
        db, org_id, project["id"], ExpensePayload.model_validate({"date_logged": "2026-02-01", "amount": 2.2}), expense["id"])
    assert again["amount_minor"] == 220


async def test_expense_events_carry_the_minor_amount(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id)
    await _expense(db, org_id, project["id"], 12.34)
    event = await db.one("SELECT payload_json FROM events WHERE event_type = 'expense.created'")
    assert json.loads(event["payload_json"])["amount_minor"] == 1234


async def test_expense_totals_are_exact_where_float_sums_are_not(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id)
    for _ in range(10):
        await _expense(db, org_id, project["id"], 0.1)                  # ten dimes
    profit = await domain.project_profitability(db, org_id, project["id"])
    assert profit["cost_minor"] == 100 and profit["cost"] == 1.0
    dashboard = await domain.dashboard(db, org_id)
    assert dashboard["total_expenses_minor"] == 100 and dashboard["total_expenses"] == 1.0


async def test_revenue_counts_only_issued_invoices_in_the_organizations_currency(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id)

    def invoice(**kw) -> DocumentPayload:
        return DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "project_id": project["id"],
                                               "items": [{"description": "x", "quantity": 1, "unit_price": 100}], **kw})
    await domain.save_document(db, org_id, USER_ID, invoice(status="approved"))                      # counts: 100.00
    await domain.save_document(db, org_id, USER_ID, invoice(status="draft"))                         # not issued
    await domain.save_document(db, org_id, USER_ID, invoice(status="approved", currency="USD"))      # another currency
    profit = await domain.project_profitability(db, org_id, project["id"])
    assert profit["revenue_minor"] == 10000 and profit["currency"] == "INR"
    row = next(r for r in (await domain.dashboard(db, org_id))["projects_profitability"] if r["id"] == project["id"])
    assert row["revenue_minor"] == 10000 and row["profit_minor"] == 10000 and row["profit"] == 100.0 and row["contract_value"] == 1000.0


async def test_the_budget_alert_fires_exactly_at_the_threshold(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 3)                              # 2.4 of 3 is exactly 80%
    await _expense(db, org_id, project["id"], 2.4)
    await automation.run_once(db, SETTINGS, "w", NOW)
    events = await db.query("SELECT payload_json FROM events WHERE event_type = 'budget.threshold_crossed'")
    assert len(events) == 1
    facts = json.loads(events[0]["payload_json"])
    assert facts["threshold_percent"] == 80 and facts["spent_minor"] == 240 and facts["contract_value_minor"] == 300


async def test_just_below_the_threshold_does_not_fire(db):
    org_id = await _org(db, "₹")
    project = await _project(db, org_id, 3)
    await _expense(db, org_id, project["id"], 2.39)
    await automation.run_once(db, SETTINGS, "w", NOW)
    assert await db.query("SELECT 1 FROM events WHERE event_type = 'budget.threshold_crossed'") == []


# ---------------------------------------------------------------- migration 17 backfill

async def test_migration_17_backfills_legacy_rows_using_each_organizations_currency():
    db = FakeTursoClient()
    await migrate(db)
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (1, 'o', 'x')")
    await db.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'inr', 'Inr', '₹'), (2, 'jpy', 'Jpy', '¥'), (3, 'kwd', 'Kwd', 'KWD')")
    for org_id, amount in ((1, 12.34), (2, 1500), (3, 1.234)):
        project_id = (await db.execute(
            "INSERT INTO projects (org_id, name, contract_value, start_date) VALUES (?, 'p', ?, '2026-01-01')", [org_id, amount])).last_insert_id
        await db.execute("INSERT INTO project_expenses (project_id, amount) VALUES (?, ?)", [project_id, amount])
        await db.execute("INSERT INTO project_milestones (project_id, amount) VALUES (?, ?)", [project_id, amount])
    await db.execute("DELETE FROM schema_migrations WHERE version = 17")
    await migrate(db)
    rows = await db.query(
        "SELECT p.org_id, p.contract_value_minor AS c, e.amount_minor AS e, m.amount_minor AS m FROM projects p "
        "JOIN project_expenses e ON e.project_id = p.id JOIN project_milestones m ON m.project_id = p.id ORDER BY p.org_id")
    assert [(r["c"], r["e"], r["m"]) for r in rows] == [(1234, 1234, 1234), (1500, 1500, 1500), (1234, 1234, 1234)]
    await db.close()
