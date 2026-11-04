# Monthly Timesheets and selected payroll — local implementation evidence

Verified: 2026-10-26 (implementation started 2026-10-23). Implementation is on the existing `codex/solohq-react-migration` checkout. No live API/database migration, deployment, payout, Flutter removal, commit or push was performed for this feature.

## Delivered behavior

- Monthly employee roster with persisted regular/overtime/total hours, mixed entry-state counts, no-entry employees and historical references.
- Explicit employee selection, current-page select-all, sorting/search/pagination and employee detail review through shared table primitives.
- Approval/rejection limited to selected submitted entries in the current period/project/status scope; rejection requires a reason. Uncertain writes require persisted full-month review before another action.
- Weekly entry and its recovery receipts retained; employee/project deep links retain the weekly workflow.
- Payroll preparation saves a draft with the chosen month and employee IDs. It does not approve hours, calculate payroll, approve payroll or record payment.
- Persisted payroll scope revalidated by the backend; null/legacy scope remains all eligible employees. Empty/invalid/foreign/ineligible selections fail closed, including malformed saved scope.
- Capability checks prevent selected writes against an older backend, including a failed recheck after previously cached success.
- Explicit atomic payroll replacement and snapshot conflict guards protect prior payslips/totals and prevent stale scope/status writes.

## Contracts and rollout

The additive migration adds `payroll_runs.employee_ids_json` (migration 28). The API adds typed optional `employee_ids` and authenticated `GET /organizations/{org_id}/payroll-runs/capabilities` returning `employee_scope: true`.

Deploy the backend and apply its normal migration process before expecting selected payroll preparation to work against the hosted API. The React UI shows an update/retry explanation until support is confirmed. Ordinary legacy all-eligible payroll remains compatible.

Keep the new column during rollback. Before rolling back the backend to a version that does not honor saved employee selection, disable payroll mutations: an old calculation implementation could otherwise broaden a selected run. No live rollback was attempted.

## Verification

- Backend after the final concurrency fix: **2,038 passed, 5 skipped**, full local backend suite, 42.03 seconds.
- Explicit atomic infrastructure: initial missing-interface failures followed by 6 focused passes and 34 existing event/Turso passes.
- Saved scope/concurrency: 53 focused payroll tests passed; deterministic interleavings cover both global transaction flag modes.
- Payroll selection UI/model: 19 focused tests passed after stale capability fix; task-level review approved.
- Legacy payroll workflow test: 9/9 passed after current UI selector updates. Existing payslip/run presentation omits some time tags; the legacy test refresh records those removed presentation assertions separately while retaining period, pay-date, override, payout and recovery checks.
- Monthly model/shared table initial review: 40 focused passes; later checkbox label activation tests pass with 48px coarse-pointer targets.
- Final native browser run: **6/6 passed** in 40.6 seconds, covering desktop/light and mobile/dark. It verifies exact approval and selected payroll payloads, zero-hour employee selection, weekly handoff, tenant replacement, old-backend blocking, mobile horizontal visibility, axe checks and screenshot comparisons.
- Combined feature/shared frontend tests: **109 passed** across 11 files. Additional monthly acceptance coverage: **12 passed**, covering rejection, selection resets, stale responses, weekly recovery ownership and repeated handoff after a saved weekly edit.
- Strict TypeScript and scoped Timesheets lint pass. Production Vite build passes after the final fixes (2.75 seconds); the existing large-chunk warning remains. These are feature-scoped checks, not a claim that the entire frontend test suite or branch-wide lint is clean.

Test-only fixtures live in `frontend/e2e/timesheets-monthly-server.mjs`. They are never imported into production. Native checks use isolated loopback ports 4190/4191 and `frontend/playwright.timesheets-monthly.config.ts`.

## Review and recovery record

Detailed task briefs, exact before-file snapshots, RED/GREEN reports, reviews and decisions remain in `.superpowers/sdd/2026-10-23-timesheets-monthly-review/`. They are retained because the checkout contains mixed uncommitted work and Git commits cannot currently serve as the recovery record for these task-specific changes.

Performance was not compared with Flutter and no improvement is claimed. Live-backend acceptance remains with the user, as requested. This feature does not establish full React migration acceptance or authorize retiring Flutter.

## Screenshots

- [Desktop monthly review](artifacts/timesheets-monthly/desktop.png)
- [Mobile dark monthly review](artifacts/timesheets-monthly/mobile-dark.png)

Browser fixtures contain disposable example data only; these screenshots do not represent live organization records.

## Implementation decisions and costs if wrong

1. Reused the existing migration checkout because its uncommitted dependencies were needed. Cost: less isolation than a clean worktree; before-file snapshots and bounded review diffs preserve attribution.
2. Ran independent atomic-infrastructure and table-model tasks concurrently. Cost: integration conflicts if ownership boundaries were wrong; joined interfaces received task and final review.
3. Used task snapshots instead of broad commits as the review base. Cost: attribution depends on those snapshots, so the SDD recovery directory is retained.
4. Kept legacy all-eligible payroll compatible while requiring confirmed capability for selected payroll. Cost: selected preparation is unavailable until the backend advertises support; this avoids silently widening selection on older servers.
5. Added an authenticated capability endpoint using the existing Employees module permission semantics. Cost: deployment must include that endpoint; payroll availability continues to follow existing entitlement rules.

## Final review follow-up

The independent whole-feature review found no Critical or Important issue. Its two Minor usability findings were fixed: long rosters now keep headings visible in a bounded scroll area, and duplicate employee names show a stable ID in the employee cell and Select/Review labels. Unique-name labels are unchanged.

The final fix wave also added direct event-insert rollback, nonempty filtered-page selection and numeric monthly-cell tests. Focused checks passed: 9 frontend tests and 8 atomic backend tests, strict TypeScript, scoped lint and whitespace validation. All eight native cases are covered: seven passed in the full run (the mobile sticky case was initially skipped), then that mobile case passed separately after enabling it. Both sticky cases scroll real rows and check header coordinates; the existing six flows and screenshot comparisons still pass. Screenshot baselines did not change.

Full backend and combined frontend counts above describe their recorded runs; they were not rerun after these narrow presentation and test-only follow-ups. No financial production code changed in the final fix wave.

Final scoped re-review passed on 2026-10-26 with no residual findings (`final-rereview.md` in the retained SDD workspace). All six implementation tasks are complete locally.
