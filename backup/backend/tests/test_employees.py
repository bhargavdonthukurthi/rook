from __future__ import annotations

from datetime import UTC, datetime, timedelta
import pytest


@pytest.mark.asyncio
async def test_cross_tenant_manager_rejection(world):
    """A manager from Organization B cannot be assigned to an employee in Organization A."""
    org_a = world.a.org_id
    owner_a = world.a.owner_id
    emp_b_id = world.b.employee_id

    payload = {
        "name": "Intruder Employee",
        "email": "intruder@example.com",
        "manager_id": emp_b_id,
        "joining_date": "2026-01-01",
    }
    res = await world.request("POST", f"/api/v1/organizations/{org_a}/employees", owner_a, json=payload)
    assert res.status_code == 400
    assert "Reporting manager does not exist in this organization" in res.text


@pytest.mark.asyncio
async def test_cycle_prevention_self_and_transitive(world):
    """Validation prevents cycles: A -> A, A -> B -> A, and A -> B -> C -> A."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create Employee A
    res_a = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Alice Smith",
        "role": "Director",
        "joining_date": "2026-01-01",
    })
    assert res_a.status_code == 200
    id_a = res_a.json()["id"]

    # 1. Test A -> A self-reference
    res_self = await world.request("PUT", f"/api/v1/organizations/{org_id}/employees/{id_a}", owner_id, json={
        "name": "Alice Smith",
        "manager_id": id_a,
    })
    assert res_self.status_code == 400
    assert "cannot report to themselves" in res_self.text.lower()

    # Create Employee B reporting to A
    res_b = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Bob Jones",
        "manager_id": id_a,
        "role": "Manager",
        "joining_date": "2026-01-01",
    })
    assert res_b.status_code == 200
    id_b = res_b.json()["id"]

    # 2. Test A -> B -> A (Bob reports to Alice, making Alice report to Bob would form a cycle)
    res_cycle_2 = await world.request("PUT", f"/api/v1/organizations/{org_id}/employees/{id_a}", owner_id, json={
        "name": "Alice Smith",
        "manager_id": id_b,
    })
    assert res_cycle_2.status_code == 400
    assert "circular reporting hierarchy" in res_cycle_2.text.lower()

    # Create Employee C reporting to B (A -> B -> C)
    res_c = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Charlie Brown",
        "manager_id": id_b,
        "role": "Lead Engineer",
        "joining_date": "2026-01-01",
    })
    assert res_c.status_code == 200
    id_c = res_c.json()["id"]

    # 3. Test A -> B -> C -> A (Alice reporting to Charlie)
    res_cycle_3 = await world.request("PUT", f"/api/v1/organizations/{org_id}/employees/{id_a}", owner_id, json={
        "name": "Alice Smith",
        "manager_id": id_c,
    })
    assert res_cycle_3.status_code == 400
    assert "circular reporting hierarchy" in res_cycle_3.text.lower()


@pytest.mark.asyncio
async def test_safe_delete_blocking_and_success(world):
    """Hard delete is blocked when dependencies exist, but succeeds when record has no history."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Attempting to delete world.a.employee_id (which has compensations/timesheets/letters) must fail
    res_blocked = await world.request("DELETE", f"/api/v1/organizations/{org_id}/employees/{world.a.employee_id}", owner_id)
    assert res_blocked.status_code == 400
    assert "Cannot delete employee with operational or financial history" in res_blocked.text

    # Deleting an employee with no history succeeds
    res_new = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Temporary Hire",
        "joining_date": "2026-01-01",
    })
    assert res_new.status_code == 200
    temp_id = res_new.json()["id"]

    res_del = await world.request("DELETE", f"/api/v1/organizations/{org_id}/employees/{temp_id}", owner_id)
    assert res_del.status_code == 204


@pytest.mark.asyncio
async def test_termination_with_direct_reports_reassignment(world):
    """Terminating a manager automatically reassigns direct reports when specified."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create Manager M1
    res_m1 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Manager One",
        "role": "Engineering Manager",
        "joining_date": "2025-01-01",
    })
    id_m1 = res_m1.json()["id"]

    # Create Manager M2
    res_m2 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Manager Two",
        "role": "Engineering Manager",
        "joining_date": "2025-01-01",
    })
    id_m2 = res_m2.json()["id"]

    # Create 2 team members reporting to M1
    res_d1 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Direct Report 1",
        "manager_id": id_m1,
        "joining_date": "2025-06-01",
    })
    id_d1 = res_d1.json()["id"]

    res_d2 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Direct Report 2",
        "manager_id": id_m1,
        "joining_date": "2025-06-01",
    })
    id_d2 = res_d2.json()["id"]

    # Terminate M1 and reassign reports to M2
    term_payload = {
        "leaving_date": "2026-05-31",
        "termination_reason": "Relocation",
        "reassign_reports_to_manager_id": id_m2,
        "notes": "Handover completed to M2",
    }
    res_term = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{id_m1}/terminate", owner_id, json=term_payload)
    assert res_term.status_code == 200
    m1_data = res_term.json()
    assert m1_data["status"] == "Terminated"
    assert m1_data["leaving_date"] == "2026-05-31"

    # Verify D1 and D2 now report to M2
    res_check_d1 = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{id_d1}", owner_id)
    assert res_check_d1.json()["manager_id"] == id_m2
    assert res_check_d1.json()["manager_name"] == "Manager Two"

    res_check_d2 = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{id_d2}", owner_id)
    assert res_check_d2.json()["manager_id"] == id_m2


@pytest.mark.asyncio
async def test_archive_and_restore_lifecycle(world):
    """Archiving hides employee from active lists without deleting; restore recovers to Active."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    res_emp = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Lifecycle Member",
        "joining_date": "2026-01-01",
    })
    emp_id = res_emp.json()["id"]

    # Archive
    res_arch = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/archive", owner_id)
    assert res_arch.status_code == 200
    assert res_arch.json()["status"] == "Archived"

    # Restore
    res_rest = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/restore", owner_id)
    assert res_rest.status_code == 200
    assert res_rest.json()["status"] == "Active"


@pytest.mark.asyncio
async def test_employee_documents_masking_and_temporal_expiry(world):
    """Employee documents mask numbers server-side and calculate temporal expiry status."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    emp_id = world.a.employee_id

    today = datetime.now(UTC).date()
    exp_soon_date = (today + timedelta(days=15)).strftime("%Y-%m-%d")
    valid_date = (today + timedelta(days=90)).strftime("%Y-%m-%d")
    expired_date = (today - timedelta(days=10)).strftime("%Y-%m-%d")

    # Add 1 valid, 1 expiring soon, 1 expired
    doc1 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id, json={
        "document_type": "PASSPORT",
        "title": "Main Passport",
        "document_number": "J12345678",
        "expiry_date": valid_date,
    })
    assert doc1.status_code == 200
    d1_json = doc1.json()
    assert d1_json["document_number_masked"] == "•••• 5678"
    assert d1_json["temporal_status"] == "VALID"
    assert not d1_json["is_expiring_soon"]
    assert not d1_json["is_expired"]

    doc2 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id, json={
        "document_type": "VISA",
        "title": "Residence Visa",
        "document_number": "784-1990-1234567-1",
        "expiry_date": exp_soon_date,
    })
    assert doc2.status_code == 200
    d2_json = doc2.json()
    assert d2_json["document_number_masked"] == "•••• 67-1"
    assert d2_json["temporal_status"] == "EXPIRING_SOON"
    assert d2_json["is_expiring_soon"]
    assert not d2_json["is_expired"]

    doc3 = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id, json={
        "document_type": "CERTIFICATE",
        "title": "Safety Card",
        "document_number": "SAFE-9988",
        "expiry_date": expired_date,
    })
    assert doc3.status_code == 200
    d3_json = doc3.json()
    assert d3_json["temporal_status"] == "EXPIRED"
    assert not d3_json["is_expiring_soon"]
    assert d3_json["is_expired"]

    # Verify list documents endpoint returns all enriched fields
    res_list = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id)
    assert res_list.status_code == 200
    docs = res_list.json()
    types = [d["document_type"] for d in docs]
    assert "PASSPORT" in types
    assert "VISA" in types
    assert "CERTIFICATE" in types

    # Delete doc3
    doc3_id = d3_json["id"]
    res_del_doc = await world.request("DELETE", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents/{doc3_id}", owner_id)
    assert res_del_doc.status_code == 204


@pytest.mark.asyncio
async def test_unified_employee_document_management_surfaces_attachments(world):
    """Attachments uploaded for an employee are surfaced in list_employee_documents and synchronized."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # Create new employee
    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Sarah Connor",
        "email": "sarah@example.com",
        "joining_date": "2026-01-01",
    })
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 1. Upload an attachment directly via attachments endpoint
    upload_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/attachments",
        owner_id,
        files={"file": ("signed_offer_letter.pdf", b"%PDF-1.4 binary content here", "application/pdf")},
    )
    assert upload_res.status_code == 200
    att_json = upload_res.json()
    att_id = att_json["id"]

    # 2. List documents via documents endpoint: the uploaded attachment must appear!
    docs_res = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id)
    assert docs_res.status_code == 200
    docs = docs_res.json()
    assert len(docs) >= 1
    att_doc = next((d for d in docs if d.get("attachment_id") == att_id), None)
    assert att_doc is not None
    assert att_doc["title"] == "signed_offer_letter.pdf"
    assert att_doc["document_type"] == "ATTACHMENT"
    assert att_doc["status"] == "VERIFIED"
    assert f"/api/v1/organizations/{org_id}/attachments/{att_id}/content" in att_doc["file_url"]

    # 3. Add a structured compliance document (e.g. PASSPORT)
    doc_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id, json={
        "document_type": "PASSPORT",
        "title": "Diplomatic Passport",
        "document_number": "P99887766",
        "expiry_date": "2030-01-01",
    })
    assert doc_res.status_code == 200

    # 4. List documents again: both structured doc and attachment are present
    docs_res2 = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id)
    docs2 = docs_res2.json()
    assert len(docs2) == 2
    types = {d["document_type"] for d in docs2}
    assert types == {"ATTACHMENT", "PASSPORT"}

    # 5. Delete the attachment document via documents endpoint: both document and attachment are removed
    del_res = await world.request("DELETE", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents/{att_doc['id']}", owner_id)
    assert del_res.status_code == 204

    # Verify attachment is gone from attachments list
    remaining_att = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/attachments", owner_id)
    assert remaining_att.status_code == 200
    assert not any(a["id"] == att_id for a in remaining_att.json())

    # Verify document is gone from documents list
    docs_res3 = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id)
    docs3 = docs_res3.json()
    assert len(docs3) == 1
    assert docs3[0]["document_type"] == "PASSPORT"


@pytest.mark.asyncio
async def test_update_employee_manager_and_contractor_type(world):
    """Updating an employee with manager assignment and contractor type succeeds without 500 internal server error."""
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # 1. Create Manager
    mgr_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "Bala Murali krishna",
        "role": "Accounts Manager",
        "department": "Accounts & Finance",
        "status": "Active",
    })
    assert mgr_res.status_code == 200
    mgr_id = mgr_res.json()["id"]

    # 2. Create Employee
    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id, json={
        "name": "udai kiran",
        "role": "Formen",
        "department": "Electrician",
        "salary": 40.0,
        "joining_date": "2026-05-01",
        "status": "Active",
    })
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 3. Update Employee with manager_id and contractor_type
    update_res = await world.request("PUT", f"/api/v1/organizations/{org_id}/employees/{emp_id}", owner_id, json={
        "name": "udai kiran",
        "role": "Formen",
        "department": "Electrician",
        "salary": 40.0,
        "joining_date": "2026-05-01",
        "status": "Active",
        "manager_id": mgr_id,
        "worker_type": "contractor",
        "contractor_type": "subcontractor",
    })
    assert update_res.status_code == 200
    data = update_res.json()
    assert data["manager_id"] == mgr_id
    assert data["manager_name"] == "Bala Murali krishna"
    assert data["contractor_type"] == "subcontractor"

