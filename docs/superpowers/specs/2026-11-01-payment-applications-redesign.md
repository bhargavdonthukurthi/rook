# Subcontractor Payment Applications Redesign Specification

## 1. Executive Summary & Intent
In commercial construction and subcontracting (such as UAE/GCC operations), contractors bill clients through periodic, cumulative **Payment Applications** (Progress Claims).

Currently, the payment application UI in `frontend/src/features/payment-applications/` is an isolated, 2-tab screen (`Application Generator` and `History & Claims`) with hardcoded mock items, hardcoded bank details, raw HTML input forms, and no integration with the rest of the billing and invoice engine.

This redesign brings **100% visual, architectural, and workflow parity with the Invoices module**, while preserving the specialized cumulative Schedule of Values (SOV) math:
1. **Information Architecture & Routing**: Dedicated List (`/payment-applications`), Full-Page Editor (`/payment-applications/new`, `/:id/edit`), and Document Detail (`/payment-applications/:id`) pages.
2. **Continuous Multi-Period Billing UX**: Automatic carry-forward of previous cumulative percentages and amounts from the prior baseline, with a clean 11-column SOV table where only `Current Work Done %` is edited.
3. **Design System & Organization Settings**: Searchable client dropdown with client card, linked project/contract badges, sticky top action bar, and automatic population of bank details and payment terms from organization settings.
4. **Workflow Bridge (Pay App $\to$ Tax Invoice)**: A 1-click conversion action from a certified Payment Application to an official Tax Invoice (`kind: 'invoice'` in `documents`), with bidirectional linking and integration into Accounts Receivable and payments.

---

## 2. Information Architecture & Routing

### Route Structure
```
/payment-applications                  --> PaymentApplicationsListPage
/payment-applications/new              --> PaymentApplicationFormPage
/payment-applications/:id              --> PaymentApplicationDetailPage
/payment-applications/:id/edit         --> PaymentApplicationFormPage
```

### A. List Page (`/payment-applications`)
* **Header Bar**:
  * Title: `"Subcontractor Payment Applications"`
  * Subtitle: `"Track, certify, and bill cumulative progress claims against contract schedules of values."`
  * Action: Primary button `+ New Payment Application` (navigates to `/payment-applications/new`).
* **KPI Metrics Strip**:
  * Total Value of Active Contracts
  * Cumulative Work Claimed to Date
  * Total Retention Withheld
  * Claims Awaiting Certification / Pending Invoicing
* **Filters & Table**:
  * Status tabs: `All`, `Draft`, `Submitted`, `Certified`, `Invoiced`.
  * Search filter by Reference (`NNT/2026/001`), Client Name, or Project Name.
  * Columns:
    * `App #` (e.g. `#03`)
    * `Reference` (e.g. `NNT/2026/003`)
    * `Project` (linked project name)
    * `Client` (client display name)
    * `Issue Date` (formatted localized date)
    * `Claim Amount` (current net claim due with currency)
    * `Status` (StatusBadge: `Draft` [neutral], `Submitted` [brand], `Certified` [success], `Invoiced` [purple])
    * `Actions` (`View`, `Edit`, `PDF`)

### B. Creation & Edit Pages (`/payment-applications/new` & `/:id/edit`)
* Dedicated full-screen `FormPage` layout matching [document-form-page.tsx](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/documents/document-form-page.tsx).
* Sticky top bar with `Discard`, `Save Draft`, `Submit Application`, and `Preview PDF`.
* Support for URL query parameters: `/payment-applications/new?contractId=12&projectId=4`.

### C. Detail View Page (`/payment-applications/:id`)
* Read-only presentation matching [document-page.tsx](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/documents/document-page.tsx).
* Header actions: `Edit`, `Submit`, `Mark Certified`, `Generate Tax Invoice`, `Download PDF`, `Preview PDF`.
* Interactive tab or modal for PDF preview.

---

## 3. Continuous Baseline & Editor UX

### A. Continuous Multi-Period State Machine
When creating a payment application for a Project & Contract:
1. **Sequence Resolution**: The system queries the latest application for that contract.
   * If first claim: `application_number = 1`, `previous_progress_percent = 0%`.
   * If claim $N$: `application_number = N + 1`, `previous_progress_percent = previous.overall_progress_percent`.
2. **Carry-Forward**: All line items from the contract baseline carry forward:
   * Fixed: `Item #`, `Description`, `Qty`, `Unit`, `Unit Price`, `Contract Total`, `Previous %`, `Previous Amount`.
   * Editable: **`Current Work %`** (constrained: $0 \le \text{Current \%} \le 100 - \text{Previous \%}$).
   * Auto-computed: `Overall % = Previous % + Current %`, `Current Amount = Total * Current %`, `Cumulative Amount = Previous Amount + Current Amount`.
3. **Over-claim Prevention**: If any line's `Overall % > 100%`, the input highlights red, displays an inline warning, and disables submission.

### B. Form Sections (Matching Invoice FormPage)
1. **Header & Metadata Panel**:
   * Searchable Client combobox / autocomplete with contact card (billing address, Tax ID/TRN).
   * Project & Contract selector (triggers baseline fetch upon change).
   * Reference (`NNT/2026/003`), Issue Date, Attention, Subject.
   * Retention % (defaults to org/contract default, typically 10.0%).
   * Tax % (defaults to organization VAT rate, typically 5.0%).
   * Currency code (e.g. `AED`, `USD`, `INR`).
2. **Organization Defaults**:
   * Bank wire details (Account Name, IBAN, Bank, Branch) populated dynamically from Organization Settings.
   * Standard payment terms populated from Organization Settings (e.g. Net 30, retention on handover).
3. **Schedule of Values (SOV) Table Widget**:
   * High-density, border-separated 11-column spreadsheet table styled with Rook design tokens.
   * Column headers:
     1. `SN`
     2. `Description`
     3. `Qty`
     4. `Unit`
     5. `Unit Rate`
     6. `Contract Total`
     7. `Prev Work %` (read-only)
     8. `Curr Work %` (interactive input)
     9. `Overall %` (badge)
     10. `Prev Amount`
     11. `Curr Amount`
     12. `Cumulative`
   * Ability to append contract variations / change order lines.
4. **Financial Breakdown Summary Card**:
   * Styled identically to the Invoice totals card:
     * `Contract Total Scope`: $\sum \text{Contract Total}_i$
     * `A | Previous Work Claimed`: $\sum \text{Previous Amount}_i$
     * `B | Current Work Done (Subtotal)`: $\sum \text{Current Amount}_i$
     * `C | Cumulative Work Done`: $A + B$
     * `Less: Retention Withheld (-X%)`: $- (B \times \text{retention\_percent} / 100)$
     * `Net Work Claimed`: $B - \text{Retention}$
     * `Add: VAT / Tax (+Y%)`: $\text{Net} \times \text{tax\_percent} / 100$
     * **`TOTAL CLAIM AMOUNT DUE`**: Large high-emphasis total.

---

## 4. Document Detail View & Lifecycle State Machine

### A. Lifecycle States
```mermaid
stateDiagram-v2
    [*] --> Draft : Create New Claim
    Draft --> Submitted : Submit to Client
    Submitted --> Certified : Client / Engineer Approves
    Certified --> Invoiced : Generate Tax Invoice
    Draft --> Void : Cancel
    Submitted --> Void : Cancel / Reject
```

* **`Draft`**: Editable. User can alter progress percentages, add lines, change metadata.
* **`Submitted`**: Issued to the client. Financial inputs locked. Can be reverted to draft if client requests changes.
* **`Certified`**: Quantity surveyor / client approves the claim. Ready for formal invoicing.
* **`Invoiced`**: Terminal active state. A Tax Invoice has been generated. Both records are bidirectionally linked.
* **`Void`**: Canceled. Contract billed progress is released so items can be re-billed in a replacement claim.

### B. Detail Page Actions
* **`Edit Claim`**: Opens `/payment-applications/:id/edit` (available in `Draft` and `Submitted`).
* **`Submit Application`**: Moves state from `Draft` to `Submitted`.
* **`Mark Certified`**: Opens dialog to confirm certification date and any certified adjustments, moving to `Certified`.
* **`Generate Tax Invoice`**: Active when `Certified` (or `Submitted`), triggers the conversion workflow.
* **`Download PDF` & `Preview PDF`**: Renders high-fidelity letterhead PDF using `renderDocumentPdf`.

---

## 5. The Workflow Bridge: Pay App $\to$ Tax Invoice Conversion

### A. Backend API Contract
```http
POST /api/v1/organizations/{org_id}/payment-applications/{app_id}/convert-to-invoice
```
* **Authorization**: Requires `invoices` module enabled and role in `EDIT_ROLES` or `MANAGE_ROLES`.
* **Payload (Optional overrides)**:
  ```json
  {
    "issue_date": "2026-11-01",
    "due_date": "2026-12-01",
    "reference": "INV-2026-042",
    "notes": "Progress billing per certified claim #03."
  }
  ```
* **Execution Logic**:
  1. Loads `payment_applications` record by `id` and `org_id`.
  2. Ensures status is `submitted` or `certified`.
  3. Generates the next sequential invoice reference if not provided.
  4. Inserts row into `documents`:
     * `kind`: `'invoice'`
     * `client_id`: `pay_app.client_id` (or resolved from client name)
     * `project_id`: `pay_app.project_id`
     * `reference`: `INV-2026-042`
     * `subject`: `f"Progress Claim - {pay_app.project_name} (App #{pay_app.application_number}, Ref: {pay_app.reference})"`
     * `issue_date`: Selected date (defaults to today)
     * `due_date`: Calculated from org default payment terms
     * `items`:
       ```json
       [
         {
           "description": "Progress Claim #03 - Work Completed (Ref: NNT/2026/003)",
           "quantity": 1,
           "unit_price": 40000.0,
           "total": 40000.0
         }
       ]
       ```
     * `retention_percent`: `pay_app.retention_percent`
     * `retention_amount_minor`: `pay_app.retention_amount_minor`
     * `tax_percent`: `pay_app.tax_percent`
     * `tax_amount_minor`: `pay_app.tax_amount_minor`
     * `total_minor`: `pay_app.total_amount_minor`
     * `balance_due_minor`: `pay_app.total_amount_minor`
     * `currency`: `pay_app.currency`
     * `status`: `'approved'` (issued, payable) or `'draft'`
     * `meta_json`:
       ```json
       {
         "payment_application_id": 15,
         "payment_application_ref": "NNT/2026/003"
       }
       ```
  5. Updates `payment_applications`:
     * Sets `status = 'invoiced'`
     * Sets `meta_json.invoice_id = new_invoice.id`
  6. Emits events:
     * `payment_application.invoiced`
     * `document.created`
  7. Returns the created document representation.

### B. Frontend Integration & Bidirectional Linking
* **On Payment Application Detail Page**:
  * If `invoiced`: displays an alert banner:
    `"Tax Invoice INV-2026-042 has been issued for this claim."` with button `[View Invoice →]`.
* **On Invoice Detail Page (`/invoices/:id`)**:
  * In the document header / metadata section:
    `"Generated from Payment Application #03 (NNT/2026/003)"` with button `[View Claim →]`.
* **Payment Settlement**:
  * Client remittances are recorded directly against the generated Tax Invoice in the payments ledger (`PaymentsScreen`). Balance due and revenue tracking update automatically.

---

## 6. Verification & Quality Gates

1. **Automated Unit & Integration Tests**:
   * `backend/tests/test_payment_applications.py`:
     * Test continuous baseline carry-over (App #01 $\to$ #02 $\to$ #03).
     * Test `convert_to_invoice` endpoint: validates minor-unit retention, VAT, and balance due parity.
     * Test tenancy isolation: cross-tenant access rejected with 404.
   * `frontend/src/features/payment-applications/*.test.tsx`:
     * `payment-applications-list.test.tsx`: Renders KPI strip, table rows, and status filters.
     * `payment-application-form.test.tsx`: Tests SOV table entry, live calculation card, and over-claim validation.
     * `payment-application-detail.test.tsx`: Tests status transitions, PDF preview trigger, and "Generate Tax Invoice" action.
2. **Type Safety & Build Verification**:
   * TypeScript compilation check (`pnpm exec tsc --noEmit`).
   * Production build verification (`pnpm build`).
3. **Design System & Accessibility**:
   * Minimum 48x48dp touch targets, semantic color tokens, WCAG 2.1 AA compliant contrast.
