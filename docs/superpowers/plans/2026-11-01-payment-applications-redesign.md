# Subcontractor Payment Applications Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the Subcontractor Payment Applications module into a first-class document experience with dedicated List, Editor, and Detail pages, continuous baseline progression, and 1-click Tax Invoice conversion.

**Architecture:** Split the monolithic two-tab page into standard route-based views (`PaymentApplicationsListPage`, `PaymentApplicationFormPage`, `PaymentApplicationDetailPage`). Add a backend `convert-to-invoice` endpoint adhering to UnitOfWork and audit event patterns, and establish bidirectional linking between Payment Applications and generated Tax Invoices.

**Tech Stack:** Python 3.12, FastAPI, SQLite (Turso client), React 18, TypeScript, React Query, React Router v6, Vitest, Testing Library.

**Spec:** [docs/superpowers/specs/2026-11-01-payment-applications-redesign.md](file:///home/bhargav/Documents/GitHub/rook/docs/superpowers/specs/2026-11-01-payment-applications-redesign.md)

## Global Constraints

* Strict minor-unit integer math for all monetary values (`contract_total_minor`, `previous_work_minor`, `current_work_minor`, `cumulative_work_minor`, `retention_amount_minor`, `overall_current_minor`, `tax_amount_minor`, `total_amount_minor`).
* Zero regressions on existing `documents` table schema and constraints (`kind IN ('quote', 'invoice')`).
* All UI components must use Rook design tokens (`--surface`, `--border`, `--brand`, `--space-*`, `--radius-*`) and WCAG 2.1 AA accessible touch targets (48x48dp minimum).
* No hardcoded organization bank details or demo mock line items; bank transfer instructions and payment terms must populate dynamically from organization defaults.
* Cumulative progress invariant: $0 \le \text{Overall Work \%} \le 100\%$ per line item.

## Review Focus

1. **Over-claim boundary validation**: When an entry's current progress pushes overall progress above 100.0%, the form must immediately flag the row, show an inline alert, and disable submission.
2. **Tenancy isolation during invoice conversion**: A user in Org A cannot convert a Payment Application belonging to Org B, returning HTTP 404.
3. **Double-invoicing prevention**: A Payment Application already marked `invoiced` cannot be converted a second time, returning HTTP 409 or 422.
4. **Retention and Tax calculation parity**: When converting to an invoice, the generated document's `subtotal_minor`, `retention_amount_minor`, `tax_amount_minor`, and `total_minor` must match the Pay App's certified values exactly without penny drift.
5. **Continuous sequence progression**: Opening a new application for a contract with existing claims must automatically load Claim #N+1 and lock previous percentages to Claim #N's cumulative progress.

---

### Task 1: Backend Pay App to Tax Invoice API Endpoint

**Files:**
- Modify: `backend/app/domain.py`
- Modify: `backend/app/main.py`
- Test: `backend/tests/test_payment_applications.py`

**Interfaces:**
- Consumes: `UnitOfWork`, `_stage_document`, `verify_child` from `backend/app/domain.py`
- Produces: `POST /api/v1/organizations/{org_id}/payment-applications/{app_id}/convert-to-invoice`

- [ ] **Step 1: Write the failing backend test**

Add to `backend/tests/test_payment_applications.py`:
```python
@pytest.mark.asyncio
async def test_convert_payment_application_to_invoice(client, org_headers, db, sample_project, sample_contract):
    # 1. Create baseline application
    payload = {
        "project_id": sample_project["id"],
        "contract_id": sample_contract["id"],
        "application_number": 1,
        "reference": "NNT/2026/001",
        "issue_date": "2026-11-01",
        "subject": "Electrical Subcontract Progress Claim #01",
        "client_name": "Test Client LLC",
        "project_name": "Skyline Tower",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "certified",
        "lines": [
            {
                "item_number": "1",
                "description": "Cable tray installation",
                "quantity": 10,
                "unit_of_measure": "M",
                "unit_price_minor": 100000,
                "total_amount_minor": 1000000,
                "previous_progress_percent": 0.0,
                "current_progress_percent": 50.0,
                "overall_progress_percent": 50.0,
                "previous_amount_minor": 0,
                "current_amount_minor": 500000,
                "cumulative_amount_minor": 500000
            }
        ]
    }
    create_res = await client.post(f"/api/v1/organizations/1/payment-applications", json=payload, headers=org_headers)
    assert create_res.status_code == 200
    app_id = create_res.json()["id"]

    # 2. Convert to Tax Invoice
    inv_payload = {
        "kind": "invoice",
        "client_name": "Test Client LLC",
        "project_id": sample_project["id"],
        "reference": "INV-2026-999",
        "issue_date": "2026-11-02",
        "due_date": "2026-12-02",
        "subject": "Progress Claim #01 Invoice",
        "currency": "AED",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "items": [
            {
                "description": "Progress Claim #01 - Cable tray installation",
                "quantity": 1,
                "unit_price": 5000.0,
                "total": 5000.0
            }
        ]
    }
    conv_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert conv_res.status_code == 200
    data = conv_res.json()
    assert data["invoice"]["kind"] == "invoice"
    assert data["invoice"]["total"] > 0
    assert data["payment_application"]["status"] == "invoiced"

    # 3. Double-invoicing must fail
    dup_res = await client.post(f"/api/v1/organizations/1/payment-applications/{app_id}/convert-to-invoice", json=inv_payload, headers=org_headers)
    assert dup_res.status_code in (409, 422)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `PYTHONPATH=backend backend/.venv/bin/pytest backend/tests/test_payment_applications.py::test_convert_payment_application_to_invoice -v`
Expected: FAIL with 404 or 405 Method Not Allowed

- [ ] **Step 3: Implement `convert_payment_application_to_invoice` in `domain.py` and route in `main.py`**

In `backend/app/domain.py`:
```python
async def convert_payment_application_to_invoice(
    db: TursoPipelineClient, org_id: int, user_id: int, app_id: int, payload: DocumentPayload
) -> dict[str, Any]:
    pay_app = await verify_child(db, org_id, "payment_applications", app_id)
    if pay_app.get("status") == "invoiced":
        raise HTTPException(status_code=409, detail="Payment application has already been invoiced")
    if pay_app.get("status") not in ("submitted", "certified"):
        raise HTTPException(status_code=422, detail="Only submitted or certified payment applications can be converted to an invoice")
    if payload.kind != "invoice":
        raise HTTPException(status_code=422, detail="Payload must specify kind='invoice'")

    # Link back to payment application in metadata
    meta = {
        **payload.meta_json,
        "payment_application_id": app_id,
        "payment_application_ref": pay_app.get("reference"),
    }
    payload.meta_json = meta

    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload)
    uow.add(
        "UPDATE payment_applications SET status='invoiced', updated_at=datetime('now') WHERE id=? AND org_id=?",
        [app_id, org_id]
    )
    uow.event(
        "payment_application.invoiced",
        entity_type="payment_applications",
        entity_id=app_id,
        payload={"invoice_reference": payload.reference, "invoice_total": payload.total}
    )
    results = await uow.commit()
    invoice_id = int(results[0].last_insert_id)
    invoice = await verify_child(db, org_id, "documents", invoice_id)
    updated_app = await verify_child(db, org_id, "payment_applications", app_id)
    return {"invoice": invoice, "payment_application": _shape_payment_application(updated_app)}
```

In `backend/app/main.py`:
```python
@app.post("/api/v1/organizations/{org_id}/payment-applications/{app_id}/convert-to-invoice", tags=["workflows"])
async def convert_payment_application(
    org_id: int, app_id: int, payload: DocumentPayload, request: Request,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('invoices',)))
) -> dict[str, Any]:
    return await domain.convert_payment_application_to_invoice(db_for(request), org_id, int(user["id"]), app_id, payload)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `PYTHONPATH=backend backend/.venv/bin/pytest backend/tests/test_payment_applications.py -v`
Expected: PASS (all tests pass)

- [ ] **Step 5: Commit**

```bash
git add backend/app/domain.py backend/app/main.py backend/tests/test_payment_applications.py
git commit -m "feat(backend): add payment application convert-to-invoice endpoint"
```

---

### Task 2: Frontend API Client Methods for Payment Applications

**Files:**
- Modify: `frontend/src/api/payment-applications.ts`
- Test: `frontend/src/features/payment-applications/payment-applications.test.tsx`

**Interfaces:**
- Consumes: `ApiClient`, `RequestContext` from `frontend/src/api/base.ts`
- Produces: `paymentApplicationsApi.convert(api, ctx, appId, payload)`, `paymentApplicationsApi.updateStatus(api, ctx, appId, status)`

- [ ] **Step 1: Write test for API client methods**

Add test in `frontend/src/features/payment-applications/payment-applications.test.tsx`:
```typescript
test("paymentApplicationsApi.convertToInvoice calls convert endpoint with invoice payload", async () => {
  let requestedUrl = "";
  let sentBody: any = null;
  server.use(
    http.post("*/organizations/:org/payment-applications/:appId/convert-to-invoice", async ({ request }) => {
      requestedUrl = request.url;
      sentBody = await request.json();
      return HttpResponse.json({
        invoice: { id: 42, reference: "INV-2026-001", kind: "invoice", total: 37800 },
        payment_application: { id: 1, status: "invoiced" }
      });
    })
  );

  const res = await paymentApplicationsApi.convertToInvoice(mockApi, mockContext, 1, {
    kind: "invoice",
    reference: "INV-2026-001",
    total: 37800
  } as any);

  expect(res.invoice.id).toBe(42);
  expect(res.payment_application.status).toBe("invoiced");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-applications.test.tsx`
Expected: FAIL with `paymentApplicationsApi.convertToInvoice is not a function`

- [ ] **Step 3: Implement `convertToInvoice` and `updateStatus` in `payment-applications.ts`**

In `frontend/src/api/payment-applications.ts`:
```typescript
convertToInvoice: (
  api: ApiClient,
  c: RequestContext,
  appId: number,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ invoice: Record<string, unknown>; payment_application: PaymentApplicationRecord }> =>
  api.post(`${basePath(c)}/${appId}/convert-to-invoice`, payload, { signal }),

updateStatus: (
  api: ApiClient,
  c: RequestContext,
  appId: number,
  status: string,
  signal?: AbortSignal,
): Promise<PaymentApplicationRecord> =>
  api.post(`${basePath(c)}/${appId}/status`, { status }, { signal }),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-applications.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/payment-applications.ts frontend/src/features/payment-applications/payment-applications.test.tsx
git commit -m "feat(frontend): add convertToInvoice and updateStatus to payment-applications api"
```

---

### Task 3: Interactive 11-Column SOV Progress Table & Summary Card Components

**Files:**
- Create: `frontend/src/features/payment-applications/payment-application-table.tsx`
- Create: `frontend/src/features/payment-applications/payment-application-summary-card.tsx`
- Test: `frontend/src/features/payment-applications/payment-application-table.test.tsx`

**Interfaces:**
- Consumes: `PaymentApplicationLine` and `computeLineProgress` from `frontend/src/domain/payment-application.ts`
- Produces: `<PaymentApplicationTable lines={lines} onChange={setLines} currency={currency} readOnly={boolean} />`, `<PaymentApplicationSummaryCard summary={summary} currency={currency} />`

- [ ] **Step 1: Write test for table calculation and summary card rendering**

Create `frontend/src/features/payment-applications/payment-application-table.test.tsx`:
```typescript
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, test, expect, vi } from "vitest";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";

describe("PaymentApplicationTable & SummaryCard", () => {
  const sampleLines = [
    {
      item_number: "1",
      description: "HVAC Ductwork",
      quantity: 100,
      unit_of_measure: "M",
      unit_price_minor: 5000,
      total_amount_minor: 500000,
      previous_progress_percent: 20,
      current_progress_percent: 30,
      overall_progress_percent: 50,
      previous_amount_minor: 100000,
      current_amount_minor: 150000,
      cumulative_amount_minor: 250000,
    }
  ];

  test("renders 11-column table headers and updates current work %", () => {
    const handleChange = vi.fn();
    render(<PaymentApplicationTable lines={sampleLines} onChange={handleChange} currency="AED" readOnly={false} />);

    expect(screen.getByText("HVAC Ductwork")).toBeInTheDocument();
    expect(screen.getByText("20%")).toBeInTheDocument();

    const currInput = screen.getByRole("spinbutton");
    fireEvent.change(currInput, { target: { value: "40" } });
    expect(handleChange).toHaveBeenCalled();
  });

  test("renders summary card breakdown matching spec formulas", () => {
    const summary = {
      contract_total_minor: 500000,
      previous_work_minor: 100000,
      current_work_minor: 150000,
      cumulative_work_minor: 250000,
      retention_amount_minor: 15000,
      overall_current_minor: 135000,
      tax_amount_minor: 6750,
      total_amount_minor: 141750,
      retention_percent: 10,
      tax_percent: 5,
    };
    render(<PaymentApplicationSummaryCard summary={summary} currency="AED" />);

    expect(screen.getByText("AED 5,000.00")).toBeInTheDocument(); // Contract total
    expect(screen.getByText("AED 1,417.50")).toBeInTheDocument(); // Total Due
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-table.test.tsx`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `PaymentApplicationTable` and `PaymentApplicationSummaryCard`**

Write `payment-application-table.tsx` with:
- 11 columns with crisp borders and clean typography.
- Read-only `Previous %` badge.
- Interactive `Current %` numeric input (0 to 100).
- Red warning badge when `overall_progress_percent > 100`.
- Ability to add new custom line item.

Write `payment-application-summary-card.tsx` with:
- Contract Total, Previous Work Done, Current Work Done, Retention Withheld deduction, Net Work, VAT, and large Total Claim Due.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-table.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-table.tsx frontend/src/features/payment-applications/payment-application-summary-card.tsx frontend/src/features/payment-applications/payment-application-table.test.tsx
git commit -m "feat(ui): add 11-column sov table and summary card components"
```

---

### Task 4: Standalone Payment Applications List Page

**Files:**
- Create: `frontend/src/features/payment-applications/payment-applications-list-page.tsx`
- Test: `frontend/src/features/payment-applications/payment-applications-list.test.tsx`

**Interfaces:**
- Consumes: `paymentApplicationsApi.list`
- Produces: `<PaymentApplicationsListPage />` for route `/payment-applications`

- [ ] **Step 1: Write test for List Page rendering, metrics, and filters**

Create `frontend/src/features/payment-applications/payment-applications-list.test.tsx`:
```typescript
import { screen } from "@testing-library/react";
import { test, expect } from "vitest";
import { renderWithProviders } from "../../test/test-utils";
import PaymentApplicationsListPage from "./payment-applications-list-page";

test("renders payment applications list page with metrics and table", async () => {
  renderWithProviders(<PaymentApplicationsListPage />);
  expect(await screen.findByText("Subcontractor Payment Applications")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /\+ New Payment Application/i })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-applications-list.test.tsx`
Expected: FAIL with module not found

- [ ] **Step 3: Implement `PaymentApplicationsListPage`**

In `payment-applications-list-page.tsx`:
- Render `ListPage` layout from `../../layouts`.
- Top metrics cards: Total Contracts Value, Cumulative Work Done, Retention Withheld, Claims Pending.
- Filter tabs: `All`, `Draft`, `Submitted`, `Certified`, `Invoiced`.
- Search field.
- `DataTable` with: App #, Reference, Project, Client, Date, Amount, StatusBadge, and Actions (`View`, `PDF`).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-applications-list.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-applications-list-page.tsx frontend/src/features/payment-applications/payment-applications-list.test.tsx
git commit -m "feat(ui): implement payment applications list page with metrics"
```

---

### Task 5: Full-Page Payment Application Form Editor

**Files:**
- Create: `frontend/src/features/payment-applications/payment-application-form-page.tsx`
- Test: `frontend/src/features/payment-applications/payment-application-form.test.tsx`

**Interfaces:**
- Consumes: `PaymentApplicationTable`, `PaymentApplicationSummaryCard`, `paymentApplicationsApi.create`, `paymentApplicationsApi.nextBaseline`
- Produces: `<PaymentApplicationFormPage />` for `/payment-applications/new` and `/payment-applications/:id/edit`

- [ ] **Step 1: Write test for Form Page editor**

Create `frontend/src/features/payment-applications/payment-application-form.test.tsx`:
```typescript
import { screen, fireEvent } from "@testing-library/react";
import { test, expect } from "vitest";
import { renderWithProviders } from "../../test/test-utils";
import PaymentApplicationFormPage from "./payment-application-form-page";

test("renders full-screen payment application editor with client and project inputs", async () => {
  renderWithProviders(<PaymentApplicationFormPage />);
  expect(await screen.findByText("New Payment Application")).toBeInTheDocument();
  expect(screen.getByLabelText(/Application Reference/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Save as Draft/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Submit Claim/i })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-form.test.tsx`
Expected: FAIL with module not found

- [ ] **Step 3: Implement `PaymentApplicationFormPage`**

In `payment-application-form-page.tsx`:
- Use `FormPage` layout from `../../layouts`.
- Sticky header with Discard, Save Draft, Submit Application, and PDF Preview.
- Client autocomplete dropdown with address and tax ID.
- Project & Contract selector with auto-advancing baseline fetch.
- Organization default bank wire and payment terms.
- Embed `PaymentApplicationTable` and `PaymentApplicationSummaryCard`.
- Form validation preventing over-claims.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-form.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-form-page.tsx frontend/src/features/payment-applications/payment-application-form.test.tsx
git commit -m "feat(ui): implement full-page payment application form editor"
```

---

### Task 6: Payment Application Detail Page & Conversion Dialog

**Files:**
- Create: `frontend/src/features/payment-applications/payment-application-detail-page.tsx`
- Create: `frontend/src/features/payment-applications/convert-invoice-dialog.tsx`
- Test: `frontend/src/features/payment-applications/payment-application-detail.test.tsx`

**Interfaces:**
- Consumes: `paymentApplicationsApi.get`, `paymentApplicationsApi.convertToInvoice`, `renderDocumentPdf`
- Produces: `<PaymentApplicationDetailPage />` for `/payment-applications/:id`

- [ ] **Step 1: Write test for Detail Page and invoice conversion trigger**

Create `frontend/src/features/payment-applications/payment-application-detail.test.tsx`:
```typescript
import { screen } from "@testing-library/react";
import { test, expect } from "vitest";
import { renderWithProviders } from "../../test/test-utils";
import PaymentApplicationDetailPage from "./payment-application-detail-page";

test("renders payment application detail view with Generate Tax Invoice button", async () => {
  renderWithProviders(<PaymentApplicationDetailPage />, {
    route: "/payment-applications/1"
  });
  expect(await screen.findByText(/PAYMENT APPLICATION/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Generate Tax Invoice/i })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-detail.test.tsx`
Expected: FAIL with module not found

- [ ] **Step 3: Implement `PaymentApplicationDetailPage` and `ConvertInvoiceDialog`**

In `convert-invoice-dialog.tsx`:
- Form modal confirming Invoice Reference (auto-suggested), Issue Date, and Due Date.
- On confirm, calls `paymentApplicationsApi.convertToInvoice` and navigates to the created invoice.

In `payment-application-detail-page.tsx`:
- Header with reference badge, status pill (`Draft`, `Submitted`, `Certified`, `Invoiced`).
- Action toolbar: `Edit Claim`, `Mark Certified`, `Generate Tax Invoice`, `PDF Preview`.
- Render read-only client details, 11-column SOV table, summary card, and terms.
- If already invoiced, render linked invoice banner `Linked Tax Invoice: INV-... [View Invoice →]`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test src/features/payment-applications/payment-application-detail.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-detail-page.tsx frontend/src/features/payment-applications/convert-invoice-dialog.tsx frontend/src/features/payment-applications/payment-application-detail.test.tsx
git commit -m "feat(ui): implement payment application detail page and invoice conversion"
```

---

### Task 7: Router Integration & Bidirectional Linking with Invoices

**Files:**
- Modify: `frontend/src/app/router.tsx`
- Modify: `frontend/src/features/documents/document-page.tsx`
- Modify: `frontend/src/features/payment-applications/payment-applications-page.tsx`
- Test: `frontend/src/app/navigation.test.ts`
- Test: `frontend/src/features/documents/documents.test.tsx`

**Interfaces:**
- Consumes: All views created in Tasks 4, 5, 6
- Produces: Complete route hierarchy for `/payment-applications`, `/payment-applications/new`, `/payment-applications/:id`, `/payment-applications/:id/edit`

- [ ] **Step 1: Write test for router paths and bidirectional link in DocumentPage**

Add test to `frontend/src/features/documents/documents.test.tsx`:
```typescript
test("document page displays linked payment application origin badge when meta_json has payment_application_id", async () => {
  // Test invoice with payment_application_id in meta_json
  // Asserts presence of "Generated from Payment Application #X"
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test src/features/documents/documents.test.tsx`
Expected: FAIL

- [ ] **Step 3: Update `router.tsx` and `document-page.tsx`**

In `frontend/src/app/router.tsx`:
```typescript
{
  path: "payment-applications",
  element: <ModuleBoundary module="invoices" />,
  children: [
    {
      index: true,
      lazy: async () => ({
        Component: (await import("../features/payment-applications/payment-applications-list-page")).default,
      }),
    },
    {
      path: "new",
      lazy: async () => ({
        Component: (await import("../features/payment-applications/payment-application-form-page")).default,
      }),
    },
    {
      path: ":appId",
      lazy: async () => ({
        Component: (await import("../features/payment-applications/payment-application-detail-page")).default,
      }),
    },
    {
      path: ":appId/edit",
      lazy: async () => ({
        Component: (await import("../features/payment-applications/payment-application-form-page")).default,
      }),
    },
  ],
}
```

In `frontend/src/features/documents/document-page.tsx`:
- Add origin badge when `doc.meta_json?.payment_application_id` is present:
  `"Generated from Payment Application"` linking to `/payment-applications/${doc.meta_json.payment_application_id}`.

- [ ] **Step 4: Run test suite to verify full integration passes**

Run:
```bash
cd frontend && pnpm test src/features/payment-applications/
cd frontend && pnpm test src/app/navigation.test.ts
cd frontend && pnpm test src/features/documents/
```
Expected: PASS across all test suites

- [ ] **Step 5: Run TypeScript compilation and build check**

Run: `cd frontend && pnpm exec tsc --noEmit && pnpm build`
Expected: SUCCESS with zero warnings/errors

- [ ] **Step 6: Commit**

```bash
git add frontend/src/app/router.tsx frontend/src/features/documents/document-page.tsx frontend/src/features/payment-applications/
git commit -m "feat(routes): register payment applications routes and bidirectional invoice linking"
```
