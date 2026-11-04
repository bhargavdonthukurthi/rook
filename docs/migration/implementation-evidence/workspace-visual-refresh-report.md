# Workspace visual refresh — 20 October 2026

User-approved direction: clean, minimal and colorful. This replaces the rejected navy sidebar and oversized dashboard action tiles. The user subsequently requested that the left navigation remain still when scrolling the main content.

## Implemented scope

- Light neutral shared shell, smaller SoloHQ mark, compact header, accessible organization/theme controls, subtle blue active navigation, matching dark theme.
- Compact financial metrics with semantic accents, optional decorative icons, fluid unbroken currency values and existing aggregation scopes. Shared StatCard remains compatible with existing consumers.
- Flat quick-action links retain all destinations and original role/module conditions. Recent activity and monthly goal appear earlier; progress is styled through native browser progress elements. Workspace details and project matrix remain available.
- Quote/invoice detail composition uses the existing DetailPage/DetailPanel primitives: prominent saved total and compact status, visible conversion/payment workflows, secondary edit/duplicate/PDF controls, grouped client/date/project fields, notes/terms and custom/bank/retention data. No API, money, permission, confirmation, cancellation, PDF or tenant behavior changed.
- Desktop sidebar stays sticky at the viewport top; brand/account footer remain visible and navigation scrolls independently on short screens. Mobile retains its navigation dialog. Native regression scrolls the main content and checks the sidebar position/height before restoring the screenshot position.

- Shared control polish aligns button icons, refines accessible field borders and interaction states, and gives table rows clear hover/focus feedback. Native select behavior and every option remain intact.
- FormPage now uses available width up to its central maximum. Settings navigation uses styled wrapping tabs with accessible current-page state; all sections remain available.

## Verification

See artifacts/workspace-visual-refresh/focused-checks.md and artifacts/workspace-visual-refresh/shell-report.md for focused tests: 32 workflow/presentation tests and 10 disjoint shell/theme/policy tests passed. Strict TypeScript, configured integration build and full lint passed on the final frozen source, including the sidebar and shared control fixes. Final native evidence is recorded separately in artifacts/workspace-visual-refresh/native-verification-report.md.

Existing screenshot baselines are deliberately updated for the shared shell and dashboard layout; snapshot creation is distinct from the final no-update comparison. Old images and failed/update run evidence are preserved. Final frozen-source baseline creation: 4 passed (39.6s); subsequent full no-update comparison: 24 passed (1.2m), with exact pixel tolerance and the new sidebar scroll regression passing in both desktop themes. A pre-final update attempt timed out on desktop-light; that failure is preserved separately and did not recur in the final creation or comparison runs. No comparison tolerance, security checks, money assertions, zoom behavior or coarse-pointer requirements are weakened.

## Boundaries and remaining acceptance

The screenshots use isolated deterministic test records; production workflows keep the existing backend. Live account acceptance remains with the user. The native matrix covers dashboard/profile/navigation and existing import/permission/zoom/coarse workflows; document detail presentation and workflow checks are component-level, with earlier desktop visual inspection only. Firefox/WebKit runtime certification and Flutter-versus-React performance measurement are not claimed. Vite retains its existing large-chunk advisory. Whitespace-only document content can still produce blank labeled fields; this existing noncritical edge case is recorded in focused-checks.md.

User package.json/pnpm-lock.yaml changes are preserved and excluded from this UI commit. No backend/schema/Flutter/env/deployment changes or cutover are part of this work. Revert the visual refresh commit to restore the prior frontend presentation.
