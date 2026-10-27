# Timesheets Monthly Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let managers review monthly employee hours, approve selected submitted time, and create payroll runs with a saved employee selection.

**Architecture:** Preserve weekly entry and existing server financial calculations. Add typed, persisted employee scope to payroll runs, then compose a monthly employee ledger from existing tenant-scoped roster and timesheet queries. Keep approval and payroll preparation as separate explicit actions.

**Tech Stack:** Existing React 19/TypeScript/Vite, TanStack Query/Table, RHF/Zod, shared design system; existing FastAPI/Pydantic/Turso backend. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-22-timesheets-monthly-review-design.md`

## Execution status — 2026-10-26

Tasks 1–6 are implemented and reviewed. Browser acceptance passes on desktop/light and mobile/dark; both final usability findings and narrow coverage gaps are resolved, with scoped re-review passing. The original step checklists below are the implementation brief; exact command evidence, review findings and deviations are recorded in `.superpowers/sdd/2026-10-23-timesheets-monthly-review/progress.md` and `docs/migration/implementation-evidence/timesheets-monthly-review.md`. No live deployment or database migration has been performed.

## Global constraints

- Keep Flutter intact; no deployment, live database migration, payout, backend replacement or new dependency installation.
- Preserve organization/session scoping, module entitlements, backend authorization, authoritative financial math, metadata and uncertain-write recovery.
- New payroll employee scope is nullable; null/legacy runs mean all eligible employees. Nonempty selected scope must never silently widen.
- Use shared ListPage, DataTable, controls, dialogs, semantic status/color/motion tokens and client pagination. Existing APIs are not server-paginated.
- Current migration branch has substantial pre-existing changes. Do not reset, broadly stage, overwrite or commit other contributors' work. Save task evidence separately; stage only individually reviewed owned hunks if commits are requested.
- Runtime commands below run from the repository root unless prefixed with a working directory. Use bundled Node directly rather than bootstrapping pnpm.

## Review focus

1. A selected employee becomes ineligible before calculation: reject without touching old payslips; Task 2.
2. A calculated run changes scope: old totals cannot remain approvable; Task 2.
3. Transactions are disabled globally: payroll replacement/invalidation must still roll back; Task 1/2.
4. Project/status filtering is active: approval respects the visible time scope, payroll explicitly covers full-period employee time; Task 5.
5. A delayed response returns after organization/period change: no stale employee selection, payroll draft or approval survives; Task 4/5.

## Task 1: Explicit atomic payroll commits

**Files:** `backend/app/turso.py`, `backend/app/events.py`, `backend/tests/fake_turso.py`; new `backend/tests/test_payroll_atomic.py`.

**Interfaces:** Add `TursoPipelineClient.atomic_batch(statements) -> list[ExecuteResult]`, always using the existing transactional Hrana implementation. Extend `UnitOfWork.commit(*, atomic: bool = False)`; true uses atomic_batch for steps plus events independent of the global flag. Existing default calls retain their behavior. FakeTursoClient implements the same public atomic_batch interface using SQLite BEGIN/ROLLBACK/COMMIT without mutating shared flags.

- [ ] Write tests `test_explicit_atomic_uow_rolls_back_steps_and_events` parameterized over global transaction flag false/true. Queue one successful insert followed by a deliberate constraint violation; assert no insert/event survives and flag is unchanged. Test successful commits return existing result/Latest-reference semantics.
- [ ] Run `PYTHONPATH=backend:backend/tests backend/.venv/bin/python -m pytest backend/tests/test_payroll_atomic.py -q`; confirm the missing-interface failure.
- [ ] Add the two public interfaces and fake implementation. Do not change the global transaction default or unrelated call sites.
- [ ] Re-run the tests and relevant existing UnitOfWork/Turso tests identified by `rg --files backend/tests`.

## Task 2: Saved employee scope and safe payroll recalculation

**Files:** `backend/app/migrations.py`, `backend/app/schemas.py`, `backend/app/domain.py`, `backend/app/main.py`; new `backend/app/payroll_scope.py`, `backend/tests/test_payroll_scope.py`; regression `backend/tests/test_payroll.py`.

**Interfaces:** PayrollRunPayload gains `employee_ids: list[positive strict int] | None = None`; normalize duplicates to sorted IDs, reject empty lists/bools/invalid values. Use `model_fields_set` to preserve omitted scope on update. Payroll response shaping exposes employee_ids, excluding storage field. Payroll scope helpers own strict decoding/canonicalization and eligibility comparison; existing financial engine retains its formulas.

- [ ] Write tests for omitted/null create, selected create/read, duplicate canonicalization, omitted update preservation, explicit-null reset, empty/nonpositive/bool IDs, and malformed persisted JSON fail-closed behavior. Assert foreign-tenant/nonemployee/inactive/out-of-period IDs fail as a whole without leaking their identity.
- [ ] Add tests: selected zero-hour salaried employee receives existing salary; unselected eligible colleague gets no payslip; recalculation retains selection; employee eligibility change rejects before replacement; paid/approved mutation guards remain. Preserve existing salary/overtime fixtures.
- [ ] Test authenticated GET `/organizations/{org_id}/payroll-runs/capabilities` returns `{ "employee_scope": true }`, retains list-route tenant/module/role guards, and is not captured by the numeric run route. Implement a typed PayrollCapabilities response model and register the endpoint before run-ID routes.
- [ ] Add `test_changed_calculation_inputs_invalidate_payslips_and_totals` for employee scope, period and currency. Assert DRAFT, zero derived totals/count, no old payslips/calculation warnings, and preserved unrelated metadata. Title/notes-only updates retain calculation.
- [ ] Add failure injection during replacement/invalidation under both global transaction modes. Assert previous run fields, payslips, totals and events remain intact on rollback.
- [ ] Run new tests to confirm failures before implementation.
- [ ] Add next unused migration version (currently 28; recheck at implementation), nullable `employee_ids_json TEXT`, rerunnable duplicate-column handling matching existing migrations. Test migrate twice and that old runs decode to null.
- [ ] Implement save/read and eligibility helpers using existing tenant/worker/status/date predicate. Calculation restricts employees to saved IDs and revalidates before writes. Move deletion into replacement UnitOfWork; use `commit(atomic=True)` for replacement/invalidation. Preserve existing endpoint permissions and idempotency.
- [ ] Run `PYTHONPATH=backend:backend/tests backend/.venv/bin/python -m pytest backend/tests/test_payroll_scope.py backend/tests/test_payroll_atomic.py backend/tests/test_payroll.py -q` and relevant migration tests. Do not use external database URLs.

## Task 3: Typed payroll preparation interface

**Files:** `frontend/openapi.snapshot.json`, `frontend/src/api/generated.ts`, `frontend/src/api/payroll.ts`, `frontend/src/features/payroll/model.ts`, `run-dialogs.tsx`, `run-page.tsx`; new `frontend/src/features/payroll/prepare-payroll.tsx`, `payroll-scope.test.tsx`.

**Interfaces:** Public `PreparePayrollDialog({ periodStart, periodEnd, employeeIds, filteredSource, close })` creates a draft only. RunDialog accepts optional initial period/employee IDs through this wrapper, displays chosen employees, permits explicit all-eligible mode, and preserves saved IDs on edit. Run schema tolerates old absent response field as null. Add payrollApi.capabilities and a tenant-scoped usePayrollCapabilities query for GET `/payroll-runs/capabilities`, parsing `employee_scope: z.literal(true)`. Missing/invalid/error capability disables selected-run creation; 404 explains the backend update requirement, transient failure offers retry. No selected IDs reach an older server.

- [ ] Test monthly defaults, selected IDs sent on save, explicit all-eligible reset, existing absent/null response compatibility, failed save retaining selection, uncertain save blocking duplicate create, and no calculate/approve/pay calls.
- [ ] Test capabilities 404/503/malformed response, success, tenant change and retry. Selected preparation stays disabled until explicit support is confirmed. Do not infer support from payroll-save HTTP success because older Pydantic servers can ignore extra input.
- [ ] Refresh the local OpenAPI snapshot from `app.main:app` without launching/migrating a server; preserve unrelated snapshot fields. Run bundled Node on `frontend/scripts/generate-api.mjs` from frontend.
- [ ] Implement form/read schemas, initial preparation wrapper, selected names/count and full-period warning when filteredSource is true. Preserve unknown metadata and existing recovery.
- [ ] Display persisted scope on run detail. Reuse existing payroll access checks; do not grant preparation to users who lack payroll entitlement.
- [ ] Run focused Vitest payroll model/dialog/API tests and strict TypeScript. Separate any pre-existing document-form failures from these changes.

## Task 4: Monthly review model and shared table selection

**Files:** new `frontend/src/features/timesheets/monthly-model.ts`, `monthly-model.test.ts`, `monthly-review.tsx`; existing `frontend/src/design-system/data-table.tsx`, its tests and `frontend/stories/Foundation.stories.tsx` if the shared extension is necessary.

**Interfaces:** `monthRange(month: string): { start: string; end: string }`; `buildMonthlyRoster(employees: readonly Employee[], entries: readonly Timesheet[]): MonthlyEmployeeRow[]` where each row has employeeId/name, entries, regular/overtime/total and status counts. Historical entry references remain visible. `submittedEntryIds(rows, selectedIds)` returns unique submitted entry IDs only. No expected-hours/payroll-pay calculation.

- [ ] Unit-test February leap/nonleap, year boundaries, duplicate names across IDs, one worker on two projects, no-entry roster members, historical workers and mixed/unknown statuses. Assert unique employee counts and exact persisted hour sums.
- [ ] Establish page-level select-all using TanStack table's actual post-sort/filter/pagination row model, not a separate guessed slice. If needed add optional controlled `rowSelection`/`onRowSelectionChange` to DataTable and a tested reusable selection-column helper with named checkbox/indeterminate behavior. Existing consumers remain unchanged.
- [ ] Test selected state across pagination, current-page select-all, sorting, empty results and loading/error disabled selection. Add Storybook selected/partial/loading states for any shared infrastructure.
- [ ] Implement pure model and monthly-review table. Use existing number/status formatting and DataTable; keep labor cost and billable money out of the primary monthly approval ledger.
- [ ] Run focused Vitest monthly model/DataTable tests before proceeding.

## Task 5: Monthly Timesheets workflow and payroll handoff

**Files:** `frontend/src/features/timesheets/timesheets-page.tsx`, `hooks.ts`; new `monthly-detail.tsx`, `monthly-review.test.tsx`, `frontend/src/design-system/timesheets.css`; preserve `week-dialog.tsx`, `workflow.ts` and their tests.

**Interfaces:** Manager default Monthly review; Weekly entry retains existing behavior. Monthly period queries use current API filters. Detail is composed from actual period records and opens existing week editing. Approval reuses current status endpoint and authoritative updated count. PreparePayrollDialog receives selected eligible employee IDs and full month dates, not filtered timesheet IDs.

- [ ] Component-test one employee row across projects, no-entry employee, exact submitted-entry approval scope, reject reason, unknown/mixed statuses, and no payroll permission leakage.
- [ ] Test selection cleared on month/view/project/status/search/tenant changes; a late prior-period/tenant query cannot restore selection or open a prior draft. Failures retain useful feedback and block ambiguous repeats through existing recovery.
- [ ] Test monthly reads cannot acknowledge full-week recovery receipts. Update existing weekly tests to explicitly enter Weekly entry rather than weakening recovery assertions.
- [ ] Implement month/week navigation, compact labeled metrics, controls, table, details and selection bar. Preserve weekly deletion receipts and authoritative updated count. Keep loading/error/empty states meaningful when roster or entries fail independently; incomplete data cannot drive bulk writes.
- [ ] Show preparation review warning: payroll covers all selected employees' time for the full period, including projects/statuses hidden by table filters. No inferred paid/ready/absence status and no implicit approval/payment.
- [ ] Run new monthly and existing timesheets/model/workflow/recovery tests plus payroll dialog tests. Use scoped lint on changed files.

## Task 6: Browser acceptance and handoff evidence

**Files:** new `frontend/e2e/timesheets-monthly.spec.ts`, `timesheets-monthly-server.mjs`, `frontend/playwright.timesheets-monthly.config.ts`, `docs/migration/implementation-evidence/timesheets-monthly-review.md`.

- [ ] Add isolated deterministic fixtures (new ports checked free first); avoid changing already-dirty workforce/integration fixture servers. Cover two employees, a zero-hour salary employee, mixed submitted/approved entries, two projects, denied/uncertain responses and two tenants.
- [ ] Run desktop/light and mobile/dark flows: monthly period, row detail, week edit, selection and bulk approval, explicit selected payroll draft, persisted run scope, keyboard/focus and tenant reset. Verify required headers/actions fit at normal zoom; no critical axe violations. Capture actual screenshots for user review.
- [ ] Run bundled Node against Vitest, ESLint, TypeScript and Vite build with exact results recorded. Run backend scope/atomic/payroll regressions. Do not claim a passing full build if TypeScript has unrelated failures.
- [ ] Review owned diff against spec; report unresolved issues and any deployment requirement. Performance improvements are not claimed without matched measurements.
- [ ] Record local evidence and show the user screenshots and remaining live acceptance steps. Do not migrate a live database or push/deploy/payout implicitly.

## Commands and execution

Node: `/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`.

From frontend: run Node on `node_modules/vitest/vitest.mjs`, `node_modules/eslint/bin/eslint.js`, `node_modules/typescript/bin/tsc --noEmit`, `node_modules/vite/bin/vite.js build`, and `node_modules/@playwright/test/cli.js test --config playwright.timesheets-monthly.config.ts`.

Use the user's existing preference for collaborative agents. Backend Tasks 1/2 and frontend pure-model/shared-table Task 4 can run independently with disjoint file ownership. Task 3 depends on the confirmed backend capability interface; Task 5 joins both paths; Task 6 validates the result. Preserve the current checkout's uncommitted work and obtain exact patch reviews rather than broad commits.
