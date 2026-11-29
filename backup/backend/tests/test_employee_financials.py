from __future__ import annotations

import json
import pytest
from app.schemas import (
    AdvancePayload,
    AdvanceRepayPayload,
    EmployeePayload,
    LoanPayload,
    LoanRepayPayload,
    ReimbursementPayPayload,
    ReimbursementPayload,
)


@pytest.mark.asyncio
async def test_advance_lifecycle_and_ledger(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    # 1. Create Employee
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(name="Ravi Kumar", email="ravi@example.com", joining_date="2025-01-01").model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 2. Request an advance (₹25,000 -> 2,500,000 minor)
    adv_payload = AdvancePayload(
        advance_type="SALARY",
        amount_minor=2500000,
        recovery_method="NEXT_PAYROLL",
        notes="Medical advance requested",
    )
    adv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json=adv_payload.model_dump(),
    )
    assert adv_res.status_code == 200, adv_res.text
    adv = adv_res.json()
    adv_id = adv["id"]
    assert adv["status"] == "REQUESTED"
    assert adv["amount_minor"] == 2500000
    assert adv["repaid_amount_minor"] == 0

    # 3. Disburse advance
    disb_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}/disburse",
        owner_id,
    )
    assert disb_res.status_code == 200, disb_res.text
    disb_adv = disb_res.json()
    assert disb_adv["status"] == "DISBURSED"
    assert disb_adv["disbursed_date"] is not None

    # Check ledger: DEBIT of ₹25,000
    ledger_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger",
        owner_id,
    )
    assert ledger_res.status_code == 200
    ledger = ledger_res.json()
    assert len(ledger) == 1
    assert ledger[0]["entry_type"] == "ADVANCE_DISBURSEMENT"
    assert ledger[0]["direction"] == "DEBIT"
    assert ledger[0]["amount_minor"] == 2500000
    assert ledger[0]["balance_after_minor"] == 2500000

    # 4. Partial Repayment of ₹10,000 (1,000,000 minor)
    repay1_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}/repay",
        owner_id,
        json=AdvanceRepayPayload(amount_minor=1000000, notes="Cash repayment").model_dump(),
    )
    assert repay1_res.status_code == 200, repay1_res.text
    repay1_adv = repay1_res.json()
    assert repay1_adv["status"] == "DISBURSED"
    assert repay1_adv["repaid_amount_minor"] == 1000000

    # Overpayment rejection: attempt to repay ₹20,000 when only ₹15,000 is left
    overpay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}/repay",
        owner_id,
        json=AdvanceRepayPayload(amount_minor=2000000).model_dump(),
    )
    assert overpay_res.status_code == 400

    # 5. Final Repayment of ₹15,000 (1,500,000 minor) -> status REPAID
    repay2_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv_id}/repay",
        owner_id,
        json=AdvanceRepayPayload(amount_minor=1500000, notes="Final settlement").model_dump(),
    )
    assert repay2_res.status_code == 200, repay2_res.text
    repay2_adv = repay2_res.json()
    assert repay2_adv["status"] == "REPAID"
    assert repay2_adv["repaid_amount_minor"] == 2500000

    # Check deletion protection
    del_res = await world.request("DELETE", f"/api/v1/organizations/{org_id}/advances/{adv_id}", owner_id)
    assert del_res.status_code == 400

    # Check ledger balance after full repayment: net balance = 0
    ledger_final = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)).json()
    assert len(ledger_final) == 3
    # Most recent entry should have balance_after_minor == 0
    assert ledger_final[0]["balance_after_minor"] == 0


@pytest.mark.asyncio
async def test_loan_amortization_and_repayment(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(name="Anil Sharma", email="anil@example.com", joining_date="2025-01-01").model_dump(),
    )
    emp_id = emp_res.json()["id"]

    # 1. Create company loan: ₹120,000 for 12 months @ 0% interest -> ₹10,000 monthly EMI
    loan_payload = LoanPayload(
        principal_minor=12000000,
        term_months=12,
        interest_rate=0.0,
        notes="Interest-free equipment loan",
    )
    loan_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/loans",
        owner_id,
        json=loan_payload.model_dump(),
    )
    assert loan_res.status_code == 200, loan_res.text
    loan = loan_res.json()
    loan_id = loan["id"]
    assert loan["status"] == "REQUESTED"
    assert loan["monthly_installment_minor"] == 1000000  # 120,000 / 12 = 10,000

    # 2. Disburse loan -> status ACTIVE
    disb_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan_id}/disburse",
        owner_id,
    )
    assert disb_res.status_code == 200
    active_loan = disb_res.json()
    assert active_loan["status"] == "ACTIVE"
    assert active_loan["balance_minor"] == 12000000

    # 3. Pay 2 installments (₹20,000 -> 2,000,000 minor)
    pay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan_id}/repay",
        owner_id,
        json=LoanRepayPayload(amount_minor=2000000, notes="2x monthly EMI").model_dump(),
    )
    assert pay_res.status_code == 200
    updated_loan = pay_res.json()
    assert updated_loan["status"] == "ACTIVE"
    assert updated_loan["balance_minor"] == 10000000
    assert updated_loan["total_repaid_minor"] == 2000000

    # 4. Settle remaining balance ₹100,000 (10,000,000 minor) -> status PAID_OFF
    settle_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan_id}/repay",
        owner_id,
        json=LoanRepayPayload(amount_minor=10000000, notes="Lump sum settlement").model_dump(),
    )
    assert settle_res.status_code == 200
    paid_loan = settle_res.json()
    assert paid_loan["status"] == "PAID_OFF"
    assert paid_loan["balance_minor"] == 0
    assert paid_loan["total_repaid_minor"] == 12000000


@pytest.mark.asyncio
async def test_reimbursements_lifecycle(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(name="Sunil Mehta", email="sunil@example.com", joining_date="2025-01-01").model_dump(),
    )
    emp_id = emp_res.json()["id"]

    # 1. Create Draft Reimbursement Claim
    claim_payload = ReimbursementPayload(
        expense_date="2025-03-01",
        category="TRAVEL",
        amount_minor=350000,  # ₹3,500
        description="Client site travel fuel & tolls",
    )
    claim_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/reimbursements",
        owner_id,
        json=claim_payload.model_dump(),
    )
    assert claim_res.status_code == 200, claim_res.text
    claim = claim_res.json()
    claim_id = claim["id"]
    assert claim["status"] == "DRAFT"
    assert claim["amount_minor"] == 350000

    # 2. Submit claim
    sub_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/submit",
        owner_id,
    )
    assert sub_res.status_code == 200
    assert sub_res.json()["status"] == "SUBMITTED"

    # 3. Approve claim -> creates ledger entry CREDIT (company owes worker)
    appr_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/approve",
        owner_id,
    )
    assert appr_res.status_code == 200
    assert appr_res.json()["status"] == "APPROVED"

    ledger = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)).json()
    assert len(ledger) == 1
    assert ledger[0]["entry_type"] == "REIMBURSEMENT_APPROVED"
    assert ledger[0]["direction"] == "CREDIT"
    # CREDIT reduces employee debt / creates payable: running balance is -350,000 (company owes employee)
    assert ledger[0]["balance_after_minor"] == -350000

    # 4. Pay claim -> status PAID, ledger has REIMBURSEMENT_PAID DEBIT (payable settled)
    pay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim_id}/pay",
        owner_id,
        json=ReimbursementPayPayload(payment_method="DIRECT", notes="Bank transfer NEFT#99812").model_dump(),
    )
    assert pay_res.status_code == 200
    assert pay_res.json()["status"] == "PAID"

    ledger_final = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)).json()
    assert len(ledger_final) == 2
    # Latest entry has net balance 0
    assert ledger_final[0]["balance_after_minor"] == 0


@pytest.mark.asyncio
async def test_financial_summary_metrics(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(name="Deepak Joshi", email="deepak@example.com", joining_date="2025-01-01").model_dump(),
    )
    emp_id = emp_res.json()["id"]

    # 1. Disbursed advance of ₹15,000 with ₹5,000 repaid -> remaining ₹10,000
    adv = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json=AdvancePayload(amount_minor=1500000).model_dump(),
    )).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv['id']}/disburse", owner_id)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv['id']}/repay",
        owner_id,
        json=AdvanceRepayPayload(amount_minor=500000).model_dump(),
    )

    # 2. Active loan of ₹50,000 with ₹10,000 repaid -> remaining ₹40,000
    loan = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/loans",
        owner_id,
        json=LoanPayload(principal_minor=5000000, term_months=5).model_dump(),
    )).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/loans/{loan['id']}/disburse", owner_id)
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan['id']}/repay",
        owner_id,
        json=LoanRepayPayload(amount_minor=1000000).model_dump(),
    )

    # 3. Approved reimbursement of ₹6,000 waiting to be paid
    claim = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/reimbursements",
        owner_id,
        json=ReimbursementPayload(expense_date="2025-03-02", amount_minor=600000, description="Hotel accommodation").model_dump(),
    )).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim['id']}/submit", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim['id']}/approve", owner_id)

    # 4. Check Financial Summary
    summary_res = await world.request(
        "GET",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/financial-summary",
        owner_id,
    )
    assert summary_res.status_code == 200
    sum_data = summary_res.json()
    assert sum_data["total_advance_balance_minor"] == 1000000  # ₹10,000
    assert sum_data["active_advances_count"] == 1
    assert sum_data["total_loan_balance_minor"] == 4000000  # ₹40,000
    assert sum_data["active_loans_count"] == 1
    assert sum_data["total_pending_reimbursement_minor"] == 600000  # ₹6,000
    assert sum_data["pending_reimbursements_count"] == 1
    # Net position: (10,000 + 40,000) - 6,000 = ₹44,000 (4,400,000 minor)
    assert sum_data["net_receivable_minor"] == 4400000


@pytest.mark.asyncio
async def test_flutter_client_payload_compatibility(world):
    """Verify that exact payload shapes produced by Flutter UI dialogs and toPayload()
    are accepted and correctly processed by the backend without 405 or 422 errors.
    """
    org_id = world.a.org_id
    owner_id = world.a.owner_id

    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json=EmployeePayload(name="Ananya Sharma", email="ananya@example.com", joining_date="2025-01-10").model_dump(),
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    # 1. Advance created with Flutter toPayload() schema (includes SITE_DISBURSEMENT and UI fields)
    adv_payload = {
        "employee_id": emp_id,
        "advance_type": "SITE_DISBURSEMENT",
        "amount_minor": 1200000,
        "currency": "₹",
        "request_date": "2025-03-01",
        "needed_by_date": "2025-03-05",
        "recovery_method": "INSTALLMENTS",
        "installments_count": 3,
        "purpose": "Emergency site materials",
        "notes": "Fast approval needed",
        "meta_json": {},
    }
    adv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json=adv_payload,
    )
    assert adv_res.status_code == 200, adv_res.text
    adv = adv_res.json()
    assert adv["status"] == "REQUESTED"
    assert adv["amount_minor"] == 1200000
    assert adv["advance_type"] == "SITE_DISBURSEMENT"
    adv_meta = json.loads(adv["meta_json"]) if isinstance(adv["meta_json"], str) else adv["meta_json"]
    assert adv_meta["purpose"] == "Emergency site materials"
    assert adv_meta["needed_by_date"] == "2025-03-05"

    # Disburse advance with payment reference
    disb_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv['id']}/disburse",
        owner_id,
        json={"disbursed_date": "2025-03-02", "payment_reference": "NEFT12345"},
    )
    assert disb_res.status_code == 200, disb_res.text
    assert disb_res.json()["status"] == "DISBURSED"

    # Repay advance with Flutter repayAdvance payload (repaid_date instead of repayment_date)
    repay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/advances/{adv['id']}/repay",
        owner_id,
        json={"amount_minor": 400000, "repaid_date": "2025-03-03", "payment_reference": "UPI9988"},
    )
    assert repay_res.status_code == 200, repay_res.text
    assert repay_res.json()["repaid_amount_minor"] == 400000

    # 2. Loan created with Flutter toPayload() schema (principal_amount_minor and interest_rate_percent)
    loan_payload = {
        "employee_id": emp_id,
        "loan_type": "HOUSING",
        "principal_minor": 20000000,
        "principal_amount_minor": 20000000,
        "interest_rate": 5.5,
        "interest_rate_percent": 5.5,
        "term_months": 24,
        "currency": "₹",
        "request_date": "2025-03-01",
        "start_deduction_date": "2025-04-01",
        "purpose": "Home renovation",
        "notes": "HR approved",
        "meta_json": {},
    }
    loan_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/loans",
        owner_id,
        json=loan_payload,
    )
    assert loan_res.status_code == 200, loan_res.text
    loan = loan_res.json()
    assert loan["status"] == "REQUESTED"
    assert loan["principal_minor"] == 20000000
    assert loan["interest_rate"] == 5.5
    loan_meta = json.loads(loan["meta_json"]) if isinstance(loan["meta_json"], str) else loan["meta_json"]
    assert loan_meta["loan_type"] == "HOUSING"

    # Disburse and repay loan
    await world.request("POST", f"/api/v1/organizations/{org_id}/loans/{loan['id']}/disburse", owner_id)
    loan_repay = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/loans/{loan['id']}/repay",
        owner_id,
        json={"amount_minor": 1000000, "repaid_date": "2025-04-01", "payment_reference": "BANK5566"},
    )
    assert loan_repay.status_code == 200, loan_repay.text

    # 3. Reimbursement claim with TOOLS_MATERIALS category and title fallback
    reimb_payload = {
        "employee_id": emp_id,
        "category": "TOOLS_MATERIALS",
        "title": "Drill bit set",
        "description": "",
        "amount_minor": 350000,
        "currency": "₹",
        "expense_date": "2025-03-01",
        "receipt_url": "https://example.com/receipt.jpg",
        "is_billable": True,
        "notes": "Urgent procurement",
        "meta_json": {},
    }
    reimb_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/reimbursements",
        owner_id,
        json=reimb_payload,
    )
    assert reimb_res.status_code == 200, reimb_res.text
    claim = reimb_res.json()
    assert claim["category"] == "TOOLS_MATERIALS"
    assert claim["description"] == "Drill bit set"
    claim_meta = json.loads(claim["meta_json"]) if isinstance(claim["meta_json"], str) else claim["meta_json"]
    assert claim_meta["title"] == "Drill bit set"

    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim['id']}/submit", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/reimbursements/{claim['id']}/approve", owner_id)
    pay_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/reimbursements/{claim['id']}/pay",
        owner_id,
        json={"payment_method": "DIRECT", "payment_reference": "IMPS9988"},
    )
    assert pay_res.status_code == 200, pay_res.text
    assert pay_res.json()["status"] == "PAID"

    # 4. Check list queries include employee_name
    adv_list = (await world.request("GET", f"/api/v1/organizations/{org_id}/advances", owner_id)).json()
    assert any(a["id"] == adv["id"] and a.get("employee_name") == "Ananya Sharma" for a in adv_list)

    loan_list = (await world.request("GET", f"/api/v1/organizations/{org_id}/loans", owner_id)).json()
    assert any(l["id"] == loan["id"] and l.get("employee_name") == "Ananya Sharma" for l in loan_list)

    reimb_list = (await world.request("GET", f"/api/v1/organizations/{org_id}/reimbursements", owner_id)).json()
    assert any(r["id"] == claim["id"] and r.get("employee_name") == "Ananya Sharma" for r in reimb_list)


@pytest.mark.asyncio
async def test_employee_ledger_currency_preservation_aed(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    # Create employee with AED compensation
    emp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json={"name": "Hamad Al-Maktoum", "email": "hamad@example.ae", "joining_date": "2026-01-01", "salary": 15000.0},
    )
    assert emp_res.status_code == 200
    emp_id = emp_res.json()["id"]

    comp_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json={"pay_type": "monthly_salary", "rate_minor": 1500000, "currency": "AED", "effective_from": "2026-01-01"},
    )
    assert comp_res.status_code == 200

    # Disburse AED 1,680 advance
    adv_res = await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json={"advance_type": "SALARY", "amount_minor": 168000, "currency": "AED"},
    )
    assert adv_res.status_code == 200
    adv_id = adv_res.json()["id"]
    disb_res = await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv_id}/disburse", owner_id)
    assert disb_res.status_code == 200

    # Fetch ledger
    ledger_res = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)
    assert ledger_res.status_code == 200
    entries = ledger_res.json()
    assert len(entries) >= 1
    assert entries[0]["currency"] == "AED"


@pytest.mark.asyncio
async def test_payroll_net_pay_does_not_increase_employee_debt_receivable(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    # Employee with AED 1,680 advances
    emp = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees",
        owner_id,
        json={"name": "Zaid Khan", "email": "zaid@example.ae", "joining_date": "2026-01-01", "salary": 4150.0},
    )).json()
    emp_id = emp["id"]
    await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations",
        owner_id,
        json={"pay_type": "monthly_salary", "rate_minor": 415000, "currency": "AED", "effective_from": "2026-01-01"},
    )
    adv = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances",
        owner_id,
        json={"advance_type": "SALARY", "amount_minor": 168000, "currency": "AED", "recovery_method": "DIRECT"},
    )).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv['id']}/disburse", owner_id, json={"disbursed_date": "2026-01-15"})

    # Payroll run paying AED 4,150 net pay (without advance recovery)
    run = (await world.request(
        "POST",
        f"/api/v1/organizations/{org_id}/payroll-runs",
        owner_id,
        json={"title": "Jan 2026", "period_start": "2026-01-01", "period_end": "2026-01-31", "pay_date": "2026-02-01", "currency": "AED"},
    )).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/calculate", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/approve", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/pay", owner_id, json={"paid_date": "2026-02-01"})

    # Fetch ledger and financial summary
    ledger = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)).json()
    summary = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/financial-summary", owner_id)).json()

    # Outstanding debt must remain AED 1,680 (168,000 minor), NOT 5,830!
    assert summary["net_receivable_minor"] == 168000
    latest_entry = ledger[0]  # Reverse chronological
    assert latest_entry["balance_after_minor"] == 168000
    assert latest_entry["entry_type"] == "PAYROLL_NET_PAY"
    assert latest_entry["direction"] == "PAYOUT"

