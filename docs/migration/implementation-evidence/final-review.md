# Final whole-branch architecture and integration review

19 October 2026. This is the original single final review, resumed after interruption, not a second broad review.

- Base: `860ee25b1cdf1eee5a3b53caf42b30c3f3f41b84`.
- Reviewed head: `a2ebbf3b56cc722208f27fc0f3326124434b928b`; runtime source head `77e626f9` followed by documentation milestone.
- Immutable input: `.superpowers/sdd/2026-10-10-solohq-react-migration/review-860ee25b..a2ebbf3b.diff`. No regenerated diff, source/index/HEAD changes, helper reviewers, live backend/provider calls or repeated full suites.
- Authority: repository AGENTS/CHATGPT/ARCHITECTURE, `frontend/AGENTS.md`, migration ARCHITECTURE_AND_DESIGN/AUDIT/VALIDATION_AND_ROADMAP, inventory/parity, approved plan Global Constraints; canonical sixteen rulings and accepted task reports are context, not substitutes for judgment.
- All file references below are relative to `/home/bhargav/.codex/worktrees/solohq-react-migration/rook` and refer to the reviewed head.

## Strengths

The branch has a coherent separation between immutable session/request context, typed API adapters, tenant-scoped queries, local form state, pure financial models and command workflows. Identity generation checks and workspace remounting address late tenant replies, and financial mutations avoid automatic application retries. Critical POST commands use the existing optional idempotency contract without claiming exactly-once execution.

Authoritative integer minors and transaction currency survive the document, project, client statement, finance and dashboard integrations. Grouped mixed-currency presentation, UTC monthly predicates, explicit timesheet zero allocation, member submission through document-save, and legacy draft attestation are recorded differences rather than silently substituted financial rules. Unknown metadata and hidden-field omission are preserved by the inspected frontend payload paths.

Shared tokens, layouts, controls, tables, state presentation and responsive infrastructure are used across features. The final dashboard/coarse-target/zoom correction is in the shared design system and has scoped evidence. Production route dependencies are lazy, fixture interception is separate, and backend/Flutter CI jobs are retained. The readiness documents accurately distinguish fixture results, pre-fix performance measurements, source drift and actual replacement gates.

## Issues

### Critical

None established by this review. This is not a claim that the untested deployed environment or inherited backend defects are safe.

### Important — R1: Strict Mode effect replay permanently disables document operations

**Locations:** `frontend/src/features/documents/document-editor.tsx:85`, `:117`; `frontend/src/features/documents/document-page.tsx:78`; `frontend/src/features/documents/table-import-dialog.tsx:44`. App entry enables Strict Mode at `frontend/src/app/main.tsx:63`.

Each component creates an AbortController once in a ref and aborts that retained controller in an effect cleanup, without replacing it in setup. In the supported development app, Strict Mode's setup/cleanup/setup replay leaves the live component's controller permanently aborted. The editor's `active()` is consequently false; Save draft returns before making a request (`document-editor.tsx:251`), draft autosave is skipped and preview/workflow completion is disabled. Document detail passes the aborted signal to PDF download/generation. Spreadsheet import uses the same pattern, suppressing completion/error/pending reset after selecting a file.

**Observed trigger/evidence:** The real invoice-new route with fixture API adapters, a valid client and item, and the same Save draft interaction sends one POST without Strict Mode. With Testing Library's root Strict Mode wrapper, it sends zero POSTs and the assertion fails. This is a development runtime defect, not a claim that production React performs the same replay. Detail/import are source-confirmed instances of the same ownership error; no separate native-browser claim is made for those instances.

**Impact:** The normal development workflow cannot save invoices/quotes or exercise the related PDF/import functionality, despite production-preview suites passing. It also exposes incorrect effect ownership.

**Remediation:** Allocate a fresh controller/owner during each effect setup and have cleanup close that captured owner, preserving cancellation and stale-completion protection. Apply the same repair to all three components; do not remove Strict Mode. Add focused Strict Mode integration coverage for save, PDF detail and import, including unmount cancellation.

### Important — R2: Browser storage acquisition failure prevents server document editing

**Location:** `frontend/src/features/documents/document-editor.tsx:99–113`, specifically the unguarded `localStorage` evaluation at `:102`; the legacy draft action also evaluates it directly at `:477`.

The editor evaluates the browser's `localStorage` getter while rendering, before DraftStore's method-level failure handling can run. Browsers/security policies can throw SecurityError from the getter itself. Authentication already tolerates unavailable browser storage via `browserPersistence()`; an authenticated in-memory session can therefore enter this route and encounter a render failure instead of an editable server document. Catching getItem/setItem inside DraftStore does not cover acquisition.

**Observed trigger/evidence:** With only `window.localStorage`'s getter changed to throw `DOMException("Denied", "SecurityError")`, the actual invoice-new route renders its error boundary and never renders Client name. The focused test expecting the usable form fails. No backend failure or corrupt draft was injected.

**Impact:** A local recovery convenience blocks all server invoice/quote authoring in that browser environment. This contradicts `ARCHITECTURE_AND_DESIGN.md:45` (retaining a draft must never block server save) and AUDIT's storage-failure tolerance requirement.

**Remediation:** Acquire draft/legacy storage through a guarded adapter, expose unavailable recovery/autosave feedback, and continue rendering and saving server forms. Cover denied getter as well as failing storage methods. Use the same guarded acquisition for explicit legacy import.

### Important — R3: Client statement PDF ownership follows the organization, not the client/page lifetime

**Locations:** `frontend/src/features/clients/client-page.tsx:47–53`, `:339–352`, `:378`; route reuses the `:clientId` component in `frontend/src/app/router.tsx:172`.

The statement export captures the original client/model, awaits fonts/rendering, and checks only `store.isCurrent(context)` before creating the URL and publishing preview. Navigating between clients in the same organization leaves that context current. ClientPage has no record key or record-scoped export owner. A pending previous-client render can therefore open its result on the new client's detail page, whose download filename uses the new `client.id`. Navigating away entirely also allows a URL to be created after unmount, when no preview effect remains to revoke it.

**Observed trigger/evidence:** With the actual client route/session/adapters and only PDF/font work replaced by a deferred renderer, begin statement generation for client4, navigate to client5 in the same organization, then complete the original render. The old PDF iframe appears and its download name is `statement-5.pdf`. A separate route-exit case generates one URL and zero revocations after unmount. These tests examine ownership, not PDF visual fidelity. They do not establish a cross-tenant exposure: the existing organization/session check still rejects changed context.

**Impact:** Users can view/download the wrong client's financial statement under another client's page/filename. Leaving while generation runs also retains statement bytes in an unreleased Blob URL until document teardown. The preview cleanup effect only handles URLs already committed before cleanup.

**Remediation:** Give the detail/export state an immutable client identity and component lifetime, reset/remount it on client change, and reject late work before URL creation. Capture/dispose the current render owner and URL on route exit as well as tenant changes. Preserve the organization guard. Cover pending render across client change, pending render across unmount, and normal preview close/replacement.

### Important — R4: Statement export never installs the available Arabic shaping adapter

**Location:** `frontend/src/features/clients/client-page.tsx:339–350`; engine rejection at `frontend/src/document-engine/renderer.ts:120–124`.

Statements call renderPdf with Inter fonts only. Unlike invoice/quote export (`frontend/src/features/documents/pdf.ts:234–249`), they never load the Arabic font or provide/dispose a text shaper. Any Arabic text in a rendered client/company/project/address field deterministically rejects export. This is a missing adapter integration, distinct from the acknowledged need to validate more real-world Arabic templates or searchable vector text.

**Observed trigger/evidence:** Run the actual statementPdfSpec/buildStatement/renderPdf path with the bundled Inter bytes and identical empty financial groups. Client name `Client` produces a Blob; changing only the name to `شركة النور` rejects with `DocumentEngineError`, code `unsupported-text`, at renderer.ts:121: “Arabic/RTL PDF shaping is pending validation. Supply a validated text-shaping adapter to export this document.” The statement caller supplies exactly this missing-adapter input.

**Impact:** Arabic client statements cannot be generated at all while the rest of the migrated document workflow has a supported raster shaping path. PDF-01 explicitly includes statements and Arabic/font readability. Task4 disclosed unsupported text while the engine adapter was pending; the final cross-feature integration still omits it. Inspection of legacy clientStatement's Helvetica setup does **not** support claiming that Flutter rendered this case correctly; this is an unmet final integration requirement, not a proven old-client regression.

**Remediation:** Reuse/extract the document text-shaping preparation and disposal for statements, scanning all rendered text, without adding unrelated logo/letterhead behavior absent from source statements. Add a native-browser Arabic statement export check alongside Latin output. Continue to disclose raster/nonsearchable output and leave broad mixed-script/vector/template acceptance open; do not remove the engine's protective rejection or substitute corrupted text.

### Minor — R5: Client detail still says implemented editing routes are pending

**Location:** `frontend/src/features/clients/client-page.tsx:361–364`.

Every client detail shows “Invoice and quote editing routes are pending the document workflow migration.” Those routes are now implemented and linked from that page. Remove this obsolete staged-migration notice so users are not told functioning business workflows are unavailable. No additional test suite is necessary for this copy removal.

## Review coverage and verification boundaries

Review was performed in bounded passes over authored runtime/configuration/tests, using the immutable package and named source files. Generated assets and raw logs were treated as provenance, not mechanically reread as authored code.

| Surface | Review emphasis |
|---|---|
| Identity/transport/cache | Session generation, rotating refresh coordination, captured request context, clear/cancel, route/module boundaries, query and command recovery identity, memory-only PII; storage acquisition exception found in R2. |
| Workflow integration | Dashboard→clients/projects→invoice/quote authoring; linked billing; transitions/payment; partial save/PDF failure; payroll/payslip/advance/loan/week command receipts and fresh-read recovery; employee editor and reveal ownership; settings, letters/history and local stamping. R1/R3/R4 are final integration gaps. |
| Money/source contracts | Safe integers/BigInt calculations, currency precedence and exponents, saved amounts versus previews, statement inclusion, payroll currencies, timesheet allocation and explicit zeros, documented monthly/retention grouping. No new formula change was established. |
| UI/forms/files | Shared layout/control/table/status/token use; form/router unsaved guards; record keys; bounded asset/import handling; Blob/shaper/worker lifetimes; native fixture evidence and zoom/coarse-target correction. |
| Delivery/evidence | Authored CI/build/browser configs, benchmark preflight/context and resolved lock, Flutter build wrapper, configured versus setup builds, anonymous benchmark/rollback scripts, readiness/parity and representative producer/fix/review reports. |

Historical controller-verified evidence includes original579 tests/68 files, original native16, foundation32, CORS5, build/lint/Storybook, forty anonymous navigation samples and local rollback; these were not rerun or independently rehashed by this reviewer. Post-fix evidence is scoped36 covering unit checks,32 foundation and24 native scenarios,10 Node checks and builds/lint/Storybook, not another579-test run. The original forty samples still measure pre-fix247b824b; the77e626f9 artifact is unmeasured. This report does not extrapolate a performance pass.

### New focused probes performed for named unresolved risks

Executed against the reviewed frontend with Node24.19.0 and installed Vitest5.0.3. All harness/config/cache/log files were under `/tmp/rook-final-review`; no source test was added. Config used the real frontend jsdom setup and React plugin with native config loading to avoid checkout cache writes. UI probes used the actual router, SessionStore/providers, fixture API adapters and MSW; no live API/provider requests. Initial temporary runner/config setup failures executed no tests and are not counted as evidence.

| Probe | Observed result |
|---|---|
| `probe.test.tsx`: valid new invoice Save draft, no Strict Mode | PASS,1 POST |
| Same fixture with root Strict Mode enabled | FAIL,0 POSTs instead of1 |
| Same invoice route with localStorage getter throwing SecurityError | FAIL,form missing; router catches render exception |
| `client.test.tsx`: deferred statement result after same-org client-list navigation | FAIL,1 URL created after exit,0 revoked |
| `client-record.test.tsx`: deferred client4 statement after client5 navigation | FAIL,old preview appears with `statement-5.pdf` download |
| `arabic.test.ts`: actual statement spec/render + bundled Inter, Latin client | PASS,Blob produced |
| Same actual renderer with Arabic client name | FAIL,unsupported-text/missing shaping adapter |

Seven targeted assertions: two controls passed, five intentionally expected behaviors failed, establishing four findings. This is not an application-suite result. Runner command pattern from repository root: `NODE24 frontend/node_modules/vitest/vitest.mjs run --config /tmp/rook-final-review/NAME.config.mjs --configLoader native --reporter=verbose`. Temporary files may not survive another session; the setup, inputs, observed outputs and source mechanisms above are the durable evidence. Regression tests belong in the combined fix wave.

## Explicit triage of deferred observations

| Deferred item | Judgment |
|---|---|
| ExcelJS six deprecated transitives | Retain as minor maintenance debt. Deprecation output alone establishes neither exploitability nor runtime failure. No lockfile churn requested for this integration fix wave; track compatibility/security assessment separately. |
| ESLint10 / jsx-a11y declared <=9 peer range | Retain the documented toolchain compatibility debt. Existing lint/rule-execution evidence supports the current local integration; it does not make the upstream declaration compatible. No deprecated downgrade requested. |
| Lazy PDF/import/stamper/worker chunks above500kB | Real performance debt, not a demonstrated regression solely from the warning. Lazy boundaries are present; final-source matched and authenticated measurements remain open. Do not claim threshold compliance or performance equivalence. |
| Storybook timing/sandbox and Vitest/jsdom environment/isolation advice | Tooling/runtime-cost observations remain disclosed; no new production defect established from those messages. Do not suppress evidence or rerun the entire suite to clear advisory output. |
| NO_COLOR/FORCE_COLOR browser warnings | Cosmetic environment noise; no business-flow defect established. Optional test-environment cleanup only. |
| Task8 weekly-delete receipt lifetime / hypothesized repeated404 | Historical404 replay was not an observed failure. Latest Task10 parent receipts/latest outcome handling addresses the actually reproduced lost feedback within the mounted page. Fresh reads block actions when unavailable and determine remaining rows. No new branch finding; longer-lived real-server ambiguous-response behavior remains a separate gate below. |
| Task10 dashboard coarse targets/zoom and benchmark source/lock provenance | Scoped fixes and evidence address the original issues; shared anchor styles preserve general link behavior by restricting button styling to button variants. No new blocker established in the inspected cross-feature use. Pre-fix timing is not reattributed to the fix. |

## Recommendations

Dispatch one combined frontend fix wave for R1–R4 and remove R5. Keep changes within the existing contracts/design system and add focused regressions at the actual ownership/adapter boundaries. Re-review that combined patch once against these findings and its affected call sites. Existing broad evidence need not be repeated without an affected invariant or new failure. Update readiness/parity wording to reflect the fix evidence accurately; leave live gates open.

## Declined to judge — controller adjudication required before verdict acceptance

Each line is an individual behavior considered and set aside from this local branch judgment, with its reason. None is silently certified by task approval or fixture coverage.

1. **Deployed login/Google cancel/refresh/role changes/revocation/multitab/CORS behavior:** actual provider/backend/hosting requests are outside this review's authorization and the user owns account testing; local transport/route mechanics were reviewed.
2. **Exact compatibility with newer main or the currently deployed backend:** this patch targets the immutable audited base; no live backend SHA/contract certification or silent merge was performed. Production authority-cache revocation timing is not established by test-mode fixtures.
3. **Server preservation/encryption of hidden salary/IDs/DOB when frontend omits them:** payload omission is reviewed, but the existing vault-dependent backend behavior requires configured-backend acceptance or separately approved remediation. No reliable capability flag exists to infer safety.
4. **Explicit changed legacy salary synchronization across JPY/USD/KWD:** inherited fixed100 backend synchronization needs real configured-state validation/repair. The disproved unchanged-revealed-salary corruption hypothesis is not a finding.
5. **Server enforcement of employee-document/attachment relationship and OCI metadata/bytes cleanup:** frontend row guards are not proof of backend authorization; real mismatched-ID tests and backend work remain outside this UI patch.
6. **Compensation revision transaction atomicity under failure:** existing delete/close windows need backend fault injection and possibly an approved backend fix, not frontend fixture inference.
7. **PARTIALLY_REPAID summary/manual repayment consistency and concurrent different-key payroll correctness:** inherited reader/action/transaction behavior is not repaired by optional same-key POST replay protection; requires backend acceptance/remediation.
8. **Actual uncertain writes, reservation/replay authorization and persisted financial/file effects after network loss or reload:** local receipts/keys and fresh-read recovery were reviewed, but fixtures cannot prove ledger effects, exactly-once behavior or long-lived server reconciliation. Page-local weekly-delete receipts are not durable server receipts.
9. **Real OCI capability expiry/CORS/tenant storage isolation and uploads/downloads:** the exact credentialless organization-returned branding capability path is intentional and inspected; its deployed security/storage behavior is not an authenticated-proxy guarantee and was not exercised.
10. **Broad Arabic/mixed-script/diacritic/vector-search fidelity and real customer logo/seal/letterhead/multipage/stamp templates:** native local fixtures provide limited appearance evidence. R4's deterministic missing adapter is reported separately; full template/search acceptance cannot be waived by fixing it.
11. **Historical account ownership and recovery from the user's actual Flutter draft/browser origin:** explicit attestation is the accepted boundary, not identity proof. Cross-origin storage access cannot be inferred or automatically enabled; no actual user draft was accessed.
12. **Authenticated performance parity, final-source release timing, INP/API latency/full process memory and large-dataset cost:** anonymous pre-fix measurements and chunk advisories do not answer these questions. The additional dashboard full-list read remains an explicit scaling cost.
13. **Actual deployed switch/rollback/CDN/header/service-worker policy and retirement readiness:** local artifact rollback is a rehearsal, not a production rollback or database rollback. No deployment/cutover was authorized.
14. **Full manual screen-reader, physical touch-device and supported-browser accessibility certification:** inspected shared controls and local axe/keyboard/zoom/screenshot evidence are useful but not a substitute for those acceptance checks.
15. **Whether every dirty dialog's explicit Cancel/close or overlay dismissal and weekly-worker selection should require an additional discard prompt:** the shared route/browser guard and local dismissal paths were inspected, but this review did not establish a universal confirmation contract or run a user-interaction acceptance exercise for those choices. This is not certified as safe against accidental dismissal; controller should decide whether to require a scoped UX acceptance/fix rather than treating it as an observed new financial mutation bug.
16. **Exploitability of deprecated dependencies and exhaustive repository/security certification:** deprecation/peer warnings were triaged, but this is a bounded integration review, not an advisory database audit or penetration test. No vulnerability conclusion is inferred from package age or passing tests.

## Assessment

**Branch integration: With fixes — do not give final integration approval at this head.** R1–R4 are concrete frontend failures at shared lifetime, optional-storage and document-adapter boundaries. They warrant one combined repair and scoped re-review; R5 is a small misleading-copy correction. The overall architecture and documented accepted differences remain sound within the reviewed scope.

**Controlled replacement readiness: Not ready.** Even after these frontend fixes, the explicit live/backend/provider/storage/security/template/accessibility/performance/hosting gates remain open. This review neither authorizes cutover nor recommends retiring Flutter. The user-owned real-account acceptance remains necessary and separate from branch integration approval.
