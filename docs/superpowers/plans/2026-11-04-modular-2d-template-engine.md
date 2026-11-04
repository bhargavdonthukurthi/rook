# Modular 2D Drag-and-Drop & Template Engine (`TemplateLayoutSchema v2`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Completely replace the legacy 1D template builder with a 2D Modular Block, Multi-Column Grid, and Formula Engine (`TemplateLayoutSchema v2`) empowering UAE Subcontractors to build any document format with live drag-and-drop and a unified CSS print renderer.

**Architecture:** 
1. `TemplateLayoutSchema v2` AST with 8 universal atomic blocks, 2D grid rows (`[55, 45]`, `[100]`), and Page/Brand configurations.
2. Migration adapter converting legacy v1 template configs into v2 AST, with built-in UAE Subcontractor starter presets (BOQ Quotations, 10-column IPCs, Tax Invoices, Offer Letters).
3. Safe formula engine for dynamic tables (`qty * rate`, `prev_qty + curr_qty`) and waterfall financial totals (Advance Recovery, Retention, Previously Certified, 5% VAT, Amount in Words).
4. Interactive A4 DOM canvas (`210mm x 297mm`) with `@dnd-kit` multi-level 2D drag-and-drop, interactive table column resizing, and dual-mode toggle (`Interactive Canvas` | `PDF Print Preview`).
5. Unified CSS print engine (`templates-v2-print.css`) ensuring zero orphan boxes on Page 2 and strict print parity.

**Tech Stack:** TypeScript, React 19, `@dnd-kit/core`, `@dnd-kit/sortable`, `@tiptap/react`, Vitest, Testing Library.

**Spec:** [docs/superpowers/specs/2026-11-04-modular-2d-template-engine.md](file:///home/bhargav/Documents/GitHub/rook/docs/superpowers/specs/2026-11-04-modular-2d-template-engine.md)

## Global Constraints
- Strict backward compatibility: Existing saved templates in `organization.meta_json.document_templates` must automatically migrate to v2 on read.
- Non-destructive 2D drag-and-drop: All legacy "Always first" and "Always shown" restrictions removed.
- UAE Subcontractor domain fidelity: 15-digit TRN validation/display, bilingual 3-column headers with Arabic RTL support, 10-column IPC progressive valuation tables, AED currency formatting.
- Orphan prevention: Totals waterfalls and signature matrices must have `break-inside: avoid; page-break-inside: avoid;`.

---

### Task 1: Core Schema Definition & Validation (`types/template-schema.ts`)

**Files:**
- Create: `frontend/src/features/documents/templates/types/template-schema.ts`
- Create: `frontend/src/features/documents/templates/types/template-schema.test.ts`

**Interfaces:**
- Produces: `TemplateLayoutSchema`, `DocumentKind`, `LayoutGridRow`, `TemplateBlock` (all 8 atomic blocks), `templateLayoutSchemaSchema` Zod validator, and `createDefaultTemplateSchema(kind)`.

- [ ] **Step 1: Write the failing test for schema definition & validation**
- [ ] **Step 2: Implement `template-schema.ts` with TypeScript interfaces and Zod validator**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 1**

---

### Task 2: Legacy Migration Adapter & UAE Subcontractor Starters

**Files:**
- Create: `frontend/src/features/documents/templates/template-migration.ts`
- Create: `frontend/src/features/documents/templates/template-migration.test.ts`

**Interfaces:**
- Consumes: `DocumentTemplateConfig` from `template-customization.ts`, `TemplateLayoutSchema` from `types/template-schema.ts`
- Produces: `migrateLegacyTemplateToV2(legacy, kind)`, `UAE_STARTER_PRESETS_V2` (BOQ Quote, 10-column IPC, UAE Tax Invoice, Offer Letter)

- [ ] **Step 1: Write failing tests for migration of v1 configs and UAE presets**
- [ ] **Step 2: Implement migration adapter and UAE starter templates**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 2**

---

### Task 3: Safe Formula Engine & Waterfall Calculations

**Files:**
- Create: `frontend/src/features/documents/templates/formula-engine.ts`
- Create: `frontend/src/features/documents/templates/formula-engine.test.ts`

**Interfaces:**
- Produces: `evaluateTableFormula(expression, rowScope)`, `calculateWaterfallTotals(options)`, `numberToWords(amount, currency)`

- [ ] **Step 1: Write failing tests for formula evaluation, division by zero, and waterfall calculations**
- [ ] **Step 2: Implement safe formula engine without eval() and financial totals calculator**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 3**

---

### Task 4: 2D Grid & Atomic Blocks DOM Canvas Components

**Files:**
- Create: `frontend/src/features/documents/templates/canvas/atomic-blocks.tsx`
- Create: `frontend/src/features/documents/templates/canvas/document-canvas.tsx`
- Create: `frontend/src/features/documents/templates/canvas/templates-v2-print.css`
- Create: `frontend/src/features/documents/templates/canvas/document-canvas.test.tsx`

**Interfaces:**
- Consumes: `TemplateLayoutSchema`, atomic block models, formula engine
- Produces: `DocumentCanvas` (A4 scaled sheet `210mm x 297mm`), rendering all 8 atomic blocks, 2-column split rows (`[55, 45]`), bilingual 3-column headers, 10-column IPC tables, right-aligned waterfalls, and print styles.

- [ ] **Step 1: Write failing tests for DocumentCanvas and all 8 atomic blocks**
- [ ] **Step 2: Implement DocumentCanvas, atomic blocks, and CSS print stylesheet**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 4**

---

### Task 5: Drag-and-Drop Engine (`@dnd-kit`) & Column Resizing

**Files:**
- Create: `frontend/src/features/documents/templates/dnd/dnd-canvas.tsx`
- Create: `frontend/src/features/documents/templates/dnd/add-block-drawer.tsx`
- Create: `frontend/src/features/documents/templates/dnd/table-column-manager.tsx`
- Create: `frontend/src/features/documents/templates/dnd/dnd-canvas.test.tsx`

**Interfaces:**
- Consumes: `@dnd-kit/core`, `@dnd-kit/sortable`, `TemplateLayoutSchema`
- Produces: `DndCanvasContainer` with vertical row reordering, horizontal row splitting, `AddBlockDrawer`, and interactive column resizing.

- [ ] **Step 1: Write failing tests for 2D drag handles, row splitting, block addition, and column resizing**
- [ ] **Step 2: Implement DndCanvasContainer, AddBlockDrawer, and TableColumnManager**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 5**

---

### Task 6: Dual-Mode Preview Toolbar & Template Editor Integration

**Files:**
- Modify: `frontend/src/features/documents/templates/template-editor-page.tsx`
- Modify: `frontend/src/features/documents/templates/template-settings-panel.tsx`
- Modify: `frontend/src/features/documents/templates/template-model.ts`
- Create: `frontend/src/features/documents/templates/template-editor-v2.test.tsx`

**Interfaces:**
- Consumes: `DocumentCanvas`, `DndCanvasContainer`, `TemplateLayoutSchema v2`, `useTemplatePreview`
- Produces: Dual-mode toggle (`Interactive Canvas` | `PDF Print Preview`), schema v2 save/load in template model, accordion scroll synchronization.

- [ ] **Step 1: Write failing integration test for template editor v2 with dual-mode toggle**
- [ ] **Step 2: Implement template editor v2 wiring, settings synchronization, and dual preview**
- [ ] **Step 3: Run test and verify pass**
- [ ] **Step 4: Commit Task 6**
