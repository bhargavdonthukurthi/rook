---
name: financial-billing-engine
description: Specialized financial mathematics, invoicing, tax calculation, retention withholding, payment allocation, and multi-currency accounting precision skill.
---

# Financial Billing Engine & Accounting Precision

Master guidelines for financial computations, construction retention withholding, tax calculation models, and multi-currency ledgers across Flutter and Python.

---

## 1. Universal Financial Calculation Sequence

All financial totals must be evaluated in a strictly ordered, deterministic pipeline across both frontend (Dart) and backend (Python):

```
┌────────────────────────────────────────────────────────────────────────┐
│                      FINANCIAL CALCULATION ORDER                       │
├────────────────────────────────────────────────────────────────────────┤
│ 1. Line Items Subtotal = Sum(quantity × unit_price)                    │
│ 2. Discount Amount     = Percentage (subtotal × %) OR Fixed Amount     │
│ 3. Taxable Base        = Subtotal - Discount Amount                    │
│ 4. Tax Amount          = Taxable Base × (tax_percent / 100)            │
│ 5. Gross Total         = Taxable Base + Tax + Shipping + Adjustment    │
│ 6. Retention Held      = Gross Total × (retention_percent / 100)       │
│ 7. Balance Due Now     = Gross Total - Retention Held                  │
│ 8. Outstanding Balance = Balance Due Now - Sum(payments_received)      │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Retention Withholding Mechanics (Subcontractor Domain)

1. **The Retention Contract**:
   * General Contractors withhold a percentage (typically 5% to 10%) from each progress claim until project practical completion.
   * On the invoice:
     * `total` (Gross Total): Full value of work performed.
     * `retention_percent`: Percentage withheld (e.g. 5.0).
     * `retention_amount`: Calculated as `total * (retention_percent / 100)`.
     * `balance_due`: Initial cash receivable = `total - retention_amount`.
     * `retention_status`: Initial state is `'held'`.
     * `retention_release_date`: Typically project completion date + Defects Liability Period (365 days).
2. **Retention Release Flow**:
   * Upon reaching practical completion or warranty expiration, a dedicated **Retention Release Claim** is generated to invoice the accumulated held retention balance.

---

## 3. Tax Calculation Models & Rounding

1. **Tax Exclusive (Standard B2B)**:
   * Line items represent prices *before* tax.
   * Tax is computed on the discounted subtotal: `tax = (subtotal - discount) * (tax_rate / 100)`.
2. **Rounding Rules**:
   * Round to 2 decimal places using "Half to Even" (Banker's rounding) or consistent standard arithmetic rounding (`round(x, 2)`).
   * Calculate tax on the subtotal sum rather than rounding individual lines to prevent accumulating rounding penny drift ($0.01 discrepancy).
3. **Round Off Line Item**:
   * If a commercial document requires integer cash settlement, an explicit `round_off` adjustment field must capture the fraction (e.g., `-0.40` or `+0.35`) so mathematical equations balance perfectly.

---

## 4. Payment Allocation & Balance Tracking

1. **Status Transitions**:
   * `draft`: Work-in-progress, no ledger impact.
   * `unpaid`: Issued to client, full `balance_due` outstanding.
   * `partially_paid`: Received payments > 0 but < `balance_due`.
   * `paid`: All cash due now has been settled (`balance_due <= 0`).
   * `paid_retention`: Cash settled, but retention remains `'held'`.
   * `void`: Canceled claim, balance zeroed out.
2. **Payment Allocation Invariant**:
   * `sum(payments.amount) <= total - retention_amount`.
   * If an incoming payment exceeds the remaining cash due, throw validation error or record the surplus as an unallocated customer credit note.

---

## 5. Multi-Currency Hygiene & Safe Symbols

* Store currency codes as ISO 4217 strings (`INR`, `USD`, `EUR`, `GBP`, `AED`, `SAR`).
* Safe PDF display: Standard PDF fonts (Helvetica) do not include glyphs for symbols like `₹`, `₽`, `₺`. Always sanitize currency symbols in PDF generation (`₹` $\to$ `Rs.`, `AED` $\to$ `AED `).
