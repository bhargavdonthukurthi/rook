"""Cross-tenant, role and module test matrix for every org-scoped route.

The ROUTES table below is the *specification* of who may call what. It is kept
in step with the app by `test_route_table_matches_the_app`, so a new org-scoped
route cannot ship without being added here (and therefore being tested).
"""
from __future__ import annotations

import json
import dataclasses
from dataclasses import dataclass, field
from typing import Any, Callable

import pytest

from app import main

API = "/api/v1/organizations/{org_id}"
ROLE_ORDER = ["viewer", "member", "admin", "owner"]


@dataclass(frozen=True)
class R:
    method: str
    suffix: str
    role: str                       # minimum role: viewer (read), member (edit), admin (manage)
    modules: tuple[str, ...] = ()   # modules that must be on for the route to work
    body: str | None = None
    files: str | None = None
    query: str = ""
    not_found_ok: bool = False      # the happy path legitimately 404s in tests (no object storage)
    storage_503_ok: bool = False
    event: tuple[str, ...] = ()     # events the route must record (filled in from EVENTS below)

    @property
    def template(self) -> str:
        return API + self.suffix

    @property
    def label(self) -> str:
        return f"{self.method} {self.template.replace('/api/v1/organizations/{org_id}', '')or '/'}{self.query}"


_ROUTES: list[R] = [
    # ---- organization, members, modules, settings ----
    R("GET", "", "viewer"),
    R("PUT", "", "admin", body="org_update"),
    R("GET", "/members", "viewer"),
    R("POST", "/members", "admin", body="member_add"),
    R("PUT", "/members/{user_id}/role", "admin", body="role_member"),
    R("PUT", "/members/{user_id}/password", "admin", body="password"),
    R("DELETE", "/members/{user_id}", "admin"),
    R("GET", "/modules", "viewer"),
    R("PUT", "/modules", "admin", body="modules"),
    R("POST", "/apply-preset", "admin", body="preset"),
    R("GET", "/tax-rates", "viewer"),
    R("POST", "/tax-rates", "member", body="tax"),
    R("PUT", "/tax-rates/{tax_rate_id}", "member", body="tax"),
    R("DELETE", "/tax-rates/{tax_rate_id}", "admin"),
    R("POST", "/branding/{asset_type}", "admin", files="upload", storage_503_ok=True),
    R("GET", "/events", "admin"),
    R("GET", "/api-keys", "admin"),
    R("GET", "/api-keys/scopes", "admin"),
    R("POST", "/api-keys", "admin", body="api_key"),
    R("DELETE", "/api-keys/{key_id}", "admin"),
    R("GET", "/agent-tools", "viewer"),
    R("GET", "/export", "owner"),
    R("DELETE", "", "owner", query="?confirm={slug}"),
    R("GET", "/notification-drafts", "member"),
    R("POST", "/notification-drafts/{draft_id}/approve", "admin"),
    R("POST", "/notification-drafts/{draft_id}/dismiss", "admin"),
    # ---- employees & attachments ----
    R("GET", "/employees", "viewer", ("employees",)),
    R("POST", "/employees", "member", ("employees",), body="employee"),
    R("PUT", "/employees/{employee_id}", "member", ("employees",), body="employee"),
    R("GET", "/employees/{employee_id}/pii", "admin", ("employees",)),
    R("DELETE", "/employees/{employee_id}", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}/attachments", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/attachments", "member", ("employees",), files="upload"),
    R("GET", "/attachments/{attachment_id}/content", "viewer", ("employees",)),
    R("DELETE", "/attachments/{attachment_id}", "admin", ("employees",)),
    # ---- clients ----
    R("GET", "/clients", "viewer", ("clients",)),
    R("POST", "/clients", "member", ("clients",), body="client"),
    R("PUT", "/clients/{client_id}", "member", ("clients",), body="client"),
    R("DELETE", "/clients/{client_id}", "admin", ("clients",)),
    R("GET", "/clients/{client_id}/overview", "viewer", ("clients",)),
    # ---- projects, milestones, expenses ----
    R("GET", "/projects", "viewer", ("projects",)),
    R("POST", "/projects", "member", ("projects",), body="project"),
    R("GET", "/projects/{project_id}", "viewer", ("projects",)),
    R("PUT", "/projects/{project_id}", "member", ("projects",), body="project"),
    R("DELETE", "/projects/{project_id}", "admin", ("projects",)),
    R("GET", "/projects/{project_id}/milestones", "viewer", ("projects",)),
    R("POST", "/projects/{project_id}/milestones", "member", ("projects",), body="milestone"),
    R("PUT", "/projects/{project_id}/milestones/{milestone_id}", "member", ("projects",), body="milestone"),
    R("DELETE", "/projects/{project_id}/milestones/{milestone_id}", "admin", ("projects",)),
    R("DELETE", "/milestones/{milestone_id}", "admin", ("projects",)),
    R("GET", "/projects/{project_id}/expenses", "viewer", ("projects",)),
    R("POST", "/projects/{project_id}/expenses", "member", ("projects",), body="expense"),
    R("PUT", "/projects/{project_id}/expenses/{expense_id}", "member", ("projects",), body="expense"),
    R("DELETE", "/projects/{project_id}/expenses/{expense_id}", "admin", ("projects",)),
    R("DELETE", "/expenses/{expense_id}", "admin", ("projects",)),
    R("GET", "/projects/{project_id}/profitability", "viewer", ("projects",)),
    # ---- documents (the fixtures use invoices, so the module is `invoices`) ----
    R("GET", "/documents", "viewer", ("invoices",), query="?kind=invoice"),
    R("POST", "/documents", "member", ("invoices",), body="doc_invoice"),
    R("GET", "/documents/{document_id}", "viewer", ("invoices",)),
    R("GET", "/documents/{document_id}/transitions", "viewer", ("invoices",)),
    R("PUT", "/documents/{document_id}", "member", ("invoices",), body="doc_invoice_edit"),
    R("PATCH", "/documents/{document_id}/status", "admin", ("invoices",), body="status"),
    R("POST", "/documents/{document_id}/pdf", "member", ("invoices",), files="pdf"),
    R("GET", "/documents/{document_id}/pdf", "viewer", ("invoices",), not_found_ok=True),
    R("POST", "/quotes/{quote_id}/convert-to-invoice", "admin", ("quotes", "invoices"), body="doc_invoice"),
    R("POST", "/quotes/{quote_id}/create-project", "member", ("quotes", "projects")),
    R("POST", "/projects/{project_id}/milestones/{milestone_id}/invoice", "member", ("projects", "invoices"), body="doc_milestone_invoice"),
    R("POST", "/invoices/{invoice_id}/retention-release", "member", ("invoices",), body="doc_retention_release"),
    R("GET", "/invoices/{invoice_id}/payments", "viewer", ("payments",)),
    R("POST", "/invoices/{invoice_id}/payments", "member", ("payments",), body="payment"),
    R("DELETE", "/payments/{payment_id}", "admin", ("payments",)),
    R("GET", "/payments", "viewer", ("payments",)),
    R("GET", "/invoices/summary", "viewer", ("invoices",)),
    # ---- letters & analytics ----
    R("GET", "/letters", "viewer", ("letters",)),
    R("POST", "/letters", "member", ("letters",), files="letter"),
    R("GET", "/letters/{letter_id}/pdf", "viewer", ("letters",), not_found_ok=True),
    R("DELETE", "/letters/{letter_id}", "admin", ("letters",)),
    R("GET", "/dashboard", "viewer", ("dashboard",)),
]

# Event(s) each mutating route must record, atomically with its change (ARCHITECTURE.md §10.2).
EVENTS: dict[tuple[str, str], tuple[str, ...]] = {
    ("PUT", ""): ("org.settings_changed",),
    ("POST", "/members"): ("org.member_added",),
    ("PUT", "/members/{user_id}/role"): ("org.role_changed",),
    ("PUT", "/members/{user_id}/password"): ("org.password_reset",),
    ("DELETE", "/members/{user_id}"): ("org.member_removed",),
    ("PUT", "/modules"): ("org.modules_updated",),
    ("POST", "/apply-preset"): ("org.preset_applied",),
    ("GET", "/export"): ("org.exported",),
    ("DELETE", ""): ("org.deletion_requested",),
    ("GET", "/employees/{employee_id}/pii"): ("employee.pii_viewed",),
    ("POST", "/api-keys"): ("api_key.created",),
    ("DELETE", "/api-keys/{key_id}"): ("api_key.revoked",),
    ("POST", "/notification-drafts/{draft_id}/approve"): ("notification_draft.approved",),
    ("POST", "/notification-drafts/{draft_id}/dismiss"): ("notification_draft.dismissed",),
    ("POST", "/tax-rates"): ("tax_rate.created",),
    ("PUT", "/tax-rates/{tax_rate_id}"): ("tax_rate.updated",),
    ("DELETE", "/tax-rates/{tax_rate_id}"): ("tax_rate.deleted",),
    ("POST", "/branding/{asset_type}"): ("org.settings_changed",),
    ("POST", "/employees"): ("employee.created",),
    ("PUT", "/employees/{employee_id}"): ("employee.updated",),
    ("DELETE", "/employees/{employee_id}"): ("employee.deleted",),
    ("POST", "/employees/{employee_id}/attachments"): ("attachment.created",),
    ("DELETE", "/attachments/{attachment_id}"): ("attachment.deleted",),
    ("POST", "/clients"): ("client.created",),
    ("PUT", "/clients/{client_id}"): ("client.updated",),
    ("DELETE", "/clients/{client_id}"): ("client.deleted",),
    ("POST", "/projects"): ("project.created",),
    ("PUT", "/projects/{project_id}"): ("project.updated",),
    ("DELETE", "/projects/{project_id}"): ("project.deleted",),
    ("POST", "/projects/{project_id}/milestones"): ("milestone.created",),
    ("PUT", "/projects/{project_id}/milestones/{milestone_id}"): ("milestone.updated",),
    ("DELETE", "/projects/{project_id}/milestones/{milestone_id}"): ("milestone.deleted",),
    ("DELETE", "/milestones/{milestone_id}"): ("milestone.deleted",),
    ("POST", "/projects/{project_id}/expenses"): ("expense.created",),
    ("PUT", "/projects/{project_id}/expenses/{expense_id}"): ("expense.updated",),
    ("DELETE", "/projects/{project_id}/expenses/{expense_id}"): ("expense.deleted",),
    ("DELETE", "/expenses/{expense_id}"): ("expense.deleted",),
    ("POST", "/documents"): ("document.created",),
    ("PUT", "/documents/{document_id}"): ("document.updated",),
    ("PATCH", "/documents/{document_id}/status"): ("document.status_changed",),
    ("POST", "/documents/{document_id}/pdf"): ("document.pdf_generated",),
    ("POST", "/quotes/{quote_id}/convert-to-invoice"): ("document.created", "quote.converted_to_invoice"),
    ("POST", "/quotes/{quote_id}/create-project"): ("project.created", "quote.converted_to_project"),
    ("POST", "/projects/{project_id}/milestones/{milestone_id}/invoice"): ("document.created", "invoice.milestone_billed"),
    ("POST", "/invoices/{invoice_id}/retention-release"): ("document.created", "retention.released"),
    ("POST", "/invoices/{invoice_id}/payments"): ("payment.recorded",),
    ("DELETE", "/payments/{payment_id}"): ("payment.deleted",),
    ("POST", "/letters"): ("letter.created",),
    ("DELETE", "/letters/{letter_id}"): ("letter.deleted",),
}
ROUTES: list[R] = [dataclasses.replace(r, event=EVENTS.get((r.method, r.suffix), ())) for r in _ROUTES]
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}

INVOICE = {"kind": "invoice", "issue_date": "2026-02-01T00:00:00Z"}
BODIES: dict[str, Callable[[Any], dict[str, Any]]] = {
    "org_update": lambda ids: {"name": "Renamed Org"},
    "member_add": lambda ids: {"display_name": "New Person", "email": "new.person@example.com", "role": "member", "create_hr_employee": False},
    "role_member": lambda ids: {"role": "member"},
    "password": lambda ids: {},
    "modules": lambda ids: {"enabled_modules": ["dashboard", "clients"]},
    "preset": lambda ids: {"business_type": "retail"},
    "tax": lambda ids: {"name": "GST", "percent": 5},
    "api_key": lambda ids: {"name": "CI agent", "scopes": ["clients:read"]},
    "employee": lambda ids: {"name": "New Employee", "joining_date": "2026-01-01"},
    "client": lambda ids: {"name": "New Client"},
    "project": lambda ids: {"name": "New Project", "start_date": "2026-01-01"},
    "milestone": lambda ids: {"title": "New Milestone"},
    "expense": lambda ids: {"date_logged": "2026-01-01", "amount": 5},
    "doc_invoice": lambda ids: dict(INVOICE),
    "doc_invoice_edit": lambda ids: {**ids.draft_payload, "notes": "edited"},
    "doc_milestone_invoice": lambda ids: {**INVOICE, "project_id": ids.project_id},
    "doc_retention_release": lambda ids: {**INVOICE, "retention_percent": 0},
    "status": lambda ids: {"status": "open"},
    "payment": lambda ids: {"amount": 1, "payment_date": "2026-02-02"},
}
FILES = {
    "upload": lambda: {"files": {"file": ("a.png", b"\x89PNG data", "image/png")}},
    "pdf": lambda: {"files": {"file": ("d.pdf", b"%PDF-1.4 x", "application/pdf")}},
    "letter": lambda: {
        "files": {"file": ("l.pdf", b"%PDF-1.4 x", "application/pdf")},
        "data": {"metadata": json.dumps({"letter_type": "offer", "issue_date": "2026-01-01"})},
    },
}
NON_CHILD_PARAMS = {"org_id", "user_id", "asset_type"}


def _url(r: R, path_org, ids) -> str:
    return (r.template + r.query).format(
        org_id=path_org.org_id, client_id=ids.client_id, project_id=ids.project_id, milestone_id=ids.milestone_id,
        expense_id=ids.expense_id, document_id=ids.draft_invoice_id, quote_id=ids.quote_id, invoice_id=ids.invoice_id,
        payment_id=ids.payment_id, employee_id=ids.employee_id, attachment_id=ids.attachment_id,
        letter_id=ids.letter_id, tax_rate_id=ids.tax_rate_id, key_id=ids.api_key_id, draft_id=ids.draft_id, slug=ids.slug, user_id=ids.member_id, asset_type="logo")


def _kwargs(r: R, ids) -> dict[str, Any]:
    if r.body:
        return {"json": BODIES[r.body](ids)}
    if r.files:
        return FILES[r.files]()
    return {}


def _child_params(r: R) -> set[str]:
    import re
    return set(re.findall(r"{(\w+)}", r.template)) - NON_CHILD_PARAMS


async def _call(world, r: R, *, user_id, path_org, ids=None):
    ids = ids or path_org
    return await world.request(r.method, _url(r, path_org, ids), user_id, **_kwargs(r, ids))


by_label = pytest.mark.parametrize("r", ROUTES, ids=lambda r: r.label)


# ---------------------------------------------------------------- guards

def _org_routes():
    found = {}
    for route in main.app.routes:
        path = getattr(route, "path", "")
        if "{org_id}" not in path:
            continue
        for method in getattr(route, "methods", set()) - {"HEAD", "OPTIONS"}:
            found[(method, path)] = route
    return found


def test_route_table_matches_the_app():
    in_app = set(_org_routes())
    in_table = {(r.method, r.template) for r in ROUTES}
    assert in_app - in_table == set(), "org-scoped routes missing from the matrix: add them to ROUTES"
    assert in_table - in_app == set(), "matrix lists routes that no longer exist"


def _uses_org_context(dependant) -> bool:
    for dep in dependant.dependencies:
        if getattr(dep.call, "is_org_context", False) or _uses_org_context(dep):
            return True
    return False


def test_every_org_scoped_route_uses_the_org_context_dependency():
    missing = sorted(f"{m} {p}" for (m, p), route in _org_routes().items() if not _uses_org_context(route.dependant))
    assert missing == [], f"routes without Depends(org_context(...)): {missing}"


# ---------------------------------------------------------------- scenarios

@by_label
async def test_anonymous_callers_get_401(world, r):
    response = await _call(world, r, user_id=None, path_org=world.a)
    assert response.status_code == 401


@by_label
@pytest.mark.parametrize("who", ["other_org_owner", "no_org_user"])
async def test_non_members_cannot_reach_another_orgs_routes(world, r, who):
    user_id = world.b.owner_id if who == "other_org_owner" else world.nobody_id
    response = await _call(world, r, user_id=user_id, path_org=world.a)
    assert response.status_code in (403, 404), response.text
    assert "Org A" not in response.text and "A Client" not in response.text


@by_label
async def test_roles_below_the_minimum_are_forbidden(world, r):
    for role in ROLE_ORDER[:ROLE_ORDER.index(r.role)]:
        response = await _call(world, r, user_id=world.a.user_for(role), path_org=world.a)
        assert response.status_code == 403, f"{role} should be forbidden, got {response.status_code}: {response.text}"


@by_label
async def test_the_minimum_role_is_authorized(world, r):
    response = await _call(world, r, user_id=world.a.user_for(r.role), path_org=world.a)
    assert response.status_code not in (401, 403), response.text
    if not r.not_found_ok:
        assert response.status_code != 404, response.text
    assert response.status_code < 500 or (response.status_code == 503 and r.storage_503_ok), response.text


@pytest.mark.parametrize("r", [r for r in ROUTES if _child_params(r)], ids=lambda r: r.label)
async def test_another_orgs_child_ids_are_never_reachable_through_your_own_org(world, r):
    response = await _call(world, r, user_id=world.b.owner_id, path_org=world.b, ids=world.a)
    assert response.status_code in (404, 422), f"{response.status_code}: {response.text}"
    assert "A Client" not in response.text and "Org A" not in response.text


@pytest.mark.parametrize("r", [r for r in ROUTES if r.modules], ids=lambda r: r.label)
async def test_a_disabled_module_blocks_the_route(world, r):
    for module_id in r.modules:
        await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module_id])
        response = await _call(world, r, user_id=world.a.owner_id, path_org=world.a)
        assert response.status_code == 403, f"{module_id} off: {response.status_code} {response.text}"
        assert module_id in response.text
        await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module_id])


@pytest.mark.parametrize("r", [r for r in ROUTES if r.modules], ids=lambda r: r.label)
async def test_a_plan_that_does_not_include_the_module_blocks_the_route(world, r):
    await world.db.execute("UPDATE orgs SET plan_id = 'no-such-plan' WHERE id = ?", [world.a.org_id])
    response = await _call(world, r, user_id=world.a.owner_id, path_org=world.a)
    assert response.status_code == 403, f"{response.status_code} {response.text}"


# ---------------------------------------------------------------- ids carried in request bodies

async def test_foreign_ids_in_request_bodies_are_rejected(world):
    base = f"/api/v1/organizations/{world.b.org_id}"
    owner = world.b.owner_id
    cases = [
        ("POST", "/documents", {**INVOICE, "client_id": world.a.client_id}),
        ("POST", "/documents", {**INVOICE, "project_id": world.a.project_id}),
        ("POST", "/projects", {"name": "P", "start_date": "2026-01-01", "client_id": world.a.client_id}),
        ("PUT", f"/projects/{world.b.project_id}", {"name": "P", "start_date": "2026-01-01", "client_id": world.a.client_id}),
        ("PUT", f"/documents/{world.b.invoice_id}", {**INVOICE, "client_id": world.a.client_id}),
    ]
    for method, path, body in cases:
        response = await world.request(method, base + path, owner, json=body)
        assert response.status_code == 404, f"{method} {path} {body}: {response.status_code} {response.text}"


async def test_a_letter_cannot_reference_another_orgs_employee(world):
    response = await world.request(
        "POST", f"/api/v1/organizations/{world.b.org_id}/letters", world.b.owner_id,
        files={"file": ("l.pdf", b"%PDF-1.4 x", "application/pdf")},
        data={"metadata": json.dumps({"letter_type": "offer", "issue_date": "2026-01-01", "employee_id": world.a.employee_id})})
    assert response.status_code == 404


# ---------------------------------------------------------------- module of a document's kind

async def test_documents_check_the_module_of_their_kind(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'quotes'", [world.a.org_id])
    quote_list = await world.request("GET", base + "/documents?kind=quote", world.a.owner_id)
    quote_get = await world.request("GET", base + f"/documents/{world.a.quote_id}", world.a.owner_id)
    quote_create = await world.request("POST", base + "/documents", world.a.owner_id, json={**INVOICE, "kind": "quote"})
    invoice_list = await world.request("GET", base + "/documents?kind=invoice", world.a.owner_id)
    assert [quote_list.status_code, quote_get.status_code, quote_create.status_code] == [403, 403, 403]
    assert invoice_list.status_code == 200


async def test_a_clients_overview_only_includes_enabled_modules(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    full = (await world.request("GET", base + f"/clients/{world.a.client_id}/overview", world.a.owner_id)).json()
    assert full["projects"] and {d["kind"] for d in full["documents"]} == {"quote", "invoice"}
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id IN ('projects', 'quotes')", [world.a.org_id])
    partial = (await world.request("GET", base + f"/clients/{world.a.client_id}/overview", world.a.owner_id)).json()
    assert partial["projects"] == []
    assert {d["kind"] for d in partial["documents"]} == {"invoice"}


# ---------------------------------------------------------------- events

def test_every_mutating_route_declares_a_catalogued_event():
    from app.events import EVENT_TYPES
    silent = [r.label for r in ROUTES if r.method in MUTATING and not r.event]
    assert silent == [], f"mutating routes with no declared event: {silent}"
    unknown = {name for r in ROUTES for name in r.event} - EVENT_TYPES
    assert unknown == set(), f"events missing from events.EVENT_TYPES: {unknown}"


@pytest.mark.parametrize("r", [r for r in ROUTES if r.event], ids=lambda r: r.label)
async def test_a_mutating_route_records_its_events_with_the_caller_as_actor(world, r):
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    user_id = world.a.user_for(r.role)
    response = await _call(world, r, user_id=user_id, path_org=world.a)
    assert response.status_code < 300, response.text
    recorded = await world.db.query(
        "SELECT event_type, org_id, actor_type, actor_id, created_by_user_id, correlation_id, event_version FROM events WHERE id > ?", [before])
    assert set(r.event) <= {e["event_type"] for e in recorded}, [e["event_type"] for e in recorded]
    for event in recorded:
        assert event["org_id"] == world.a.org_id
        assert event["actor_type"] == "user" and event["actor_id"] == user_id and event["created_by_user_id"] == user_id
        assert event["event_version"] == 1 and event["correlation_id"]
