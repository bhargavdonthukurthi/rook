# Subcontractor Cumulative Payment Applications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an end-to-end Cumulative Payment Applications engine with automatic previous progress carry-over, an interactive 11-column spreadsheet editor, and pixel-perfect NNT letterhead PDF generation.

**Architecture:** Extend FastAPI backend with a dedicated `payment_applications` table, automatic baseline carry-over service, and REST endpoints. In the React frontend, introduce the `payment-applications` feature with an 11-column spreadsheet editor, live mathematical summary card, and a branded vector/PDF renderer.

**Tech Stack:** Python FastAPI, Turso libSQL (SQLite), Pydantic v2, React 19, TypeScript, TanStack Query, PDF Document Engine, Vitest, Pytest.

**Spec:** `docs/superpowers/specs/2026-10-30-subcontractor-payment-applications-design.md`

## Global Constraints
- All monetary amounts stored as integer minor units (fils/cents).
- Cumulative invariant: $\text{Previous \%} + \text{Current \%} = \text{Overall \%} \le 100\%$.
- Retention default: 10.0%, deducted from current work done subtotal.
- Tax default: 5.0% UAE VAT, added to net current work done amount.
- Strict ESLint policy (`--max-warnings 0`), no raw form elements violating `local/feature-policy`.

## Review Focus
1. First application vs subsequent applications: Application #01 starts with 0% previous, while Application #02+ accurately pulls cumulative figures from the prior application.
2. Math precision: Rounding errors between line items and summary totals must be zero.
3. Over-claim prevention: Attempting to claim Current % such that Overall % exceeds 100% must trigger immediate UI validation.
4. Multi-page PDF layout: Tables with 10+ lines must page-break gracefully without overlapping letterhead, summary block, or bank details.
5. Organization multi-tenancy: Payment applications must be strictly scoped by `org_id` and `project_id`.

---

### Task 1: Backend Database Migration & Schemas

**Files:**
- Modify: `backend/app/migrations.py`
- Modify: `backend/app/schemas.py`
- Test: `backend/tests/test_schemas.py`

- [ ] **Step 1: Write schemas for Payment Application**
  Add `PaymentApplicationItemPayload` and `PaymentApplicationPayload` to `backend/app/schemas.py`.
- [ ] **Step 2: Add database migration**
  In `backend/app/migrations.py`, add migration creating `payment_applications` table with indexes on `(org_id, project_id, application_number)` and `(org_id, contract_id)`.
- [ ] **Step 3: Run migration tests**
  Execute `pytest backend/tests/test_migrations.py` to verify schema creation.
- [ ] **Step 4: Commit migration & schemas**
  `git commit -m "feat(backend): add payment applications table and schemas"`

---

### Task 2: Backend Domain Logic & Next Baseline Service

**Files:**
- Modify: `backend/app/domain.py`
- Modify: `backend/app/main.py`
- Test: `backend/tests/test_payment_applications.py`

- [ ] **Step 1: Write failing domain tests**
  In `backend/tests/test_payment_applications.py`, test:
  - `get_next_payment_application_baseline`: returns `application_number: 1` and all `previous_progress_percent: 0` for fresh contract.
  - `save_payment_application`: saves App #01 with 50% current progress.
  - `get_next_payment_application_baseline`: now returns `application_number: 2` with `previous_progress_percent: 50.0` and correct previous amounts.
  - Summary totals calculation (Subtotal, 10% Retention, 5% VAT, Total).
- [ ] **Step 2: Implement domain functions in `domain.py`**
  Implement `get_next_payment_application_baseline`, `save_payment_application`, `get_payment_application`, and `list_payment_applications`.
- [ ] **Step 3: Add API routes in `main.py`**
  Expose `GET /organizations/{org_id}/payment-applications`, `GET /organizations/{org_id}/contracts/{contract_id}/payment-applications/next-baseline`, `POST /organizations/{org_id}/payment-applications`.
- [ ] **Step 4: Run tests and ensure 100% pass**
  Run `pytest backend/tests/test_payment_applications.py`.
- [ ] **Step 5: Commit backend domain logic**
  `git commit -m "feat(backend): implement payment applications baseline carry-over and CRUD"`

---

### Task 3: Frontend API Client & Mathematical Domain Engine

**Files:**
- Create: `frontend/src/api/payment-applications.ts`
- Create: `frontend/src/domain/payment-application.ts`
- Test: `frontend/src/domain/payment-application.test.ts`

- [ ] **Step 1: Write domain math unit test**
  Test line-item progress calculation, summary deductions ($A, B, C$, 10% retention, 5% VAT), and baseline carry-over transform in `frontend/src/domain/payment-application.test.ts`.
- [ ] **Step 2: Implement `payment-application.ts` domain utilities**
  Compute current amount, cumulative amount, and summary block safely in minor units.
- [ ] **Step 3: Implement typed API client in `frontend/src/api/payment-applications.ts`**
  Typed methods: `list`, `get`, `nextBaseline`, `create`.
- [ ] **Step 4: Run tests**
  `pnpm vitest run src/domain/payment-application.test.ts`.
- [ ] **Step 5: Commit frontend domain & API**
  `git commit -m "feat(frontend): add payment applications API client and domain math"`

---

### Task 4: High-Fidelity NNT Payment Application PDF Generator

**Files:**
- Create: `frontend/src/features/payment-applications/payment-application-spec.ts`
- Test: `frontend/src/features/payment-applications/payment-application-pdf.test.ts`

- [ ] **Step 1: Write PDF layout test**
  Verify PDF document spec generates the 11-column table, summary box, terms, and bank details.
- [ ] **Step 2: Implement `payment-application-spec.ts`**
  - Letterhead header block (NNT bilingual branding, reference, date, project, subject).
  - 11-column table layout with clean cell borders, right-aligned monetary values, and bold headers.
  - Summary calculation block matching user's image (`A | PREVIOUS`, `B | CURRENT`, `C | CUMMULATIVE`, `SUB TOTAL`, `RETENTION 10%`, `OVERALL`, `VAT 5%`, `TOTAL`).
  - Payment terms (90% within 30 days, 10% retention) and bank transfer details.
- [ ] **Step 3: Run PDF tests**
  `pnpm vitest run src/features/payment-applications/payment-application-pdf.test.ts`.
- [ ] **Step 4: Commit PDF generator**
  `git commit -m "feat(pdf): add high-fidelity 11-column payment application PDF spec"`

---

### Task 5: Interactive 11-Column Spreadsheet UI & Form

**Files:**
- Create: `frontend/src/features/payment-applications/payment-applications-page.tsx`
- Create: `frontend/src/features/payment-applications/payment-applications.css`
- Modify: `frontend/src/app/routes.tsx` (or route configuration)
- Test: `frontend/src/features/payment-applications/payment-applications.test.tsx`

- [ ] **Step 1: Write UI component tests**
  Test rendering of 11-column spreadsheet, changing `Current Work Done %`, live summary calculation update, preview generation, and submitting.
- [ ] **Step 2: Implement `PaymentApplicationsPage`**
  - Contract selector & auto-baseline fetch.
  - 11-column interactive spreadsheet table:
    - Locked: `SN`, `Description`, `Qty`, `Unit Price`, `Total Amount`, `Previous %`, `Previous AED`.
    - Editable: `Current %` `<Input />` with 0-100 boundary validation.
    - Live-computed: `Overall %`, `Current AED`, `Cumulative AED`.
  - Summary card with live updates.
  - Terms & Bank details display.
  - Save, Preview, and Download PDF buttons.
- [ ] **Step 3: Implement CSS in `payment-applications.css`**
  High-density B2B table styling, subtle 1px dividers, sticky headers, responsive layout.
- [ ] **Step 4: Run Vitest, ESLint, and TypeScript checks**
  - `pnpm vitest run src/features/payment-applications/payment-applications.test.tsx`
  - `pnpm lint`
  - `pnpm exec tsc --noEmit`
- [ ] **Step 5: Commit UI and routes**
  `git commit -m "feat(ui): add interactive payment applications spreadsheet and management page"`

---

### Task 6: End-to-End Verification, Merge & Deploy

- [ ] **Step 1: Verify all unit & integration tests**
  - Run full backend tests: `pytest`
  - Run full frontend tests: `pnpm test`
- [ ] **Step 2: Test full build**
  `pnpm build`
- [ ] **Step 3: Push branch, open PR, and squash-merge to `main`**
- [ ] **Step 4: Watch deployment pipeline (~1m 30s) and verify live on production**
