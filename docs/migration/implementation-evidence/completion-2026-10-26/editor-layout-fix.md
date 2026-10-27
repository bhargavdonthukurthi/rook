# Invoice and quote editor layout repair — 26 October 2026

User screenshot: command title/status/actions touched; panel contents ran into borders. Shared editor CSS referenced undefined spacing, radius, shadow, font and status-color variables. Invalid `gap` and `padding` declarations consequently fell back to zero. Two total-label/value selectors also did not match the rendered markup.

Replaced undefined references with existing shared tokens, corrected the total selectors and preserved both invoice and quote workflows. No document calculation, API or storage change was needed. Existing semantic utility aliases were registered against the same theme variables so text and status classes are emitted by Tailwind.

The saved-client summary now wraps identity and actions in narrow cards. The standard line-item table retains a readable minimum width within its existing horizontal scroll area, rather than overlapping column headings on mobile. Custom-table behavior and stored column data are unchanged. Pre-existing edits to document-editor.tsx were retained.

## Verification

- Browser RED: actual title/status gap measured 0px before the fix.
- Final browser verification: **12 passed** (new/edit × invoice/quote × 1440px desktop, 1920px wide desktop, 390px mobile/dark), 1.3m. Computed gaps, panel padding/radius, viewport containment and action bounds are asserted; screenshots captured.
- The first expanded run exposed 16px saved-client mobile overflow. The final tests wait for fixture client data and fonts before geometry assertions; the recipient-card wrapping fixes the actual overflow. A manual-client saved quote is also covered.
- Independent scoped review and follow-up approved with no actionable findings; see editor-layout-review.md.
- Whitespace check restricted to frontend and migration docs passes. Other contributors' Flutter/lockfile edits were not modified.

This is deterministic local fixture evidence, not a claim of live-backend acceptance or full migration replacement readiness. No push/deployment was performed.

Screenshots: ../artifacts/editor-layout/invoice-desktop.png, quote-desktop.png, invoice-mobile.png.

Final refinement keeps the standard table minimum width mobile-only, preserving desktop space. All four desktop new/edit invoice/quote checks passed again (22.9s). Production build passes, 3.20s; strict TypeScript and full frontend lint pass. Broader local suite passed 765 tests across 96 files; see local-completion.md for scope and retained fixture diagnostics.

Final visual QA also caught a pre-existing display-only rounding bug: standard line amounts always used two decimals. RED browser assertion could not find KWD 6.246 (the line displayed 6.25). The standard editor now uses shared lineTotalMinor/exponentForCurrency/formatMoney for its display only, matching the existing preview engine; no form value or persisted calculation was changed. Invalid amounts show Amount unavailable. The KWD saved-invoice regression passed at all three viewports (3 tests, 46.0s). Final build passes (9.92s, existing chunk warning); focused lint passes. The native select's appearance is normalized to avoid showing two chevrons beside the custom icon.

Post-display-fix component/domain verification: 177 tests across five files passed (116.14s), including editor, recipient card, document model, money fixtures and finance recovery. These overlap earlier totals rather than adding a separate whole-suite count.

The last strict TypeScript run caught an unused type import in the concurrently added template-customization.ts file. Removed only that unused import, preserving the file; rerun passed. No template behavior was changed.
