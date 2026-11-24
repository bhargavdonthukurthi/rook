"""Shared fixture world for API-level (HTTP) tests.

Two organizations (A and B), each with five members (owner/admin/member/viewer/cashier)
and one of every kind of record, plus a user who belongs to no organization.
The world is built once, serialized, and restored into a fresh in-memory
database for every test, so tests may freely mutate or delete.
"""
from __future__ import annotations

import asyncio
import concurrent.futures
from dataclasses import dataclass

import httpx

from app import apikeys, auth, automation, domain, main
from app.scopes import SCOPES
from app.schemas import (
    AdvancePayload, ChangeOrderPayload, ClientPayload, CompensationPayload,
    ContractItemPayload, ContractPayload, DocumentPayload, EmployeeDocumentPayload, EmployeeLeavePayload, EmployeePayload,
    ExpensePayload, LetterPayload, LoanPayload, MilestonePayload,
    OrganizationPayload, PaymentPayload, PayGroupPayload, PayRateRulePayload, PayrollRunPayload, ProjectPayload,
    ReimbursementPayload, TaxRatePayload, TimesheetPayload,
    PaymentApplicationPayload,
)
from app.settings import Settings
from fake_turso import FakeTursoClient

SETTINGS = Settings(jwt_secret="x" * 32, environment="test", module_enforcement="enforce")


@dataclass(frozen=True)
class OrgData:
    org_id: int
    owner_id: int
    admin_id: int
    member_id: int
    viewer_id: int
    cashier_id: int
    client_id: int
    project_id: int
    milestone_id: int
    expense_id: int
    quote_id: int
    invoice_id: int
    payment_id: int
    employee_id: int
    disposable_employee_id: int
    doc_id: int
    letter_id: int
    attachment_id: int
    tax_rate_id: int
    comp_id: int
    timesheet_id: int
    contract_id: int
    item_id: int
    change_order_id: int
    advance_id: int
    disbursed_advance_id: int
    loan_id: int
    active_loan_id: int
    claim_id: int
    submitted_claim_id: int
    approved_claim_id: int
    run_id: int
    calc_run_id: int
    approved_run_id: int
    payslip_id: int
    group_id: int
    rule_id: int
    leave_id: int
    goods_entry_id: int   # goods_ledger holding (IN entry, 10 kg received, nothing released)
    retail_item_id: int   # price-book item (`item_id` is already the contract item)
    stock_item_id: int    # stock-tracked price-book item with one opening movement
    stock_movement_id: int  # that opening movement (1000 milli)
    account_entry_id: int   # customer_accounts SALE (1000 minor) for `client_id`
    price_list_id: int      # active price list ("<tag> Wholesale") with one price (2000) for `retail_item_id`; no customer uses it
    template_id: str        # saved document template (invoice kind)
    app_id: int             # payment_applications (1 line, 50% current)
    draft_invoice_id: int
    draft_payload: dict
    api_key_id: int
    api_key: str
    draft_id: int
    slug: str

    def user_for(self, role: str) -> int:
        return {"owner": self.owner_id, "admin": self.admin_id, "member": self.member_id, "viewer": self.viewer_id,
                "cashier": self.cashier_id}[role]


@dataclass(frozen=True)
class WorldIds:
    a: OrgData
    b: OrgData
    nobody_id: int


async def _seed_org(db, tag: str, base_user_id: int) -> OrgData:
    owner, admin, member, viewer, cashier = (base_user_id + i for i in range(5))
    for uid, role in ((owner, "owner"), (admin, "admin"), (member, "member"), (viewer, "viewer"), (cashier, "cashier")):
        await db.execute(
            "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'x', 'active')",
            [uid, f"{tag}-{role}", f"{tag}-{role}@example.com", f"{tag} {role}"])
    org = await domain.create_organization(
        db, {"id": owner, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": f"Org {tag}", "business_type": "custom"}))
    org_id = int(org["id"])
    for uid, role in ((admin, "admin"), (member, "member"), (viewer, "viewer"), (cashier, "cashier")):
        await db.execute("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)", [org_id, uid, role, owner])

    client = await domain.save_client(db, org_id, ClientPayload.model_validate({"name": f"{tag} Client"}))
    project = await domain.save_project(db, org_id, ProjectPayload.model_validate(
        {"name": f"{tag} Project", "start_date": "2026-01-01", "client_id": client["id"]}))
    milestone = await domain.save_milestone(db, org_id, project["id"], MilestonePayload.model_validate({"title": f"{tag} Milestone"}))
    expense = await domain.save_expense(db, org_id, project["id"], ExpensePayload.model_validate({"date_logged": "2026-01-02", "amount": 10}))
    items = [{"description": f"{tag} item", "quantity": 1, "unit_price": 1000}]
    quote = await domain.save_document(db, org_id, owner, DocumentPayload.model_validate(
        {"kind": "quote", "issue_date": "2026-01-01T00:00:00Z", "client_id": client["id"], "items": items, "reference": f"{tag}-Q1"}))
    invoice = await domain.save_document(db, org_id, owner, DocumentPayload.model_validate(
        {"kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "client_id": client["id"], "project_id": project["id"],
         "items": items, "retention_percent": 10, "reference": f"{tag}-INV1", "status": "approved"}))
    draft_payload = {"kind": "invoice", "issue_date": "2026-01-05T00:00:00Z", "client_id": client["id"], "items": items,
                     "reference": f"{tag}-INV2", "status": "draft"}
    draft_invoice = await domain.save_document(db, org_id, owner, DocumentPayload.model_validate(draft_payload))
    payment = await domain.add_payment(db, org_id, invoice["id"], PaymentPayload.model_validate({"amount": 50, "payment_date": "2026-01-03"}))
    employee = await domain.save_employee(db, org_id, EmployeePayload.model_validate({"name": f"{tag} Employee", "joining_date": "2026-01-01"}))
    emp_doc = await domain.save_employee_document(
        db, org_id, employee["id"],
        EmployeeDocumentPayload.model_validate({
            "document_type": "PASSPORT",
            "title": f"{tag} Passport",
            "document_number": "P12345678",
            "expiry_date": "2028-12-31",
        }),
        user_id=owner,
    )
    letter = await domain.create_letter(db, org_id, owner, LetterPayload.model_validate(
        {"letter_type": "offer", "issue_date": "2026-01-01", "employee_id": employee["id"]}), None)
    attachment = await db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes) "
        "VALUES (?, 'employee', ?, 'a.txt', 'text/plain', 3, x'616263')", [org_id, employee["id"]])
    tax = await domain.save_tax_rate(db, org_id, TaxRatePayload.model_validate({"name": f"{tag} VAT", "percent": 5}))
    comp = await domain.save_compensation(
        db, org_id, employee["id"],
        CompensationPayload.model_validate({
            "pay_type": "monthly_salary",
            "rate": 30000,
            "effective_from": "2026-01-01",
            "overtime_multiplier": 1.5,
            "components": [{"component_type": "EARNING", "name": "Basic", "amount": 30000}],
        }),
    )
    timesheet = await domain.save_timesheet(
        db, org_id, owner,
        TimesheetPayload.model_validate({
            "employee_id": employee["id"],
            "project_id": project["id"],
            "work_date": "2026-01-05",
            "total_hours": 8.0,
            "billing_rate_minor": 5000,
        }),
    )
    contract = await domain.save_contract(
        db, org_id,
        ContractPayload.model_validate({
            "project_id": project["id"],
            "client_id": client["id"],
            "contract_number": f"{tag}-CNT-001",
            "title": f"{tag} Contract",
            "billing_model": "FIXED_PRICE",
            "original_value_minor": 1000000,
            "retention_percent": 10.0,
            "status": "ACTIVE",
            "start_date": "2026-01-01",
        }),
    )
    contract_item = await domain.save_contract_item(
        db, org_id, contract["id"],
        ContractItemPayload.model_validate({
            "item_number": "1.1",
            "description": f"{tag} Initial Phase",
            "unit_of_measure": "UNITS",
            "quantity": 1.0,
            "unit_rate_minor": 500000,
        }),
    )
    change_order = await domain.save_change_order(
        db, org_id, contract["id"],
        ChangeOrderPayload.model_validate({
            "change_order_number": f"{tag}-CO-01",
            "title": f"{tag} Scope Addition",
            "amount_minor": 100000,
        }),
    )
    advance = await domain.save_advance(
        db, org_id, employee["id"],
        AdvancePayload.model_validate({
            "advance_number": f"{tag}-ADV-01",
            "amount_minor": 100000,
            "status": "REQUESTED",
        }),
    )
    disbursed_adv = await domain.save_advance(
        db, org_id, employee["id"],
        AdvancePayload.model_validate({
            "advance_number": f"{tag}-ADV-DISB",
            "amount_minor": 200000,
            "status": "DISBURSED",
            "disbursed_date": "2026-01-10",
        }),
    )
    loan = await domain.save_loan(
        db, org_id, employee["id"],
        LoanPayload.model_validate({
            "loan_number": f"{tag}-LN-01",
            "principal_minor": 500000,
            "term_months": 5,
            "status": "REQUESTED",
        }),
    )
    active_loan = await domain.save_loan(
        db, org_id, employee["id"],
        LoanPayload.model_validate({
            "loan_number": f"{tag}-LN-ACT",
            "principal_minor": 600000,
            "term_months": 6,
            "status": "ACTIVE",
            "disbursed_date": "2026-01-10",
        }),
    )
    claim = await domain.save_reimbursement(
        db, org_id, employee["id"],
        ReimbursementPayload.model_validate({
            "claim_number": f"{tag}-EXP-01",
            "expense_date": "2026-01-15",
            "category": "TRAVEL",
            "amount_minor": 50000,
            "description": f"{tag} Travel Claim",
        }),
    )
    sub_claim = await domain.save_reimbursement(
        db, org_id, employee["id"],
        ReimbursementPayload.model_validate({
            "claim_number": f"{tag}-EXP-SUB",
            "expense_date": "2026-01-16",
            "category": "MEALS",
            "amount_minor": 30000,
            "description": f"{tag} Meal Claim",
        }),
    )
    await domain.submit_reimbursement(db, org_id, int(sub_claim["id"]))

    app_claim = await domain.save_reimbursement(
        db, org_id, employee["id"],
        ReimbursementPayload.model_validate({
            "claim_number": f"{tag}-EXP-APP",
            "expense_date": "2026-01-17",
            "category": "SUPPLIES",
            "amount_minor": 40000,
            "description": f"{tag} Supplies Claim",
        }),
    )
    await domain.submit_reimbursement(db, org_id, int(app_claim["id"]))
    await domain.approve_reimbursement(db, org_id, int(app_claim["id"]))

    payroll_run = await domain.save_payroll_run(
        db, org_id,
        PayrollRunPayload.model_validate({
            "title": f"{tag} Draft Run",
            "period_start": "2026-01-01",
            "period_end": "2026-01-31",
            "pay_date": "2026-02-05",
        }),
    )
    calc_run = await domain.save_payroll_run(
        db, org_id,
        PayrollRunPayload.model_validate({
            "title": f"{tag} Calculated Run",
            "period_start": "2026-02-01",
            "period_end": "2026-02-28",
            "pay_date": "2026-03-05",
        }),
    )
    await domain.calculate_payroll_run(db, org_id, int(calc_run["id"]))

    app_run = await domain.save_payroll_run(
        db, org_id,
        PayrollRunPayload.model_validate({
            "title": f"{tag} Approved Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-04-05",
        }),
    )
    await domain.calculate_payroll_run(db, org_id, int(app_run["id"]))
    await domain.approve_payroll_run(db, org_id, int(app_run["id"]))

    payslips = await domain.list_payslips(db, org_id, run_id=int(calc_run["id"]))
    payslip_id = int(payslips[0]["id"]) if payslips else 1

    await automation.create_draft(
        db, org_id=org_id, kind="invoice_reminder", title=f"{tag} reminder", body="Please pay", recipient=f"{tag}@example.com",
        entity_type="documents", entity_id=invoice["id"], dedupe_key="seed")
    draft_id = int((await db.one("SELECT id FROM notification_drafts WHERE org_id = ?", [org_id]))["id"])
    agent_key = await apikeys.create_api_key(db, org_id, owner, f"{tag} agent", list(SCOPES))
    pay_group = await domain.save_pay_group(
        db, org_id,
        PayGroupPayload.model_validate({
            "name": f"{tag} Standard Group",
            "frequency": "MONTHLY",
        }),
    )
    pay_rule = await domain.save_pay_rate_rule(
        db, org_id,
        PayRateRulePayload.model_validate({
            "rule_type": "WORKER_PROJECT",
            "rate_minor": 2500,
            "project_id": project["id"],
            "effective_from": "2026-01-01",
        }),
    )
    leave = await domain.save_employee_leave(
        db, org_id, employee["id"],
        EmployeeLeavePayload.model_validate({
            "leave_type": "UNPAID",
            "start_date": "2026-03-01",
            "end_date": "2026-03-02",
            "days_count": 2.0,
            "hours_count": 16.0,
            "status": "APPROVED",
        }),
    )

    from app import retail_items
    retail_item = await retail_items.create_item(
        db, org_id,
        retail_items.ItemPayload.model_validate({
            "name": f"{tag} Widget", "sku": f"{tag}-SKU-1", "barcode": f"{tag}-BAR-1", "category": "Goods", "price_minor": 2500,
        }),
        inventory_enabled=False,
    )

    from app import goods_ledger
    goods_entry = await goods_ledger.receive(
        db, org_id, owner,
        goods_ledger.GoodsReceiptPayload.model_validate({
            "client_id": client["id"], "description": f"{tag} Rice sack", "quantity_milli": 10000, "unit": "kg",
            "entry_date": "2026-01-10", "ticket_ref": f"{tag}-T1",
        }),
    )

    stock_item = await db.execute(
        "INSERT INTO items (org_id, name, sku, price_minor, cost_price_minor, track_stock, reorder_level_milli) VALUES (?, ?, ?, 2500, 1000, 1, 5000)",
        [org_id, f"{tag} Stocked Widget", f"{tag}-STK-1"])
    stock_movement = await db.execute(
        "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date, created_by_user_id) "
        "VALUES (?, ?, 1000, 'opening', '2026-01-02', ?)", [org_id, stock_item.last_insert_id, owner])

    from app import customer_accounts
    account_sale = await customer_accounts.record_sale(
        db, org_id, owner, client["id"],
        customer_accounts.AccountSalePayload.model_validate({"entry_date": "2026-01-15", "amount_minor": 1000, "note": f"{tag} credit sale"}))

    from app import price_lists
    price_list = await price_lists.create_price_list(db, org_id, price_lists.PriceListPayload.model_validate({"name": f"{tag} Wholesale"}))
    await db.execute("INSERT INTO price_list_items (org_id, price_list_id, item_id, price_minor) VALUES (?, ?, ?, 2000)",
                     [org_id, price_list["id"], retail_item["id"]])
    from app import document_templates
    template = await document_templates.create_template(db, org_id, document_templates.DocumentTemplateCreatePayload.model_validate(
        {"kind": "invoice", "name": f"{tag} Template", "schema": {"version": 2, "kind": "quote", "pageConfig": {}, "brandConfig": {}, "rows": []}}))
    payment_app = await domain.save_payment_application(
        db, org_id,
        PaymentApplicationPayload.model_validate({
            "project_id": project["id"],
            "contract_id": contract["id"],
            "application_number": 1,
            "reference": f"{tag}-PA-01",
            "issue_date": "2026-02-01",
            "client_name": f"{tag} Client",
            "project_name": f"{tag} Project",
            "currency": "AED",
            "lines": [
                {
                    "item_number": "1",
                    "description": f"{tag} Work",
                    "quantity": 1.0,
                    "unit_price_minor": 100000,
                    "total_amount_minor": 100000,
                    "current_progress_percent": 50.0,
                    "overall_progress_percent": 50.0,
                    "current_amount_minor": 50000,
                    "cumulative_amount_minor": 50000,
                }
            ],
        }),
        user_id=owner,
    )

    disp_employee = await domain.save_employee(db, org_id, EmployeePayload.model_validate({"name": f"{tag} Disposable Employee", "joining_date": "2026-01-01"}))

    return OrgData(
        org_id=org_id, owner_id=owner, admin_id=admin, member_id=member, viewer_id=viewer, cashier_id=cashier,
        client_id=client["id"], project_id=project["id"], milestone_id=milestone["id"], expense_id=expense["id"],
        quote_id=quote["id"], invoice_id=invoice["id"], payment_id=payment["id"], employee_id=employee["id"],
        disposable_employee_id=disp_employee["id"], doc_id=int(emp_doc["id"]),
        letter_id=letter["id"], attachment_id=int(attachment.last_insert_id), tax_rate_id=tax["id"],
        comp_id=int(comp["id"]),
        timesheet_id=int(timesheet["id"]),
        contract_id=int(contract["id"]),
        item_id=int(contract_item["id"]),
        change_order_id=int(change_order["id"]),
        advance_id=int(advance["id"]),
        disbursed_advance_id=int(disbursed_adv["id"]),
        loan_id=int(loan["id"]),
        active_loan_id=int(active_loan["id"]),
        claim_id=int(claim["id"]),
        submitted_claim_id=int(sub_claim["id"]),
        approved_claim_id=int(app_claim["id"]),
        run_id=int(payroll_run["id"]),
        calc_run_id=int(calc_run["id"]),
        approved_run_id=int(app_run["id"]),
        payslip_id=payslip_id,
        group_id=int(pay_group["id"]),
        rule_id=int(pay_rule["id"]),
        leave_id=int(leave["id"]),
        goods_entry_id=int(goods_entry["id"]),
        retail_item_id=int(retail_item["id"]),
        stock_item_id=int(stock_item.last_insert_id), stock_movement_id=int(stock_movement.last_insert_id),
        account_entry_id=int(account_sale["sale"]["id"]),
        price_list_id=int(price_list["id"]),
        template_id=template["id"],
        app_id=int(payment_app["id"]),
        draft_invoice_id=draft_invoice["id"], draft_payload=draft_payload,
        api_key_id=agent_key["id"], api_key=agent_key["key"], draft_id=draft_id, slug=org["slug"])


async def _build() -> tuple[bytes, WorldIds]:
    db = FakeTursoClient()
    from app.migrations import migrate
    await migrate(db)
    a = await _seed_org(db, "A", 10)
    b = await _seed_org(db, "B", 20)
    await db.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (30, 'nobody', 'nobody@example.com', 'Nobody', 'x', 'active')")
    snapshot = db._conn.serialize()
    await db.close()
    return snapshot, WorldIds(a=a, b=b, nobody_id=30)


_CACHE: tuple[bytes, WorldIds] | None = None


def _snapshot() -> tuple[bytes, WorldIds]:
    global _CACHE
    if _CACHE is None:
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            _CACHE = pool.submit(lambda: asyncio.run(_build())).result()
    return _CACHE


class MemoryStorage:
    """In-memory stand-in for the object store, so upload/download routes run without any network."""
    configured = True

    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}

    BASE = "https://storage.test/"

    def url_for(self, key: str) -> str:
        return f"{self.BASE}{key}"

    def key_from_url(self, url: str | None) -> str | None:
        from app.storage import key_from_url
        return key_from_url(self.BASE, url)

    async def upload(self, key: str, content: bytes, content_type: str = "application/octet-stream") -> None:
        self.objects[key] = (content, content_type)

    async def download(self, key: str) -> tuple[bytes, str]:
        return self.objects[key]

    async def delete(self, key: str) -> None:
        self.objects.pop(key, None)


class World:
    def __init__(self, db: FakeTursoClient, ids: WorldIds, client: httpx.AsyncClient, storage: MemoryStorage) -> None:
        self.db = db
        self.storage = storage
        self.a = ids.a
        self.b = ids.b
        self.nobody_id = ids.nobody_id
        self.client = client

    def headers(self, user_id: int | None) -> dict[str, str]:
        if user_id is None:
            return {}
        return {"Authorization": f"Bearer {auth.make_access_token(SETTINGS, user_id)}"}

    async def request_with_key(self, method: str, url: str, api_key: str, **kwargs) -> httpx.Response:
        headers = {"Authorization": f"Bearer {api_key}", **kwargs.pop("headers", {})}
        return await self.client.request(method, url, headers=headers, **kwargs)

    async def request(self, method: str, url: str, user_id: int | None, **kwargs) -> httpx.Response:
        headers = {**self.headers(user_id), **kwargs.pop("headers", {})}
        return await self.client.request(method, url, headers=headers, **kwargs)


async def make_world(transactional: bool = False) -> World:
    snapshot, ids = _snapshot()
    db = FakeTursoClient(transactional=transactional)
    db._conn.deserialize(snapshot)
    main.app.state.db = db
    main.app.state.settings = SETTINGS
    storage = MemoryStorage()
    main.app.state.storage = storage
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test")
    return World(db, ids, client, storage)
