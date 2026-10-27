# SoloHQ migration execution status

Implementation approved 10 October 2026. Branch: `codex/solohq-react-migration`. Audit/spec/plan commit: `5811620`.

No backend/schema changes, production deployment, cutover or Flutter retirement authorized. Flutter is retained.

## Local verification update — 26 October 2026

All original migration tasks and their local reviews are complete. Monthly Timesheets and saved-employee payroll source implementation are also reviewed; its additive backend migration 28 was explicitly approved, but has not been applied to a live database. The invoice/quote layout and local regression cleanup passed 765 frontend tests, full frontend lint, strict TypeScript and production build. A following currency-display correction passed 177 focused tests and three native viewport cases; twelve broader editor layout cases also passed. Exact scopes and retained fixture diagnostics are in [local-completion.md](implementation-evidence/completion-2026-10-26/local-completion.md) and [editor-layout-fix.md](implementation-evidence/completion-2026-10-26/editor-layout-fix.md).

Live account/backend/provider/storage, matched performance and hosting/cutover acceptance remain open and user-owned. Local implementation completion does not certify controlled replacement readiness.

## Current work

- [x] Task 1: toolchain and shared foundations (independent review approved after two fix rounds)
- [x] Task 2: transport/auth/organization shell/team (local implementation and independent review approved; live checks pending)
- [x] Task 3: money/drafts/import/PDF contracts (local engine implementation and independent review approved; template/live/vector Arabic checks pending)
- [x] Task 4: settings/clients/project core (local implementation and independent review approved; financial integrations/live checks pending)
- [x] Task 5: documents/payment workflows (local implementation and independent review approved; linked/live checks pending)
- [x] Task 6: contract and linked financial workflows (independent local review approved at 9f08fd94; live checks pending)
- [x] Task 7: workforce/compensation/PII/files (independent local review approved at f6e1d457; live gates pending)
- [x] Task 8: weekly timesheets/employee finance (independent local review approved at 19ec3344 after two fix rounds; live gates pending)
- [x] Task 9: payroll/letters/stamper (independent local review approved at 066083df after one fix round; live acceptance user-owned)
- [x] Task 10: UI integration independently approved at 77e626f9 after one fix round; whole-branch review pending; actual backend acceptance user-owned

## Runtime evidence

Bundled Node v24.19.0 located. Isolated `/tmp/rook-migration-tests` Python environment installed from existing backend requirements. Flutter 3.47.6 / Dart 3.13.5 available after granting SDK cache access. Fresh baseline: Flutter tests passed 270/270; analyzer exited successfully with 0 errors/warnings and 2 informational suggestions. Backend pytest passed 1,987 tests with 5 skipped integration cases. Test output includes existing PDF font notices; they are recorded rather than called pristine. Development/test OpenAPI snapshot generated from current routes without lifespan/external service requests.

No live Google sign-in, Turso Cloud, OCI storage, equivalent authenticated performance comparison or production-browser acceptance evidence yet. A complete source migration is distinct from verified controlled-replacement readiness.

## Execution decisions

Migration started in the approved separate branch/directory; recovery moved it into the attached managed worktree after the shared checkout changed. The approved written spec/roadmap is expanded into executable tasks without a new scope or repeated approval question. Superpowers task implementers and independent task reviews are used; ledger is `.superpowers/sdd/2026-10-10-solohq-react-migration/progress.md`.

Flutter JS release build passed (compiler reported 102.1s); artifact/gzip sizes and checksums captured in baseline-results.json. Existing dependency wasm dry-run warnings recorded.

Anonymous Flutter login benchmark: 10 cold + 10 warm local Chromium navigations captured in evidence/flutter-login-baseline.json with a visually inspected screenshot and reproduction script. This is unthrottled local HTTP, no authenticated dataset or interaction; INP/API latency/full-process memory are unmeasured. No React comparison yet.

Shared foundation evidence: commit d23c55b, following initial 32b3249 and fixes c3dcf45. Full suite 29 tests passed before the final isolated logic fix; final focused foundation suite 22/22 passed (four added lifecycle regressions). Full production browser matrix 16/16 and subsequent six focused accessibility checks passed. Strict build and zero-warning lint passed after the final change. Storybook build passed with documented sandbox-settings/chunk advisories; jsx-a11y declares an older peer range although actual rules are tested under ESLint 10. No migrated business-module acceptance claim.

Identity milestone: bc9b2e3 after f39de49. Full frontend67/67 passed; strictbuild and zero-warning lint passed; configured production browser4/4 plus storage regression1/1 passed against test-only MSW loopback API. Independent review found and verified a cross-tab bootstrap replacement fix. Real staging password/Google and deployed cross-tab rotation remain pending. Refresh persistence is an explicit browser-readable compatibility boundary.

Engine milestone: `1522604` after `bd46fda`. Original full frontend suite 237/237; amended covering suite 40/40; strict build and zero-warning lint passed; rebuilt actual Chromium worker/PDF checks 2/2 passed. Independent review verified pre-allocation XLSX row/column bounds, boxed PDF money geometry and recoverable malformed asset errors. Shared 144 source money fixtures retain exact hash. Arabic appearance was manually inspected for one fixture; shaped Arabic is raster and nonsearchable, with mixed-script/vector acceptance pending. ExcelJS deprecated transitives and lazy engine chunk advisories are disclosed debt. Durable reviewed reports are in `implementation-evidence/`.

## Recovery and active checkout

The shared checkout moved to `main` and temporary agents/runtime files disappeared during continuation. Reviewed migration commits remain intact. A native managed worktree is now attached at `/home/bhargav/.codex/worktrees/solohq-react-migration/rook` on `codex/solohq-react-migration`; the shared main checkout is preserved. Task 4 resumes its partial checkpoint `f8b6da4` rather than repeating Tasks 1–3. Task 4 subsequently completed its recovered implementation and passed independent review at `c0f17c4`.

Exact frontend dependencies were restored with the frozen lockfile and pnpm supply-chain check (805 entries). The reviewed money fixture suite passes 147/147 in the recovered runtime. Restored Chromium is 156.0.8078.4 (Playwright build 1248), with an unsupported-host fallback advisory. Historical Flutter browser evidence used Chrome 151 and is not directly comparable; final performance checks require fresh matched samples. Backend/Flutter baseline results above remain historical evidence, not a fresh run in the recovered environment.

## Settings/client/project-core milestone

Task 4 `c0f17c4` after `54a6b9b`: full implementation suite299/299, final pre-review amendment4/4; reviewed fix covering40/40 and rebuilt browser4/4, following initial rebuilt browser8/8. Strict build, zero-warning lint and Storybook passed. Independent review verified owning-module boundaries before feature mounting, editable invalid preferences, shared calendar/UTC date display, metadata preservation, secret lifecycle and rejected asset-stream cancellation. Representative embedded-Inter statement PDF/PNGs and named logs are durable in implementation-evidence/artifacts/. Client statement presentation groups stored currencies without conversion or a mixed grand total. Signed OCI capability URLs remain the inherited storage boundary; live CORS/expiry/tenant-storage isolation and actual provider checks are pending. Unconfigured setup entry JS543.74kB/gzip170.73 and renderer/font size debt await matched performance measurement; this setup-only entry excludes configured business routes. No performance improvement or full replacement acceptance is claimed.

## Document-authoring review milestone

Task 5 implementation `3ca7c6d` adds quote/invoice lists, full document forms, table authoring/import, drafts, lifecycle/PDF partial-failure recovery and payments. Independent review found record-navigation state/PDF lifecycle and Arabic name/reference detection gaps. Fix `0e9361b` resolved both plus row-height alignment and viewer save guards; scoped re-review approved spec compliance and quality. Near-completion full frontend tests passed 351/351 across 35 files; subsequent covering runs passed 39/39, then 25/25 and 17/17 for final duplication/search changes. Final strict build and zero-warning lint passed; Storybook passed. The rebuilt desktop-light/mobile-dark owner/member browser matrix passed 4/4 with keyboard/accessibility checks, real import and generated PDF bytes. Fixtures do not certify live FastAPI/OCI behavior.

The source member-submit sequence calls a manage-only status endpoint. React selects the existing authorized pre-issue document-save contract directly, preserves pending status and does not generate a member PDF; backend authorization is unchanged. Financial totals retain server minor values and transaction currencies. Successful save/status steps survive PDF failure, and explicit retry runs only the unfinished step. Generated Arabic remains visually rendered raster text and non-searchable. Independent review is approved locally. Representative live assets/templates, provider/tenant isolation and matched performance acceptance remain pending.

The reviewed fix passed 45 covering tests, two final affected navigation tests, four targeted native-browser Arabic export cases, strict build and zero-warning lint. Exact reports/logs/PDF artifacts are durable in implementation-evidence. Task 6 linked billing/profitability is implemented at `9d298608` and undergoing independent review. Near-completion tests passed 380/380; final covering tests passed 52/52, native built browser checks 6/6, strict build and lint passed. Local fixtures do not certify live financial/permission/storage acceptance.

Task 6 build attribution: configured Task5 entry692.80kB/gzip215.00 versus configured Task6 entry694.01/gzip215.29 (+1.21/+0.29kB). The unconfigured setup entry remains identical in size/hash. Final benchmarks must use the configured app and matching Flutter/browser/network/dataset conditions; static bundle sizes are not measured speed improvements.

## Contract-billing review milestone

Task 6 implementation `9d298608` and reviewed fix `9f08fd94` cover contracts/SOV/change orders, unbilled claims, job/portfolio profitability and quote/project/milestone/retention workflows. Independent review closed saved-identity loss during source refetch and missing fresh-route eligibility predicates. Saved partial-recovery receipts remain available, completed receipts survive slow navigation, and direct ineligible sources cannot initialize new drafts. Final covering tests54/54, configured build/lint and native desktop/mobile2/2 passed; prior six-case built matrix and full380 are historical pre-fix evidence. Linked actions pass the390px viewport assertion. Exact reports,25logs/context and12representative artifacts are durable in implementation-evidence/artifacts/task6.

Backend calculations/roles/contracts are retained; inherited mixed-currency profitability and quote-to-project interpretation are explicit limitations. Live financial/version/concurrency/transport reconciliation, storage/provider/tenant security and matched performance acceptance remain pending. No cutover or Flutter retirement is recommended.

## Workforce review milestone

Task 7 implementation `214a7acc` covers the employee directory, essential and full forms, profile/reporting lines, lifecycle, compensation revisions and components, assignment history, authenticated attachments and compliance documents. Local-calendar defaults match Flutter with positive/negative timezone tests. The final pre-review full suite passed 430/430 with one worker and unchanged timeouts, after an earlier concurrent run failed seven cases; both runs remain documented. The built workforce matrix passed 6/6 and the final date amendment passed 4/4.

Independent review found repeated reveal/hide dirty-state loss and late deletion navigation. Fix `f6e1d457` closes both; scoped re-review approved spec compliance and quality. Final covering tests passed 35/35, strict build/lint passed, and four targeted built desktop/mobile cases passed. The full 430-test result is pre-fix evidence. Reports and all 85 exact artifact files, including failed runs and inherited logs, are durable under implementation-evidence/artifacts/task7.

Local tests prove hidden-field omission and source payload compatibility. Deployed encryption-dependent preservation, legacy explicit salary synchronization across currencies, employee-document relationship authorization, compensation revision atomicity and real credentials/OCI/provider permissions remain acceptance gates. No backend changes, live writes or production-readiness claim. Timesheets/employee finance and payroll/letters remain Tasks 8/9.

## Timesheet and employee-finance milestone

Task 8 implementation `363a9a1d` covers ordered weekly allocation, project/worker/status filters, partial saves and status actions, plus advances, loans, reimbursements and employee ledger/summary. Review fixes `a54e377b` and `19ec3344` preserve metadata-only installment counts and carry safe recovery receipts across modal/route changes and React subscription replay. Both spec compliance and quality are approved locally. The historical full suite passed477/477 before final amendments; final affected tests passed66/66 after all fixes. Configured build and zero-warning lint passed. Original built matrix10/12, final affected6/6 and first-fix recovery6/6 are separately retained, rather than claimed as one fresh full run. Actual-hook StrictMode RED/GREEN covers the final lifecycle amendment; production native runs do not execute development replay.

Explicit zero regular/overtime fields correct the legacy wire omission and can change persisted split/amounts on an intentional save; exact normal/rest-day/exhausted-quota vectors and acceptance notes are retained. Invalid/negative hour text now errors without deleting work; blank/zero/Remove retain deletion. Unsupported backend finance fields, immutable loan principal editing, mixed-currency aggregates and broader timesheet visibility versus backend entitlement remain explicit boundaries. Same-ID weekly-delete404 receipt recovery is deferred to final integration. Exact reports and raw artifacts are durable under implementation-evidence/artifacts/task8. Overwritten original browser failure contexts and the aborted setup-only build run remain disclosed.

Read-only source drift checkpoint16October: shared main `7c0fa7f` adds auth caching, CORS configuration, dashboard batching and Flutter lazy mounting beyond audited source860ee25b. Migration backend/lib remain identical to that audited source. No merge/rebase/backend changes were made; current deployed-backend compatibility and matched-source performance require final verification. All prior live authentication/tenant/PII/financial/storage/security/performance gates remain open. No cutover or Flutter retirement is recommended.

## Payroll, letters and stamper milestone

Task 9 implementation `cd8230c2` and reviewed fix `066083df` cover payroll, payslips, all nine active letter types/history and selected-page document stamping. Independent spec and quality review are approved after fixing custom SVG proportions, asynchronous mark selection/export guards, unfinished-letter History navigation and shared date display. The original full suite passed534/534 across61files in144.13s before the review fix; final covering tests passed46/46 across13files. Configured strict build/lint passed; the prior Storybook build passed. The final affected browser run passed14/14 in1.6m on desktop/mobile, with actual non-square SVG geometry, selection races, draft Cancel/Discard and adjacent workflows. Earlier composed22-case coverage and all failed runs remain separately retained. These local results do not certify production readiness. Read all four Task9 reports/reviews and artifacts/task9 for exact source/action and validation evidence.

Task 10 still covers dashboard completion, full integration, automated visual regression, matched Flutter/React benchmarks and rollback rehearsal. Real authentication/provider/tenant/storage/financial acceptance gates remain open, including the inherited partially-repaid advance summary/manual-repayment mismatch. The React UI preserves server totals and displays the available remaining balance with an explicit limitation. Flutter and the backend/schema remain preserved.

Latest user direction17October: user will perform live testing against the actual test account; agent work focuses on UI integration. No further credentials or live-access confirmation are required for that frontend work. Live acceptance stays user-owned and pending evidence.


## Final UI integration milestone (Task10 locally reviewed)

The configured React app now includes the real typed dashboard and all source actions, module-aware organization landing, mobile Settings/nested navigation, exact manually attested Flutter quote/invoice draft imports, critical existing replay headers and weekly deletion receipts. Dashboard-disabled organizations enter the first source-ordered available module; direct denials remain authoritative. Exact financial source predicates/currency groups/fixed org-currency goal and incomplete-read unavailable states are documented in the [Task10 report](implementation-evidence/task-10-report.md).

Final frontend full suite579/579 across68files in161.64s (one worker, unchanged10s timeout); strict configured build/lint, Storybook, actual CORS5, shared foundation32 and final no-update configured native16 pass. Ten deterministic visual baselines assert light/dark desktop/mobile dashboard/profile/navigation, with axe/keyboard/zoom and both actual legacy envelope kinds. Earlier failures/baseline creation and all Task9 historical captures remain preserved. Current inventory38/parity54 retain CRLF and user-owned live gates.

Final matched anonymous release samples:10context-cold+10warm per framework/40total on the same Chrome156/host/local network, both actual login renders/enabled Google controls and matching public Flutter web Firebase options. [BENCHMARK_RESULTS](BENCHMARK_RESULTS.md) preserves all seven metrics or explicit unsupported values, hashes/network/cache/dependency limitations and raw distributions; no measured improvement or authenticated acceptance claim. Flutter source is unchanged, but its SDK-selected transient dependencies differ from the historical lock and are archived. Local artifact/deep-link/cache/SW rollback was rehearsed without deploying. The final configured entry698.46kB/gzip216.41 is distinct from setup-only543.74kB/gzip170.73.

All16 exact chronological controller decisions are durable in [DECISIONS_AND_ACCEPTED_DIFFERENCES](DECISIONS_AND_ACCEPTED_DIFFERENCES.md). [FINAL_READINESS](FINAL_READINESS.md) keeps the concrete identity/tenant/PII/relationship/compensation/zero-hours/finance/partialadvance/idempotency/OCI/PDF/draft/device/hosting gates assigned to the user. GitHub Actions retains backend/Flutter checks and adds frontend gates; remote CI and actual backend/provider testing were not executed by this task. Flutter remains retained; no production cutover or push.

Task10 fix1 (18October, scoped re-review approved) repairs coarse dashboard targets/zoom and scratch-dependent benchmark provenance. Fresh affected36unit,10provenance,24native and32foundation cases pass with strict build/lint/Storybook; no whole-suite or40sample repeat. Historical579full-suite and40measurement results remain explicitly tied to their prior source/artifact. R3/inherited real acceptance stays pending; see implementation-evidence/task-10-fix-1-report.md.

19 October combined final review fix wave implements Important R1–R4 and removes minor R5. Actual StrictMode document operations/storage denial and client/page statement ownership now have focused regressions; statements share validated Arabic raster preparation/disposal with document exports. Whole-branch verdict remains With fixes pending one scoped re-review, and controlled replacement remains not ready. See [final-fix-report.md](implementation-evidence/final-fix-report.md) for93 affected pre-feedback-refinement tests,30 final feedback/draft/engine tests and2 native Latin/Arabic statements (plus final4 client ownership checks), exact failure contexts and final strict build/lint results. These are scoped results, not a new579 suite or performance measurement. No backend/Flutter/schema/dependency changes, provider testing, deployment or push; all17 exact rulings and actual-account gates remain unchanged.

## Published local integration approval — 19 October 2026

The one scoped final re-review approved R1–R5 at source28687cb1 with no new blocking regression; see [final-re-review.md](implementation-evidence/final-re-review.md). All10 implementation task reviews and whole-branch/fix reviews are complete. Prior pending-review paragraphs above record their historical milestone. The source/fix checks are scoped and overlapping, not a fresh full-suite count. The current artifact remains unmeasured, and all actual-account/backend/provider/security/template/accessibility/performance/hosting acceptance gates remain open. The collaborative migration branch is published; no merge/deployment/cutover or Flutter retirement was performed.
