# High-Density Retail Discounts, Indian GST & Tax Invoices Design Spec

**Date**: 2026-11-10  
**Status**: Approved by User  
**Author**: Antigravity  
**Domain**: Retail POS, Customer Accounts, Invoicing & Document Engine  

---

## 1. Design Philosophy: High-Density & Progressive Disclosure

Per user requirement ("include everything necessary without clogging the ui for user"):
* **Zero unnecessary manual toggles**: Intra-state (CGST + SGST) vs. Inter-state (IGST) is **automatically determined** by comparing the state code (first 2 digits) of Seller GSTIN and Buyer GSTIN.
* **Progressive Disclosure**:
  - Payment Reference (UTR / Auth # / Cheque #) appears **only** when Payment Method is `UPI`, `Card`, or `Bank`.
  - Bill Discount appears upon clicking a subtle "+ Add discount" toggle.
  - Line Discounts are compact and sit natively alongside quantity/price.
* **Professional Document Output**:
  - Titled **"TAX INVOICE"** when GST is charged, **"BILL OF SUPPLY"** when exempt/0% tax, and **"RECEIPT"** for untaxed cash sales.
  - Includes **HSN-wise Tax Summary Table** required under Indian GST Rule 46.
  - Multi-format support: **80mm POS Thermal Slip**, **A5 Half-Page**, and **A4 Full-Page**.

---

## 2. Financial Mathematics & Discount Rules

### 2.1 Discount Order of Operations (Indian GST Standard)
In retail accounting and Indian GST Law (Section 15 of CGST Act), trade discounts provided at or before the time of supply are deducted from the gross value **before** calculating GST:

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

### 2.2 Auto State Code & GST Split Detection
The first 2 digits of a GSTIN represent the State Code (e.g. `27` = Maharashtra, `29` = Karnataka, `07` = Delhi, `36` = Telangana):
```ts
export function isInterstateGst(sellerGstin?: string | null, buyerGstin?: string | null): boolean {
  if (!sellerGstin || !buyerGstin) return false; // Default to intra-state (CGST+SGST) for local retail/walk-in
  const sellerState = sellerGstin.trim().slice(0, 2);
  const buyerState = buyerGstin.trim().slice(0, 2);
  return /^\d{2}$/.test(sellerState) && /^\d{2}$/.test(buyerState) && sellerState !== buyerState;
}
```
- **Intra-State**: 50% CGST + 50% SGST
- **Inter-State**: 100% IGST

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
  discount_value?: number | null;      // percentage (e.g. 10) or flat minor
  discount_is_percent?: boolean;        // default true
  hsn_code?: string | null;             // e.g. "8471"
};
```

### 3.2 Sale Form Extensions (`SaleForm` in `schemas.ts`)
```ts
export type SaleForm = {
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
  
  // Progressive extensions
  bill_discount_value?: number | null;
  bill_discount_is_percent?: boolean;
  payment_reference?: string;          // UTR / Card Auth / Cheque # (shown when method != cash)
};
```

---

## 4. UI / UX Design (Uncluttered, High-Density)

### 4.1 Line Editor (`line-fields.tsx`)
- Inline, lightweight discount control on each item row:
  - Defaults to empty / hidden until focused, or rendered as a compact `Disc.` input.
  - Automatically auto-populates `hsn_code` from item selection.

### 4.2 Sale Summary & Payment Section (`sale-dialog.tsx`)
- **Bill Discount**: A subtle `+ Add discount` button that smoothly reveals a single input (toggle between `%` and currency).
- **Payment Reference**: When `method` is changed to `upi`, `card`, or `bank`, an optional `UTR / Ref #` input appears right alongside the payment method dropdown.
- **Dynamic Summary**:
  - Subtotal
  - Discount (if any)
  - Taxable Value
  - CGST + SGST (or IGST if buyer GSTIN is inter-state)
  - Total Payable

---

## 5. Receipt Document Engineering (`receipt-pdf.ts`)

### 5.1 Dynamic Document Title
- If GST / Tax is applied $\rightarrow$ **TAX INVOICE**
- If 0% Tax / Exempt $\rightarrow$ **BILL OF SUPPLY**
- If untaxed Cash Sale $\rightarrow$ **RECEIPT**

### 5.2 Header & GSTINs
- **Seller Details**: Org Name, Address, Email, Phone, `GSTIN: <tax_id>`
- **Buyer Details**: Customer Name, Phone, `Buyer GSTIN: <client.tax_id>` (if registered)

### 5.3 Line Items Table
- Includes `HSN/SAC` column or sub-text: `Basmati Rice 5kg [HSN 1006]`
- Displays line discount if applied (e.g. `less 10%`).

### 5.4 HSN-Wise Tax Summary Table (Rule 46 Compliance)
Appended before the totals:
```
HSN/SAC   Taxable Value   CGST Rate   CGST Amt   SGST Rate   SGST Amt   Total Tax
---------------------------------------------------------------------------------
1006           ₹1,000        2.5%        ₹25        2.5%        ₹25       ₹50
8471           ₹2,000        9.0%       ₹180        9.0%       ₹180      ₹360
```

### 5.5 Multi-Size Support
- `thermal_80mm` (Width 226.77 pt / 80mm roll)
- `a5` (Half-page)
- `a4` (Full-page)

---

## 6. Implementation Steps

1. **Step 1: Domain Tax & Discount Arithmetic** (`src/domain/sales-tax.ts`, `discount-math.ts`)
   - Add pure functions for line discount calculation, bill discount pro-rating, and state code auto-detection.
   - Comprehensive unit test coverage.
2. **Step 2: Document Engine & Receipt PDF** (`receipt-pdf.ts`, `statement-pdf.ts`)
   - Add `thermal_80mm` layout.
   - Dynamic title: `TAX INVOICE` / `BILL OF SUPPLY`.
   - Buyer GSTIN, HSN on lines, and HSN Tax Summary table.
3. **Step 3: Sale Dialog & Line Fields** (`line-fields.tsx`, `sale-dialog.tsx`)
   - Uncluttered progressive UI: UTR reference field for UPI/Card/Bank, compact discount inputs, HSN auto-fill.
4. **Step 4: Full Test Suite Verification**
   - Run all Vitest suites and TypeScript checks with zero regressions.
