# Subcontractor Cumulative Payment Applications Specification

## 1. Executive Summary & Intent
In commercial construction and MEP subcontracting (such as UAE / GCC operations), contractors are paid through periodic **Progress Claims** / **Interim Payment Applications** rather than direct one-off invoices. 

This feature implements an end-to-end **Payment Application Engine** for SoloHQ that supports:
1. **Cumulative Lifecycle ("Every time it will get updated")**:
   - When generating **Payment Application #01**, the previous work done starts at 0%.
   - For **Payment Application #02**, all previous cumulative amounts and percentages automatically prefill the **PREVIOUS** columns.
   - The user only inputs the new **CURRENT WORK DONE %** for the billing period.
   - All subsequent columns (`OVERALL WORK DONE %`, `PREVIOUS (AED)`, `CURRENT (AED)`, `CUMMULATIVE (AED)`) and summary totals recalculate in real-time.
2. **Standard Subcontractor Layout**:
   - Replicates the exact 11-column Schedule of Values (SOV) / BOQ spreadsheet table matching the user's NNT format.
   - Standard summary calculation block:
     - `A | PREVIOUS WORK DONE AMOUNT`
     - `B | CURRENT WORK DONE AMOUNT`
     - `C | CUMMULATIVE WORK DONE AMOUNT`
     - `SUB TOTAL OF CURRENT MONTH`
     - `RETENTION 10%` (deducted from current work)
     - `OVERALL AMOUNT OF CURRENT MONTH`
     - `VAT 5%`
     - `TOTAL AMOUNT DUE`
3. **High-Fidelity PDF Document Rendering**:
   - Produces the official company letterhead document with reference (`NNT/2026/008`), title (`PAYMENT APPLICATION#01`), project details, 11-column table, summary block, payment terms (90% within 30 days, 10% retention), and bank wire details.

---

## 2. Mathematical Model & Calculation Invariants

All calculations follow deterministic integer minor-unit math (e.g. fils for AED, cents for USD) to guarantee penny-perfect ledger balancing.

### A. Line Item Level
For each Bill of Quantities (BOQ) / SOV item $i$:
* $\text{Total Amount}_i = \text{Quantity}_i \times \text{Unit Price}_i$
* $\text{Overall Progress \%}_i = \text{Previous Progress \%}_i + \text{Current Progress \%}_i$ (constrained: $0 \le \text{Overall \%} \le 100\%$)
* $\text{Previous Amount}_i = \text{Total Amount}_i \times \frac{\text{Previous Progress \%}_i}{100}$
* $\text{Current Amount}_i = \text{Total Amount}_i \times \frac{\text{Current Progress \%}_i}{100}$
* $\text{Cumulative Amount}_i = \text{Previous Amount}_i + \text{Current Amount}_i$

### B. Summary Level
* **Contract Total**: $\sum \text{Total Amount}_i$
* **A | Previous Work Done Amount**: $\sum \text{Previous Amount}_i$
* **B | Current Work Done Amount**: $\sum \text{Current Amount}_i$
* **C | Cumulative Work Done Amount**: $A + B$
* **Sub Total of Current Month**: $B$
* **Retention Deduction**: $B \times \frac{\text{Retention \%}}{100}$ (default $10.0\%$)
* **Overall Amount of Current Month**: $B - \text{Retention Deduction}$
* **VAT / Tax**: $\text{Overall Amount} \times \frac{\text{Tax \%}}{100}$ (default $5.0\%$)
* **Total Current Claim Due**: $\text{Overall Amount} + \text{VAT}$

---

## 3. Data Architecture & Database Schema

### Database Table: `payment_applications`
```sql
CREATE TABLE IF NOT EXISTS payment_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER NOT NULL REFERENCES organizations(id),
    project_id INTEGER NOT NULL REFERENCES projects(id),
    contract_id INTEGER REFERENCES contracts(id),
    application_number INTEGER NOT NULL, -- e.g. 1, 2, 3
    reference VARCHAR(50) NOT NULL,      -- e.g. "NNT/2026/008"
    issue_date DATE NOT NULL,            -- e.g. "2026-09-25"
    subject VARCHAR(255) NOT NULL,      -- e.g. "ELECTRICAL SUBCONTRACT WORK"
    attention VARCHAR(255),              -- e.g. "THE MANAGER"
    client_name VARCHAR(255) NOT NULL,   -- e.g. "M/S M.A.G. international electromechanical"
    client_address TEXT,                 -- e.g. "P.B. box no.120960, Dubai\nUnited Arab Emirates"
    project_name VARCHAR(255) NOT NULL,  -- e.g. "MAG G+15 AL FURJON"
    retention_percent REAL NOT NULL DEFAULT 10.0,
    tax_percent REAL NOT NULL DEFAULT 5.0,
    
    -- Monetary summary fields (stored as minor units / cents / fils)
    contract_total_minor INTEGER NOT NULL,
    previous_work_minor INTEGER NOT NULL DEFAULT 0,
    current_work_minor INTEGER NOT NULL,
    cumulative_work_minor INTEGER NOT NULL,
    retention_amount_minor INTEGER NOT NULL,
    overall_current_minor INTEGER NOT NULL,
    tax_amount_minor INTEGER NOT NULL,
    total_amount_minor INTEGER NOT NULL,
    
    currency VARCHAR(3) NOT NULL DEFAULT 'AED',
    status VARCHAR(20) NOT NULL DEFAULT 'submitted', -- draft, submitted, certified, invoiced
    storage_key VARCHAR(255),           -- Authenticated PDF storage key
    
    -- Full snapshot of lines, payment terms, and bank details
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_payment_applications_org_project 
ON payment_applications(org_id, project_id, application_number);
```

### Line Item Structure in `meta_json.lines`:
```json
[
  {
    "sn": 1,
    "contract_item_id": 101,
    "description": "ELECTRICAL ROOM (10th - 15th) Floor",
    "quantity": "6",
    "unit_price": 3400.0,
    "total_amount": 20400.0,
    "previous_progress_percent": 0.0,
    "current_progress_percent": 50.0,
    "overall_progress_percent": 50.0,
    "previous_amount": 0.0,
    "current_amount": 10200.0,
    "cumulative_amount": 10200.0
  }
]
```

---

## 4. User Experience & Workflow

### A. Location in Navigation
Accessible directly under:
* **Projects $\to$ [Project Detail] $\to$ "Payment Applications" Tab** (alongside Overview, Tasks, Contracts, Timesheets).
* Also accessible from the primary sidebar navigation under **Billing / Payment Applications**.

### B. Creating a New Application
1. Click **"New Payment Application"**.
2. Select Contract (or prefilled if launched from Project).
3. The system checks previous payment applications for this contract:
   * If Application #01: `previous_progress_percent` is initialized to `0%`.
   * If Application #02+: The system queries the latest application and automatically copies its `overall_progress_percent` and `cumulative_amount` into the new application's `previous_progress_percent` and `previous_amount`!
4. The user sees an interactive spreadsheet table:
   * Fixed/locked: `SN`, `Description`, `Qty`, `Unit Price`, `Total Amount`, `Previous %`, `Previous Amount`.
   * Editable: **`Current Work Done %`** (with automatic validation: $0 \le \text{Current \%} \le 100 - \text{Previous \%}$).
   * Auto-computed: `Overall Work Done %`, `Current Amount`, `Cumulative Amount`.
5. Below the table:
   * Live calculation summary box showing $A$, $B$, $C$, Retention (10%), Subtotal, VAT (5%), and Total.
   * Editable / configurable Payment Terms and Bank details.
6. Actions:
   * **Preview PDF**: Opens high-fidelity preview dialog without archiving.
   * **Save & Generate PDF**: Commits the record, renders authenticated PDF, and archives.

---

## 5. PDF Generation & Document Architecture

PDF generator (`payment-application-spec.ts` & document engine):
* Uses organization letterhead template (with Arabic/English bilingual branding).
* Reference line, Date, Recipient box, Project & Subject headers.
* Crisp 11-column table formatted cleanly with right-aligned currency amounts.
* Summary calculation box with double-underline total.
* Payment terms bullets and styled Bank Wire Information card.
* Signatures block (Prepared By / Contractor Signature & Stamp | Received & Verified By / Consultant Signature).

---

## 6. Verification & Quality Gates
1. **Unit Tests (Backend & Frontend)**:
   * Math tests: Exact precision verification for multi-line BOQs, retention, VAT rounding.
   * Progressive state test: Verifies Application #01 $\to$ #02 transition carries cumulative figures into Previous columns.
   * Error prevention: Prevents claiming overall $> 100\%$.
2. **Lint & Type Safety**:
   * ESLint with zero warnings (`--max-warnings 0`), strict feature-policy checks.
   * `tsc --noEmit` across backend and frontend.
   * Production build verification (`pnpm build`).
3. **CI/CD Pipeline**:
   * Automated fast deploy to Cloudflare Pages & Oracle VM in under 2 minutes.
