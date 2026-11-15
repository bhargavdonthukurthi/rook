# Settings Visual Polish, Anti-Stretching & Dirty Guard Fix Implementation Plan

**Goal:** Transform the Settings screens into a world-class, high-density SaaS experience (like Linear and Stripe):
1. Fix the `UnsavedChangesGuard` so the "Leave without saving?" modal ONLY triggers when form values actually differ from their defaults.
2. Fix unconstrained, stretched form inputs (proportional widths for currencies, prefixes, numbers, and dropdowns).
3. Fix the 2-column grid squeeze that causes multi-word labels like "Workspace display name" to break into two lines.
4. Eliminate the redundant double-stacked page headers vs card headers.
5. Fix desktop layout void by left-anchoring the workspace with an optimal readable content container (`max-width: 880px`).

---

### Task 1: Fix `UnsavedChangesGuard` Dirty Check to Require Actual Value Differences
- **Files:** `frontend/src/features/settings/organization-sections.tsx`, `frontend/src/features/settings/retail-settings-sections.tsx`
- **Action:** Ensure `dirty` is only true when `form.formState.isDirty` AND at least one dirty field's current value !== its initial default value.
- **Verification:** Unit and flow tests in `profile-flow.test.tsx` and `settings-standard.test.tsx`.

### Task 2: Layout & Container Alignment (Eliminate Mid-Screen Void)
- **Files:** `frontend/src/design-system/settings.css`
- **Action:** Left-align `.settings-workspace` with clean app gutters and cap `.settings-content` at `max-width: 880px`.

### Task 3: Proportional Input Sizing & Anti-Stretching
- **Files:** `frontend/src/design-system/settings.css`, `frontend/src/features/settings/organization-sections.tsx`
- **Action:** Cap short fields (Currency, Quote/Invoice prefixes, Numbers, Postal code) at `max-width: 160px-200px`; Cap select dropdowns at `max-width: 380px`; Give medium fields `max-width: 360px`.

### Task 4: Responsive Field Grid (Fix Label Wrapping & Placeholder Clipping)
- **Files:** `frontend/src/design-system/settings.css`
- **Action:** Update `.settings-field-grid` with `grid-template-columns: repeat(auto-fit, minmax(280px, 1fr))` so labels never break in half.

### Task 5: Streamline Double Headers & Visual Hierarchy
- **Files:** `frontend/src/features/settings/settings-page.tsx`, `frontend/src/features/settings/organization-sections.tsx`
- **Action:** Refine page header and card titles to eliminate redundant stacked text.

### Task 6: Full Verification, Lint, Typecheck & PR
- **Files:** All modified files
- **Action:** Run full vitest suite, `tsc --noEmit`, `pnpm lint`, push branch, create PR and verify CI.
