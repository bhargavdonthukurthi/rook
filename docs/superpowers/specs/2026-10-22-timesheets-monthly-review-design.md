# Timesheets monthly review and selected-employee payroll

Status: design and implementation approved. Tasks 1–6 implemented and reviewed; browser acceptance, final usability fixes and scoped re-review complete on 2026-10-26. See ../../migration/implementation-evidence/timesheets-monthly-review.md for execution evidence and rollout constraints.

## Outcome and scope

Make Timesheets an employee-focused monthly review workspace. Managers can inspect recorded hours, approve submitted entries for selected employees, and prepare a payroll run containing explicitly selected employees. Preserve weekly entry, existing permissions, authoritative calculations, tenant isolation, and uncertain-write recovery.

The user requested research before page-by-page improvements, starting with Timesheets, and explicitly chose both bulk time approval and employee selection for payroll. This document makes the resulting frontend and backend changes concrete. Payroll approval/payment and other pages are not being redesigned in this iteration.

## Research informing the design

- [Deputy approval workflow](https://help.deputy.com/hc/en-au/articles/6997348381327-Approving-your-team-s-timesheets): selectable review scope, bulk actions and detailed review. Adapt the interaction, not Deputy's permission/status rules.
- [Clockify approvals](https://clockify.me/help/track-time-and-expenses/approval): monthly approval periods and employee checkbox selection.
- [Gusto time tracking](https://support.gusto.com/article/112700542100000/set-up-and-manage-gusto-time-tracking-for-admins): review time before payroll; distinguish a pay period from an overtime workweek.
- [Harvest monthly actuals](https://help.getharvest.com/forecast/schedule/analyze/analyzing-your-team/): compare with configured schedules only. SoloHQ must not invent expected hours or absence from blank dates.
- [Timesheet dashboard concept](https://dribbble.com/shots/23000533-Timesheet-dashboard-UI) and [batch payroll concept](https://dribbble.com/shots/26169660-Batch-payroll): compact controls, neutral surfaces, a dominant data table and explicit confirmation. These are visual concepts, not evidence of working behavior.

## Page design

Use the shared ListPage, DataTable, form, dialog, status and token foundations. No new dependencies.

1. Header: Timesheets, concise period description, Refresh and Log week.
2. View control: Monthly review / Weekly entry. Manager default is Monthly review; preserve the existing weekly workflow and permitted member/viewer access.
3. One compact toolbar: previous/next month, month picker, employee search, project and entry-state filters. Always show the exact inclusive date range.
4. Compact summary: recorded hours, regular/overtime and submitted entries awaiting approval. Clearly state whether metrics represent filtered results; never combine status-filtered rows with an unlabeled unfiltered summary.
5. Monthly table: checkbox, employee, regular hours, overtime, total hours, entry-state breakdown and Review. Use persisted hours, tabular numerals, semantic statuses and generous employee-name space. Include roster employees with no entries; retain historical employees referenced by period entries. Do not show a misleading single monthly status when entries have mixed states.
6. Employee review panel: daily/project breakdown, persisted statuses, notes and existing permitted edit/actions. Weekly entry remains the editing mechanism rather than introducing a second time-saving implementation.
7. Selection toolbar: employee count, eligible submitted-entry count, Approve submitted hours, Reject with reason, Prepare payroll. Disabled actions explain the actual reason. Payroll permission/module entitlement is separate from timesheet approval permission.

Use restrained blue primary actions, centralized status colors, crisp dividers, compact rows and short token-based transitions respecting reduced motion. Avoid decorative graphs or large KPI cards above the table. Desktop table keeps its heading visible; mobile shows essential columns with detail access and never hides the employee/action identity.

## Selection semantics

- Checkboxes select stable employee IDs. Select-all explicitly targets the currently displayed table page; the selected count remains visible across pagination.
- Organization, period, view and filter changes clear selection. A late response from a previous tenant cannot populate the current view.
- Approval operates only on selected employees' currently displayed submitted entries within the active period/project filters. Preview the exact entry count before submission. Rejection requires a reason. Preserve backend transitions, locks and existing uncertain-write recovery.
- Payroll covers the complete chosen pay period for the selected employees, not only a project or status slice. The preparation dialog states this explicitly and warns when the source table was filtered by project/status.
- Payroll creation never implicitly approves hours, calculates a run, approves payroll or records payment. Existing calculation warnings and override controls remain explicit.
- Zero-hour salaried employees remain selectable if eligible; no hours does not imply zero pay. Contractors/inactive or period-ineligible employees cannot be included. The backend validates eligibility again at save and calculation time.

## API and persistence extension

Current calculation selects every active direct employee overlapping the period. Its override checkboxes select unapproved timesheet IDs, not payroll employees. Do not reuse that mechanism for employee scope.

Add an optional typed `employee_ids: list[int] | None` to payroll run create/update and read models. Positive IDs only; normalize unique sorted IDs. Explicit empty lists are invalid. `null` means all eligible employees. On update, omission preserves the saved scope; explicit null returns to all eligible employees. Existing clients omitting the field continue to work.

Add authenticated GET `/organizations/{org_id}/payroll-runs/capabilities` using the same tenant/module/access checks as payroll listing, returning `{ "employee_scope": true }`. Register it before numeric run routes. The frontend queries this capability before selected-run creation; a missing/invalid/error response disables that action with a backend-update/retry explanation. Do not send selected IDs to an older server that might silently ignore the new field. Legacy all-eligible payroll remains available through its existing flow.

Persist the scope in an additive nullable `payroll_runs.employee_ids_json` column. Null represents legacy all-eligible behavior; selected scope stores a validated nonempty JSON array. Shape API output through a single typed decoder; malformed persisted scope fails closed rather than broadening to all employees. No change to existing financial columns, rounding, compensation, leave, overtime, repayment or reimbursement rules.

At create/update, validate every selected employee against organization, direct-worker type, active status and period overlap using the existing eligibility predicate. Reject the entire invalid selection with an actionable generic eligibility error without exposing foreign-tenant employee details. Revalidate on calculation; if eligibility changed, reject before deleting or replacing any payslips. Do not silently omit selected employees.

Calculation restricts the existing employee loop to the saved scope. Recalculation retains the scope. Approved/paid runs retain existing immutability. The run detail shows All eligible employees or Selected employees (count) and the saved selection is visible in the run form.

Editing a calculated run's employee scope, pay period or currency invalidates its derived calculation: atomically remove its draft payslips, zero calculated totals/count, clear calculation exceptions/overrides, and return it to DRAFT. Preserve unrelated metadata. Editing only title/notes must not invalidate the calculation. Approval must never consume totals calculated for an earlier employee scope.

Move existing draft-payslip deletion into the same UnitOfWork as replacement payslips, totals and calculation event. A failed calculation must leave prior payslips/totals intact. Preserve existing endpoint authorization, idempotency handling, recovery and error conventions; no automatic financial-write retries.

The existing UnitOfWork becomes transactional only when a global flag is enabled. Add an explicit atomic commit option for the payroll replacement/invalidation workflows, backed by the existing Hrana transaction implementation regardless of the global flag. Leave other workflows and deployment configuration unchanged. Test rollback with the default flag disabled as well as enabled.

This is an additive schema/API change requiring specific approval under frontend/AGENTS.md rule 2. Do not run a migration against the live backend as part of local implementation.

## Frontend boundaries

- Add pure monthly roster/period/selection helpers beside the timesheets model, with unit tests.
- Keep timesheets-page as view orchestration; separate the monthly review table and employee detail presentation into focused feature components.
- Use existing typed API adapters and tenant-scoped query hooks. Monthly queries must not acknowledge full-week recovery receipts.
- Extend payroll RunDialog through a supported initial-period/employee-selection interface, with a public feature entry point rather than importing screen internals. Keep selected IDs in memory until a run is explicitly saved.
- Extend generated API types using the repository's existing generation process, then update payroll form validation/defaults and API model mapping.
- Do not replace or overwrite unrelated current document/settings/backend changes.

## Acceptance and verification

1. Month boundaries, leap years, historical/no-entry employees, unique employee counts, mixed states and project filtering have pure-model tests.
2. Component tests cover page-level selection, selection reset, role restrictions, keyboard actions, rejection reason, exact submitted-entry scope and failed/uncertain responses.
3. Payroll backend tests cover omitted/null/selected scope; empty/nonpositive IDs; foreign tenant, inactive and contractor rejection; zero-hour salary inclusion; eligibility changes; saved-scope recalculation; immutable paid runs; existing financial fixture parity.
4. Transaction failure tests confirm replacement calculation rolls back payslips and totals together.
5. Browser tests cover desktop/mobile, light/dark, sticky headings, row detail, monthly-to-week entry, bulk approval, selected-run creation and tenant change. Use deterministic fixtures only in tests, never production.
6. Run focused frontend/backend tests, scoped lint, strict TypeScript and frontend build. Report pre-existing failures separately. User retains live-backend acceptance; no production migration, payout or deployment is part of this work.

## Implementation order

1. Add and verify backend scope persistence/validation/calculation and atomic replacement.
2. Update typed frontend payroll contract and run dialog with selection review.
3. Implement monthly employee roster, selection and detail using shared UI; preserve Weekly entry.
4. Connect approval and payroll preparation, then perform browser/accessibility/regression review.

No Flutter deletion, backend replacement, new package installation, production rollout or performance claim is included.
