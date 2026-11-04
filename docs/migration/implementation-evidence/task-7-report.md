# Task 7 recovery report — workforce and compensation

Status: implementation complete with concerns; independent review pending. This is local frontend evidence, not live acceptance or production readiness. Worktree `/home/bhargav/.codex/worktrees/solohq-react-migration/rook`, branch `codex/solohq-react-migration`, task base `638b2e10af4d322fbd9f4c8d0579b803efdca3eb`. No backend, schema, Flutter, dependencies, provider writes, deployment or push changes. Controller-owned `docs/migration/IMPLEMENTATION_STATUS.md` is left unstaged.

## Recovery provenance and TDD limits

Resumed surviving partial `employees` model/forms/directory/API/router/status files rather than regenerating Tasks 1–6. First fresh recovery command was `pnpm test src/features/employees`: 10 model tests passed; component suite could not load because `employee-page.tsx` did not exist. That import failure is not represented as behavioral TDD evidence. The next observed run, after the minimum profile existed, had 13 passing / 4 failing tests, including missing compensation edit and employee upload controls. These earliest Oct15 outputs exist in the tool transcript, not reconstructed raw logs.

During cleanup three original Oct12 logs were discovered in `scratch/artifacts/task7`, contrary to the original recovery handoff's assumption that no logs survived. They are preserved byte-for-byte under `artifacts/task7/inherited-oct12/` (`red-initial.log`, `red-workflows.log`, `green-model.log`). Their dates/provenance are historical; this agent did not observe the original sequence and does not claim complete initial TDD chronology.

Real Oct15 RED evidence observed before corresponding fixes:

| Log in `artifacts/task7/` | Expected failure | Result |
| --- | --- | --- |
| `name-directory-red.log` | Structured first-name edit still sent old canonical name; directory mode retained table | 2 failed / 17 passed |
| `obligation-red.log` | Monthly obligation view absent | 1 failed / 9 passed in component file |
| `document-default-red.log` | Registered document sent PENDING instead of source VERIFIED | 1 failed / 23 passed |
| `status-red.log` | Backend EXPIRING_SOON semantic definition absent | 1 failed / 10 passed in model file |
| `detailed-create-red.log` | Full-form committed creation hit stale unsaved-navigation guard | 1 failed / 26 passed |
| `reporting-red.log` | Full profile reporting lines absent | 1 failed / 16 passed in component file |

Commands use the bundled runtime PATH described below; all were `pnpm test` with the named employee file/directory. Corresponding GREEN evidence is `name-directory-green.log` (19/19), `workforce-green.log` (25/25), `detailed-create-green.log` (27/27), and `workforce-amended.log` (32/32). The final source-local-date correction has its own `local-calendar-red.log` (3 failed / 1 passed against the extracted inherited UTC expression) and `local-calendar-green.log` (36/36 date + workforce checks). Additional denial, lifecycle, transport and late-completion tests verify the recovered implementation; they are not retroactively claimed as original test-first evidence.

## Implemented behavior and source/API/action matrix

Primary sources: `lib/screens/employees_screen.dart` (directory, filters/KPI/actions, overview, revision editor, attachments, full editor); `lib/screens/employee_profile_screen.dart` (overview/reporting/assignment history/compliance/lifecycle); `lib/widgets/quick_add_employee_dialog.dart`; `lib/services/database.dart:65–101` (employee omission); `lib/models/models.dart` (PII flags, pay-type/currency projections); backend `app/main.py:455–579,945–1000`, `app/domain.py:480–1305,1680–1730`, `app/schemas.py:145–219,251–260`, `app/pii.py:19,79–96`.

| Workflow | Existing API | Result / important edges |
| --- | --- | --- |
| Directory | GET `/organizations/{org}/employees` | Real full-array client DataTable; stable IDs, shared search/sort/pagination/loading/empty/error; department/status/staff-vs-contractor filters; alternate directory cards; quick overview. No invented server pagination. |
| Workforce metrics | Same employee rows | Counts active/direct/contractor; monthly fixed-base preview groups currencies separately, divides annual salary by 12 following source, excludes hourly/daily/shift; hidden and variable worker counts explicit. Server pay records remain authoritative. |
| Essential add | POST `/employees` | Only explicit essential fields; optional blank salary/email/role/department omitted. No edit of an existing ID or fabricated rich-form replacement. On receipt, flush clean form state before navigation; failed list refresh never repeats POST. |
| Detailed create/edit | POST `/employees`, PUT `/employees/{id}` | RHF/Zod/shared controls/inline errors/pending and unsaved guard. Complete relational DTO preserves untouched fields and unknown metadata. First/middle/last edits synchronize canonical name. Full-create receipt also clears guard before navigation. |
| Overview/profile | GET `/employees/{id}` | Contact, identity, employment, all source dates, banking/emergency details, manager/direct-report links and retained termination date. Record/user/session/generation/org key remounts the full local workflow. Assignment/history is a separate tab. |
| Audited PII | GET `/employees/{id}/pii` | Manage-only explicit direct request; no Query/Mutation registration, retry, draft, persistent storage, telemetry or logging. Hidden = `pii_masked OR pii_unavailable`. Hide, dialog close, profile tab unmount, record/org/session change discard local reveal. Late request is aborted/gated. |
| Hidden edit | PUT `/employees/{id}` | Omit salary, national_id, passport_number, date_of_birth entirely, including if synthetic hidden form values are supplied. Never send masked placeholders, nulls or empty strings for hidden PII. See mandatory backend preservation gate below. |
| Revealed edit | Same PUT | Overview reveal does not feed the edit dialog. An explicit reveal *inside* the dialog makes revealed PII available only there; unchanged revealed fields are included using source snapshot. Form explicitly explains inclusion on save. Payload test asserts salary 12.501 and revealed identity fields without placing them in caches/storage. No inference about deployed encryption. |
| Assignment changes/history | GET `/employees/{id}/assignments`; complete employee PUT | History is read-only. Role/department/manager/location/employment-type edits use the employee PUT; backend emits history. No invented assignment write endpoint. |
| Terminate | POST `/employees/{id}/terminate` | Manage only; leaving date, reason, notes and optional direct-report reassignment. None means server leaves reports unassigned. Server hierarchy validation authoritative. Dates and counts tested. |
| Archive/restore | POST `/employees/{id}/archive` or `/restore` | Confirmed manage actions; history retained. Restore changes status to Active and retains leaving/termination dates, as backend does. |
| Hard delete | DELETE `/employees/{id}` | Confirmed manage action; descriptive warning that history/direct reports may prevent deletion and archive/terminate preserve history. Server conflict is surfaced through existing sanitized errors. No last-owner rule invented for employment. |
| Revision list/applicability | GET `/employees/{id}/compensations` | Manage only, mounted tab. Inclusive from/to applicability, latest effective_from then ID tie-break; future rows not chosen for earlier dates. No added status filter (backend active lookup also lacks one). |
| Revision create/update/delete | POST `/compensations`, PUT/DELETE `/compensations/{id}` | All source pay models plus accepted API models; actual minor units/currency exponent; rate, overtime rate/multiplier, standard hours, pay group, status, window, notes and components. Preserve unknown agreement/component metadata and untouched fields. Defaults are source 1.5 multiplier, 8/40 hours, ACTIVE. |
| Window policy | Same revision APIs | Reject reversed dates and closed overlaps; warn previous open revision auto-closes day before new start. Same-start explicitly warns existing revision will be replaced (backend deletes it by design). Editing excludes own ID. Preview does not mutate rows. |
| Pay-model metadata | Same revision DTO | LOP divisor; daily qualification/thresholds; shift night premium; preserve unrelated metadata. All component types, amount, percentage, recurrence and taxable flag editable. Changing notes alone preserves exact windows/components/rates. |
| Pay group choice | GET `/pay-groups` | Disabled on loading/error, current missing schedule retained as an option, no silent default overwrite. No new pay-group CRUD. |
| Compliance list/register | GET/POST `/employees/{id}/documents` | Search/type filter, number masked by backend, issue/expiry dates, verification + temporal statuses, notes; add title/type/number/date/status/known employee attachment. Default VERIFIED matches source/backend. No arbitrary file URL fetch. No nonexistent update endpoint. |
| Files/upload | GET/POST `/employees/{id}/attachments` | Authenticated multipart, captured context, max 5 MB guard; upload receipt retained locally even if visibility reconciliation fails. Refresh-only action refetches documents and attachments without reupload. Backend auto-registration plus documents GET reconciliation are preserved. |
| File content | GET `/attachments/{id}/content` | Only rows returned for the current employee (owner_type employee / owner_id matches), credentials stay in API headers. Authenticated Blob download; local URL revoked on close/unmount. No external signed URL forwarding or raw HTML preview. Denied bytes, late A→B completion and foreign owner are tested. Native test downloads actual fixture bytes and checks the Blob URL is revoked after close. |
| File/document deletion | DELETE `/attachments/{id}` or `/employees/{id}/documents/{doc}` | Confirmed manage action from a known displayed row. Invalidate both collections. Document removal also removes its linked attachment according to backend; direct attachment delete removes linked compliance rows. This UI guard is not proof of backend relationship authorization (see gate). |

Detailed employee form includes: name, first/last/middle/preferred name; work/personal email; primary/alternate phone; role, department, nationality; ID/passport/DOB/passport expiry; worker type and contractor classification; worker code; employment type, manager, work location, address; joining/probation/notice/leaving dates; status; salary/currency; termination reason; emergency name/phone/relation and bank/account/IFSC/UPI metadata. The date/manager/termination omission conventions remain compatible with the source API's defaults; unknown metadata is spread before known edits. Termination date is server-owned/read-only.

All feature pages use ListPage/DetailPage/FormPage and the shared controls/dialogs/status/money/date/table system. The existing Storybook FeedbackAndMoney story iterates the registry automatically and therefore covers new employee/compensation/compliance status definitions. No new generic component/variant or CSS spacing system was introduced. Shared `domain/dates.ts` adds the pure `localCalendarDate(clock:Date,timeZone?:string):DateOnly` helper for new UI defaults; existing date-only parsing and rendering are unchanged. Visual correction composes existing metric-grid/field-stack/page-content classes; shared form labels are now also used in profile projections.

### Source-local default-date correction

Flutter quick add `quick_add_employee_dialog.dart:32`, revision editor `employees_screen.dart:3231`, and termination `employee_profile_screen.dart:2130` use local `DateTime.now()` followed by calendar-date formatting. The surviving React partials used UTC `toISOString().slice(0,10)`, which chooses the wrong UI day around midnight in positive/negative offsets. No existing shared local-calendar helper existed. The old UTC expression was extracted unchanged to expose the boundary in tests, then corrected after observing three real assertion failures (Asia/Kolkata +05:30, America/Los_Angeles negative offset, Pacific/Kiritimati +14; UTC control passed). `localCalendarDate` formats explicit clock input in the specified/default-local timezone and validates the calendar result. Quick/full joining, termination leaving, revision start, and compensation as-of defaults now use it; supplied/stored dates and backend UTC fallback semantics do not change. The fourth unit case also verifies stored date-only parsing remains unchanged.

`browser-local-calendar.log` covers those five UI defaults at actual positive/negative browser timezone boundaries in both desktop/mobile projects, with an installed fixed clock. The earlier six-case UTC role/PII/files/compensation matrix remains valid for those unchanged behaviors; it is not unnecessarily rerun for date-default-only changes. A premature full-suite confirmation was stopped when this mismatch was identified; owned Vitest process exit143 and partial raw output are preserved as `full-suite-pre-date-aborted.log`, not a passing run. Final complete confirmation ran after all amended checks with one worker and unchanged timeout: all430 tests passed across43 files in129.99s, with build/lint/native idle. Exact `full-suite-confirmation.log` is the accepted final aggregate evidence; original aggregate failures remain preserved and are not erased by this result.

## Fresh verification and exact limitations

Runtime prefix used for commands:

`PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH`

Node 24.19 / pnpm 11.25, existing pinned lock/dependencies retained. Commands run from the explicit migration `frontend/` directory unless shown with `pnpm --dir frontend` from its parent.

| Evidence | Command/result |
| --- | --- |
| Final covering tests | `pnpm test src/domain/local-calendar.test.ts src/features/employees --maxWorkers=1` → 36/36 passing, 4 files; `local-calendar-green.log`. Same configured 10s per-test limit; no skipped tests. |
| Full suite attempt | `pnpm test` → **419 passed / 7 failed**, 42 files (37 passed / 5 failed), duration152.33s. Exact `full-suite.log` retained; it ran concurrently with build/lint. Not a green full-suite claim. |
| Named affected diagnostic | `pnpm test src/app/identity-flows.test.tsx src/features/billing/billing.test.tsx src/features/documents/documents.test.tsx src/features/projects/projects.test.tsx src/features/employees --maxWorkers=1` → **87/87 passing**, 7 files,62.19s, unchanged10s timeout; `affected-isolated.log`. Build/lint idle. No code fix applied for the seven aggregate failures. Timing/resource contention is consistent with the isolated result, not a proven cause. |
| Final complete confirmation | `pnpm test --maxWorkers=1` → **430/430 passing**,43/43 files,129.99s, unchanged10s timeout; `full-suite-confirmation.log`. This controller-required confirmation followed the final date amendment and all other validation was idle. |
| Final amended build | `VITE_API_BASE_URL=http://127.0.0.1:4184 pnpm build` → exit0, strict tsc + Vite; `build-date-final.log` (latest final source build). Earlier strict-date-state inference failure is retained as `build-date-type-red.log`; the input state was typed string without changing stored date contracts. Existing >500kB chunk advisory remains (main/vendor and document renderer); no performance equivalence claimed. |
| Final amended lint | `pnpm lint` → exit0; `lint-date-final.log` (latest final source lint). Browser-fixture-only correction was also checked by `lint-browser-fixture.log`. |
| Date-default native amendment | `pnpm exec playwright test --config playwright.workforce.config.ts --grep 'local calendar defaults'` → **4/4 passing**,15.3s; `browser-local-calendar.log`. Actual Kolkata/LosAngeles timezones, fixed clock, desktop/mobile. Final built source, including branded-date state correction. |
| Native matrix | `env -u NO_COLOR -u FORCE_COLOR SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome pnpm exec playwright test --config playwright.workforce.config.ts`; **6/6 passing**,27.2s from `browser-accepted.log`. Chrome for Testing156.0.8078.4, 1440×1000 light and390×900 dark, real built Vite app, real HTTP fixture server. This is local fixture evidence, not live authorization/storage certification. |

All seven original full-suite failures, retained with assertions/stacks:

1. `identity-flows.test.tsx`: self demotion refreshes authoritative role and removes management controls when another owner remains — unable to find row `/A User/`.
2. `billing.test.tsx`: contract SOV editor preserves fields and approved status transaction updates totals — missing Edit SOV item button.
3. `billing.test.tsx`: contract claim uses preselected sources and server invoice identity — 10s timeout.
4. `billing.test.tsx`: review editor saves once, keeps identity across edits and retries quote link only — 10s timeout.
5. `documents.test.tsx`: invoice detail payments round to currency minor units; refresh server balance and removal without optimistic updates — 10s timeout.
6. `workforce.test.tsx`: upload retains a saved receipt when document reconciliation fails and offers refresh without reupload — missing Documents & compliance button during query wait.
7. `projects.test.tsx`: project edit preserves metadata, dates and client relationship; milestone status retains server amount and expense edit uses real DTO — 10s timeout.

Systematic debugging: inspected exact failures and source paths; no causal production change in identity/billing/document/project files; smallest diagnostic changed worker concurrency and removed simultaneous build/lint, keeping tests/timeouts unchanged. All seven failed cases and their complete containing files passed in that diagnostic. The controller requested one final complete confirmation after the date amendment: it passed430/430 with one worker. This establishes a passing final local suite while preserving the earlier aggregate failure and not proving a contention cause. Final Task10 changes still require their own fresh aggregate run.

Browser provenance: first run `browser-first.log` was4/6; fixture read username instead of actual LoginRequest.email. Second run `browser-second-role-refresh-red.log` was4/6: role was fixed at login but fixture refresh returned owner after page reload. SessionStore bootstrap/persistence trace confirmed the latter cause; role-specific refresh tokens and explicit before/after reload role assertions correct it. Neither early run is claimed as viewer/member acceptance. Third run (`browser-third-mobile-precondition-red.log`) passed3desktop but a fixture role-presence precondition incorrectly required the intentionally collapsed mobile sidebar text to be visible. It now asserts exact role DOM presence before/after reload; product role-control and visible-UI assertions remain unchanged. The final six-case run passes all6 with correct roles. First/second/third screenshots, request captures and failure contexts are preserved in corresponding subdirectories. Accepted screenshots `profile-workforce-{desktop,mobile-dark}.png` and `files-workforce-{desktop,mobile-dark}.png` were visually inspected; native role/payload captures `requests-workforce-*.json` contain fixture records only. Native raw failures are not hidden by runner retries (retries0).

## Mandatory unresolved backend/live gates

1. **Masked-field preservation depends on deployed encryption, which the public response cannot identify.** `domain._employee_pii_columns:618–634` only restores omitted values from the current row when `vault.enabled`; unkeyed mode uses EmployeePayload defaults (`schemas.py:191,198–200`: salary0, ID/passport empty, DOB null). `pii.shape_employee:79–96` returns only `pii_masked`/`pii_unavailable`, removes ciphertext, and masking is independent of encryption. Therefore a masked plaintext deployment can overwrite hidden values on a source-compatible PUT, and no frontend flag can distinguish it from a valid encrypted deployment. Controller ruling: preserve source omission, no guessed flag, no masked placeholders, no globally disabled valid edits. Real preservation must be demonstrated against configured backend or receive separately approved backend correction before acceptance. Local tests prove exact omission only.

2. **Salary/compensation synchronization has inherited source behavior, with a corrected reachability analysis.** Overview reveal stays separate from Edit; explicit in-dialog reveal includes untouched salary in that save, matching Flutter `_editEmployee:647–665` and `database.dart:93–99`. However **unchanged revealed salary does not trigger encrypted compensation rewrites**: `_employee_pii_columns:634` returns BLANK salary None to the local `salary` variable; `save_employee:785–797` skips the salary comparison unless employment type changes. Unkeyed unchanged salary compares equal and also skips. An earlier recovery hypothesis about unchanged revealed salary corruption was disproven and superseded. The real inherited exponent concern is unkeyed *explicit salary change*: the legacy sync uses `int(round(target_rate*100))` regardless of employee currency at796–797; configured encrypted salary edits also do not independently enter that sync. No frontend compensation/inverse algorithm or salary-specific payload divergence was added. Real salary/edit/employment-type/compensation behavior across configured encryption modes/currencies remains a mandatory financial acceptance gate. Separate compensation APIs use correct currency-exponent minor fields (`domain.py:1190–1197`), verified by DTO tests.

3. **Document relationship authorization is not proven by known-row UI.** `delete_employee_document:1039–1045` verifies employee and document independently under org, then deletes attachment by document attachment_id without validating document.employee_id or attachment owner relation. Registration `save_employee_document:995–1033` also accepts attachment_id without proving ownership. Frontend only selects current employee's known rows and fetches content via known ownership guard; this does not repair server authorization. Requires separate backend/security acceptance, no backend change authorized here. Document deletion also follows the source SQL attachment-row behavior, not the direct attachment storage cleanup path; OCI object cleanup is not certified.

4. **Revision window mutations are not claimed atomic.** Same-start deletion and previous-open closure occur before the compensation UnitOfWork (`domain.py:1161–1170`); later failure may leave partial server effects. UI warns replacement, validates known windows, does not optimistic-write or auto-retry financial writes. A stale concurrent revision can still be rejected or have source backend side effects. Live transactional/storage verification remains pending.

5. No real tenant/PII/provider/storage writes were performed. Live role/module/tenant permissions, masked preservation, configured backend/OCI upload/download/delete, expired real credentials, performance comparison, and final Task10 aggregate suite on that future code remain open. The current final Task7 aggregate suite passed430/430. No cutover/Flutter retirement approval claimed.

## Actual consumer contracts for Tasks 8/9

- `features/employees/model.ts`: runtime `employeeSchema`, `compensationSchema`, `componentSchema`, `assignmentSchema`, `employeeDocumentSchema`, `attachmentSchema`, `payGroupSchema`; types `Employee`, `Compensation`, `EmployeeDocument`, `Attachment`, `EmployeeForm`, `QuickForm`, `CompensationForm`. `employeeTextFields`, `employeeDates`, `employeeMetaFields`, `employeeLabels` are exported projections.
- Pure helpers: `piiHidden(row)`, `employeeDisplayName(row)`, `employeeCurrency(row,fallback)`, `lifecycleActions(role,status)`, `employeeDefaults(row?,currency,today?)`, `employeePayload(values,row?)`, `quickPayload(values)`, `activeCompensation(rows,date)`, `compensationWindow(rows,from,to,id?) → {error,effect}`, `compensationDefaults(row?,currency)`, `compensationPayload(values,row?)`, `workforceObligation(rows,fallback) → {amounts:[{currency,minor}],variable,hidden}`. Pay calculations beyond those previews are not introduced.
- `hooks.ts`: `useEmployees(enabled=true)`, `useEmployee(id)`, `useEmployeeResource(resource,id,enabled=true)` where resource assignments/documents/attachments/compensations; documents key is employee-documents. Query keys use captured sessionKey/userId/generation/orgId + resource/id. `usePii(id)` returns `{revealed,error,pending,reveal,hide}` and must remain mounted inside a record/identity-keyed owner; never move revealed values to query/mutation/storage/draft state. Existing task route provides this owner key.
- `localCalendarDate(clock,timeZone?)` is exported from shared `domain/dates.ts`; future UI defaults can reuse it while keeping stored dates untouched.
- `workforceResources`: employees, employee, assignments, employee-documents, attachments, compensations, timesheets, payroll, employee-finance, projects, profitability, portfolio. Tasks8/9 should add their actual new financial/payroll keys when those exist rather than assume undocumented resource names.
- `employeesApi`: list/get/reveal/save/lifecycle/remove; assignments; documents/saveDocument/deleteDocument; attachments/upload/content/deleteAttachment; compensations/activeCompensation/saveCompensation/deleteCompensation; payGroups. Every method takes `(ApiClient, RequestContext, ...)`, ID first for employee-scoped methods. list/get/resources take optional AbortSignal; save takes `(body,id?)`; lifecycle `(id,terminate|archive|restore,body?)`; content/deleteAttachment `(employeeId,knownAttachment,signal?)` guards employee ownership; saveCompensation `(employeeId,body,revisionId?)`. activeCompensation returns Compensation or `{}` and supports optional date. No invented backend contracts.
- Reusable feature entries: `EmployeeDialog({current?,close,onSaved?})`, `QuickAddEmployeeDialog({close,full,onSaved})`, `EmployeeActions({employee})`, `EmployeeOverview({employee})`, `LifecycleDialog({employee,kind,close,onSaved?})`, `CompensationPanel({employeeId})`, `CompensationDialog({employeeId,current?,rows,close})`, `FilesPanel({employeeId})`. Default list/profile routes are lazy under employee ModuleBoundary. Screens should not import another feature's internal page; use model/hooks/API contracts.
- Source timesheet, employee financial hub, activity ledger, payroll/payslip and letter/stamper workflows remain Tasks8/9. This task does not claim those profile tabs or workflows migrated. Existing pending routes remain honest. Controller owns inventory/status updates.

## Self-review and files

Recovered and retained all partial files; added missing profile, compensation and files panels plus actual transport/browser tests. Corrected concrete naming, directory toggle, source defaults/statuses, full/quick create unsaved-navigation receipt handling and responsive source field projections. No production fetch outside adapter, no invented fallback records, no raw color/spacing system, no dependency changes. Full diff whitespace check clean. Forms/panels are substantial because source fields/actions are substantial (about500–560 lines each); no unrelated structural refactor performed.

Changed frontend scope: `src/api/employees.ts`; `src/features/employees/{model.ts,model.test.ts,transport.test.ts,hooks.ts,employee-dialog.tsx,lifecycle-dialog.tsx,employees-page.tsx,employee-page.tsx,compensation-panel.tsx,files-panel.tsx,workforce.test.tsx}`; `src/app/router.tsx`; `src/design-system/display.tsx`; `src/domain/dates.ts`; `src/domain/local-calendar.test.ts`; `e2e/workforce-server.mjs`; `e2e/workforce.spec.ts`; `playwright.workforce.config.ts`. All evidence/report files remain in the ignored plan workspace for controller review/mirroring. No scratch directory remains after preserving historical logs and relocating only task-owned duplicate artifacts.

Final verification complete: covering36/36; final aggregate430/430; native6/6 plus timezone4/4; final strict build/lint pass; whitespace checks clean. Scoped frontend commit is recorded below after creation. No production readiness or live backend financial/PII preservation claim.

Scoped commit: `214a7acc` — `feat(frontend): migrate workforce profiles and compensation workflows` (19 frontend files,5170 insertions). Controller status document remains the sole unstaged modification.


---

# Task 7 fix round 1 — review Important 1 and 2

Date: 2026-10-15. Base: `214a7acca5eebe8664b5bf24613d0d6efa952689`. Scoped fixes implemented and covering validation passed; independent scoped re-review remains pending. This report supersedes the original report's final-code validation wording for the amended files: the full 430/430 suite belongs to the pre-fix commit, not this fix. No unaffected full-suite or timezone/browser matrix was repeated.

## Review and root causes

Read the complete `task-7-review-1.md` and receiving-code-review guidance before implementation. Followed systematic debugging, behavioral RED/GREEN and verification-before-completion. The two binding Important findings were reproduced with UI tests through the actual form/router/API adapters.

1. `setValue(..., {shouldDirty:false})` did not clear existing sensitive field dirtiness. After Reveal/edit/Hide/Reveal, submit treated blank masked defaults as edited values rather than using the new audited snapshot. `fix1-pii-red.log` captures the exact expected fresh salary44.123/ID/passport/DOB versus actual salary0, empty IDs/passport and absent DOB (1failed/33passed). The unrelated phone777 edit survived, confirming the defect was the sensitive-field baseline.
2. Tenant/session currentness alone did not establish the lifetime of employee A's mounted dialog. The late successful DELETE invoked A's retained `onSaved(undefined)` after navigating to B, reaching the directory navigation in `employee-page.tsx:72–73`. `fix1-lifecycle-red.log` captures expected `/org/21/employees/8`, received `/org/21/employees` (1failed/34passed).

## Source changes and actual consumers

- `frontend/src/features/employees/employee-dialog.tsx:74–87`: reset only salary/national_id/passport_number/date_of_birth with RHF `resetField`, clearing dirty/touched/error state on Hide while keeping unrelated edits. Each newly mounted audited snapshot also resets those four individual fields to a fresh default baseline. Existing `employeePayload`, omission rules and source-compatible inclusion of revealed fields remain unchanged; no API/export/model contract changed. Detailed create/edit uses this shared dialog. The quick-add implementation in the same file is unchanged. Revealed values remain form/hook-local and are not Query/Mutation/storage/draft data.
- `frontend/src/features/employees/lifecycle-dialog.tsx:44–51,62–95`: an effect-owned lifetime is retired on unmount, employee/kind/context change. Capture it at action start and require that active exact owner plus current session before form reset, `onSaved`, or close. The write still resolves normally through the unchanged `useResourceAction`, so captured-context resources are invalidated for the committed action. DELETE can no longer run A's navigation callback after A unmounts. The same local-completion guard applies to terminate/archive/restore. Close handlers also reject retired unmounted dialogs.
- `lifecycle-dialog.tsx:141–145`: validation is invoked inside the submit event handler, consistent with the existing table-import form pattern. This avoids passing the lifetime-ref-capturing callback to `handleSubmit` during render. The initial strict lint failure and prior successful focused/build runs are preserved with `-pre-submit-wrapper.log`; the amendment was followed by fresh sequential covering tests/build/lint/native checks.
- `frontend/src/features/employees/workforce.test.tsx:731,812,864`: three new UI regressions cover all four fresh sensitive values, discarded sensitive validation error, unrelated phone edits, exact hidden omission, absence from query/mutation/storage caches, and delayed committed DELETE A→B with observed actual resource invalidation and no A modal/navigation.
- `frontend/e2e/workforce-server.mjs` and `workforce.spec.ts:324,408`: test-only repeated fresh reveal snapshots, a held DELETE and explicit release receipt; masked public response restored after fixture PUT. Browser tests exercise actual built UI/payloads. For successful deletion A reports to B, so A has no direct reports and the fixture does not contradict the source's direct-report restriction. The DELETE test uses SPA B→A then browser-back to B while the request remains pending, releases A, observes 204 and B refetch, and verifies B stays current without A's modal.

Only these five frontend files changed. No downstream Task8/9 exports or shared generic components changed; consumers continue using the same component props, adapters, DTOs and invalidation lists. No backend/schema/Flutter/dependency/provider writes, live sensitive data, push or deployment.

## Exact commands and evidence

All commands ran in `/home/bhargav/.codex/worktrees/solohq-react-migration/rook`, with the retained Node24/pnpm11 runtime:

```sh
export PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH
DEBUG_PRINT_LIMIT=0 pnpm --dir frontend test src/features/employees --maxWorkers=1
VITE_API_BASE_URL=http://127.0.0.1:4184 pnpm --dir frontend build
pnpm --dir frontend lint
env -u NO_COLOR -u FORCE_COLOR SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome pnpm --dir frontend exec playwright test --config playwright.workforce.config.ts --grep 'fix round 1'
git diff --check
```

Raw unedited stdout/stderr is under `artifacts/task7/`:

| Evidence | Actual outcome |
| --- | --- |
| `fix1-pii-red.log` | 1failed/33passed,34total, expected repeated-reveal payload assertion |
| `fix1-pii-green.log` | 34/34,3files,15.23s after field reset |
| `fix1-lifecycle-red.log` | 1failed/34passed,35total, expected B-route assertion |
| `fix1-lifecycle-green.log` | 35/35,3files,15.14s after lifetime guard |
| `fix1-focused-final-pre-submit-wrapper.log` | 35/35,3files,17.25s; before lint correction |
| `fix1-build-pre-submit-wrapper.log` | build passed; before lint correction |
| `fix1-lint-pre-submit-wrapper.log` | 1 react-hooks/refs error at lifecycle handleSubmit callback; preserved failure |
| `fix1-focused-final.log` | final amended code35/35,3files,12.69s |
| `fix1-build.log` | final TypeScript/Vite build passed,2424modules,2.28s; existing >500kB advisory visible |
| `fix1-lint.log` | final `eslint . --max-warnings 0`, exit0 |
| `fix1-browser.log` | final built Chrome156 desktop1440×1000 and mobile390×900dark,4/4,12.0s,1worker,no retries |

Final checks ran sequentially, each prior command succeeding before the next. Whitespace check exit0. Initial usage-limit interruption rejected a correction/validation command before execution; it did not produce a hidden test run or native result. Resumed that missing correction and validation after explicit continue. No fabricated chronology, replaced failed log, timeout increase or suppressed assertion. Final native cases use synthetic fixtures only, and are not configured-backend acceptance.

## Remaining acceptance gates

All prior live gates remain unchanged: hidden omission only preserves PII under configured backend vault behavior, unkeyed schema defaults may overwrite omitted fields; actual configured-backend preservation still requires evidence or approved backend correction. Public PII flags do not identify encryption mode. Preserve the corrected salary source trace: encrypted local plaintext salary is BLANK None and does not independently enter legacy comparison for unchanged revealed salary; explicit unkeyed changes still have the inherited fixed100 compensation-sync concern. Local payload compatibility is not a financial preservation guarantee. Server document/attachment relationship authorization, same-start/open-window revision atomicity, real permissions/OCI/provider credentials/performance and production readiness are unresolved acceptance gates. No frontend workaround or backend fix was attempted.

Scoped fix commit: `f6e1d457` — `fix(frontend): reset revealed PII and guard late lifecycle completion` (5 frontend files,407insertions/26deletions). Controller status stays unstaged. Scoped re-review must assess the immutable fix package before acceptance.
