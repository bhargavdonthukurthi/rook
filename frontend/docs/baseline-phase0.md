# Phase 0 baseline (before any design-standard changes)

Date: 2026-10-27. Branch `codex/solohq-react-migration`. Machine: Windows 11, **Node 26.12** (project pins `>=24.19 <25`, CI uses 24.19), pnpm 12.14 via `npx`.
Results here may differ slightly from CI because of the Node version and missing tools; the differences are noted.

| Gate | Result |
|---|---|
| `pnpm install --frozen-lockfile` | OK (2m35s) |
| `tsc --noEmit` | **pass** |
| `eslint . --max-warnings 0` | **fail: 223 problems (219 errors, 4 warnings)**, all in 4 files (below) |
| `vitest run` | **783 passed, 19 failed (8 files)** of 802 |
| `vite build` (against core mock API) | OK |
| Storybook build | not run yet |
| Playwright (Chrome) | **blocked on this machine**: "DevTools remote debugging is disallowed by the system admin". Not bypassed. E2E/axe/visual suites can only run in CI or on another machine. |

## Lint failures (all pre-existing)

| File | Problems | Rule |
|---|---|---|
| `features/documents/template-builder-dialog.tsx` | 196 | `local/feature-policy` (semantic tokens) + `jsx-a11y/label-has-associated-control` (14) + `react-hooks/set-state-in-effect` (1) + `exhaustive-deps` (1) |
| `features/stamper/stamper-page.tsx` | 18 | `local/feature-policy` |
| `features/documents/template-customization.ts` | 6 | `local/feature-policy` |
| `features/documents/table-editor.tsx` | 3 | `react-hooks/exhaustive-deps` (warnings) |

This confirms the audit: the policy rule works, and `main` already violates it in exactly the places the audit named. CI's `pnpm lint` step would currently fail.

## Unit test failures (all pre-existing)

- **11 in `document-engine/renderer.test.ts` and `documents/pdf-rendering.test.ts`**: environment gap, `pdftotext` (poppler) is not installed on this machine.
- **7 in the documents editor tests** (`document-metadata`, `documents.test`, `editor-restore`, `invoice-extras`, `rates-only-flow`): the tests look for UI that the latest commits changed (payment-term preset buttons "Net 30"/"7 days", a "PDF layout" combobox, a duplicated "Rates only" label). Test drift from the last `updated` commits, not environment.
- **1 in `employees/workforce.test.tsx`**: expects the text "Sep 1, 2026"; likely date-relative (today is 2026-10-27). Not investigated.

These stay red until the editor migration (Phase 4) fixes or updates them; they are not caused by this work.

## Visual evidence (built app + e2e mock API, viewed in the in-app browser, 800x600 pane)

Confirmed in the running app:
- `/organizations`: "Create organization" is a bare text link; roles are raw strings ("owner", "viewer").
- `/clients`: row actions are three differently styled inline text actions ("Edit client", "New invoice" smaller link, "Delete client"); search bar plus a "Reset filters" button; no empty-state CTA exists to check with this fixture.
- `/clients/:id`: one long page; **three tables each with their own search, "Reset filters", "Rows per page" and pager for 1-2 rows**; per-currency ledger blocks stacked below; "Quotes module is disabled." as a bare line.
- Login and shell look clean and consistent with the tokens.

Not yet captured: every other screen (dashboard, documents, employees, payroll, timesheets, settings, stamper, letters). Those need their own mock servers (`e2e/*-server.mjs`) and a build per API base URL; capture them as each batch is migrated.

## Implications for the plan

1. Lint is red on the base branch; Phase 1 must not claim "lint green" until `template-builder-dialog`, `stamper-page`, `template-customization` are fixed or exempted (Phase 6; an interim policy exemption would need your approval).
2. Visual/E2E regression can't run locally here; checkpoints will rely on tsc, lint, vitest, Storybook build and in-app browser checks, and say so. CI remains the place for Playwright/axe.
3. Seven documents tests are already red and will be repaired as part of the editor migration.
