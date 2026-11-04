# React Invoice Edit Screen (Dart Parity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the React invoice edit screen (`DocumentEditor` / `DocumentFormPage`) to achieve complete feature and UI/UX parity with Flutter's `InvoiceFormScreen`, including responsive two-pane layout, letterhead template integration, interactive client summary, project picker, optional detail chips, payment term presets, dynamic extras (retention, discount, shipping, adjustments), and a real-time financial totals box.

**Architecture:** Split the monolithic `editor-fields.tsx` into modular domain-focused components inside `frontend/src/features/documents/`: `client-card.tsx`, `project-picker.tsx`, `invoice-extras.tsx`, `invoice-totals-box.tsx`, `letterhead-template-card.tsx`, and `invoice-summary-panel.tsx`. The main `document-editor.tsx` orchestrates the two-pane responsive view (`>=1000px` desktop two-pane, `<1000px` single-column stacked) preserving existing RHF form state, draft storage, and backend mutation contracts.

**Tech Stack:** React 19, TypeScript, React Hook Form, Zod, Tailwind semantic tokens, TanStack Query, Vitest, Testing Library.

**Spec:** [lib/screens/invoice_form_screen.dart](file:///home/bhargav/Documents/GitHub/rook/lib/screens/invoice_form_screen.dart) and [frontend/AGENTS.md](file:///home/bhargav/Documents/GitHub/rook/frontend/AGENTS.md).

## Global Constraints
- Preserve all existing backend API contracts, organization isolation, and draft storage keys (`DraftStore`).
- Use centralized currency formatting with transaction currency and exponent; never hardcode `toFixed(2)`.
- Use semantic design system tokens from `src/design-system/tokens.css` (no raw hex or Tailwind palette utility colors).
- Maintain WCAG AA accessibility, minimum 48x48dp hit targets for interactive controls, and keyboard navigation.

---

### Task 1: Client Card & Optional Details UX

**Files:**
- Create: `frontend/src/features/documents/client-card.tsx`
- Create: `frontend/src/features/documents/client-card.test.tsx`
- Modify: `frontend/src/features/documents/editor-fields.tsx`

- [ ] **Step 1: Write failing tests for ClientCard component**
  Test saved client selection, compact client summary display, toggling manual edit mode, reverting to saved client details, and adding/removing optional detail chips (Subject, PO number, custom fields).
- [ ] **Step 2: Run tests to observe failure**
  Expected: Module not found / tests fail.
- [ ] **Step 3: Implement ClientCard and optional details chips**
  Provide client dropdown, summary card with "Edit these details for this invoice", manual edit fields with "Use saved client details", project picker autocomplete, and chips for "+ Add subject", "+ Add PO number", "+ Add field".
- [ ] **Step 4: Run tests to verify pass**
  Expected: Tests pass.
- [ ] **Step 5: Commit changes**
  `feat(documents): implement client card with summary mode and optional details chips`

---

### Task 2: Payment Term Presets, Tax Selector & Dynamic Extras

**Files:**
- Create: `frontend/src/features/documents/invoice-extras.tsx`
- Create: `frontend/src/features/documents/invoice-extras.test.tsx`
- Modify: `frontend/src/features/documents/editor-fields.tsx`

- [ ] **Step 1: Write failing tests for Payment Term Presets and Extras**
  Test clicking presets (`Due on receipt`, `Net 7`, `Net 15`, `Net 30`, `Net 45`, `Net 60`) updates `dueDate` and suggested terms with retention calculation. Test adding/removing optional extras (retention chips 5/10/15%, discount %/amount toggle, shipping, adjustment, round off).
- [ ] **Step 2: Run tests to observe failure**
  Expected: Module not found / tests fail.
- [ ] **Step 3: Implement Payment Term Presets and InvoiceExtras components**
  Implement preset choice chips, org tax dropdown with custom % input, and dynamic extra fields with dismissible `✕` buttons.
- [ ] **Step 4: Run tests to verify pass**
  Expected: Tests pass.
- [ ] **Step 5: Commit changes**
  `feat(documents): add payment term presets, tax rate selector, and dynamic extras`

---

### Task 3: Live Financial Totals Box

**Files:**
- Create: `frontend/src/features/documents/invoice-totals-box.tsx`
- Create: `frontend/src/features/documents/invoice-totals-box.test.tsx`

- [ ] **Step 1: Write failing tests for InvoiceTotalsBox**
  Test calculation rows: subtotal, discount, tax, shipping, adjustment, round off, grand total, retention held (accent tone), and payable now / balance due (success tone). Test multi-currency exponent formatting.
- [ ] **Step 2: Run tests to observe failure**
  Expected: Module not found / tests fail.
- [ ] **Step 3: Implement InvoiceTotalsBox component**
  Format each money row with tabular figures, correct sign, semantic colors, and zero-amount suppression.
- [ ] **Step 4: Run tests to verify pass**
  Expected: Tests pass.
- [ ] **Step 5: Commit changes**
  `feat(documents): implement live financial totals box with retention and balance due`

---

### Task 4: Letterhead Template Card & PDF Preview Integration

**Files:**
- Create: `frontend/src/features/documents/letterhead-template-card.tsx`
- Modify: `frontend/src/features/documents/pdf.ts`
- Create: `frontend/src/features/documents/letterhead-template.test.tsx`

- [ ] **Step 1: Write failing tests for LetterheadTemplateCard and pdf layout fallback**
  Verify template selector ("Letterhead (image-based)" vs "Modern (data-driven)"), status message when letterhead image is uploaded vs fallback, and that `pdf.ts` gracefully handles letterhead resolution.
- [ ] **Step 2: Run tests to observe failure**
  Expected: Module not found / tests fail.
- [ ] **Step 3: Implement LetterheadTemplateCard and harden PDF letterhead rendering**
  Implement the template card with informative branding status and subtotal toggle.
- [ ] **Step 4: Run tests to verify pass**
  Expected: Tests pass.
- [ ] **Step 5: Commit changes**
  `feat(documents): add letterhead template selector and branding status card`

---

### Task 5: Two-Pane Responsive Layout & Header Integration in DocumentEditor

**Files:**
- Create: `frontend/src/features/documents/invoice-summary-panel.tsx`
- Modify: `frontend/src/features/documents/document-editor.tsx`
- Modify: `frontend/src/features/documents/editor-fields.tsx`
- Test: `frontend/src/features/documents/editor.test.tsx`

- [ ] **Step 1: Write failing/updated tests in editor.test.tsx for Two-Pane layout**
  Verify that desktop renders two panes (document details on left, summary panel on right), header shows live total and net due, and draft status timestamp displays properly.
- [ ] **Step 2: Run tests to observe failure**
  Expected: Tests fail or assertion mismatch.
- [ ] **Step 3: Integrate Two-Pane Layout, Summary Panel, and Header Badges**
  Assemble `InvoiceSummaryPanel`, place it side-by-side on wide screens (`>=1000px`), display header totals and autosave status, and connect issued locked banner actions.
- [ ] **Step 4: Run full documents test suite**
  Run `pnpm vitest run src/features/documents` to verify all tests pass.
- [ ] **Step 5: Commit changes**
  `feat(documents): assemble responsive two-pane invoice editor with live totals and autosave header`
