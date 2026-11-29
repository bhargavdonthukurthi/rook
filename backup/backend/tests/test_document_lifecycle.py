"""Document lifecycle state machine (ARCHITECTURE.md §10.4)."""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import domain, events
from app.events import Actor
from app.schemas import DocumentPayload, MilestonePayload, OrganizationPayload, ProjectPayload, StatusPayload

PAYMENT_DRIVEN = {"partially_paid", "paid", "paid_retention"}
ALL_STATUSES = ["draft", "open", "pending_approval", "approved", "overdue", "partially_paid", "paid", "paid_retention", "void", "rejected"]

# The spec, written out independently of the implementation.
INVOICE_TABLE = {
    "draft": {"open", "pending_approval", "approved"},
    "open": {"draft", "pending_approval", "approved"},
    "pending_approval": {"draft", "open", "approved"},
    "approved": {"overdue", "void"},
    "overdue": {"approved", "void"},
    "partially_paid": set(), "paid": set(), "paid_retention": set(), "void": set(),
}
QUOTE_TABLE = {
    "draft": {"open", "pending_approval", "approved", "rejected"},
    "open": {"draft", "pending_approval", "approved", "rejected"},
    "pending_approval": {"draft", "open", "approved", "rejected"},
    "approved": set(),
    "rejected": {"draft"},
}
ITEMS = [{"description": "Work", "quantity": 1, "unit_price": 1000}]


async def _org(db) -> int:
    await db.execute("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    org = await domain.create_organization(db, {"id": 1, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": "Acme"}))
    return int(org["id"])


async def _doc(db, org_id: int, kind: str, status: str, *, paid: float = 0.0, **overrides) -> int:
    """A document forced into `status` (bypassing creation rules), with consistent payment data."""
    payload = DocumentPayload.model_validate({"kind": kind, "issue_date": "2026-01-01T00:00:00Z", "items": ITEMS,
                                              "reference": "R-1", "status": "draft", **overrides})
    doc = await domain.save_document(db, org_id, 1, payload)
    await db.execute("UPDATE documents SET status = ? WHERE id = ?", [status, doc["id"]])
    if paid:
        await db.execute("INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date) VALUES (?, ?, ?, ?, '2026-01-02')",
                         [org_id, doc["id"], paid, round(paid * 100)])
    return int(doc["id"])


class acting_as:
    def __init__(self, role: str | None = None, actor_type: str = "user"):
        self.actor = Actor(user_id=1, actor_type=actor_type, role=role)

    def __enter__(self):
        events.set_actor(self.actor)

    def __exit__(self, *exc):
        events.set_actor(None)


# ---------------------------------------------------------------- the full transition matrix

@pytest.mark.parametrize("current", list(INVOICE_TABLE))
@pytest.mark.parametrize("target", ALL_STATUSES)
async def test_invoice_transition_matrix(db, current, target):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", current, paid=50 if current in PAYMENT_DRIVEN else 0)
    if target == current or target in INVOICE_TABLE[current]:
        result = await domain.set_document_status(db, org_id, doc_id, target)
        assert result["status"] == target
    else:
        with pytest.raises(HTTPException) as exc_info:
            await domain.set_document_status(db, org_id, doc_id, target)
        assert exc_info.value.status_code == 422, f"{current} -> {target}"
        assert (await domain.verify_child(db, org_id, "documents", doc_id))["status"] == current


@pytest.mark.parametrize("current", list(QUOTE_TABLE))
@pytest.mark.parametrize("target", ALL_STATUSES)
async def test_quote_transition_matrix(db, current, target):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "quote", current)
    if target == current or target in QUOTE_TABLE[current]:
        assert (await domain.set_document_status(db, org_id, doc_id, target))["status"] == target
    else:
        with pytest.raises(HTTPException) as exc_info:
            await domain.set_document_status(db, org_id, doc_id, target)
        assert exc_info.value.status_code == 422, f"{current} -> {target}"


# ---------------------------------------------------------------- creating documents

async def test_unknown_status_strings_are_rejected_by_the_schema():
    with pytest.raises(ValidationError):
        DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "status": "totally-made-up"})
    with pytest.raises(ValidationError):
        StatusPayload.model_validate({"status": "totally-made-up"})


@pytest.mark.parametrize("kind,status", [("invoice", "paid"), ("invoice", "partially_paid"), ("invoice", "paid_retention"),
                                          ("invoice", "void"), ("invoice", "overdue"), ("invoice", "rejected"),
                                          ("quote", "paid"), ("quote", "overdue"), ("quote", "void"), ("quote", "rejected")])
async def test_a_new_document_cannot_start_in_a_later_state(db, kind, status):
    org_id = await _org(db)
    with pytest.raises(HTTPException) as exc_info:
        await domain.save_document(db, org_id, 1, DocumentPayload.model_validate({"kind": kind, "issue_date": "2026-01-01", "status": status}))
    assert exc_info.value.status_code == 422


@pytest.mark.parametrize("status", ["draft", "open", "pending_approval"])
async def test_a_member_can_create_pre_issue_documents(db, status):
    org_id = await _org(db)
    with acting_as("member"):
        doc = await domain.save_document(db, org_id, 1, DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "status": status}))
    assert doc["status"] == status


async def test_only_owners_and_admins_can_create_an_approved_document(db):
    org_id = await _org(db)
    payload = DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "status": "approved"})
    for role in ("member", "viewer"):
        with acting_as(role), pytest.raises(HTTPException) as exc_info:
            await domain.save_document(db, org_id, 1, payload)
        assert exc_info.value.status_code == 403
    with acting_as("admin"):
        assert (await domain.save_document(db, org_id, 1, payload))["status"] == "approved"


async def test_an_agent_can_draft_but_never_issue(db):
    org_id = await _org(db)
    payload = DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "status": "approved"})
    with acting_as("admin", actor_type="agent"):
        with pytest.raises(HTTPException) as exc_info:
            await domain.save_document(db, org_id, 1, payload)
        assert exc_info.value.status_code == 403
        draft = await domain.save_document(db, org_id, 1, payload.model_copy(update={"status": "draft"}))
        assert (await domain.set_document_status(db, org_id, draft["id"], "open"))["status"] == "open"
        with pytest.raises(HTTPException) as exc_info:
            await domain.set_document_status(db, org_id, draft["id"], "approved")
        assert exc_info.value.status_code == 403


async def test_a_member_cannot_issue_by_editing_a_draft(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "draft")
    payload = DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "items": ITEMS,
                                              "reference": "R-1", "status": "approved"})
    with acting_as("member"), pytest.raises(HTTPException) as exc_info:
        await domain.save_document(db, org_id, 1, payload, doc_id)
    assert exc_info.value.status_code == 403
    with acting_as("admin"):
        assert (await domain.save_document(db, org_id, 1, payload, doc_id))["status"] == "approved"


# ---------------------------------------------------------------- the money lock after issue

def _edit(**overrides) -> DocumentPayload:
    return DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "items": ITEMS,
                                           "reference": "R-1", "status": "approved", **overrides})


@pytest.mark.parametrize("change", [
    {"items": [{"description": "Work", "quantity": 1, "unit_price": 1}]},
    {"items": [{"description": "Different", "quantity": 1, "unit_price": 1000}]},
    {"tax_percent": 5}, {"discount_value": 10}, {"shipping_charges": 5}, {"adjustment": 1}, {"round_off": 0.5},
    {"retention_percent": 10}, {"reference": "R-2"}, {"recipient": "Someone Else"}, {"issue_date": "2026-02-01T00:00:00Z"},
])
async def test_an_issued_invoice_cannot_change_its_amounts_or_identity(db, change):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "approved")
    with pytest.raises(HTTPException) as exc_info:
        await domain.save_document(db, org_id, 1, _edit(**change), doc_id)
    assert exc_info.value.status_code == 422
    assert "Void it" in exc_info.value.detail


async def test_an_issued_invoice_can_still_change_notes_terms_due_date_and_metadata(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "approved")
    updated = await domain.save_document(db, org_id, 1, _edit(
        notes="thanks", due_date="2026-03-01T00:00:00Z", payment_terms="Net 45", bank_details="IBAN", pdf_layout="plain",
        meta_json={"k": "v"}, issue_date="2026-01-01T00:00:00.000Z"), doc_id)   # same day, different formatting
    assert (updated["notes"], updated["payment_terms"], updated["bank_details"]) == ("thanks", "Net 45", "IBAN")
    assert json.loads(updated["meta_json"]) == {"k": "v"}


@pytest.mark.parametrize("status", ["draft", "open", "pending_approval"])
async def test_pre_issue_invoices_can_change_anything(db, status):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", status)
    updated = await domain.save_document(db, org_id, 1, _edit(status=status, tax_percent=5, reference="R-9"), doc_id)
    assert updated["tax_percent"] == 5 and updated["reference"] == "R-9"


async def test_the_server_owns_payment_driven_statuses_on_edit(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "partially_paid", paid=50)
    updated = await domain.save_document(db, org_id, 1, _edit(status="draft", notes="x"), doc_id)   # client tries to reopen it
    assert updated["status"] == "partially_paid" and updated["notes"] == "x"


async def test_an_approved_quote_can_still_be_edited(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "quote", "approved")
    updated = await domain.save_document(
        db, org_id, 1, DocumentPayload.model_validate({"kind": "quote", "issue_date": "2026-01-01", "status": "approved", "notes": "n"}), doc_id)
    assert updated["notes"] == "n"


# ---------------------------------------------------------------- void

async def test_voiding_an_unpaid_invoice_zeroes_the_balance_and_emits_both_events(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "approved")
    before = (await db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    voided = await domain.set_document_status(db, org_id, doc_id, "void")
    assert voided["status"] == "void" and voided["balance_due"] == 0
    types = [e["event_type"] for e in await db.query("SELECT event_type FROM events WHERE id > ? ORDER BY id", [before])]
    assert types == ["document.status_changed", "document.voided"]


async def test_a_paid_invoice_cannot_be_voided(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "approved", paid=50)     # inconsistent on purpose: money was received
    with pytest.raises(HTTPException) as exc_info:
        await domain.set_document_status(db, org_id, doc_id, "void")
    assert exc_info.value.status_code == 422


async def test_voiding_a_milestone_invoice_frees_the_milestone(db):
    org_id = await _org(db)
    project = await domain.save_project(db, org_id, ProjectPayload.model_validate({"name": "P", "start_date": "2026-01-01"}))
    milestone = await domain.save_milestone(db, org_id, project["id"], MilestonePayload.model_validate({"title": "M"}))
    result = await domain.create_milestone_invoice(
        db, org_id, 1, project["id"], milestone["id"],
        DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "project_id": project["id"], "items": ITEMS}))
    invoice_id = result["invoice"]["id"]
    assert result["milestone"]["status"] == "Invoiced"
    await domain.set_document_status(db, org_id, invoice_id, "approved")
    await domain.set_document_status(db, org_id, invoice_id, "void")
    freed = await domain.verify_child(db, org_id, "project_milestones", milestone["id"])
    assert freed["status"] == "Pending" and freed["invoice_id"] is None


# ---------------------------------------------------------------- payments only on issued invoices

@pytest.mark.parametrize("status", ["draft", "open", "pending_approval", "void"])
async def test_payments_cannot_be_recorded_before_issue_or_after_void(db, status):
    from app.schemas import PaymentPayload
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", status)
    with pytest.raises(HTTPException) as exc_info:
        await domain.add_payment(db, org_id, doc_id, PaymentPayload.model_validate({"amount": 10, "payment_date": "2026-01-02"}))
    assert exc_info.value.status_code == 422


@pytest.mark.parametrize("status", ["approved", "overdue"])
async def test_payments_can_be_recorded_on_issued_invoices(db, status):
    from app.schemas import PaymentPayload
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", status)
    await domain.add_payment(db, org_id, doc_id, PaymentPayload.model_validate({"amount": 10, "payment_date": "2026-01-02"}))
    assert (await domain.verify_child(db, org_id, "documents", doc_id))["status"] == "partially_paid"


# ---------------------------------------------------------------- legacy data can be repaired

@pytest.mark.parametrize("kind,status", [("quote", "paid"), ("quote", "overdue"), ("invoice", "mystery"), ("quote", "mystery")])
async def test_legacy_or_unknown_statuses_can_be_repaired_into_a_clean_state(db, kind, status):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, kind, status)
    info = await domain.document_transitions(db, org_id, doc_id)
    assert info["allowed"] == ["draft", "open", "pending_approval", "approved"]
    assert (await domain.set_document_status(db, org_id, doc_id, "draft"))["status"] == "draft"


async def test_a_paid_invoice_with_no_payments_can_be_repaired_to_approved(db):
    org_id = await _org(db)
    doc_id = await _doc(db, org_id, "invoice", "paid", paid=0)
    assert (await domain.document_transitions(db, org_id, doc_id))["allowed"] == ["approved"]
    assert (await domain.set_document_status(db, org_id, doc_id, "approved"))["status"] == "approved"


async def test_a_rejected_quote_cannot_be_converted(db):
    org_id = await _org(db)
    quote_id = await _doc(db, org_id, "quote", "rejected")
    with pytest.raises(HTTPException) as exc_info:
        await domain.convert_quote_to_invoice(db, org_id, 1, quote_id,
                                              DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01"}))
    assert exc_info.value.status_code == 422


# ---------------------------------------------------------------- the transitions endpoint

async def test_the_transitions_endpoint_describes_what_the_caller_may_do(world):
    a = world.a
    base = f"/api/v1/organizations/{a.org_id}/documents"
    draft = (await world.request("GET", f"{base}/{a.draft_invoice_id}/transitions", a.admin_id)).json()
    assert draft == {"kind": "invoice", "status": "draft", "allowed": ["open", "pending_approval", "approved"],
                     "money_locked": False, "can_record_payment": False}
    member_view = (await world.request("GET", f"{base}/{a.draft_invoice_id}/transitions", a.member_id)).json()
    assert member_view["allowed"] == ["open", "pending_approval"]          # members cannot issue
    paid = (await world.request("GET", f"{base}/{a.invoice_id}/transitions", a.admin_id)).json()
    assert paid["status"] == "partially_paid" and paid["allowed"] == [] and paid["money_locked"] and paid["can_record_payment"]
    quote = (await world.request("GET", f"{base}/{a.quote_id}/transitions", a.admin_id)).json()
    assert quote["kind"] == "quote"


async def test_status_changes_over_http_follow_the_same_rules(world):
    a = world.a
    base = f"/api/v1/organizations/{a.org_id}/documents"
    ok = await world.request("PATCH", f"{base}/{a.draft_invoice_id}/status", a.admin_id, json={"status": "approved"})
    assert ok.status_code == 200 and ok.json()["status"] == "approved"
    bad = await world.request("PATCH", f"{base}/{a.draft_invoice_id}/status", a.admin_id, json={"status": "draft"})
    assert bad.status_code == 422
    garbage = await world.request("PATCH", f"{base}/{a.draft_invoice_id}/status", a.admin_id, json={"status": "nonsense"})
    assert garbage.status_code == 422
    await_paid = await world.request("PATCH", f"{base}/{a.draft_invoice_id}/status", a.admin_id, json={"status": "paid"})
    assert await_paid.status_code == 422 and "calculated from payments" in await_paid.text


# ---------------------------------------------------------------- a voided invoice is not revenue

async def test_a_voided_invoice_drops_out_of_dashboard_summary_and_profitability_totals(world):
    a = world.a
    base = f"/api/v1/organizations/{a.org_id}"
    approved = (await world.request("POST", base + "/documents", a.admin_id, json={
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "items": ITEMS, "status": "approved", "project_id": a.project_id})).json()
    dash = lambda: world.request("GET", base + "/dashboard", a.admin_id)
    summary = lambda: world.request("GET", base + "/invoices/summary", a.admin_id)
    before_dash, before_summary = (await dash()).json(), (await summary()).json()

    voided = await world.request("PATCH", f"{base}/documents/{approved['id']}/status", a.admin_id, json={"status": "void"})
    assert voided.status_code == 200

    after_dash, after_summary = (await dash()).json(), (await summary()).json()
    assert before_dash["total_invoiced"] - after_dash["total_invoiced"] == pytest.approx(1000)
    assert before_dash["total_outstanding"] - after_dash["total_outstanding"] == pytest.approx(1000)
    assert before_summary["total_outstanding"] - after_summary["total_outstanding"] == pytest.approx(1000)
    profit = {p["id"]: p for p in after_dash["projects_profitability"]}[a.project_id]
    before_profit = {p["id"]: p for p in before_dash["projects_profitability"]}[a.project_id]
    assert before_profit["revenue"] - profit["revenue"] == pytest.approx(1000)
    assert (await world.request("GET", f"{base}/projects/{a.project_id}/profitability", a.admin_id)).json()["revenue"] == pytest.approx(profit["revenue"])


@pytest.mark.parametrize("status", ["draft", "open", "pending_approval", "rejected"])
@pytest.mark.parametrize("operation", ["invoice", "project"])
async def test_quote_creation_requires_approval_without_side_effects(db, status, operation):
    org_id = await _org(db)
    quote_id = await _doc(db, org_id, "quote", status)
    documents_before = await db.query("SELECT id FROM documents WHERE org_id=?", [org_id])
    projects_before = await db.query("SELECT id FROM projects WHERE org_id=?", [org_id])
    events_before = await db.query("SELECT id FROM events WHERE org_id=?", [org_id])
    with pytest.raises(HTTPException) as exc:
        if operation == "invoice":
            await domain.convert_quote_to_invoice(db, org_id, 1, quote_id,
                DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01"}))
        else:
            await domain.create_project_from_quote(db, org_id, quote_id)
    assert exc.value.status_code == 422
    assert "approved" in str(exc.value.detail).lower()
    assert await db.query("SELECT id FROM documents WHERE org_id=?", [org_id]) == documents_before
    assert await db.query("SELECT id FROM projects WHERE org_id=?", [org_id]) == projects_before
    assert await db.query("SELECT id FROM events WHERE org_id=?", [org_id]) == events_before
    assert (await domain.verify_child(db, org_id, "documents", quote_id))["status"] == status


@pytest.mark.parametrize("operation", ["invoice", "project"])
async def test_approved_quote_can_create_invoice_or_project(db, operation):
    org_id = await _org(db)
    quote_id = await _doc(db, org_id, "quote", "approved")
    if operation == "invoice":
        result = await domain.convert_quote_to_invoice(db, org_id, 1, quote_id,
            DocumentPayload.model_validate({"kind": "invoice", "issue_date": "2026-01-01", "items": ITEMS}))
    else:
        result = await domain.create_project_from_quote(db, org_id, quote_id)
    assert result[operation]["id"]
    assert result["quote"]["status"] == "approved"
