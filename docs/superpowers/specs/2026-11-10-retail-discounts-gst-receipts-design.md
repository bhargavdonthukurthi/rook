# Retail Discounts, Indian GST & 80mm Thermal Receipts Design Spec

**Date**: 2026-11-10  
**Status**: Draft for User Review  
**Author**: Antigravity  
**Domain**: Retail POS, Customer Accounts, Invoicing & Document Engine  

---

## 1. Executive Summary

This specification defines the architecture, data models, financial mathematics, and UI/UX flows for:
1. **Option C Discounts**: Both line-item discounts (% or flat) and overall bill-level discounts (% or flat), following retail and Indian GST accounting standards.
2. **Indian GST Compliance Suite**:
   - Dynamic intra-state (50% CGST + 50% SGST) vs. inter-state (IGST) breakdown on sales and receipts.
   - Display of HSN/SAC codes on line items.
   - Display of Seller GSTIN and Buyer GSTIN (for B2B Input Tax Credit).
3. **80mm POS Thermal Receipt Format**:
   - A dedicated 80mm (3-inch continuous roll) thermal slip format alongside standard A4 and A5 sizes.
4. **Counter Cash Tender & Change Calculator**:
   - Tender amount entry for cashiers with automatic change calculation displayed in UI and printed on receipts.

---

## 2. Financial Mathematics & Discount Rules

### 2.1 Discount Order of Operations (Indian GST Standard)
In retail accounting and Indian GST Law (Section 15 of CGST Act), trade discounts provided at or before the time of supply must be deducted from the gross value **before** calculating GST:

$$\text{Gross Line Amount} = \text{Quantity} \times \text{Base Unit Price}$$

$$\text{Line Discount} = \begin{cases} 
\text{round-half-up}\left(\text{Gross Line Amount} \times \frac{\text{Percent}}{100}\right) & \text{if percentage} \\
\text{Flat Amount} & \text{if flat minor units}
\end{cases}$$

$$\text{Net Line Amount} = \text{Gross Line Amount} - \text{Line Discount}$$

$$\text{Bill Discount Allocation} = \text{Net Line Amount} \times \frac{\text{Bill Discount Total}}{\sum \text{Net Line Amounts}}$$

$$\text{Taxable Value} = \text{Net Line Amount} - \text{Bill Discount Allocation}$$

$$\text{Tax Amount} = \begin{cases}
\text{round-half-up}\left(\text{Taxable Value} \times \frac{\text{Rate Milli}}{100,000}\right) & \text{if Tax Exclusive} \\
\text{Taxable Value} - \text{round-half-up}\left(\text{Taxable Value} \times \frac{100,000}{100,000 + \text{Rate Milli}}\right) & \text{if Tax Inclusive}
\end{cases}$$

$$\text{Total Payable} = \sum \text{Taxable Value} + \sum \text{Tax Amount}$$

### 2.2 Tax Split Rules (GST)
When the organization tax label is `"GST"` (or tax regime is Indian GST):
- **Intra-State (Default Retail Walk-In / Same State)**:
  - $\text{CGST Rate} = \frac{\text{Total GST Rate}}{2}$
  - $\text{SGST Rate} = \frac{\text{Total GST Rate}}{2}$
  - $\text{CGST Amount} = \text{round-half-up}\left(\frac{\text{Line Tax}}{2}\right)$
  - $\text{SGST Amount} = \text{Line Tax} - \text{CGST Amount}$
- **Inter-State (Customer in Different State / IGST Toggled)**:
  - $\text{IGST Rate} = \text{Total GST Rate}$
  - $\text{IGST Amount} = \text{Line Tax}$

---

## 3. Data Model & Schema Extensions

### 3.1 Draft Line Extensions (`DraftLine` in `model.ts`)
```ts
export type DraftLine = {
  description: string;
  quantity_milli: number | null;
  unit_price_minor: number | null;
  unit?: string;
  item_id: number | null;
  picked_name: string;
  tax_rate_milli?: number | null;
  // New discount & HSN fields
  discount_value?: number | null;     // e.g. 10 (%) or 5000 (minor)
  discount_is_percent?: boolean;       // default true
  hsn_code?: string | null;            // e.g. "8471", "1006"
};
```

### 3.2 Sale Form Extensions (`SaleForm` in `schemas.ts`)
```ts
export type SaleForm = {
  // Existing fields
  client_id: string;
  entry_date: string;
  due_date: string;
  reference_no: string;
  note: string;
  mode: "lines" | "total";
  lines: DraftLine[];
  amount_minor: number | null;
  paid_now_minor: number | null;
  method: string;
  tax_rate_milli: number | null;
  
  // New fields
  bill_discount_value?: number | null;
  bill_discount_is_percent?: boolean;
  is_interstate?: boolean;             // Default false (CGST+SGST)
  cash_tendered_minor?: number | null; // For cash change helper
};
```

---

## 4. UI / UX Design

### 4.1 Line Editor (`line-fields.tsx`)
- Add an optional **Disc.** column next to Unit Price:
  - Supports entering `10%` or a flat currency amount (e.g. `₹50`).
  - Clear visual indicator showing net line total after discount.
- Item picker auto-populates `hsn_code` from `item.meta_json.hsn_code` when an item is selected from the price book.

### 4.2 Sale Summary & Payment Section (`sale-dialog.tsx`)
- **Bill Discount Input**: A compact toggle button "+ Add bill discount" that reveals a discount input (Percentage or Flat Amount) applied across the entire sale.
- **Cash Tender Helper**: When `method === "cash"` and `paid_now_minor > 0`, display a "Cash Tendered" input field:
  - Quick-denomination buttons (`₹100`, `₹200`, `₹500`, `Exact`).
  - Shows dynamic "Change to Return" in green badge text.

---

## 5. Receipt Document Engineering (`receipt-pdf.ts`)

### 5.1 Page Dimensions
Add `thermal_80mm` to `receiptPages`:
```ts
export const receiptPages = {
  thermal_80mm: { width: 226.77, height: 600, margin: 12 }, // 80mm width in PDF points
  a5: { width: 419.53, height: 595.28, margin: 30 },
  a4: { width: 595.28, height: 841.89, margin: 40 },
} as const;
```

### 5.2 Receipt Layout Structure
1. **Header**:
   - Organization Name (Bold, Centered in Thermal)
   - Store Address, Phone, Email
   - **Seller GSTIN**: `GSTIN: 27AAAAA0000A1Z5`
   - Bill / Reference No & Date
2. **Customer Section**:
   - Customer Name & Phone
   - **Buyer GSTIN** (if registered): `Buyer GSTIN: 27BBBBB1111B1Z2`
3. **Line Items Table**:
   - Columns: `ITEM [HSN]`, `QTY`, `RATE`, `DISC`, `AMOUNT`
   - Example line: `Basmati Rice 5kg [HSN 1006] | 2 pcs | ₹200 | -10% | ₹360`
4. **Financial Totals**:
   - Gross Subtotal
   - Less: Total Discount (Line Discounts + Bill Discount)
   - Net Taxable Value
   - **Tax Breakdown**:
     - *Local Sale*:
       - `CGST 9% : ₹32.40`
       - `SGST 9% : ₹32.40`
     - *Inter-State Sale*:
       - `IGST 18% : ₹64.80`
   - **Grand Total**: Monospace bold tabular figures
   - **Payment Details**:
     - Mode: `Cash / UPI / Card`
     - Paid: `₹424.80`
     - Cash Tendered: `₹500.00`
     - Change Returned: `₹75.20`
5. **Footer**:
   - Thank You note / Terms & Conditions / Authorized Signatory.

---

## 6. Verification & Test Plan

1. **Unit Tests**:
   - Discount math test suite (`discount.test.ts`): Percentage and flat line discounts, bill discount prorating, rounding guarantees.
   - GST split test suite: CGST/SGST 50/50 division, odd-cent rounding preservation.
2. **Component Tests**:
   - `line-fields.test.tsx`: Discount input on lines, HSN auto-fill on item selection.
   - `sale-dialog.test.tsx`: Bill discount application, cash change calculation, submission payload.
   - `receipt-pdf.test.ts`: Thermal 80mm PDF generation, CGST/SGST table blocks, HSN formatting, buyer/seller GSTIN rendering.
3. **Integration Tests**:
   - Complete end-to-end sale creation with line discount, bill discount, cash tender, and PDF receipt rendering.

---

## 7. Migration & Compatibility Guarantees
- Zero database breaking changes: existing sales without discount or HSN continue to render seamlessly.
- Non-GST organizations (e.g. VAT, Sales Tax, or Tax-exempt) continue using existing standard single-rate tax rendering.
