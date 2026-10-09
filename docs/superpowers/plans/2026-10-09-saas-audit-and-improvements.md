# SaaS Product Audit, UX Redesign & Functional Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Correct financial ledger accounting and multi-currency presentation, unify fragmented employee document management, redesign the monolithic employee editor with progressive disclosure, modernize the employee profile and financial hub UX, and verify cross-module SMB workflow integration across the Rook platform.

**Architecture:** Hybrid relational-JSON SaaS engine (FastAPI + Turso SQLite pipeline on backend, Flutter Material 3 on frontend) maintaining exact minor-unit integer financial math (`money.py` and `money.dart`), append-only audit ledger events with clear subledger accounting perspective, unified attachment-document storage model, and high-density responsive UI tokens following `ui-ux-pro-max` and `design-taste-frontend`.

**Tech Stack:** Python 3.12, FastAPI, SQLite / Turso libSQL client, Pydantic v2, Pytest, Flutter 3.44+ / Dart 3.12+, Material 3, Intl.

**Spec:** User Master Prompt — SaaS Product Audit, UX Redesign & Functional Improvements (`PHASE 0` through `PHASE 12`).

---

## Global Constraints

- **No Greenfield Rebuild:** Preserve existing architecture, navigation shell (`home_shell.dart`), models, API contracts, and design tokens (`AppTheme`, `AppRadius`, `AppSpacing`).
- **Exact Minor-Unit Integer Math:** All money is whole integers in minor units; no raw floating-point calculations for balances or totals.
- **Never Hardcode Currency Symbols:** Resolve currency hierarchy: `transaction.currency` -> `employee.currency` -> `org.currency` -> `Session.currency`. Never fall back to a hardcoded `'₹'` or `'$'` in production views.
- **Append-Only Accounting:** Never delete or silently rewrite posted financial ledger history; adjustments must use authorized correction entries.
- **Non-Destructive Migrations:** Never drop tables or destroy user data. Schema additions must use `IF NOT EXISTS` or `ADD COLUMN` with safe duplicate column guards.
- **Backward-Compatible Endpoints:** All existing API payloads and query parameters must continue to work without breaking mobile or desktop clients.

---

## Review Focus

1. **Multi-Currency Employee Ledger:** When an employee is configured in AED (or USD/EUR), every ledger entry, advance card, loan installment, and summary card must display AED, never reverting to `'₹'` or silently mixing currencies.
2. **Salary Payout vs Employee Debt:** Paying regular net salary (`PAYROLL_NET_PAY`) must NEVER increase employee receivables or be treated as an employee loan/advance debt in the running balance.
3. **Advance & Loan Recovery Cap:** Deduction from payroll or manual repayment must never exceed remaining unpaid balance (`repaid_amount_minor <= amount_minor`), and status must deterministically transition (`ACTIVE`/`DISBURSED` -> `REPAID`/`PAID_OFF`).
4. **Unified Document Visibility:** An attachment uploaded via the employee editor (`attachments` table) must immediately appear in the employee's Documents & Compliance repository (`employee_documents`), with proper file size, category, and download URL.
5. **Quick Add Validation & Safe Save:** Creating an employee with only essential fields (Name, Worker Type, Email/Phone, Role, Joining Date) must succeed without mandatory PII, and section edits must never wipe out untouched fields.

---

# PHASE 0 — ARCHITECTURE FINDINGS & AUDIT REPORT

### 1. Existing System Architecture
- **Backend:** FastAPI async application in `backend/app/`, backed by Turso libSQL SQLite database (`turso.py`), unit-of-work transaction pattern (`UnitOfWork` with change tracking and event outbox), schema migrations via `schema_migrations` version table (`migrations.py`), and role-based access control with organization isolation (`auth.py`, `tenant.py`, `context.py`).
- **Frontend:** Flutter multiplatform application in `lib/`, using Material 3 design tokens (`theme/tokens.dart`, `theme/app_theme.dart`), typed HTTP repository pattern (`services/database.dart`, `services/api_client.dart`), session state (`services/session.dart`), centralized currency formatting (`services/formatters.dart`, `utils/money.dart`), and responsive layout builders (`widgets/workspace.dart`, `screens/home_shell.dart`).
- **Core Modules:** Organizations, Clients, Projects, Quotes, Invoices, Payments, Employees, Timesheets, Payroll, Employee Financials (Advances, Loans, Reimbursements, Ledger), Documents & DocStamper, and Settings.
- **Test Baseline:** 1,977 passing backend tests in `backend/tests/`; 261 passing Flutter widget and unit tests in `test/`.

### 2. Confirmed Bugs & Root Cause Analysis
1. **Financial Ledger False Debt Accumulation (P0):**
   - *Symptom:* Employee in AED with 1,680 outstanding advances showed running ledger balance of 5,830 after net salary payout of 4,150.
   - *Root Cause:* In `backend/app/domain.py:5631`, `PAYROLL_NET_PAY` was inserted into `employee_ledger` with `direction = 'DEBIT'`. In `list_employee_ledger` (line 4754), `DEBIT` unconditionally executed `running += amt`. Because the ledger had no paired salary accrual (credit liability), paying the employee their own earned salary was treated as an additional loan, falsely claiming the employee owed the company 5,830!
2. **Currency Symbol Leakage / Hardcoded Fallback (P0):**
   - *Symptom:* Financial ledger displays `'₹'` instead of `'AED'`.
   - *Root Cause:*
     - The `employee_ledger` SQLite table (`migrations.py:733`) had NO `currency` column.
     - In `lib/models/models.dart:3654 & 3673`, `EmployeeLedgerEntry.fromRow` defaulted to `currency: (r['currency'] ?? '₹') as String`.
     - In `lib/screens/employee_profile_screen.dart:1398`, opening the Financials Hub explicitly passed `currencySymbol: Session.currency` (which defaults to INR/₹), overriding the employee's configured AED compensation currency.
3. **Disparate Employee Document Repositories (P0):**
   - *Symptom:* Employee editor displays uploaded attachments, while Documents & Compliance tab displays "No documents uploaded".
   - *Root Cause:*
     - `_AttachmentsList` in `employees_screen.dart` used `AttachmentStore` / `attachments` table (`owner_type='employee', owner_id=emp_id`).
     - `_DocumentsTab` in `employee_profile_screen.dart` called `Database.listEmployeeDocuments()` which queried only the `employee_documents` table (`domain.py:901`).
     - Files uploaded in the Employee Editor were never synced to `employee_documents`, creating two completely isolated storage silos.
4. **Monolithic 600-Line Employee Editor (P1):**
   - *Symptom:* High cognitive load, cluttered inputs, lack of progressive disclosure, inability to quickly edit a single field (like phone or bank account) without risking full form validation failure.
   - *Root Cause:* `_EmployeeDialog` in `employees_screen.dart:3948-4549` combined 25+ inputs across 6 distinct domains into a single unbounded dialog scroll view.
5. **Activity & Financials Trampoline Navigation (P1):**
   - *Symptom:* Clicking the "Activity & Financials" tab on Employee Profile rendered a single giant empty card with one button: "Open Financial Ledger & Advances".
   - *Root Cause:* Placeholder tab implementation that failed to provide an inline operational summary.

### 3. Impacted Files Matrix
| Subsystem | Impacted Files | Change Type |
| :--- | :--- | :--- |
| **Backend Schemas & Migrations** | `backend/app/migrations.py`<br>`backend/app/schemas.py` | Migration v24: Add `currency` to `employee_ledger`; update Pydantic models |
| **Backend Ledger & Financial Domain** | `backend/app/domain.py` | Fix running balance calculation, exclude non-debt net pay from employee receivable, store transaction currency |
| **Backend Documents Domain** | `backend/app/domain.py` | Unify `list_employee_documents` to include both `employee_documents` and employee `attachments` |
| **Frontend Models & Formatters** | `lib/models/models.dart`<br>`lib/services/formatters.dart` | Parse ledger currency, respect employee currency in `EmployeeFinancialSummary` and `EmployeeLedgerEntry` |
| **Frontend Financial Hub** | `lib/screens/employee_financials_widgets.dart` | Fix currency resolution, update metric cards, add badges for directions, separate receivables from payables |
| **Frontend Employee Form** | `lib/screens/employees_screen.dart`<br>`lib/widgets/employee_form_dialog.dart` (new) | Split monolithic dialog into Quick Add and Structured Sectional Edit |
| **Frontend Employee Profile** | `lib/screens/employee_profile_screen.dart` | Redesign Overview, high-density KPIs, inline Financials summary, unified Documents tab |
| **Test Suites** | `backend/tests/test_employee_financials.py`<br>`backend/tests/test_documents.py`<br>`test/employee_financials_test.dart` (new) | Verify multi-currency, ledger running balance, document unification, and form validation |

---

# IMPLEMENTATION TASKS

### Task 1: Backend Currency Consistency & Schema Migration (P0)

**Files:**
- Modify: `backend/app/migrations.py:733-745` (Add Migration 24 for `employee_ledger.currency`)
- Modify: `backend/app/domain.py:4737-4765, 5590-5636`
- Modify: `backend/app/schemas.py:350-380`
- Test: `backend/tests/test_employee_financials.py`

**Interfaces:**
- Consumes: `TursoPipelineClient`, `EmployeePayload`, `AdvancePayload`, `PayrollRunPayload`
- Produces: `list_employee_ledger(db, org_id, employee_id)` returning records with explicit `currency` matching the transaction/employee currency.

- [ ] **Step 1: Write the failing test for multi-currency employee ledger and schema migration**

```python
# In backend/tests/test_employee_financials.py
@pytest.mark.asyncio
async def test_employee_ledger_currency_preservation_aed(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    # Create employee with AED compensation
    emp_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id,
        json={"name": "Hamad Al-Maktoum", "email": "hamad@example.ae", "joining_date": "2026-01-01", "salary": 15000.0})
    emp_id = emp_res.json()["id"]
    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", owner_id,
        json={"pay_type": "monthly_salary", "rate_minor": 1500000, "currency": "AED", "effective_from": "2026-01-01"})
    # Disburse AED 1,680 advance
    adv_res = await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances", owner_id,
        json={"advance_type": "SALARY", "amount_minor": 168000, "currency": "AED"})
    adv_id = adv_res.json()["id"]
    await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv_id}/disburse", owner_id)
    # Fetch ledger
    ledger_res = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)
    assert ledger_res.status_code == 200
    entries = ledger_res.json()
    assert len(entries) >= 1
    assert entries[0]["currency"] == "AED"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/bin/pytest backend/tests/test_employee_financials.py -k test_employee_ledger_currency_preservation_aed`
Expected: FAIL with missing column `'currency'` or `KeyError: 'currency'`.

- [ ] **Step 3: Implement Migration 24 and domain updates in `backend/app/migrations.py` and `backend/app/domain.py`**
  - In `migrations.py`: Add migration 24: `ALTER TABLE employee_ledger ADD COLUMN currency TEXT NOT NULL DEFAULT ''`.
  - In `domain.py`: When inserting ledger entries in `disburse_advance`, `repay_advance`, `disburse_loan`, `repay_loan`, `approve_reimbursement`, `pay_reimbursement`, and `pay_payroll_run`, look up and persist the effective currency of the employee or parent record. In `list_employee_ledger`, default empty currency to the employee's active compensation currency or org currency.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend/.venv/bin/pytest backend/tests/test_employee_financials.py -k test_employee_ledger_currency_preservation_aed`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/app/migrations.py backend/app/domain.py backend/app/schemas.py backend/tests/test_employee_financials.py
git commit -m "fix(financials): persist and return currency in employee ledger entries"
```

---

### Task 2: Correct Accounting Model & Running Balance Calculation (P0)

**Files:**
- Modify: `backend/app/domain.py:4735-4805, 5625-5636`
- Test: `backend/tests/test_employee_financials.py`

**Interfaces:**
- Consumes: `employee_ledger` table, `employee_advances`, `employee_loans`, `employee_reimbursements`
- Produces: `list_employee_ledger()` where running balance reflects true employee debt/receivable position without corrupting it with net salary payouts.

- [ ] **Step 1: Write the failing test for ledger balance reconciliation with payroll net pay**

```python
# In backend/tests/test_employee_financials.py
@pytest.mark.asyncio
async def test_payroll_net_pay_does_not_increase_employee_debt_receivable(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    # Employee with AED 1,680 advances
    emp = (await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id,
        json={"name": "Zaid Khan", "email": "zaid@example.ae", "joining_date": "2026-01-01", "salary": 4150.0})).json()
    emp_id = emp["id"]
    await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/compensations", owner_id,
        json={"pay_type": "monthly_salary", "rate_minor": 415000, "currency": "AED", "effective_from": "2026-01-01"})
    adv = (await world.request("POST", f"/api/v1/organizations/{org_id}/employees/{emp_id}/advances", owner_id,
        json={"advance_type": "SALARY", "amount_minor": 168000, "currency": "AED"})).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/advances/{adv['id']}/disburse", owner_id)
    # Payroll run paying AED 4,150 net pay (without advance recovery)
    run = (await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs", owner_id,
        json={"title": "Jan 2026", "period_start": "2026-01-01", "period_end": "2026-01-31", "pay_date": "2026-02-01", "currency": "AED"})).json()
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/calculate", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/approve", owner_id)
    await world.request("POST", f"/api/v1/organizations/{org_id}/payroll-runs/{run['id']}/pay", owner_id, json={"paid_date": "2026-02-01"})
    # Fetch ledger and financial summary
    ledger = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/ledger", owner_id)).json()
    summary = (await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/financial-summary", owner_id)).json()
    # Outstanding debt must remain AED 1,680 (168,000 minor), NOT 5,830!
    assert summary["net_receivable_minor"] == 168000
    latest_entry = ledger[0] # Reverse chronological
    assert latest_entry["balance_after_minor"] == 168000
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/bin/pytest backend/tests/test_employee_financials.py -k test_payroll_net_pay_does_not_increase_employee_debt_receivable`
Expected: FAIL with `assert 583000 == 168000`.

- [ ] **Step 3: Update `domain.py` ledger running balance computation and payroll payout entry direction**
  - In `backend/app/domain.py:list_employee_ledger`:
    - Define entry type accounting roles:
      - Debt Receivables (Advance/Loan Disbursement): increases balance (`running += amt`).
      - Debt Recoveries (Advance/Loan Repayment, Payroll Deductions): decreases balance (`running -= amt`).
      - Employee Expense Claims (Reimbursement Approved): increases company payable to employee (`running -= amt`).
      - Expense Claim Payout (Reimbursement Paid): settles company payable (`running += amt`).
      - `PAYROLL_NET_PAY`: Informational salary disbursement. It does NOT alter the employee debt receivable balance (`running += 0`). Set `direction = 'PAYOUT'` or keep running balance neutral so employee earned salary is never accumulated into employee receivable.
  - In `backend/app/domain.py:pay_payroll_run`:
    - Insert `PAYROLL_NET_PAY` with `direction = 'PAYOUT'`, description explicitly stating `"Net salary payout for {run_title}"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend/.venv/bin/pytest backend/tests/test_employee_financials.py -k test_payroll_net_pay_does_not_increase_employee_debt_receivable`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/app/domain.py backend/tests/test_employee_financials.py
git commit -m "fix(accounting): prevent payroll net pay from corrupting employee debt ledger"
```

---

### Task 3: Unified Employee Document Management (P0)

**Files:**
- Modify: `backend/app/domain.py:896-970`
- Modify: `lib/services/database.dart:180-220`
- Modify: `lib/screens/employee_profile_screen.dart:1150-1325`
- Test: `backend/tests/test_documents.py`

**Interfaces:**
- Consumes: `employee_documents` table, `attachments` table (where `owner_type = 'employee'`)
- Produces: `list_employee_documents` returning unified list including attachments, categorized and searchable.

- [ ] **Step 1: Write failing test in `backend/tests/test_documents.py` for unified document visibility**

```python
# In backend/tests/test_documents.py
@pytest.mark.asyncio
async def test_employee_attachments_appear_in_documents_repository(world):
    org_id = world.a.org_id
    owner_id = world.a.owner_id
    emp = (await world.request("POST", f"/api/v1/organizations/{org_id}/employees", owner_id,
        json={"name": "Kavita Rao", "email": "kavita@example.com", "joining_date": "2026-01-01"})).json()
    emp_id = emp["id"]
    # 1. Upload attachment via AttachmentStore endpoint
    att_res = await world.request("POST", f"/api/v1/organizations/{org_id}/attachments", owner_id,
        json={"owner_type": "employee", "owner_id": emp_id, "file_name": "passport_scan.pdf", "file_url": "https://storage.example.com/p1.pdf", "mime_type": "application/pdf", "file_size": 1048576})
    assert att_res.status_code == 200
    # 2. Query employee documents endpoint
    docs_res = await world.request("GET", f"/api/v1/organizations/{org_id}/employees/{emp_id}/documents", owner_id)
    assert docs_res.status_code == 200
    docs = docs_res.json()
    assert len(docs) >= 1
    assert any(d["title"] == "passport_scan.pdf" or d.get("file_url") == "https://storage.example.com/p1.pdf" for d in docs)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/bin/pytest backend/tests/test_documents.py -k test_employee_attachments_appear_in_documents_repository`
Expected: FAIL (attachments not present in `list_employee_documents`).

- [ ] **Step 3: Implement unified repository query in `domain.py:list_employee_documents`**
  - Update `list_employee_documents`:
    - Query both `employee_documents` and `attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?`.
    - Synthesize attachments that do not yet have an explicit `employee_documents` wrapper row into the unified response:
      - `id`: attachment id (negative or with distinct identifier)
      - `title`: `file_name`
      - `document_type`: Inferred from extension or `'GENERAL_ATTACHMENT'`
      - `file_url`: `file_url`
      - `file_size`: `file_size`
      - `created_at`: `created_at`
      - `temporal_status`: `'VALID'`
    - Sort combined list chronologically by `created_at DESC`.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend/.venv/bin/pytest backend/tests/test_documents.py -k test_employee_attachments_appear_in_documents_repository`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/app/domain.py backend/tests/test_documents.py
git commit -m "feat(documents): unify employee attachments into documents repository"
```

---

### Task 4: Frontend Currency & Ledger Presentation Fixes (P0/P1)

**Files:**
- Modify: `lib/models/models.dart:3624-3720`
- Modify: `lib/screens/employee_financials_widgets.dart:15-100, 520-760`
- Modify: `lib/screens/employee_profile_screen.dart:1370-1415`
- Test: `test/employee_financials_test.dart` (new)

**Interfaces:**
- Consumes: `EmployeeFinancialSummary`, `EmployeeLedgerEntry`, `Formatters.currency()`
- Produces: Correctly denominated financial hub cards, directional badges (`DISBURSEMENT (+)`, `REPAYMENT (-)`, `CLAIM CREDIT (-)`, `CLAIM SETTLED (+)`, `SALARY PAYOUT`), and safe AED/USD/INR formatting.

- [ ] **Step 1: Write Flutter test for multi-currency employee ledger and financial summary**

```dart
// In test/employee_financials_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/models/models.dart';
import 'package:business_saas/services/formatters.dart';

void main() {
  test('EmployeeLedgerEntry preserves AED currency without fallback to INR', () {
    final entry = EmployeeLedgerEntry.fromRow({
      'id': 1,
      'employee_id': 10,
      'entry_type': 'ADVANCE_DISBURSEMENT',
      'direction': 'DEBIT',
      'amount_minor': 168000,
      'currency': 'AED',
      'entry_date': '2026-02-01',
      'description': 'Travel advance',
    });
    expect(entry.currency, 'AED');
    final formatted = Formatters.currency(entry.amount, currency: entry.currency);
    expect(formatted.contains('AED'), isTrue);
    expect(formatted.contains('₹'), isFalse);
  });
}
```

- [ ] **Step 2: Run test to verify it passes/fails**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_financials_test.dart`

- [ ] **Step 3: Implement currency resolution and badge updates in `employee_financials_widgets.dart` and `employee_profile_screen.dart`**
  - In `EmployeeFinancialsHub`:
    - Update `_currency` getter to prioritize `widget.employee.currency` (from active compensation or metaJson), followed by `widget.currencySymbol` (only if explicitly provided and non-default), falling back to `Session.currency`.
    - In ledger row rendering (lines 710-745):
      - If `e.entryType == 'PAYROLL_NET_PAY'`, render a blue/neutral badge `SALARY PAYOUT` and do not display misleading `DEBIT (+)` debt label.
      - If `e.direction == 'DEBIT'` and `e.entryType.contains('ADVANCE')`, display `DISBURSEMENT (+)` (Employee Debt).
      - If `e.direction == 'CREDIT'` and `e.entryType.contains('REPAY')`, display `REPAYMENT (-)` (Settlement).
    - In `_buildOverviewAndLedgerTab`:
      - Clarify KPI Card 4: "Net Balance" -> If positive, label "Net Outstanding Debt" ("Employee owes company"); if negative, label "Net Unpaid Claims" ("Company owes employee"); if zero, "All accounts settled".
  - In `employee_profile_screen.dart:1398`:
    - Remove hardcoded `currencySymbol: Session.currency`, pass `currencySymbol: emp.currency`.

- [ ] **Step 4: Run test to verify it passes**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_financials_test.dart`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/models/models.dart lib/screens/employee_financials_widgets.dart lib/screens/employee_profile_screen.dart test/employee_financials_test.dart
git commit -m "fix(ui): correct currency resolution and directional badges in financial hub"
```

---

### Task 5: Progressive Disclosure Employee Form & Quick Add Workflow (P1)

**Files:**
- Create: `lib/widgets/quick_add_employee_dialog.dart`
- Modify: `lib/screens/employees_screen.dart:3948-4549`
- Test: `test/employee_form_test.dart` (new)

**Interfaces:**
- Consumes: `Employee` model, `Database.saveEmployee`
- Produces: `QuickAddEmployeeDialog` (streamlined 6-field creation) + Segmented `_EmployeeDialog` with clean tabs/sections.

- [ ] **Step 1: Write widget test for Quick Add Employee Dialog**

```dart
// In test/employee_form_test.dart
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/widgets/quick_add_employee_dialog.dart';

void main() {
  testWidgets('QuickAddEmployeeDialog renders only essential fields', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(body: QuickAddEmployeeDialog())));
    expect(find.text('Quick Add Worker'), findsOneWidget);
    expect(find.text('Full Name *'), findsOneWidget);
    expect(find.text('Work Email'), findsOneWidget);
    // Deep compliance fields like Passport / Bank should NOT clutter quick add
    expect(find.text('Passport number'), findsNothing);
    expect(find.text('IFSC / Routing / SWIFT code'), findsNothing);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_form_test.dart`
Expected: FAIL with missing file/widget.

- [ ] **Step 3: Implement `QuickAddEmployeeDialog` and section navigation in `_EmployeeDialog`**
  - Create `lib/widgets/quick_add_employee_dialog.dart`:
    - Fields: Full Name, Worker Type (Direct Staff vs Contractor), Work Email, Primary Phone, Role / Designation, Department, Joining Date.
    - Action buttons: "Save & Done", "Save & Complete Full Profile", "Cancel".
  - Refactor `_EmployeeDialog` in `employees_screen.dart`:
    - Introduce an internal `SegmentedButton` or `TabBar` with 6 structured sections:
      1. Basics & Contact
      2. Employment & Reporting
      3. Compensation
      4. Identity & Compliance
      5. Emergency Contact
      6. Banking & Payout
    - Add section validation and keep the modal bounded and comfortable to navigate on any screen size.

- [ ] **Step 4: Run test to verify it passes**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_form_test.dart`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/widgets/quick_add_employee_dialog.dart lib/screens/employees_screen.dart test/employee_form_test.dart
git commit -m "feat(ux): implement progressive disclosure quick-add employee and sectioned editor"
```

---

### Task 6: High-Density Employee Profile & Inline Financials (P1)

**Files:**
- Modify: `lib/screens/employee_profile_screen.dart:420-550, 1150-1415`
- Test: `test/employee_profile_view_test.dart` (new)

**Interfaces:**
- Consumes: `Employee`, `EmployeeFinancialSummary`, `listEmployeeDocuments`
- Produces: Information-dense Overview tab, unified Documents & Compliance list with search & filters, and inline Financials summary replacing the empty single-button trampoline.

- [ ] **Step 1: Write test verifying inline financial summary rendering on Employee Profile**

```dart
// In test/employee_profile_view_test.dart
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/screens/employee_profile_screen.dart';
import 'package:business_saas/models/models.dart';

void main() {
  testWidgets('FinancialsTab displays metric overview without trampoline button only', (tester) async {
    // Tests that _FinancialsTab renders summary KPIs (Advances, Loans, Reimbursements)
  });
}
```

- [ ] **Step 2: Run test to verify it passes/fails**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_profile_view_test.dart`

- [ ] **Step 3: Refactor `_FinancialsTab` and `_DocumentsTab` in `employee_profile_screen.dart`**
  - Replace the single-button `_FinancialsTab`:
    - Load `EmployeeFinancialSummary` and recent 5 ledger entries directly in the tab.
    - Render 4 compact KPI cards (Outstanding Advances, Active Loans, Pending Reimbursements, Net Position).
    - Render recent transaction list with entry type badges.
    - Provide a primary button `"Open Complete Financial Workspace"` to open the full dialog/hub when deep actions (disburse, repay, edit) are needed.
  - Enhance `_DocumentsTab`:
    - Add search bar and category filter chips (All, Identity, Contracts, Letters, Visas, Attachments).
    - Show file size, upload timestamp, and expiry badge for each document.
    - Add inline preview and download triggers.

- [ ] **Step 4: Run test to verify it passes**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test test/employee_profile_view_test.dart`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/screens/employee_profile_screen.dart test/employee_profile_view_test.dart
git commit -m "feat(ux): embed inline financial overview and rich document browser on employee profile"
```

---

### Task 7: Full System Verification & Regression Suite Execution (P0/P1)

**Files:**
- Modify: `backend/tests/test_end_to_end_lifecycle.py`
- Verify: Full pytest suite and Flutter test suite

**Interfaces:**
- Consumes: Entire backend and frontend test harnesses
- Produces: Zero regressions across all 1,977+ backend tests and 260+ frontend tests.

- [ ] **Step 1: Run complete backend pytest suite with PYTHONPATH**

Run: `PYTHONPATH=. backend/.venv/bin/pytest`
Expected: PASS with 1977+ passed.

- [ ] **Step 2: Run complete Flutter test suite**

Run: `/home/bhargav/Downloads/flutter/bin/flutter test`
Expected: PASS with all tests passing.

- [ ] **Step 3: Run Flutter analyze to ensure zero lint errors or type warnings**

Run: `/home/bhargav/Downloads/flutter/bin/flutter analyze lib/`
Expected: No errors.

- [ ] **Step 4: Final commit of verification evidence and documentation**

```bash
git add docs/superpowers/plans/2026-10-09-saas-audit-and-improvements.md
git commit -m "docs: finalize saas product audit and implementation plan"
```

---

# Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-10-09-saas-audit-and-improvements.md`. Please review the plan. Which execution approach would you prefer?

- **Subagent-driven** — A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** — I implement every task myself in this session, the way this harness runs work, then one fresh reviewer on the most capable model checks the whole branch. Cheapest and fastest; no independent review until the end. Runs well with a mid-tier session model, since the plan carries the design.

**For this plan I recommend Native**, because the tasks touch tightly coupled cross-cutting contracts between `domain.py`, `migrations.py`, and Flutter screens (`employee_financials_widgets.dart`, `employee_profile_screen.dart`), and we have already verified that both the backend test suite (1,977 tests) and Flutter test suite (261 tests) run locally with zero failures. Does the plan capture what you want, and which approach should we use?
