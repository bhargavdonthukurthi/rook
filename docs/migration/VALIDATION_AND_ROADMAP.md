# Migration roadmap, risks and validation

Historical preapproval roadmap. Implementation was subsequently authorized on the separate React migration branch. Current execution/evidence and remaining user-owned acceptance are in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) and [the Task10 report](implementation-evidence/task-10-report.md); the sequence below is retained as the original plan.

## Recommended implementation order and exit gates

| Order | Work package | Dependencies | Exit evidence |
|---|---|---|---|
| 0 | Approval; establish runnable Flutter/backend baseline; capture browser workflows and fixtures | Audit review; supported SDK/test runtime and staging access | Source SHA, actual tests/logs, screenshots, request/response fixtures, baseline metrics; unresolved current behavior recorded |
| 1 | Create `codex/solohq-react-migration` and separate `frontend/`; build/lint/test/Storybook plumbing; token system/page templates | Approved frontend scope | Strict build; component tests; template stories; no Flutter/backend/schema/deploy change |
| 2 | Typed transport, auth bootstrap/refresh, tenant selection/create/restore, module registry, AppShell, theme, team | Existing auth/context/API contracts; approved token persistence policy | Role/tenant/multi-tab refresh tests; safe-switch race test; real Google/password login in staging |
| 3 | Money/date/metadata/draft adapters; document/spreadsheet/PDF fidelity spikes | Fixtures/current source; central form/table primitives | Shared money fixture parity; import golden cases; PDF renderer feasibility and cost evidence. Resolve blockers early, before broad feature promises |
| 4 | Organization profile/preferences/taxes/branding/modules/API keys/security/notifications/export | Auth; file transport; page templates | All settings actions including show-once key, human approval, delete/restore and role denial pass |
| 5 | Clients and team polish; projects basic CRUD/detail/milestones/expenses | Tenant, DataTable/forms, currency adapters | Client statement/customer-to-invoice fixtures; project read/save/deny/cross-module-off tests |
| 6 | Shared document authoring engine, quotes/invoices lists/forms/details; payments | Clients/projects/taxes/defaults/money/drafts/PDF engines | Save draft/submit/issue/lock/duplicate/transitions/payment/overpay/409/PDF-failure cases pass |
| 7 | Quote conversion, milestone invoice, retention release, contracts/SOV/change orders/profitability | Documents/payments/projects | Full source-to-target transaction graph; partial failure/concurrent duplicate cases; approved workflow-semantic decisions |
| 8 | Employee directory/quick add/editor/profile/PII/documents/attachments/compensation/assignments | Forms/files/org/currency; dedicated workforce DTOs | Role-reveal-save-with-hidden-PII, archive/terminate/restore, document visibility and manager/profile cases |
| 9 | Weekly timesheets and employee finance | Employees/compensation/projects/contracts/money | Week allocation/order/daily-weekly thresholds; approve/reject/lock; loan/advance/reimbursement boundaries and ledger reconciliation |
| 10 | Payroll and payslips | Verified timesheets/compensation/employee finance | Calculate/overrides/exceptions/approve/pay/cancel; duplicate payout prevention; deductions/residuals and payslip traces |
| 11 | All letters, client statement final fidelity and Doc Stamper | Employee PII/files/PDF engine; normalized page transforms | All templates/fonts/Arabic and multi-page merge/stamp fixtures; authenticated history/download/export |
| 12 | Dashboard final aggregation, cross-feature browser QA, performance comparison, accessibility and controlled pilot | All routes and workflows | Every parity row passes; all critical gates satisfied; measured comparison; rollback rehearsal; explicit cutover authorization |

Implement one vertical slice at a time after shared foundations; do not ship all lists while leaving critical editors/actions missing. Dashboard finalization follows its data-producing workflows, although its shell/summary contract can be prototyped earlier. PDF/import spikes happen early because their results affect feasibility and sequencing. Complexity labels are relative (L/M/H/VH), not calendar estimates. Do not promise dates before baseline and spikes expose actual effort.

For each module: attach source behaviors/field boundaries → map route/component/data adapters → implement with shared foundations → compare request/response/persisted state to Flutter → run unit/component/API/browser checks → compare layout/a11y → log evidence → mark complete. Keep API scope, money rules and denial/error behavior in review, not only screenshots. A module cannot be complete with only mocked happy paths.

## Risk register

Risk severity here describes migration impact, not a validated security vulnerability report.

| Risk | Impact/likelihood | Mitigation / required evidence |
|---|---|---|
| Lost Dart business rules (especially weekly allocations/import/PDF) | Critical / high | Port fixtures before rewrite; source map and per-module edge case review; no 'presentation-only' assumptions |
| Changed money rounding/exponents or mixed currencies | Critical / high | Shared fixtures; Python/Dart/TS differential tests; safe integer bounds; stored amounts authoritative; grouping and 0/3 exponent cases |
| Tenant data exposed after async switch/cache reuse | Critical / medium | Org/session-keyed queries, cancel, generation checks, PII/cache reset; delayed-response browser tests plus backend matrix |
| Refresh rotation/persistence breaks login or cross-tab behavior | High / medium | Backend-compatible auth adapter, explicit storage policy, single-flight/cross-tab coordination; expired/revoked/provider-cancel tests |
| Atomic workflow differences and duplicate/partial writes | Critical / high | Dedicated server contracts, idempotent supported creates, expected_updated_at; failure-injection and concurrent scenarios; approve behavioral differences |
| PDF generation omitted, unstable or visually wrong | High / high | Early renderer spike, extraction/page/raster comparison, currency/Arabic font tests, merge/page headers/letterhead fixtures |
| File visibility/access/history lost | High / medium | Authenticated download/upload, attachment/compliance reconciliation, content/size/MIME/hash verification, no client PAR secret |
| Drafts orphaned between clients or users | High / medium | Read-only legacy storage fixture/import, user/org namespacing, versioning, stale comparison, keep Flutter keys and rollback |
| No pagination contracts despite scalable-table requirement | High / high | Explicit full-array interim limit; profile representative datasets; separately approve additive API pagination/filtering; preserve old callers |
| Entitlement/preset drift and fail-open navigation | High / high | Verify current backend registry and inherited visibility; server denies still handled; approved fail-closed/loading policy before rollout |
| Current operational flags/integrations unverified | High / unknown | Staging context/transactions/storage/PII/provider/worker probes; deployment review; actual enabled flags documented without exposing secrets |
| Existing tests/runtime not runnable here | High / observed | Establish approved supported tooling/environment before implementation; historical counts are not current results |
| Design drift and browser accessibility regressions | High / medium | Shared components/templates, lint/Storybook, axe+manual keyboard/screen-reader/zoom checks; real grid/stamper alternative controls |
| Deployment caches/service worker keep wrong frontend | High / medium | Separate origins/path scoping, hashed React assets, entry revalidation, existing service-worker cleanup rehearsal and rollback |
| React peer/library/license/browser support mismatch | Medium / medium | Lock supported versions; compatibility/license spike for import/PDF; CI builds and supported browser matrix |

Separate decisions requiring review: optional backend pagination; cookie auth contract; changing multi-currency summary semantics; replacing two-request project billing flows with atomic endpoints where behavior differs; vector-preserving stamp export; draft storage handover/retention. Do useful source/tests first, then request only the decisions that remain necessary.

## Functional parity strategy

`functional-parity.csv` is the initial release checklist, not proof of coverage. Each row has source files, workflow, test type and expected result with completion/validation state. Use the inventory/evidence indexes to expand field-level boundaries before each feature slice. Preserve source-defined edge cases rather than inventing mandatory fields from SaaS conventions.

Four complementary layers:

1. Pure domain differential tests (Vitest): run `test/fixtures/money_cases.json` through TS/Python/Dart; custom-table/clipboard/import fixtures; dates/timezones; default terms; timesheet week allocation; local summaries; EMI previews vs server result; legacy DTO null/missing/string/metadata cases. Add fixtures when boundaries are absent, without rewriting current financial expectations.
2. Component interactions (Testing Library/user-event): realistic typing, field errors, focus, dialog escape/restore, loading/retry, stale-draft comparisons, keyboard save, hidden PII omission, table sort/filter/page/reset, spreadsheet paste/protected cells, disabled status actions. MSW fixtures live only in test/story tooling.
3. API/contract integration: retain all existing backend tests; generate/review development OpenAPI; compare actual adapters to endpoints; isolated tenant A/B fixtures; anonymous/nonmember/viewer/member/admin/owner/super-admin and keys; module-off/plan-denied; 409/422/429/503; protected foreign IDs and file access. Run live libSQL/Turso staging checks where transaction/storage behavior matters.
4. Browser/manual acceptance (Playwright + human review): real staging API/test tenants, password and Google flow, entity creation through complete business journey, downloads/uploads, unsaved navigation, reload/deep link/back/forward and mobile interactions. Verify persisted server values and event traces, not just toast text. Review keyboard-only, screen reader landmarks/errors/grid, zoom and touch workflows. No production financial writes for test setup.

Critical journeys:

- Login → pick/create tenant → add client/project → quote → approval/conversion → invoice draft/issue → partial/full payment → retention release → client statement/download; verify roles, balances, currency and audit.
- Employee quick add → revision/assignment/docs → multi-project week → submit/approve → contract bill → payroll calculate/override/approve/pay → advance/loan deductions → payslip and ledger; verify no payout duplicates/debt confusion.
- Branding → Arabic/multi-page invoice and all letters → store/download; stamper source pages and normalized placement → exported file; test unavailable storage and rejected upload.
- Tenant A pending request/editor → switch B → delayed response returns → B remains isolated; logout/refresh expiry → protected deep link; export/delete/restore organization; API-key revocation; module disabling keeps records.

For each successful Flutter workflow, capture an isolated initial DB/fixture and clock, input actions, outbound payload, backend response/event IDs and final persisted state. Replay equivalent business actions in React against an equivalent reset environment. Compare financial/state/file invariants. UI pixel equality with Flutter is not required because presentation is redesigned; React visual consistency and document output fidelity are independently reviewed. Differences need a signed acceptance note stating old/new behavior and reason.

No unresolved critical a11y/security issue is an acceptance condition, not a conclusion from this audit. Run dependency checks, strict TypeScript/lint, axe and focused auth/tenant/PII/file probes; manually review areas automation cannot prove. A full security scan can be scheduled separately if desired; this audit has not performed one.

## Performance benchmark protocol

Historical preimplementation protocol: at proposal time no React implementation or comparison measurements existed. Task10 subsequently records fresh, limited local release samples and explicit unsupported/live metrics in its report. No production performance improvement is certified.

Baseline and candidate must record commit, build/runtime versions, production release flags, renderer, browser/OS/hardware, CPU throttling, network latency/bandwidth, location/CDN, API environment, dataset snapshot/count/currency mix, auth/cache state, viewport, time/clock and route/workflow. Flutter has internal widget navigation: match semantic module journeys, not nonexistent Flutter deep links.

Use identical Chrome stable version on a specified reference desktop and an agreed lower-powered/mobile device; record Firefox/Safari compatibility separately. Run release Flutter and production Vite builds served over equivalent HTTPS compression/CDN/cache configuration against identical staging backend/database snapshots. Fix latency/CPU throttling for repeatable lab runs. Alternate execution order; no dev server/HMR comparison.

Test cold login, restored-session dashboard, invoice list/detail/edit with large tables, employee list/profile, timesheet week, payroll detail, XLSX import and multi-page PDF preview/stamp export. Datasets: small business (e.g. 100 clients/500 invoices/50 employees), growth (1,000/10,000/500), and import bounds (10 MiB/100,000 cells) on isolated nonproduction fixtures. Agreed actual counts and realistic document widths replace these planning examples before benchmarking.

| Metric | Measurement | Interpretation |
|---|---|---|
| Initial load | Browser navigation timing, FCP, time to authenticated usable screen, cold/warm runs | Login/network/auth/render must be separated |
| LCP | PerformanceObserver/web-vitals and browser traces | Flutter canvas content can make native LCP semantically unlike React DOM; record a custom 'main content usable' marker alongside it |
| INP | RUM web-vitals at p75 after pilot; Event Timing/Playwright interaction latency and traces in lab | Synthetic clicks are lab proxies, not field INP proof |
| CLS | LayoutShift observer with interaction exclusions and screenshot timeline | Reserve shell/form/table/skeleton space; compare equivalent journeys |
| JavaScript transfer | HAR/resource timing compressed transferred JS; separately report WASM/CanvasKit/fonts/assets and total startup bytes | JS alone understates Flutter payload and expensive PDF/import chunks |
| Runtime memory | Chrome heap snapshots and same-process browser footprint at idle/after list/import/PDF/stamp; optional supported memory API | Include DOM, WASM and image buffers; JS heap alone is incomplete |
| API latency | Resource timing p50/p95 plus backend request/correlation telemetry; request counts and duplicates | Same backend/data/network; frontend caching doesn't make server latency inherently lower |

At least 10 cold and 10 warm repetitions per core scenario; report median, p75/p95 and spread plus failures. Browser APIs may be unsupported: mark N/A with alternate trace evidence, never fabricate zero. Retain raw HAR/traces and small machine-readable summaries. Separate cache hits from network requests and test noncached mutations. Record initial entry, route chunk, document/import chunk and total transfer independently.

Proposed acceptance budgets for approval: field p75 LCP ≤2.5s, INP ≤200ms, CLS ≤0.1 under agreed reference conditions; no regression in critical action latency/API volume; initial JS target ≤250 KiB compressed excluding intentionally lazy tooling; no continuing memory growth after repeated tenant/PDF navigation. These are targets, not observations or unconditional release promises. Calibrate budgets after the Flutter baseline and renderer spike. Runtime memory/API target should be recorded per scenario; the master spec's p95 API <500ms remains a separate backend target.

## Rollback and controlled replacement

Keep Flutter `lib/`, native platforms, pubspec and all tests. Keep independent versioned Flutter/React build artifacts and existing backend/schema contracts. React pilots start on a separate preview origin/explicit entry; use an agreed tenant/cohort switch only after parity gates. Review CORS origin and Firebase authorized domains for preview; Vite's default dev port is not included in backend defaults, so use configured allowed local port or a development proxy without backend change.

No cutover by merging an unverified frontend into existing main deployment. Retain prior static artifact and routing configuration; rehearsal switches the frontend entry back to Flutter while retaining server data. Reconcile unsaved React drafts and already persisted documents/payments; rollback does not reverse legitimate server writes. Test backward-readable payloads/files/metadata from React in Flutter. Avoid a schema migration that makes rollback depend on data reversal.

Release gates: every inventory entry and parity row complete with linked evidence; CI includes old and new suites; critical real-browser journeys and role/tenant/file probes pass; no unresolved critical security/a11y issue; performance measured fairly; backend operational blockers relevant to the pilot resolved; support/monitoring and rollback rehearsal ready; separate explicit cutover approval. Flutter retirement remains a later decision, including native-client implications.
