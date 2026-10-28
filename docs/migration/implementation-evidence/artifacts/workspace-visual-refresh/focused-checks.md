# Focused verification — 20 October 2026

Bundled Node 24.19.0, installed CLI tools; no dependency install or package-manager changes.

Root command from frontend:
`node node_modules/vitest/vitest.mjs run src/features/dashboard/dashboard.test.tsx src/design-system/stat-card.test.tsx src/features/documents/detail-presentation.test.tsx src/features/documents/detail-lifecycle.test.tsx src/features/billing/billing.test.tsx --maxWorkers=2`

Observed: 5 files, 32 tests passed; duration 28.72 seconds. Covers saved currency groups and monthly source predicates, role/module-gated shortcuts, document saved values and populated field groups, payment/PDF navigation ownership, quote conversion and retention billing. Shell/theme/policy verification is recorded separately in shell-report.md (3 disjoint files, 10 tests).

Read-only source review found no changed financial calculations, API calls, tenant scoping, formatter inputs or permission predicates. Existing whitespace-only contact/narrative values can still render labeled blank content; this noncritical edge case is not claimed fixed. Live backend acceptance remains user-owned.

Additional root verification after the user's request for shared control modernization:
`node node_modules/vitest/vitest.mjs run src/features/settings/settings.test.tsx src/layouts/form-page.test.tsx --maxWorkers=2`
Observed: 2 files, 9 tests passed; 5.48 seconds. Existing settings actions, role guards and unsaved form behavior remain covered.

Shared control follow-up: 5 files / 34 tests passed (foundation/core-fields/table-url/policy/theme). See shared-control-report.md. This overlaps earlier theme/policy checks; counts must not be added cumulatively.
