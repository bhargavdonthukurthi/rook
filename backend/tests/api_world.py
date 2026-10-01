"""Shared fixture world for API-level (HTTP) tests.

Two organizations (A and B), each with four members (owner/admin/member/viewer)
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
    ClientPayload, DocumentPayload, EmployeePayload, ExpensePayload, LetterPayload, MilestonePayload,
    OrganizationPayload, PaymentPayload, ProjectPayload, TaxRatePayload,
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
    client_id: int
    project_id: int
    milestone_id: int
    expense_id: int
    quote_id: int
    invoice_id: int
    payment_id: int
    employee_id: int
    letter_id: int
    attachment_id: int
    tax_rate_id: int
    draft_invoice_id: int
    draft_payload: dict
    api_key_id: int
    api_key: str
    draft_id: int
    slug: str

    def user_for(self, role: str) -> int:
        return {"owner": self.owner_id, "admin": self.admin_id, "member": self.member_id, "viewer": self.viewer_id}[role]


@dataclass(frozen=True)
class WorldIds:
    a: OrgData
    b: OrgData
    nobody_id: int


async def _seed_org(db, tag: str, base_user_id: int) -> OrgData:
    owner, admin, member, viewer = (base_user_id + i for i in range(4))
    for uid, role in ((owner, "owner"), (admin, "admin"), (member, "member"), (viewer, "viewer")):
        await db.execute(
            "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'x', 'active')",
            [uid, f"{tag}-{role}", f"{tag}-{role}@example.com", f"{tag} {role}"])
    org = await domain.create_organization(
        db, {"id": owner, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": f"Org {tag}", "business_type": "custom"}))
    org_id = int(org["id"])
    for uid, role in ((admin, "admin"), (member, "member"), (viewer, "viewer")):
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
    letter = await domain.create_letter(db, org_id, owner, LetterPayload.model_validate(
        {"letter_type": "offer", "issue_date": "2026-01-01", "employee_id": employee["id"]}), None)
    attachment = await db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes) "
        "VALUES (?, 'employee', ?, 'a.txt', 'text/plain', 3, x'616263')", [org_id, employee["id"]])
    tax = await domain.save_tax_rate(db, org_id, TaxRatePayload.model_validate({"name": f"{tag} VAT", "percent": 5}))
    await automation.create_draft(
        db, org_id=org_id, kind="invoice_reminder", title=f"{tag} reminder", body="Please pay", recipient=f"{tag}@example.com",
        entity_type="documents", entity_id=invoice["id"], dedupe_key="seed")
    draft_id = int((await db.one("SELECT id FROM notification_drafts WHERE org_id = ?", [org_id]))["id"])
    agent_key = await apikeys.create_api_key(db, org_id, owner, f"{tag} agent", list(SCOPES))
    return OrgData(
        org_id=org_id, owner_id=owner, admin_id=admin, member_id=member, viewer_id=viewer,
        client_id=client["id"], project_id=project["id"], milestone_id=milestone["id"], expense_id=expense["id"],
        quote_id=quote["id"], invoice_id=invoice["id"], payment_id=payment["id"], employee_id=employee["id"],
        letter_id=letter["id"], attachment_id=int(attachment.last_insert_id), tax_rate_id=tax["id"],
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
