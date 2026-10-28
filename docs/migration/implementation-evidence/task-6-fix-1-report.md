# Task6 fix1 report

Status: DONE_WITH_CONCERNS — both Important review findings addressed locally; independent re-review and previously listed live gates remain pending.
Review base: 9d29860828649c884f7b5210fe720d99df42101c. Fix commit: 9f08fd945e5ae3e8ebb0faee08a17fee758b30e3.
Binding review: .superpowers/sdd/2026-10-10-solohq-react-migration/task-6-review-1.md, Important1/2. Entire report read; controller confirmed source compatibility and no plan conflict. Only frontend fixes/test harness changed, no subagents/backend/Flutter/schema/package/lock/provider writes/push/deployment. Controller status document left unstaged.

## Finding1 — initialized source/editor/controller and committed identity

Cause reproduced: after target invoice POST succeeded, DocumentEditor awaited broad document/project/milestone invalidation before calling onSaved; a resulting source503 replaced LinkedEditor with ErrorState, destroyed its controller and initialized another null-ID editor on read retry. A later source read error could likewise erase link-failed receipt. Saved target identity could then be lost and a further Save issue another POST.

LinkedSource now retains one initialized draft/tax/link snapshot for the existing full-context/workflow/source/project keyed lifetime. Initial source reads must settle before snapshot initialization; initial read errors retain explicit read retry. Later source/background read errors appear alongside the existing editor/receipt, with a source-refresh button; they do not replace the mounted editor/controller or re-run fresh-entry predicates. Source-A/B and tenant changes retain their existing key/reset boundaries.

DocumentEditor publishes onSaved(row,ready) immediately after adopting the committed row and before unrelated invalidation. Signature/ready semantics are unchanged. LinkedEditor adopts all committed rows into its visible receipt; full editor pending/dirty/unfinished controls still determine Finish readiness. Subsequent saves use the accepted editor's saved ID/version, not a new source draft. Link-failed receipt offers only retry-link/open-saved; refresh retry does not create documents. Retention retry still refetches latest original/version before source update.

Named additional case within finding1: successful link changed controller state to complete while slow source invalidation delayed navigation. The pending branch had unmounted the full editor, and complete fell through to mount a new null-ID editor. RED reproduced this window. Complete now retains a completion receipt/open-saved link until navigation, with no Save/create action. This closes the same committed-identity lifecycle gap without changing source timing or APIs.

## Finding2 — source predicates on fresh/direct/stale route entry

Before initializing a fresh linked milestone draft, milestoneEligible requires exact source status Approved. Pending/Invoiced/Billed sources show current status and source project, and existing invoice link if stored. Before initializing fresh retention, retentionEligible requires positive retention percent, paid or paid_retention,held,nonempty release date strictly before captured entry time. Released/immature/unpaid/zero-percent sources show invoice/retention status and source invoice link, with no authoring Save/Finish actions.

Fresh entry waits for pending/in-flight source reads, including stale cached queries, before eligibility initialization. Cached Approved then fresh Invoiced cannot open a draft. Predicates apply to fresh initialization, not to an already-initialized saved partial-recovery receipt. A retention source changed to released during a failed update remains recoverable: the same committed claim ID is retained and retry performs only source update. Quote eligibility/repeat rules are untouched; existing quote Review & Edit/dedicated repeat/role tests remain in the final covering run.

Actual added model exports: milestoneEligible(row:{status:string}):boolean; retentionEligible(row:Pick<DocumentRow,'status'|'retention_percent'|'retention_status'|'retention_release_date'>,now:number):boolean. DocumentBillingActions uses the same retention predicate with its existing captured clock. No new financial API, DTO or stored draft key added.

## Coupled responsive and harness verification

Visual QA of the new source503 recovery editor found linked Finish+Preview+Save+Issue actions overflowing the existing nonwrapping form-actions container at390px (document width544px). A named native viewport assertion reproduced544>390. Linked editor action composition now wraps with existing page-actions class. Ordinary editor still receives the same fragment/DOM action structure; no CSS/design-system policy or financial behavior changed. Native final screenshot is390px wide, actions wrap/readable, desktop unchanged. This is limited to the Task6 linked recovery controls.

Native command unsets NO_COLOR/FORCE_COLOR before Playwright, removing repeated browser color warning noise; historical logs kept. Bundle warning remains explicitly contextualized: final configured entry694.01kB/gzip215.28 versus original Task6 configured694.01/215.29, accepted Task5 configured692.80/215.00; no performance claim. Previously verified normal setup entry543.74/170.73 identical Task5 remains documented. No unrelated full suite/build-storybook/backend/Flutter run.

## Exact RED/GREEN and final evidence

Every command used explicit workdir /home/bhargav/.codex/worktrees/solohq-react-migration/rook and Node24.19/pnpm11.25 runtime PATH /home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH. Durable logs/screenshots under artifacts/task6, not temporary-only output.

| Evidence | Command/result and attribution |
|---|---|
| fix1-red.log | pnpm --dir frontend test src/features/billing/billing.test.tsx src/features/billing/model.test.ts →10 failed/23 passed. Source503 receipt loss,missing eligibility and missing exported predicate reproduced. Initial milestone handler precedence/cached fixture diagnostics retained, not silently skipped. |
| fix1-stale-red.log | Same billing file -t 'fresh milestone entry waits' →1 failed/20 filtered; initial cache fixture was Pending because coreSetup installs its handlers later. This alone is not claimed as the corrected stale-cache reproduction. |
| fix1-green.log | Covering billing/model/documents/detail-lifecycle →4 failed/49 passed. Named root cause: coreSetup's milestone GET shadowed earlier custom handlers; positive flow read Pending and Invoiced/Billed cases received wrong record. Test overrides moved after setup, before direct navigation; no production authorization relaxation. |
| fix1-corrected-fixture-red.log | Corrected tests checked against original9d298608 linked-invoice-page and document-editor callback source via git show, restored in finally: pnpm --dir frontend test src/features/billing/billing.test.tsx -t 'saved linked invoice survives|fresh linked milestone|fresh milestone entry' →5 genuine failed/16 filtered (30.04s). This is the exact corrected source503 +Pending/Invoiced/Billed +Approved cached→fresh Invoiced baseline reproduction. Narrow test selection is explicit; no final suite skips. |
| fix1-green-second.log / fix1-focused-accepted.log | All4 affected files53 passed after fixture correction (18.28s first); includes4 fresh retention cases,retention predicate,changed-to-released partial recovery,ordinary documents/detail lifecycle. |
| fix1-complete-receipt-red.log | Billing -t 'completed source link keeps' →1 failed/21 filtered (9.44s): completed link fell through to a null-ID editor while invalidation awaited gate. Added complete receipt; release gate in finally prevented hiding/hanging failed test. |
| fix1-focused-final.log |4 affected files54 passed23.23s before responsive composition. |
| fix1-browser.log | Focused native review1 source503 scenario2/2 passed12.8s, but screenshot visual inspection exposed width544px; functional pass was not treated as responsive acceptance. |
| fix1-browser-width-red.log + fix1-browser-width-red-error-context.md | Same focused native scenario with viewport assertion: desktop passed/mobile failed,544>390,11.2s; exact failed evidence retained. |
| fix1-focused-wrap-final.log | pnpm --dir frontend test src/features/billing/billing.test.tsx src/features/billing/model.test.ts src/features/documents/documents.test.tsx src/features/documents/detail-lifecycle.test.tsx →4 files54 passed25.95s after all final changes. No final filtered/skipped tests. |
| fix1-lint-final.log | pnpm --dir frontend lint →exit0,eslint --max-warnings0, no suppression. Earlier clean lint logs retained; new wrapping composition checked fresh. |
| fix1-build-final.log | VITE_API_BASE_URL=http://127.0.0.1:4183 pnpm --dir frontend build →exit0,strict tsc+Vite2.31s; configured native build, retained chunk warning with comparable attribution above. |
| fix1-browser-final.log | SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome env -u NO_COLOR -u FORCE_COLOR pnpm --dir frontend exec playwright test --config playwright.billing.config.ts --grep 'review1 source503' →2/2 passed12.6s,workers1,retries0,locked Chrome156.0.8078.4; filtered deliberately to changed workflows, no unrelated native repeat. |

Final behavioral coverage:
- Source first GET succeeds,target save POST35 succeeds,resulting source GET503; editor/reference/receipt stay. Retry source read succeeds; second save PUT35; source link first fails then background read503; receipt retained after retry read, retry only link, creates1/updates1/links2.
- Completed source link plus gated invalidation: target36 receipt remains,no Save/create actions,then navigate36 once gate released,creates1.
- Direct Pending/Invoiced/Billed milestone blocks Save; linked states show existing invoice32; stale Approved cache refetches Invoiced before fresh initialization.
- Direct released/immature/unpaid/zero-percent retention blocks authoring, shows source invoice; shared predicate verifies paid and paid_retention allowed,exact maturity boundary/null rejected.
- Already-saved retention claim33 receives first source update409 while source becomes released; same claim receipt survives and second update retries original only,creates1/updates2.
- Existing member/dedicated roles,deliberate quote repeats,sourceA/B draft/reset,late claim result,normal defaults,ordinary editor/details coverage remains green in the covering files.

Native final scenario runs1440×1000 desktop and390×900 mobile dark: save INV10/source503,visible committed receipt and editable saved INV10,explicit refresh retry,second same-target save,Finish→INV10,one invoice10 andtwo accepted document writes; stale project Approved cache then freshInvoiced blocked with existing link10; direct released retention7 blocked;no milestone writes/new claim;page errors0. Viewport assertion guards no body overflow. Screenshots fix1-source503-billing-{desktop,mobile-dark}.png visually inspected; current mobile PNG390×4925,desktop1440×4111. Native fixture/provider boundaries remain unchanged; PDF engine unchanged, prior exported PDFs retained.

## Remaining concerns/gates

Independent scoped re-review is controller's next step. Existing live backend/provider/OCI/PDF/payment security,tenant concurrency/version/transport reconciliation,full source parity inventory and equivalent performance gates remain pending. Source snapshots deliberately preserve the initialized editor; fresh retention linking still reads latest original/version. No new backend concurrency/idempotency guarantee,FX or production behavior claimed. Previously documented mixed-currency/report/quote-project limitations and member-save/manager-link split remain unchanged. Worktree/report evidence preserved; no permission checkpoint or unfinished authorized implementation step.

Fix1 post-commit verification: scoped commit9f08fd945e5ae3e8ebb0faee08a17fee758b30e3 touches7 frontend files only; git diff --cached --check clean; git status --short shows only controller-owned unstaged IMPLEMENTATION_STATUS.md. No required fix implementation remains before scoped independent re-review.
