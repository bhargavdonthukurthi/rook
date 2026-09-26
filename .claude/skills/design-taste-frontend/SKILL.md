---
name: design-taste-frontend
description: Anti-AI-slop design skill for modern B2B SaaS. Enforces high-density, crisp business UIs, clean 1px border dividers, no generic bloated cards, complete UI states (ideal, empty, loading shimmer, error), and professional restraint.
---

# Design Taste Frontend: High-Density, Craft-Focused Business UI

Anti-AI-slop design guide. Transforms generic, bloated consumer-template interfaces into crisp, high-density, professional enterprise tools.

---

## 1. The Anti-AI Slop Tenets

1. **No Bloated, Floating Cards**:
   * AI generators love nesting 5 rounded cards with 24px blurred drop shadows inside each other.
   * **Rule**: Favor flat, clean surfaces separated by crisp 1px borders (`#E2E8F0` in light, `#1E293B` in dark) or subtle contrasting background fills. Keep drop shadows extremely restrained (`blurRadius: 4, offset: Offset(0, 1)`).
2. **High Information Density**:
   * Business users work with data (invoices, retention ledgers, employee hours, contract sums). Excessive whitespace forces endless scrolling and obscures critical comparisons.
   * Provide compact list tiles, tight table row heights (36px–44px), and clear inline status chips.
3. **Restrained Iconography & Color**:
   * Avoid juvenile multi-color cartoon icons and generic stock 3D renders.
   * Use clean line icons (e.g., Lucide Icons or Material Symbols) at consistent optical weights (16px to 20px).
   * Color is reserved for semantic state (green for paid/released, amber for pending/held, red for overdue/rejected).
4. **Tabular Figures for Financial Numbers**:
   * Always format currencies, quantities, and dates with monospace/tabular figure features:
     ```dart
     TextStyle(
       fontFeatures: const [FontFeature.tabularFigures()],
       fontWeight: FontWeight.w600,
     )
     ```
   * Align currency amounts and totals to the **Right**; align text and descriptions to the **Left**; align dates and status tags to the **Center**.

---

## 2. The Complete 4-State UI Matrix

Never ship a view that only accounts for the "happy path". Every screen and component must explicitly implement all 4 states:

### A. Ideal State (Populated Data)
* Crisp typography, localized number formatting (e.g. `NumberFormat.currency`), and clean divider separation.
* Secondary actions accessible via hover menus or trailing action buttons without cluttering primary rows.

### B. Loading State (Zero Layout Shift Shimmer)
* Never use a single generic `CircularProgressIndicator()` in the middle of a blank screen.
* Use skeleton shimmer blocks that match the exact shape, height, and layout of the eventual content (headers, cards, table rows).
* Prevents Cumulative Layout Shift (CLS) when data arrives.

### C. Empty State (Zero Data)
* Do not show an empty white void or a raw "No data found".
* Required elements:
  1. A subtle, tasteful icon (e.g. Lucide `folderOpen` or `receipt`).
  2. A clear, reassuring headline (e.g. *"No invoices created yet"*).
  3. A 1-sentence explanation of what will appear here.
  4. A single prominent Call-to-Action button (e.g. *"Create First Invoice"*).

### D. Error State (Failure / Network Disconnect)
* User-friendly explanation of what went wrong (without exposing raw stack traces to end users).
* Actionable recovery button (*"Try Again"*, *"Check Connection"*).
* Optional collapsible technical details for debugging.

---

## 3. Micro-Copy & Form Polish

* **Input Placeholders vs Labels**: Always provide persistent field labels above inputs; never rely solely on disappearing hint text.
* **Inline Validation**: Place validation error text directly below the invalid input immediately upon blur or submission, highlighting the input border in error red.
* **Confirmation Dialogs**: Destructive actions (deleting an invoice, voiding a milestone) must use a modal dialog with explicit button labels (e.g. *"Delete Invoice"*, not *"OK"*).
