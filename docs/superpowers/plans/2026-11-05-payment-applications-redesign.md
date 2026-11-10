# Subcontractor Payment Applications UX & Data-Entry Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform Subcontractor Payment Applications into an intuitive, invoice-style data entry experience with full inline cell editing, free-text client/project inputs, base scope vs. additional/variation columns, and continuous multi-period progress claims.

**Architecture:** 
1. Extend the domain model (`payment-application.ts`) to support line-level scope categorization (`base` vs. `additional`), full multi-field recalculations (qty, unit price, scheduled total, current percentage, current amount), and automated continuous application rollover (`createNextApplicationDraft`).
2. Overhaul `PaymentApplicationTable` into an interactive invoice-style spreadsheet table where every cell is directly editable with real-time recalculation, clean fixed column layout, and separate sections for Base Contract Works vs. Additional Works / Variations.
3. Streamline `PaymentApplicationFormPage` to follow the high-density invoice document editor pattern: remove duplicate/redundant fields, provide combobox/search-or-type client and project entry with automatic project creation, and make contract linkage optional.
4. Wire continuous application chaining across the Detail page, List page, and Form page via `?continueFrom={appId}` so subcontractors can generate sequential progress claims in 1 click.

**Tech Stack:** React 18, TypeScript, TanStack Query v5, Vitest, Testing Library, Lucide Icons, CSS variables design tokens.

**Spec:** Direct user requirements and feedback:
- Full inline data entry for all line item cells (description, quantity, unit, price, percentages, amounts).
- Allow free text in client/project dropdowns (search existing or type new).
- Support for Additional Works / Variations as distinct scope sections/columns.
- Native support for the continuous, sequential nature of payment applications (App #1 $\to$ App #2 carrying cumulative forward to previous).
- Invoice-style clean data entry layout without redundant cluttered inputs.

## Global Constraints

- Never mutate line items directly; always use immutable functional updates.
- Financial arithmetic must use integer minor units (`unit_price_minor`, `total_amount_minor`, etc.) with `Math.round`.
- Existing backend API payload (`PaymentApplicationPayload`) must be honored: `project_id: int` is required by backend, so free-text project entries must auto-provision a project via `projectsApi.save` before submission.
- Maintain WCAG 2.1 AA accessibility (min 48x48dp touch targets, visible focus rings, aria labels on all interactive cells).

## Review Focus

1. **Inline cell editing reactivity**: Changing quantity or unit price must immediately update Scheduled Total, and proportionally recalculate previous/current amounts without resetting user focus.
2. **Bidirectional current work calculation**: Entering a Current Work % must compute the Current Claim Amount; entering a Current Claim Amount in currency must compute the Current Work % accurately.
3. **Continuous chaining carry-over**: When continuing from App #N, App #(N+1)'s Previous Work % and Previous Amount must exactly equal App #N's Cumulative % and Cumulative Amount for each line item.
4. **Free-text project auto-provisioning**: If a user enters a custom project name not in the database, the form must create the project on the fly before saving the claim, preventing foreign key / 422 errors.
5. **Over-claim detection**: Lines where Overall Progress % exceeds 100% must show a clear warning badge and prevent submission until corrected.

---

### Task 1: Domain Extensions for Continuous Claims & Multi-Field Recalculation

**Files:**
- Modify: `frontend/src/domain/payment-application.ts`
- Test: `frontend/src/domain/payment-application.test.ts`

**Interfaces:**
- Consumes: `PaymentApplicationLine`, `PaymentApplicationRecord`, `PaymentApplicationSummary`
- Produces:
  - `PaymentApplicationLine.scope_type?: "base" | "additional"`
  - `updateLineQuantityPrice(line: PaymentApplicationLine, quantity: number, unitPriceMinor: number): PaymentApplicationLine`
  - `updateLineScheduledTotal(line: PaymentApplicationLine, totalAmountMinor: number): PaymentApplicationLine`
  - `updateLinePreviousPercent(line: PaymentApplicationLine, previousPercent: number): PaymentApplicationLine`
  - `updateLineCurrentPercent(line: PaymentApplicationLine, currentPercent: number): PaymentApplicationLine`
  - `updateLineCurrentAmount(line: PaymentApplicationLine, currentAmountMinor: number): PaymentApplicationLine`
  - `createNextApplicationDraft(previous: PaymentApplicationRecord, nextIssueDate?: string): { application_number: number; reference: string; issue_date: string; lines: PaymentApplicationLine[]; client_name: string; client_address?: string; attention?: string; project_id: number; project_name: string; contract_id?: number | null; currency: string; retention_percent: number; tax_percent: number; payment_terms?: string; bank_details?: string; subject: string; }`

- [ ] **Step 1: Write failing domain tests in `frontend/src/domain/payment-application.test.ts`**

```ts
import { describe, it, expect } from "vitest";
import {
  updateLineQuantityPrice,
  updateLineCurrentAmount,
  updateLineCurrentPercent,
  createNextApplicationDraft,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "./payment-application";

describe("Payment Application Domain Extensions", () => {
  it("recalculates total, previous amount, and current amount when quantity and unit price change", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "HVAC Ductwork",
      quantity: 10,
      unit_of_measure: "M",
      unit_price_minor: 10000, // 100.00
      total_amount_minor: 100000, // 1,000.00
      previous_progress_percent: 20,
      current_progress_percent: 30,
      overall_progress_percent: 50,
      previous_amount_minor: 20000,
      current_amount_minor: 30000,
      cumulative_amount_minor: 50000,
      scope_type: "base",
    };

    // Update quantity from 10 to 20 -> total becomes 2,000.00
    const updated = updateLineQuantityPrice(line, 20, 10000);
    expect(updated.total_amount_minor).toBe(200000);
    expect(updated.previous_amount_minor).toBe(40000); // 20% of 2,000
    expect(updated.current_amount_minor).toBe(60000); // 30% of 2,000
    expect(updated.cumulative_amount_minor).toBe(100000); // 50% of 2,000
  });

  it("updates current percentage when entering current amount directly", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "Tile Installation",
      quantity: 1,
      unit_of_measure: "LOT",
      unit_price_minor: 100000, // 1,000.00
      total_amount_minor: 100000,
      previous_progress_percent: 10,
      current_progress_percent: 0,
      overall_progress_percent: 10,
      previous_amount_minor: 10000,
      current_amount_minor: 0,
      cumulative_amount_minor: 10000,
    };

    // User claims 250.00 (25000 minor)
    const updated = updateLineCurrentAmount(line, 25000);
    expect(updated.current_progress_percent).toBe(25);
    expect(updated.overall_progress_percent).toBe(35);
    expect(updated.current_amount_minor).toBe(25000);
    expect(updated.cumulative_amount_minor).toBe(35000);
  });

  it("creates next continuous application rolling cumulative into previous baseline", () => {
    const prevApp: PaymentApplicationRecord = {
      id: 1,
      org_id: 1,
      project_id: 10,
      application_number: 1,
      reference: "APP-2026-001",
      issue_date: "2026-11-01",
      subject: "Fitout Claim",
      client_name: "M.A.G International",
      project_name: "Tower Fitout",
      retention_percent: 10,
      tax_percent: 5,
      contract_total_minor: 100000,
      contract_total: 1000,
      previous_work_minor: 0,
      previous_work: 0,
      current_work_minor: 40000,
      current_work: 400,
      cumulative_work_minor: 40000,
      cumulative_work: 400,
      retention_amount_minor: 4000,
      retention_amount: 40,
      overall_current_minor: 36000,
      overall_current: 360,
      tax_amount_minor: 1800,
      tax_amount: 18,
      total_amount_minor: 37800,
      total_amount: 378,
      currency: "AED",
      status: "invoiced",
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      lines: [
        {
          item_number: "1",
          description: "Masonry Work",
          quantity: 1,
          unit_of_measure: "LOT",
          unit_price_minor: 100000,
          total_amount_minor: 100000,
          previous_progress_percent: 0,
          current_progress_percent: 40,
          overall_progress_percent: 40,
          previous_amount_minor: 0,
          current_amount_minor: 40000,
          cumulative_amount_minor: 40000,
          scope_type: "base",
        },
      ],
    };

    const nextDraft = createNextApplicationDraft(prevApp, "2026-12-01");
    expect(nextDraft.application_number).toBe(2);
    expect(nextDraft.reference).toBe("APP-2026-002");
    expect(nextDraft.issue_date).toBe("2026-12-01");
    expect(nextDraft.lines[0].previous_progress_percent).toBe(40);
    expect(nextDraft.lines[0].previous_amount_minor).toBe(40000);
    expect(nextDraft.lines[0].current_progress_percent).toBe(0);
    expect(nextDraft.lines[0].current_amount_minor).toBe(0);
    expect(nextDraft.lines[0].overall_progress_percent).toBe(40);
    expect(nextDraft.lines[0].cumulative_amount_minor).toBe(40000);
    expect(nextDraft.lines[0].scope_type).toBe("base");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/domain/payment-application.test.ts`
Expected: FAIL with functions not defined.

- [ ] **Step 3: Implement domain functions in `frontend/src/domain/payment-application.ts`**

1. Add `scope_type?: "base" | "additional"` to `PaymentApplicationLine`.
2. Implement:
   - `updateLineQuantityPrice(line, quantity, unitPriceMinor)`
   - `updateLineScheduledTotal(line, totalAmountMinor)`
   - `updateLinePreviousPercent(line, previousPercent)`
   - `updateLineCurrentPercent(line, currentPercent)`
   - `updateLineCurrentAmount(line, currentAmountMinor)`
   - `createNextApplicationDraft(previous, nextIssueDate)` with reference auto-increment (detecting `-001`, `/001`, `01`, etc.).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/domain/payment-application.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/domain/payment-application.ts frontend/src/domain/payment-application.test.ts
git commit -m "feat(payment-applications): add domain recalculations and next application chaining"
```

---

### Task 2: Interactive Spreadsheet Table with In-Place Editing & Scope Sections

**Files:**
- Modify: `frontend/src/features/payment-applications/payment-application-table.tsx`
- Modify: `frontend/src/features/payment-applications/payment-applications.css`
- Test: `frontend/src/features/payment-applications/payment-application-table.test.tsx`

**Interfaces:**
- Consumes:
  - `PaymentApplicationLine` from `domain/payment-application`
  - `updateLineQuantityPrice`, `updateLineCurrentPercent`, `updateLineCurrentAmount`, `updateLinePreviousPercent`
- Produces:
  - `PaymentApplicationTable` supporting:
    - Group A: Base Contract Works (`scope_type: "base"`)
    - Group B: Additional Works / Variations (`scope_type: "additional"`)
    - Direct inline editing of Description, Qty, Unit, Unit Price, Prev %, Curr %, and Curr Claim Amount.
    - `onAddLine(scopeType: "base" | "additional")`
    - Total / subtotal rows for Base Scope, Variations, and Combined Total.

- [ ] **Step 1: Write tests for editable table in `frontend/src/features/payment-applications/payment-application-table.test.tsx`**

Test scenarios:
1. Renders editable input fields for description, quantity, unit price, and current work percent.
2. Typing into description triggers `onChange` with updated description.
3. Typing into quantity or unit price recalculates total scheduled value and updates lines.
4. Typing into current claim amount calculates current progress percentage.
5. Displays separate sections for "Base Contract Scope" and "Additional Works / Variations" when additional lines exist.
6. "+ Add Base Scope Item" and "+ Add Additional Work" buttons add line items with respective `scope_type`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-table.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement interactive table in `frontend/src/features/payment-applications/payment-application-table.tsx`**

1. Replace static `<span>` elements with inputs:
   - Description: `<input className="payment-apps-input-text" value={line.description} onChange={...} />`
   - Qty: `<input type="number" step="any" min="0" className="payment-apps-input-num" value={line.quantity} onChange={...} />`
   - Unit: `<input className="payment-apps-input-unit" value={line.unit_of_measure} onChange={...} />`
   - Unit Price: `<input type="number" step="any" className="payment-apps-input-rate" value={fromMinor(line.unit_price_minor, exp)} onChange={...} />`
   - Prev %: `<input type="number" step="any" min="0" max="100" className="payment-apps-input-compact" value={line.previous_progress_percent} onChange={...} />`
   - Curr %: `<input type="number" step="any" min="0" max="100" className="payment-apps-input-compact" value={line.current_progress_percent} onChange={...} />`
   - Curr Amount: `<input type="number" step="any" className="payment-apps-input-num" value={fromMinor(line.current_amount_minor, exp)} onChange={...} />`
2. Group rows into:
   - Section 1: "Base Contract Scope of Work"
   - Section 2: "Additional Works & Variations (Change Orders)"
3. Render subtotal rows for each section and grand total footer.
4. Add action buttons: `+ Add Base Scope Item` and `+ Add Additional Work / Variation`.
5. Update `payment-applications.css` to ensure sticky table header, crisp 1px borders, and responsive input styling.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-table.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-table.tsx frontend/src/features/payment-applications/payment-applications.css frontend/src/features/payment-applications/payment-application-table.test.tsx
git commit -m "feat(payment-applications): implement editable spreadsheet table with base and additional scope sections"
```

---

### Task 3: Streamlined Invoice-Style Form Page with Free-Text Client/Project

**Files:**
- Modify: `frontend/src/features/payment-applications/payment-application-form-page.tsx`
- Test: `frontend/src/features/payment-applications/payment-application-form.test.tsx`

**Interfaces:**
- Consumes:
  - `projectsApi`, `clientsApi`, `paymentApplicationsApi`
  - `PaymentApplicationTable`
  - `createNextApplicationDraft`
- Produces:
  - Streamlined `PaymentApplicationFormPage` with:
    - Searchable Client Combobox / free-text client entry.
    - Searchable Project Combobox / free-text project entry (auto-creates project if new).
    - Compact Document Header (Application Number, Reference, Issue Date, Subject).
    - Optional Contract baseline selector (hidden or collapsed if not using formal contracts).
    - Elimination of all 5 redundant duplicate input fields.
    - Real-time invoice-style financial summary panel.

- [ ] **Step 1: Write form page tests in `frontend/src/features/payment-applications/payment-application-form.test.tsx`**

Test scenarios:
1. Renders clean invoice-style header with client and project comboboxes.
2. Typing a free-text client name allows typing custom client details directly.
3. Typing a new project name auto-creates the project on save via `projectsApi.save` and links `project_id`.
4. Saves draft and submits claim without requiring a pre-existing contract baseline.
5. Successfully edits line item descriptions, rates, and amounts.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-form.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement streamlined form in `payment-application-form-page.tsx`**

1. Replace rigid `<Select>` for Client with an input combobox (choose from `clientsQuery.data` or type free text).
2. Replace rigid `<Select>` for Project with an input combobox (choose from `projectsQuery.data` or type free text).
3. If saving with a free-text project not in `projectsQuery.data`, invoke `projectsApi.save(store.api, context, { name: projectName, client_id: selectedClientId, status: "active" })` first, then use the returned `id` as `project_id`.
4. Remove the redundant 5 inputs (Client Name, Attention, Project Name, Subject, Address duplicate blocks).
5. Mount the new `PaymentApplicationTable` with base vs. additional works.
6. Display the financial summary card alongside the table.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-form.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-form-page.tsx frontend/src/features/payment-applications/payment-application-form.test.tsx
git commit -m "feat(payment-applications): streamline form page with free-text client/project and invoice-style layout"
```

---

### Task 4: Continuous Application Lifecycle (Create Next Claim Flow)

**Files:**
- Modify: `frontend/src/features/payment-applications/payment-application-detail-page.tsx`
- Modify: `frontend/src/features/payment-applications/payment-applications-list-page.tsx`
- Modify: `frontend/src/features/payment-applications/payment-application-form-page.tsx`
- Test: `frontend/src/features/payment-applications/payment-application-detail.test.tsx`
- Test: `frontend/src/features/payment-applications/payment-applications-list.test.tsx`

**Interfaces:**
- Consumes: `createNextApplicationDraft` from `domain/payment-application`
- Produces:
  - Detail Page header action: **"Bill Next Claim (App #{application_number + 1})"**
  - List Page row action: **"Next Claim"**
  - Form Page URL param support: `?continueFrom={previousAppId}`

- [ ] **Step 1: Write integration tests for next claim flow**

In `payment-application-detail.test.tsx`:
- Verify "Bill Next Claim" button is visible when payment application is in `submitted`, `certified`, or `invoiced` status.
- Clicking "Bill Next Claim" navigates to `/org/:orgId/payment-applications/new?continueFrom=:id`.

In `payment-applications-list.test.tsx`:
- Verify row action menu has "Next Claim" option that links to the continuation form.

In `payment-application-form.test.tsx`:
- When navigating with `?continueFrom=:id`, form pre-fills with previous claim's cumulative values as the new previous baseline, increments application number to 2, and zeroes current work %.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-detail.test.tsx src/features/payment-applications/payment-applications-list.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement next claim flow**

1. In `PaymentApplicationDetailPage`:
   - Add primary action button:
     ```tsx
     {["submitted", "certified", "invoiced"].includes(app.status) && (
       <Button
         variant="primary"
         onClick={() => navigate(`/org/${context.orgId}/payment-applications/new?continueFrom=${app.id}`)}
       >
         Bill Next Claim (App #{app.application_number + 1})
       </Button>
     )}
     ```
2. In `PaymentApplicationsListPage`:
   - Add "Next Claim" action in the row actions dropdown/menu.
3. In `PaymentApplicationFormPage`:
   - Read `const continueFrom = searchParams.get("continueFrom")`.
   - If present, query the previous application, call `createNextApplicationDraft(previousApp)`, and initialize state:
     - `applicationNumber = previousApp.application_number + 1`
     - `reference = nextReference`
     - `lines = rolledLines`
     - Banner at top: *"Claim #{app_num} continuing from #{prev_ref}. Cumulative work from previous claim is now locked in as your previous baseline."*

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-detail-page.tsx frontend/src/features/payment-applications/payment-applications-list-page.tsx frontend/src/features/payment-applications/payment-application-form-page.tsx frontend/src/features/payment-applications/payment-application-detail.test.tsx frontend/src/features/payment-applications/payment-applications-list.test.tsx
git commit -m "feat(payment-applications): add continuous progress claim chaining and next claim actions"
```

---

### Task 5: PDF Layout Compatibility & Full Regression Suite

**Files:**
- Modify: `frontend/src/features/payment-applications/payment-application-spec.ts`
- Test: `frontend/src/features/payment-applications/payment-application-pdf.test.ts`
- Test: `frontend/src/features/payment-applications/payment-applications.test.tsx`

**Interfaces:**
- Consumes: `PaymentApplicationLine` with `scope_type`
- Produces:
  - PDF spec grouping lines into "Base Contract" and "Variations / Additional Works" when present.
  - Full green verification of all payment application test suites.

- [ ] **Step 1: Write test for PDF grouping in `payment-application-pdf.test.ts`**

Verify that a payment application containing both base scope and variation lines produces valid PDF spec tables with section headers without throwing.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/payment-application-pdf.test.ts`
Expected: FAIL if section headers are missing.

- [ ] **Step 3: Update `payment-application-spec.ts`**

Format table rows to clearly designate Section A (Base Contract) and Section B (Variations / Additional Works) if variations exist.

- [ ] **Step 4: Run all payment applications tests**

Run: `cd /home/bhargav/Documents/GitHub/rook/frontend && ./node_modules/.bin/vitest run src/features/payment-applications/`
Expected: All test suites PASS (6 test files, 35+ tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/payment-applications/payment-application-spec.ts frontend/src/features/payment-applications/payment-application-pdf.test.ts
git commit -m "feat(payment-applications): align PDF generation with base and additional scope sections"
```
