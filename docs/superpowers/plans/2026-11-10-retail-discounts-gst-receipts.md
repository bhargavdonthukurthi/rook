# Retail Discounts, Indian GST & Tax Invoices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Option C discounts (line-level + bill-level), Indian GST compliance (auto CGST/SGST vs IGST, HSN on lines, Buyer/Seller GSTIN, HSN summary table, Tax Invoice title), UTR payment references, and 80mm thermal receipt slip generation without UI clutter.

**Architecture:** Pure financial domain arithmetic (`discount-math.ts`) handles line and bill discount deduction before GST calculation according to Indian GST Section 15. The receipt engine (`receipt-pdf.ts`) dynamically generates Tax Invoices with HSN summary tables and 80mm POS thermal sizing. The sale form (`sale-dialog.tsx`, `line-fields.tsx`) uses progressive disclosure so discount and UTR fields appear naturally without cluttering the screen.

**Tech Stack:** React 19, TypeScript, Vitest, React Hook Form, Zod, PDFKit-based Document Engine.

**Spec:** [`docs/superpowers/specs/2026-11-10-retail-discounts-gst-receipts-design.md`](file:///home/bhargav/Documents/GitHub/rook/docs/superpowers/specs/2026-11-10-retail-discounts-gst-receipts-design.md)

## Global Constraints
- All money calculations use integer minor units (no floating-point rounding errors).
- Tax calculations use `scale = 100_000n` integer arithmetic mirroring `backend/app/sale_tax.py`.
- Non-GST organizations (or untaxed sales) must remain completely unaffected.
- No UI clutter: payment reference (UTR) only visible when payment method is `upi`, `card`, or `bank`.
- Bill discount uses progressive disclosure (subtle "+ Add discount" toggle).

## Review Focus
1. Odd-cent division when splitting GST into CGST + SGST (e.g. ₹0.25 tax split into ₹0.13 and ₹0.12 without losing 1 cent).
2. Bill discount exceeding line totals (must clamp to total line amount and never create negative taxable value).
3. Walk-in customer or missing Buyer GSTIN (must cleanly default to intra-state CGST + SGST without error).
4. Long HSN or description strings on 80mm narrow thermal slips (must wrap neatly without clipping).
5. Tax-inclusive pricing with discounts (discount reduces the gross inclusive price, and tax is derived from the net balance).

---

### Task 1: Domain Discount Arithmetic & Indian GST State Detection

**Files:**
- Create: `frontend/src/domain/discount-math.ts`
- Modify: `frontend/src/domain/sales-tax.ts`
- Test: `frontend/src/domain/discount-math.test.ts`

**Interfaces:**
- Consumes: `pctMilli`, `safeMinor`, `taxOfMinor` from `src/domain/money.ts` and `src/domain/sales-tax.ts`.
- Produces:
  - `calculateLineDiscount(grossMinor: number, value: number, isPercent: boolean): number`
  - `allocateBillDiscount(linesNet: number[], billDiscountMinor: number): number[]`
  - `isInterstateGst(sellerGstin?: string | null, buyerGstin?: string | null): boolean`
  - `splitGstTax(taxMinor: number, isInterstate: boolean): { cgstMinor: number; sgstMinor: number; igstMinor: number }`

- [ ] **Step 1: Write failing unit tests in `src/domain/discount-math.test.ts`**
  - Test percentage discount (e.g. 10% of 1000 minor = 100 minor).
  - Test flat discount (e.g. 50 minor).
  - Test bill discount proportional allocation across lines.
  - Test GST state code parsing (same state `27` -> false, different states `27` vs `29` -> true, missing -> false).
  - Test 50/50 CGST + SGST split with odd-unit preservation.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd frontend && pnpm vitest run src/domain/discount-math.test.ts`
  - Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/domain/discount-math.ts`**
  - Implement pure functions for discounts, GST state detection, and tax splitting.

- [ ] **Step 4: Run test to verify it passes**
  - Run: `cd frontend && pnpm vitest run src/domain/discount-math.test.ts`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - Run: `git add frontend/src/domain/discount-math.ts frontend/src/domain/discount-math.test.ts && git commit -m "feat(domain): add discount arithmetic and Indian GST state detection"`

---

### Task 2: Document Engine & Indian GST Tax Invoice Rendering

**Files:**
- Modify: `frontend/src/features/customer-accounts/receipt-pdf.ts`
- Modify: `frontend/src/features/customer-accounts/statement-pdf.ts`
- Test: `frontend/src/features/customer-accounts/receipt-pdf.test.ts`

**Interfaces:**
- Consumes: `calculateLineDiscount`, `isInterstateGst`, `splitGstTax` from `src/domain/discount-math.ts`.
- Produces:
  - `receiptPages.thermal_80mm`: 80mm POS page configuration (`width: 226.77`).
  - Dynamic `title`: `"TAX INVOICE"` when tax is applied, `"BILL OF SUPPLY"` when tax-exempt/0%, `"CASH SALE RECEIPT"` otherwise.
  - Header: Buyer GSTIN if present.
  - Lines: `[HSN <code\>]` label alongside description, and line discount indicator if discounted.
  - HSN Summary Block: HSN, Taxable Value, CGST/SGST (or IGST), Total Tax.

- [ ] **Step 1: Write failing unit test in `src/features/customer-accounts/receipt-pdf.test.ts`**
  - Test that a sale with tax generates spec with title `"TAX INVOICE"`.
  - Test that `thermal_80mm` size generates page with width 226.77 pt.
  - Test that HSN summary table is created in blocks.
  - Test that buyer GSTIN is rendered when customer has tax_id.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd frontend && pnpm vitest run src/features/customer-accounts/receipt-pdf.test.ts`
  - Expected: FAIL.

- [ ] **Step 3: Implement updates in `receipt-pdf.ts` and `statement-pdf.ts`**
  - Add `thermal_80mm` to `receiptPages`.
  - Support `buyerGstin`, `hsn_code`, `discount` in `cashSaleReceiptPdfSpec`.
  - Add HSN-wise tax summary table block.

- [ ] **Step 4: Run test to verify it passes**
  - Run: `cd frontend && pnpm vitest run src/features/customer-accounts/receipt-pdf.test.ts`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - Run: `git add frontend/src/features/customer-accounts/receipt-pdf.ts frontend/src/features/customer-accounts/receipt-pdf.test.ts && git commit -m "feat(pdf): add 80mm thermal receipt, TAX INVOICE title and HSN summary table"`

---

### Task 3: Progressive Form Extensions in Sales Counter

**Files:**
- Modify: `frontend/src/features/customer-accounts/model.ts`
- Modify: `frontend/src/features/customer-accounts/schemas.ts`
- Modify: `frontend/src/features/customer-accounts/line-fields.tsx`
- Modify: `frontend/src/features/customer-accounts/sale-dialog.tsx`
- Test: `frontend/src/features/customer-accounts/sale-dialog.test.tsx`

**Interfaces:**
- Consumes: `calculateLineDiscount`, `allocateBillDiscount` from `src/domain/discount-math.ts`.
- Produces:
  - Form schema accepting optional `discount_value`, `discount_is_percent`, `hsn_code` per line.
  - Form schema accepting optional `bill_discount_value`, `bill_discount_is_percent`, `payment_reference`.
  - Auto-filling HSN from item selection.
  - Conditional rendering: UTR / Reference field appears only when `method !== "cash"`.
  - Subtle "+ Add discount" toggle for bill-level discount.

- [ ] **Step 1: Write failing tests in `sale-dialog.test.tsx`**
  - Test that selecting `upi`, `card`, or `bank` reveals the "Payment reference / UTR" input.
  - Test that selecting `cash` hides the payment reference input.
  - Test that applying a bill discount updates the sale total and net taxable value.
  - Test that picking an item auto-populates its HSN code.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd frontend && pnpm vitest run src/features/customer-accounts/sale-dialog.test.tsx`
  - Expected: FAIL.

- [ ] **Step 3: Implement updates in `model.ts`, `schemas.ts`, `line-fields.tsx`, and `sale-dialog.tsx`**
  - Add discount and payment reference to schemas and defaults.
  - Update `entryTotals` to compute net taxable value after discounts.
  - Update `LineFields` and `SaleDialog` with progressive UI controls.

- [ ] **Step 4: Run test to verify it passes**
  - Run: `cd frontend && pnpm vitest run src/features/customer-accounts/sale-dialog.test.tsx`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - Run: `git add frontend/src/features/customer-accounts/ && git commit -m "feat(counter): add progressive discounts, HSN auto-fill and UTR payment reference"`

---

### Task 4: Full Integration, Vitest Suite & TypeScript Verification

**Files:**
- Modify/Verify: `frontend/src/features/sales/sales.test.tsx`
- Modify/Verify: `frontend/src/features/customer-accounts/receipt-offer.test.tsx`

- [ ] **Step 1: Run complete test suite of all affected retail features**
  - Run: `cd frontend && pnpm vitest run src/domain/discount-math.test.ts src/features/customer-accounts/receipt-pdf.test.ts src/features/customer-accounts/sale-dialog.test.tsx src/features/customer-accounts/receipt-offer.test.tsx src/features/sales/sales.test.tsx src/features/price-book/item-picker.test.tsx src/features/price-book/item-dialog.test.tsx`
  - Expected: All tests PASS.

- [ ] **Step 2: Run full TypeScript check**
  - Run: `cd frontend && pnpm tsc --noEmit`
  - Expected: 0 errors.

- [ ] **Step 3: Commit any test fixtures or harness refinements**
  - Run: `git commit -am "test(retail): verify end-to-end tax invoice and discount integration"`
