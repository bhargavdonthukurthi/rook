# Universal Document Studio & Multi-Doc Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform Rook / SoloHQ documents from a siloed "Quotes & Invoices" tool into a universal, multi-page Document Studio and E-Signer supporting all business documents (Valuation Tax Invoices, Subcontract Agreements, Completion Certificates, POs, Letters, and BOQs) with multi-page thumbnails, watermark support, and interactive signer fields.

**Architecture:** Build upon `TemplateLayoutSchema v2` to introduce:
1. **Universal Document Kinds & Presets**: Expand beyond quotes/invoices to support Progress Billing Tax Invoices (`INV-2026-0006`), Subcontract Agreements, Delivery Notes, and Completion Certificates.
2. **Specialized Atomic Blocks**: Add `BankDetailsBlock` (boxed wire transfer with IBAN/SWIFT) and `PaymentTermsBlock` (staged percentages and retention handover terms).
3. **Multi-Page Thumbnail Rail & Studio Canvas**: Left page rail showing scaled multi-page thumbnails, center canvas with background watermark and zoom controls (50%–200%).
4. **Signers & Field Matrix Drawer**: Right-hand drawer enabling multi-signer assignment (Subcontractor, Main Contractor, Consultant) and interactive field stamps (Signature, Initials, Date Signed, Full Name, Title, Company Stamp, Checkbox).

**Tech Stack:** React 18, TypeScript, Zod, Vitest, Testing Library, `@dnd-kit`, CSS Print / `@page`.

---

## Global Constraints

- Preserve complete backward compatibility with existing `TemplateItem` and `DocumentTemplateConfig`.
- Zero raw HTTP calls from UI components: all mutations must flow through typed repository methods and `useResourceAction`.
- Strict design system tokens: 8pt grid, 60-30-10 color rule, WCAG 2.1 AA accessibility (minimum 48x48dp touch targets), no generic AI slop.
- Pixel-perfect alignment with UAE subcontractor standards (15-digit TRNs, AED currency, retention withholding, dual-language headers).

## Review Focus

1. **Progress Billing Table Math**: Valuation rows with `CONTRACT VALUE`, `CERTIFIED AMOUNT`, `PREVIOUS`, and `CERTIFIED CURRENT AMOUNT` calculate net certified and retention percentages accurately.
2. **Bank Wire Box Rendering**: Full IBAN, SWIFT, and account details render in a bounded card without text wrapping overflow or Helvetica font degradation.
3. **Multi-Page Pagination**: When content spans beyond 297mm (A4), the multi-page engine splits pages cleanly and renders accurate thumbnail cards on the left page rail.
4. **Interactive Signature Placement**: Placing or toggling signatures updates the signer matrix block without triggering dirty-state synchronization glitches.
5. **Watermark Alpha & Compositing**: Subtle background logo watermarks render at 4%–8% opacity in the print CSS without obscuring high-contrast table text.

---

### Task 1: Expand Universal Document Kinds & New Atomic Block Schemas

**Files:**
- Modify: `frontend/src/features/documents/templates/types/template-schema.ts:1-250`
- Test: `frontend/src/features/documents/templates/types/template-schema.test.ts`

**Interfaces:**
- Produces:
  - Extended `DocumentKind`: `'quote' | 'tax_invoice' | 'ipc_payment_app' | 'purchase_order' | 'delivery_note' | 'subcontract_agreement' | 'completion_certificate' | 'offer_letter' | 'noc_letter'`
  - `BankDetailsBlock`: `{ type: "bank_details", id: string, title?: string, accountName: string, accountNumber: string, iban: string, bankName: string, branch?: string, swiftCode?: string }`
  - `PaymentTermsBlock`: `{ type: "payment_terms", id: string, title?: string, terms: string[] }`
  - `WatermarkConfig`: `{ enabled: boolean, url?: string, opacityPct: number }`

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/types/template-schema.test.ts
it("validates bank_details and payment_terms blocks within templateBlockSchema", () => {
  const bankBlock: TemplateBlock = {
    type: "bank_details",
    id: "bank_1",
    accountName: "NIKITH NOVA TECHNICAL SERVICES LLC",
    accountNumber: "144622145200011",
    iban: "AE620030014462214920001",
    bankName: "Abu Dhabi Commercial Bank (ADCB)",
    branch: "Al Jurf Branch, Ajman - UAE",
    swiftCode: "ADCBAEAA",
  };
  const termsBlock: TemplateBlock = {
    type: "payment_terms",
    id: "terms_1",
    title: "Payment Terms:",
    terms: [
      "90% Progress payment due within 30 days.",
      "10% Retention upon final inspection & handover.",
    ],
  };

  expect(templateBlockSchema.safeParse(bankBlock).success).toBe(true);
  expect(templateBlockSchema.safeParse(termsBlock).success).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/types/template-schema.test.ts`
Expected: FAIL with "Invalid discriminator value" or type errors.

- [ ] **Step 3: Implement schemas in `template-schema.ts`**

Add `bankDetailsBlockSchema`, `paymentTermsBlockSchema`, expand `TemplateBlock` union and `DOCUMENT_KINDS` array to include all universal document kinds.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/types/template-schema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/types/template-schema.ts frontend/src/features/documents/templates/types/template-schema.test.ts
git commit -m "feat(templates): add universal document kinds, bank_details, and payment_terms schemas"
```

---

### Task 2: Implement Bank Details & Payment Terms Atomic Block Views

**Files:**
- Modify: `frontend/src/features/documents/templates/canvas/atomic-blocks.tsx:350-470`
- Modify: `frontend/src/features/documents/templates/canvas/templates-v2-print.css:200-300`
- Test: `frontend/src/features/documents/templates/canvas/document-canvas.test.tsx`

**Interfaces:**
- Consumes: `BankDetailsBlock`, `PaymentTermsBlock` from `template-schema.ts`
- Produces: `BankDetailsBlockView`, `PaymentTermsBlockView` components registered inside `AtomicBlockRenderer`.

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/canvas/document-canvas.test.tsx
it("renders BankDetailsBlock and PaymentTermsBlock matching INV-2026-0006", () => {
  const schema: TemplateLayoutSchema = {
    version: 2,
    kind: "tax_invoice",
    pageConfig: { size: "A4", orientation: "portrait", isPreprintedLetterhead: false, marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, fontFamilyEn: "Inter", fontFamilyAr: "Cairo", baseFontSizePt: 10 },
    brandConfig: { accentColor: "#0F172A", secondaryTintColor: "#F8FAFC", headerLayout: "bilingual_3col", showLogo: true, showArabicName: true, showTagline: false, showContactDetails: true, showTrn: true, trnLabel: "TRN:", showCrn: false, crnLabel: "CRN:" },
    rows: [
      {
        id: "row_terms_bank",
        visible: true,
        columns: [
          {
            id: "col_terms",
            widthPct: 100,
            block: {
              type: "payment_terms",
              id: "terms_1",
              title: "Payment Terms:",
              terms: ["90% Progress payment due within 30 days.", "10% Retention upon final inspection & handover."],
            },
          },
          {
            id: "col_bank",
            widthPct: 100,
            block: {
              type: "bank_details",
              id: "bank_1",
              accountName: "NIKITH NOVA TECHNICAL SERVICES LLC",
              accountNumber: "144622145200011",
              iban: "AE62 0030 0144 6221 4920 001",
              bankName: "Abu Dhabi Commercial Bank (ADCB)",
              branch: "Al Jurf Branch, Ajman - UAE",
              swiftCode: "ADCBAEAA",
            },
          },
        ],
      },
    ],
  };

  const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
  expect(screen.getByText("Payment Terms:")).toBeInTheDocument();
  expect(screen.getByText(/10% Retention upon final inspection/i)).toBeInTheDocument();
  expect(screen.getByText("AE62 0030 0144 6221 4920 001")).toBeInTheDocument();
  expect(container.querySelector(".doc-bank-card")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/canvas/document-canvas.test.tsx`
Expected: FAIL with "Unable to find element with text Payment Terms:".

- [ ] **Step 3: Implement `BankDetailsBlockView` and `PaymentTermsBlockView`**

1. In `atomic-blocks.tsx`, implement `PaymentTermsBlockView` rendering an unordered bulleted list with bold title.
2. Implement `BankDetailsBlockView` rendering a crisp 1px bordered card (`.doc-bank-card`) with a 2-column label-value grid (`Account Name`, `Account No`, `IBAN`, `Bank Name`, `Branch`, `SWIFT CODE`).
3. In `templates-v2-print.css`, style `.doc-bank-card` with `border: 1px solid var(--doc-border-color); border-radius: 4px; padding: 10px; font-size: 10.5px;` and `break-inside: avoid;`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/canvas/document-canvas.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/canvas/atomic-blocks.tsx frontend/src/features/documents/templates/canvas/templates-v2-print.css frontend/src/features/documents/templates/canvas/document-canvas.test.tsx
git commit -m "feat(templates): implement bank details wire transfer and payment terms blocks"
```

---

### Task 3: Progress Billing Valuation Table Preset (`INV-2026-0006`)

**Files:**
- Modify: `frontend/src/features/documents/templates/template-migration.ts:140-205`
- Modify: `frontend/src/features/documents/templates/types/template-schema.ts:440-540`
- Test: `frontend/src/features/documents/templates/template-migration.test.ts`

**Interfaces:**
- Produces: `UAE_STARTER_PRESETS_V2.uae_tax_invoice` configured with the 6-column Subcontract Valuation table (`S.N`, `DESCRIPTION`, `CONTRACT VALUE`, `CERTIFIED AMOUNT`, `PREVIOUS`, `CERTIFIED CURRENT AMOUNT`), Subject row, Payment Terms block, and ADCB Bank Wire Transfer box.

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/template-migration.test.ts
it("uae_tax_invoice preset contains the full 6-column progress valuation table, terms, and bank details", () => {
  const schema = getPresetSchemaV2("uae_tax_invoice");
  expect(schema.kind).toBe("tax_invoice");

  const table = schema.rows
    .flatMap((r) => r.columns.map((c) => c.block))
    .find((b) => b.type === "dynamic_table") as DynamicTableBlock;

  expect(table).toBeDefined();
  expect(table.columns.map((c) => c.header)).toEqual([
    "S.N",
    "DESCRIPTION",
    "CONTRACT VALUE",
    "CERTIFIED AMOUNT",
    "PREVIOUS",
    "CERTIFIED CURRENT AMOUNT",
  ]);

  const bank = schema.rows
    .flatMap((r) => r.columns.map((c) => c.block))
    .find((b) => b.type === "bank_details");
  expect(bank).toBeDefined();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/template-migration.test.ts`
Expected: FAIL due to missing table columns or bank block.

- [ ] **Step 3: Update `createDefaultTemplateSchema("tax_invoice")` and `uae_tax_invoice` preset**

1. Set `columns` of the table for `tax_invoice` to match the exact 6 columns from `INV-2026-0006` with normalized width percentages:
   - `S.N`: 8%
   - `DESCRIPTION`: 40%
   - `CONTRACT VALUE`: 13%
   - `CERTIFIED AMOUNT`: 13%
   - `PREVIOUS`: 11%
   - `CERTIFIED CURRENT AMOUNT`: 15% (sum = 100%).
2. Insert a dedicated row for `PaymentTermsBlock` and `BankDetailsBlock`.
3. Set default `items` in the sample data for Measured Work at Site, Net Certified Value, Retention Less 10%, and 5% VAT.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/template-migration.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/template-migration.ts frontend/src/features/documents/templates/types/template-schema.ts frontend/src/features/documents/templates/template-migration.test.ts
git commit -m "feat(templates): configure official UAE progress tax invoice preset"
```

---

### Task 4: Multi-Page Thumbnail Rail & Zoom Studio Canvas

**Files:**
- Create: `frontend/src/features/documents/templates/studio/page-thumbnail-rail.tsx`
- Create: `frontend/src/features/documents/templates/studio/studio-toolbar.tsx`
- Modify: `frontend/src/features/documents/templates/canvas/document-canvas.tsx:1-85`
- Modify: `frontend/src/features/documents/templates/canvas/templates-v2-print.css:40-100`
- Test: `frontend/src/features/documents/templates/studio/page-thumbnail-rail.test.tsx`

**Interfaces:**
- Produces:
  - `PageThumbnailRail`: Left sidebar displaying page thumbnails (Page 1, Page 2...), page count badge, and "Add Page" divider.
  - `StudioToolbar`: Top bar with Page indicator, Zoom controls (`-`, `100%`, `+`, `Fit`), Tool buttons (`Draw`, `Add Text`, `Sign`), and `Save Document`.
  - Watermark support in `DocumentCanvas` via `schema.pageConfig.backgroundWatermarkUrl`.

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/studio/page-thumbnail-rail.test.tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { PageThumbnailRail } from "./page-thumbnail-rail";

describe("PageThumbnailRail", () => {
  it("renders page thumbnails and handles active page selection", () => {
    const onSelect = vi.fn();
    render(
      <PageThumbnailRail
        pageCount={3}
        activePage={1}
        onSelectPage={onSelect}
      />
    );

    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();

    fireEvent.click(screen.getByText("2"));
    expect(onSelect).toHaveBeenCalledWith(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/studio/page-thumbnail-rail.test.tsx`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `PageThumbnailRail` and `StudioToolbar`**

1. Build `PageThumbnailRail` with thumbnail cards, active highlight border, page badges, and keyboard navigation.
2. Build `StudioToolbar` with Zoom slider/dropdown (`50%`, `75%`, `100%`, `125%`, `150%`), tool action triggers, and Save button.
3. Update `DocumentCanvas` to accept `watermarkUrl` and apply `.canvas-watermark` background overlay with 5% opacity.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/studio/page-thumbnail-rail.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/studio/ frontend/src/features/documents/templates/canvas/document-canvas.tsx frontend/src/features/documents/templates/canvas/templates-v2-print.css
git commit -m "feat(studio): add page thumbnail rail, zoom controls, and watermark support"
```

---

### Task 5: Signers & Field Matrix Drawer (`Signers and fields`)

**Files:**
- Create: `frontend/src/features/documents/templates/studio/signers-field-drawer.tsx`
- Modify: `frontend/src/features/documents/templates/canvas/atomic-blocks.tsx:400-470`
- Test: `frontend/src/features/documents/templates/studio/signers-field-drawer.test.tsx`

**Interfaces:**
- Produces:
  - `SignersFieldDrawer`: Sliding right drawer offering:
    - Signer selector (`Robbi Darwis (Me)`, `Client / Main Contractor`, `Consultant`)
    - Signature fields (`Signature`, `Initials`)
    - Auto-fill fields (`Date Signed`, `Full Name`, `Email Address`, `Title`, `Company`)
    - Standard fields (`Textbox`, `Checkbox`)
  - Extended `SignatureMatrixBlock` with interactive signature preview, stamp vector placeholder, and date auto-stamp.

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/studio/signers-field-drawer.test.tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { SignersFieldDrawer } from "./signers-field-drawer";

describe("SignersFieldDrawer", () => {
  it("renders signers selector and available field tokens", () => {
    const onAddField = vi.fn();
    render(
      <SignersFieldDrawer
        signers={[
          { id: "s1", name: "Al Rook (Subcontractor)", role: "subcontractor" },
          { id: "s2", name: "Arabtec (Main Contractor)", role: "main_contractor" },
        ]}
        selectedSignerId="s1"
        onSelectSigner={vi.fn()}
        onAddField={onAddField}
      />
    );

    expect(screen.getByText("Signers and fields")).toBeInTheDocument();
    expect(screen.getByText("Signature")).toBeInTheDocument();
    expect(screen.getByText("Date Signed")).toBeInTheDocument();
    expect(screen.getByText("Company")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Signature"));
    expect(onAddField).toHaveBeenCalledWith("signature", "s1");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/studio/signers-field-drawer.test.tsx`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `SignersFieldDrawer` and interactive signature stamps**

1. Create `SignersFieldDrawer` conforming to Material 3 / design tokens with clear field pill buttons.
2. Update `SignatureMatrixBlockView` in `atomic-blocks.tsx` to render interactive signature placement with signer names, designations, date slots, and stamp box.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/studio/signers-field-drawer.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/studio/signers-field-drawer.tsx frontend/src/features/documents/templates/studio/signers-field-drawer.test.tsx frontend/src/features/documents/templates/canvas/atomic-blocks.tsx
git commit -m "feat(studio): implement signers and fields drawer with interactive signature matrix"
```

---

### Task 6: Integrate Studio Layout into Document Template Editor

**Files:**
- Modify: `frontend/src/features/documents/templates/template-editor-page.tsx:280-480`
- Test: `frontend/src/features/documents/templates/template-editor-v2.test.tsx`

**Interfaces:**
- Consumes: `PageThumbnailRail`, `StudioToolbar`, `SignersFieldDrawer`, `DocumentCanvas`
- Produces: Complete 3-pane Document Studio view when editing templates or universal documents.

- [ ] **Step 1: Write the failing test**

```typescript
// in frontend/src/features/documents/templates/template-editor-v2.test.tsx
it("renders 3-pane Document Studio with page rail, canvas, and field drawer", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();

  // Switch to canvas mode
  await user.click(screen.getByRole("button", { name: "Interactive Canvas" }));

  // Check left thumbnail rail
  expect(screen.getByRole("region", { name: "Document pages" })).toBeInTheDocument();
  // Check center zoom controls
  expect(screen.getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
  // Check right signers & fields drawer trigger
  expect(screen.getByRole("button", { name: "Signers & Fields" })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --prefix frontend test src/features/documents/templates/template-editor-v2.test.tsx`
Expected: FAIL with missing elements.

- [ ] **Step 3: Wire Studio components in `template-editor-page.tsx`**

1. Integrate `PageThumbnailRail` in the left sub-rail of the canvas preview.
2. Embed `StudioToolbar` above the canvas with interactive zoom state (`scale = 0.5 to 2.0`).
3. Add a collapsible `SignersFieldDrawer` right panel for assigning fields to signers.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --prefix frontend test src/features/documents/templates/template-editor-v2.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/documents/templates/template-editor-page.tsx frontend/src/features/documents/templates/template-editor-v2.test.tsx
git commit -m "feat(studio): wire 3-pane visual studio into template editor page"
```

---

### Task 7: Full Test Suite Regression & Verification

**Files:**
- Test: All files in `frontend/src/features/documents/templates/`

- [ ] **Step 1: Run complete template test suite**

Run: `pnpm --prefix frontend test src/features/documents/templates`
Expected: All tests pass (223+ tests passing, 0 failures).

- [ ] **Step 2: Run linter and type-checking**

Run: `pnpm --prefix frontend typecheck`
Expected: 0 errors.

- [ ] **Step 3: Final Commit & Tag**

```bash
git commit --allow-empty -m "chore(templates): universal document studio verification complete"
```
