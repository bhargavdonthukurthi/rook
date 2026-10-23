# Monthly Timesheets and selected payroll — local implementation evidence

Date: 2026-10-23. Implementation is on the existing `codex/solohq-react-migration` checkout. No live API/database migration, deployment, payout, Flutter removal, commit or push was performed for this feature.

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

## Verification recorded so far

- Backend after the final concurrency fix: **2,038 passed, 5 skipped**, full local backend suite, 42.03 seconds.
- Explicit atomic infrastructure: initial missing-interface failures followed by 6 focused passes and 34 existing event/Turso passes.
- Saved scope/concurrency: 53 focused payroll tests passed; deterministic interleavings cover both global transaction flag modes.
- Payroll selection UI/model: 19 focused tests passed after stale capability fix; task-level review approved.
- Legacy payroll workflow test: 9/9 passed after current UI selector updates. Existing payslip/run presentation omits some time tags; the legacy test refresh records those removed presentation assertions separately while retaining period, pay-date, override, payout and recovery checks.
- Monthly model/shared table initial review: 40 focused passes; later checkbox label activation tests pass with 48px coarse-pointer targets.
- Preliminary native desktop and mobile-dark runs: 2/2 each passed. Final native run adds weekly handoff/tenant change and requires Review to remain inside the mobile viewport; final results are appended below when complete.

Test-only fixtures live in `frontend/e2e/timesheets-monthly-server.mjs`. They are never imported into production. Native checks use isolated loopback ports 4190/4191 and `frontend/playwright.timesheets-monthly.config.ts`.

## Review and recovery record

Detailed task briefs, exact before-file snapshots, RED/GREEN reports, reviews and decisions remain in `.superpowers/sdd/2026-10-23-timesheets-monthly-review/`. They are retained because the checkout contains mixed uncommitted work and Git commits cannot currently serve as the recovery record for these task-specific changes.

Performance was not compared with Flutter and no improvement is claimed. Live-backend acceptance remains with the user, as requested. This feature does not establish full React migration acceptance or authorize retiring Flutter.
