# Task 6 implementation report

Status: DONE_WITH_CONCERNS (local frontend implementation and verification; inherited backend currency limitations and live gates remain).
Base: faa8ad3094d8d43f3ea69b26499e6a26665da9e8. Branch: codex/solohq-react-migration.
Worktree: /home/bhargav/.codex/worktrees/solohq-react-migration/rook.
Scoped implementation commit: 9d29860828649c884f7b5210fe720d99df42101c.
Controller-owned docs/migration/IMPLEMENTATION_STATUS.md remains outside implementation staging.

## Scope and accepted foundations

Implemented the full project contract/SOV/change-order/unbilled claim UI, job and portfolio profitability, linked invoice/retention presentation, quote Review & Edit and Convert Now, quote-to-project, milestone invoice and retention release. Uses the accepted Task 5 full document editor, serialized document workflow, PDF adapter/engine, server invoice detail and payment UI. No replacement financial/document/PDF engine, backend/schema/Flutter/package/lock change, provider write, push or deployment.

Read root/frontend AGENTS.md, CHATGPT.md, ARCHITECTURE.md, approved migration specification/plan/global constraints, exact task-6 brief/context/source notes and independently accepted Task 5 producer reports/contracts at 0e9361b. Superpowers TDD and verification workflow applied. No subagents or reviewers; controller performs independent review after this report.

## Source and endpoint comparison (performed before production implementation)

Source: lib/screens/contract_billing_widgets.dart (contracts/actions26–752, contract form765+, SOV975+, change order1150+, unbilled1290+); lib/screens/projects_screen.dart (milestone1123–1174, retention1178–1217, job costing2490+, portfolio3201+); lib/screens/quote_detail_screen.dart193–289; lib/models/models.dart Document constructor2043+ and toInvoice2426–2434; lib/screens/invoice_form_screen.dart supplied-document initialization/default handling184–355. Backend main.py1135–1341 and1559–1585, domain.py2286–2345,2483–2840,3047–3300,3530–4270. Existing generated DTOs and accepted producer source were checked; interfaces were used as exported, not inferred.

| Workflow | Existing endpoint / authorization | Timing, default and repeat behavior | React decision |
|---|---|---|---|
| Quote Review & Edit | Ordinary document POST/PUT (EDIT invoices), then PATCH document status (MANAGE quotes) | Full editor may save repeatedly, updating same invoice; quote approval follows saved return. Raw quote invoice draft sets issue date today, due null; normal Invoice.toInvoice fills due issue+15. Supplied doc skips organization tax/retention defaults. | Full linked editor, explicit Finish & link invoice after complete save; latest committed ID; link-only recovery. Member can save but subsequent manager-only source step may fail precisely. |
| Quote Convert Now | POST quotes/:id/convert-to-invoice, MANAGE quotes+invoices | Dedicated endpoint always stages a new invoice and marks quote approved atomically; rejects rejected quotes. Flutter also explicitly updates quote status after successful endpoint. Raw supplied draft due null. No duplicate/idempotency guard. | Dedicated typed API plus source explicit status step. Deliberate repeat by revisiting quote creates separate invoices. Committed identity retained if second status step fails; retry only PATCH. |
| Quote to project | POST quotes/:id/create-project, EDIT quotes+projects | Always creates project and relinks quote in UOW. Uses quote total REAL with organization exponent; no FX or duplicate guard. | Confirm explains source/document vs organization/project currency, deliberately creates once per action, navigates persisted project. |
| Milestone normal invoice | Ordinary document POST/PUT EDIT invoices, then project milestone PUT EDIT projects | Full editor with blank server-numbered reference, client/project metadata, one milestone amount line,10% retention/year release. Multiple saves update same document before milestone status Invoiced/latest ID after saved return. | Normal linked full editor retained; Finish performs only milestone PUT, preserving title/percentage/amount/meta. No invented contract_id DTO field. |
| Dedicated milestone invoice | POST projects/:project/milestones/:id/invoice, EDIT projects+invoices | Always creates new staged document and links milestone atomically; cannot replace normal repeated editor saves or saved-return timing. | Audited, intentionally not substituted into the source normal editor flow. |
| Retention normal release | Ordinary document POST/PUT EDIT invoices, then original document PUT EDIT invoices | RET-original reference; copied client/project/metadata; actual original retention amount; zero retention, draft; normal due+15. Original released after saved return. | Full normal editor. Finish refetches original/version then updates released; failure retains claim ID and retries only original update. Entry eligibility uses source paid/paid_retention,held,matured,positive retention rule. |
| Dedicated retention release | POST invoices/:id/retention-release, EDIT invoices | Always creates claim document and marks original released atomically; no duplicate guard; different repeated-save/timing semantics. | Audited, intentionally not substituted into normal source flow. |
| Contract progress claim | POST contracts/:id/generate-invoice, EDIT projects+invoices | Server UOW builds invoice and invoice_line_sources, guards previously billed sources, advances SOV billed/progress and milestone link. | Select exact existing source IDs/progress/retention and navigate persisted server invoice. No client optimistic monetary/link writes. |

Role names follow existing READ/EDIT/MANAGE backend sets; browser controls do not replace backend checks. All paths are organizations/:org under existing /api/v1 base. Reads use full RequestContext cache keys; financial mutations use refresh:false and no automatic business retry/idempotency headers.

## Exhaustive source-to-React action matrix

| Source action / presentation | React consumer and endpoint | Preservation / validation |
|---|---|---|
| Project contracts list/loading/empty/error | project-page → ContractsPanel; GET contracts?project_id | Full stored contracts, context-scoped keys; read retry explicit. |
| Original/approved variation/revised summary | contractTotals + shared MoneyText | Group by actual currency; no mixed-minor sum. Model tests and native edit/approval. |
| Contract header/status/type/model/retention | ContractSection + central StatusBadge | Original/revised/approved server minors, source terms/dates/frequency/notes. |
| Add contract | ContractDialog; POST contracts | CNT-01, Primary Contract,CLIENT,PROGRESS_SOV,100000,10%,ACTIVE,today,Net30,MONTHLY source defaults. RHF/Zod, backend authority. |
| Edit contract | ContractDialog; PUT contracts/:id | Stored currency exponent, unknown metadata preserved, exact DTO fields, no form-only fields. Unit/native persisted payload. |
| Delete contract | manager ConfirmDialog; DELETE contracts/:id | Explicit consequence, server rejects protected billed relations; server error surfaced. |
| SOV table | GET contracts/:id/items; shared DataTable | Number/description/quantity/unit/rate/total/progress/billed/status/actions; actual contract currency. |
| SOV allocated/billed totals | ContractSection | Safe-integer sum within one contract currency. |
| Add SOV | ItemDialog; POST items | Number01.01,qty1,rate1000,progress0,UNITS; total round(qty*minor rate), status from progress. |
| Edit SOV/progress | ItemDialog; PUT items/:id | Preserves item_type,retention_applicable,sort_order; source status thresholds. Native progress75. |
| Delete SOV | manager ConfirmDialog; DELETE items/:id | Billed-item restriction remains backend authoritative. |
| Change order table | GET change-orders; DataTable | Number/title/description/signed amount/extension/requested/approved/status/actions. |
| Add change order | ChangeDialog; POST change-orders | CO-01,5000,zero days,DRAFT source defaults; signed money allows scope reductions. |
| Edit change order | ChangeDialog; PUT change-orders/:id | Existing metadata/dates/amount retained; approved/cancelled edit withheld to match backend. |
| Submit/approve/cancel/reject/back to draft | manager confirmation; POST change-orders/:id/status | Exact backend allowed transition map; approved variation/revised refreshed. Native approve and model map. |
| Delete change order | manager ConfirmDialog; DELETE change-orders/:id | Approved deletion rejection remains server rule. |
| Open unbilled work/error retry | ClaimDialog; GET unbilled-work | Existing source inventory only, preselect all; loading/error/empty states, no fabricated rows. |
| Timesheet selection/all/none | ClaimForm | Exact approved unbilled IDs; employee,date,notes,hours,rate/billable minors. Contract-exponent provenance explicitly labeled when currency omitted. |
| Milestone selection/all/none | ClaimForm | Source amount_minor/org source currency, title/status; no client link on selection. |
| Earned SOV selection/all/none | ClaimForm | Existing progress override0–100, earned-minus-billed clamped≥0, actual contract minors. |
| Retention toggle/preview | ClaimForm | Contract percent, source rounding; server totals authoritative. Known currency mismatch suppresses combined preview with no-FX warning. |
| Generate progress invoice | POST generate-invoice | Exact IDs/progress map/apply_retention, pending serialized, navigate server row. Unit/native source links and billed amounts. |
| Failed/uncertain claim | ClaimForm | Failure shown; no automatic financial retry. Reconcile invoice/contract before another deliberate claim. Late result cannot navigate a different record route. |
| Job profitability/scope/cash/health | ProjectFinancials; GET projects/:id/profitability + contracts | Server actual currency/minors; original/revised,revenue,cost,profit,cash,outstanding,retention,unbilled,commitments,projected metrics/health. |
| Cost composition/labor/counts | ProjectFinancials | Cost *_minor safe integers, hours finite; server values shown, no client financial recalculation. |
| Portfolio scope/profit/cash/health/jobs | PortfolioProfitability on projects list; GET profitability-summary + contracts | Shared table with project links/status/money/health, report counts. Known mixed contract currency marks affected values unavailable, suppresses mixed summary. |
| Linked project invoices | LinkedDocuments; accepted GET documents invoice | Project filter, saved references/client/date/status,total/balance/retention/release date/status; each actual currency; link to accepted full detail/PDF/payment. |
| Quote invoice reference dialog | DocumentBillingActions → QuoteActions | Editable reference, blank server numbering; source two separate choices visible. |
| Quote Review & Edit | /invoices/linked/quote/:sourceId | Complete accepted DocumentEditor; deep copy metadata/lines/table/stamps/financial fields; today/due+15,draft,newID. |
| Normal editor Save/Issue/Edit | Existing DocumentEditor/DocumentWorkflow | Serialized save/status/PDF, existing version adoption/partial recovery; repeated save updates committed invoice. Source link waits explicit Finish. |
| Finish normal source link | LinkedInvoiceWorkflow | Latest complete saved row only; dirty/incomplete/pending disables Finish; receipt and source link held together. |
| Quote dedicated Convert Now | billingApi.convertQuote then ordinary source PATCH | MANAGE action only; dedicated due null; repeat creates separate invoices; no hidden retry. |
| Dedicated committed invoice/status failure | QuoteActions receipt | Saved ID shown, open saved invoice, only Retry quote status; component keyed context+source. |
| Create project from quote | billingApi.quoteProject | EDIT module-gated confirmation; persisted project response, explicit no-FX explanation. |
| Approved milestone invoice entry | project-page Invoice milestone link | invoices enabled,nonviewer,Approved status; existing invoice link when linked. |
| Milestone full editing/Finish | /invoices/linked/milestone/:id?projectId | Full editor defaults10%/365 days, org stored minors, supplied tax/default semantics; latest saved ID only milestone update. |
| Retention release entry | invoice detail and project invoice rows | Source eligibility, modules/role, date threshold; no direct monetary state update. |
| Retention full editing/Finish/retry | /invoices/linked/retention/:id | Zero retention,actual saved source currency/minors,copied metadata; source fresh version on retry, retained claim ID. |
| Source A→B same-route change | LinkedSource key and DraftStore workflowSource | Full context/workflow/source/project identity; A draft and saved receipt cannot Finish B. Behavioral RED→GREEN. |
| Disabled route module | router ModuleBoundary before owning component | invoices plus quotes/projects source boundaries, viewer no mutation. Native/member and component denied gates. |
| PDF and payment continuation | Accepted saved invoice detail | View/download PDF and accepted PaymentDialog/table untouched; native claim PDF exported using existing engine. |

## Financial provenance and inherited limitations

Contract/SOV/change-order documents display actual persisted currency and integer minors with central exponent formatting. Contract edits never reinterpret original currency. Unknown metadata is preserved on contract/CO/quote/source documents/milestone writes. Milestone amount_minor uses the existing org-currency project contract; retention claim uses original invoice retention_amount_minor, not recomputed percentages or legacy major fields when minors exist.

Timesheet response shape has no currency column. This alone does NOT make the contract claim preview unknown: domain.resolve_timesheet_rates3142–3152 calculates stored billable_amount_minor from regular/overtime hours and supplied minor rates; generate_contract_invoice4059–4063 chooses contract currency/exponent and4099–4117 interprets exactly those stored minors using it. React preserves that legitimate backend claim interpretation and explicitly labels it when currency is omitted. Source Flutter Timesheet.billingRate/billableAmount divides by100 and labels with contract symbol; for non-two-decimal currencies that source display diverges from actual backend minor/exponent behavior. React uses actual stored minors and contract exponent; no FX. Known contract/org source mismatch or explicit incompatible timesheet currency suppresses combined preview, while source rows remain individually visible and generation stays backend-authoritative. No backend rate/claim algorithms were changed.

Job profitability backend selects organization currency and filters issued invoice revenue/cash by that currency, but sums client contract original/revised minor columns without a currency predicate (domain2490–2508). Fallback approved-change scope also lacks a currency predicate; subcontracts and some stored labor sources likewise do not carry complete currency attribution. Portfolio sums these existing project reports. Backend response/calculation retained. React loads actual contract currencies; any nonterminated differing contract (conservative, including subcontract records) suppresses affected job financial aggregates/derived health and affected portfolio rows/summary with an explicit unavailable warning. Stored contracts and linked invoices stay visible per currency; labor hours/counts remain visible. This is source-compatible honest presentation of an inherited limitation, NOT new FX or a claim of complete currency reconciliation. No live currency audit or backend correction included.

Quote-to-project endpoint deliberately uses legacy quote total REAL and org exponent with no conversion. UI reports source vs org currency before creation; persisted result remains authoritative. Dedicated repeated creation endpoints have no source idempotency or duplicate prevention; UI never claims otherwise. After uncertain transport outcome users reconcile saved records; no automatic financial retries.

## Actual exported consumer interfaces

- api/billing.ts: billingApi.contracts(api,context,projectId?,signal?), saveContract(api,context,ContractPayload,id?), deleteContract(api,context,id), items(api,context,id,signal?), saveItem(api,context,contractId,ContractItemPayload,id?), deleteItem(api,context,contractId,id), changes(api,context,id,signal?), saveChange(api,context,contractId,ChangeOrderPayload,id?), changeStatus(api,context,contractId,id,status), deleteChange(api,context,contractId,id), unbilled(api,context,id,signal?), generate(api,context,id,GenerateContractInvoicePayload) → DocumentRow, profitability(api,context,id,signal?), portfolio(api,context,signal?), convertQuote(api,context,id,DocumentPayload) → {invoice:DocumentRow,quote:DocumentRow}, quoteProject(api,context,id) → {project:Project,quote:DocumentRow}. profitabilitySchema/portfolioSchema exported runtime schemas.
- billing/model.ts: contractSchema/Contract,itemSchema/ContractItem,changeOrderSchema/ChangeOrder,unbilledSchema/Unbilled; contractTotals, itemPayload(ItemForm,currency,current?),claimPayload(id,ClaimSelection),changeOrderTransitions(status),quoteInvoiceDraft(row,orgCurrency,reference,today?),invoiceEditorDraft(draft),milestoneInvoiceDraft(org,project,milestone,client?,today?),retentionDraft(row,orgCurrency,today?). LinkedInvoiceWorkflow(link,current):saved,state,error,adopt(row),finish(). It performs only link callback, never creates documents.
- billing/hooks.ts: useContracts(projectId?),useContractItems(id),useChangeOrders(id),billingResources. Invalidations include contract/items/CO/unbilled/profitability/portfolio/project/milestones/documents/transitions/client rows/timesheets under captured context.
- Feature entry components: ContractsPanel({projectId}),ClaimDialog({contract,close}),ContractDialog({projectId,current?,close}),ItemDialog({contract,current?,close}),ChangeDialog({contract,current?,close}),ProjectFinancials({projectId}),PortfolioProfitability(),DocumentBillingActions({row}); LinkedInvoicePage default route component.
- DocumentEditor accepted props remain; additive optional onSaved(row:DocumentRow,ready:boolean),finishAction:{label,pending,onFinish},draftSourceKey:string. onSaved fires after accepted current workflow adoption with ready only when full workflow complete. Duplicate action suppressed only for linked editor; ordinary editor unchanged.
- DraftScope optional workflowSource validated quote|milestone|retention:positiveID. Existing ordinary v1 keys unchanged; linked new/saved drafts append :source:<workflow>:<id>. No source-A restoration under B.
- Existing accepted document APIs/PDF/payment engines retained. documents/hooks invalidations now include billing resources. Central status registry extended for contract_item/change_order/retention, existing contract registry reused.

## TDD, exact commands and verification evidence

All logs/artifacts are durable under .superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task6. Workdir is the above explicit worktree for every command. Runtime PATH prefix:
/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH (Node24.19/pnpm11.25; installed locked dependencies, no reinstall).

| Log | Command/result |
|---|---|
| model-red-clean.log → model-green.log | pnpm --dir frontend test src/features/billing/model.test.ts: 9 genuine missing behavior failures →9 passed. model-red.log earlier fixture/import diagnostics retained separately. |
| ui-red.log → ui-first.log/extended-focused.log | pnpm --dir frontend test src/features/billing/billing.test.tsx src/features/billing/model.test.ts: routed UI4 RED then implemented. Fixture handler/locator corrections logged; extended focused19 passed. |
| source-scope-red.log → source-scope-green.log | Focused billing test plus src/domain/document.test.ts: reproduced local source-A draft offered under source B; source-key addition fixed behavioral regression,10 passed. |
| late-claim-red.log → late-claim-green.log | Focused billing model/UI: reproduced old claim response navigating away from new source route; lifetime guard fixed,20 passed. |
| source-time-red.log | New timesheet display and fractional cost breakdown:2 failed/20 passed. Missing-currency preview assumption subsequently corrected after named backend provenance comparison; original failure evidence retained. |
| defaults-provenance-red.log → defaults-provenance-green.log | New normal due+15/raw dedicated null, minor breakdown safe integer,source hours/contract interpretation tests:3 failed/20 passed →3 files41 passed (billing23,ordinary document18). |
| full-suite.log | pnpm --dir frontend test:39 files380 tests passed (52.32s) near completion. Later small changes covered with focused impacted tests; per controller, unaffected full suite not repeated. |
| focused-accepted.log | pnpm --dir frontend test src/features/billing/model.test.ts src/features/billing/billing.test.tsx src/features/documents/documents.test.tsx src/features/documents/editor.test.tsx src/features/documents/detail-lifecycle.test.tsx src/domain/document.test.ts: 6 files52 tests passed (16.97s). |
| lint-accepted.log | pnpm --dir frontend lint →exit0,eslint --max-warnings0. Earlier lint-first/second failures kept; lint-third/final clean, no suppression. |
| build-accepted.log | VITE_API_BASE_URL=http://127.0.0.1:4183 pnpm --dir frontend build →exit0,strict tsc+Vite. build-final.log retained branded DateOnly test-fixture failure corrected via dateOnly. Configured entry warning remains with a measured Task6 increment; see named entry attribution below. |
| browser-first.log | Exact native command failed launch because temporary Chromium1248 executable disappeared. Separate runtime failure, not accepted behavior. Controller restored exact original executable/version; no package/lock change. |
| browser-second.log + *error-context.md | Native command4 passed/2 failed; both contract/PDF cases waited wrong test dialog name Document PDF. Actual accepted PDF dialog Saved PDF was visible in retained context. Corrected locator only. |
| browser-accepted.log | SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome pnpm --dir frontend exec playwright test --config playwright.billing.config.ts →6 passed41.8s,workers1,retries0. Locked Google Chrome for Testing156.0.8078.4. |
| pdf-inspection.log | pdfinfo + pdftotext for both exported native PDFs →exit0 each; A4 one page, persisted title/ref/date,due+15,KWD exponent3,total and saved balance. pdftoppm -f1 -singlefile -scale-to1200 -png for both; visually inspected rendered pages. |

Native release-built browser matrix (1440×1000 desktop and390×900 mobile dark, each scenario both):
1. Contract edit preserves stored KWD100123 minor and metadata; SOV75%; CO approval revised105123; Axe0 violations; selected progress/milestone sources,one saved generated claim,server milestone/Billed invoice61 and SOV billed7500; view PDF using reusable accepted engine; captured no pageerrors.
2. Normal quote two saves one invoice ID; failed quote link receipt/retry only; dedicated quote conversion twice deliberately; full milestone10% editing and latest saved link; retention0 claim save with failed original update/retry only; quote-to-project persisted response.
3. Member hides manager mutations; invoice-disabled module mounts no billing editor/mutations; mixed JPY/KWD profitability unavailable and contract stays JPY; no claims/status writes.

Artifact QA: contracts-billing-{desktop,mobile-dark}.png,partial-billing-{desktop,mobile-dark}.png,mixed-billing-{desktop,mobile-dark}.png inspected. Native mobile tables use the accepted horizontal-scroll DataTable; responsive controls/partial receipt readable. claim-billing-{desktop,mobile-dark}.pdf,claim-{desktop,mobile}-page1.png inspected with Poppler. Text/table/totals/reference/dates/footer remain within page; KWD three decimal precision visible. Fixtures are deterministic test-only billing-server.mjs built on exported accepted documents fixture handlers; no production mock/fetch code. Browser/release results do not substitute for real backend/provider staging acceptance.

## Concerns and pending gates

- Inherited backend mixed contract currency aggregates and legacy quote-to-project conversion are documented and surfaced, not fixed; no FX. Contract claim timesheet minors follow explicit backend contract exponent; source Flutter fixed100 display difference is documented.
- Source two-step normal flows can commit invoice while link/status fails. React preserves exact known invoice identity and retry-only unfinished source step within source-scoped component lifetime; unknown transport outcome still requires reconciliation. Dedicated workflows lack idempotency, so no automatic financial repeat.
- Normal quote review is EDIT invoices but source approval is MANAGE quotes; members may save then receive backend permission failure for link. This matches actual roles and is exposed as partial success, not silently elevated or switched to dedicated creation.
- Bundle warning context: unchanged unconfigured setup entry543.74kB/gzip170.73; configured Task6 entry694.01/gzip215.29 versus accepted Task5 configured692.80/215.00 (+1.21/+0.29kB reported). PDF renderer warning remains. No performance claim without equivalent release Flutter measurement.
- Independent controller review, live staging real-backend financial/role/module/version/concurrency/transport reconciliation,provider/OCI/auth PDF/payment security gates,full parity inventory/search and measured performance remain pending. No provider/production writes,backend baseline/Flutter re-runs,push/deploy/cutover attempted. Scoped frontend local verification is complete; no full live parity claim.

Post-commit verification: git status --short shows only controller-owned unstaged docs/migration/IMPLEMENTATION_STATUS.md; commit touches24 frontend files only, git diff --cached --check passed. No implementation work remains before controller independent review.

## Named entry dependency/size attribution before independent review

Controller requested comparison of Task6 configured694.01kB/gzip215.29 with Task5 normal543.74/gzip170.73. These are different build configurations. `app/main.tsx44–64` uses build-time VITE_API_BASE_URL; unset compiles to the safe setup route without configured business routes. Task5 accepted configured native build at0e9361b (`artifacts/task5/fix-1-browser-build-3.log`) already reported entry692.80kB/gzip215.00. Task6 like-for-like configured entry is therefore +1.21kB minified/+0.29kB gzip (reported rounded sizes), explicitly attributable new scope rather than wholly inherited debt.

Executed ONLY the normal strict build: runtime PATH as above, `env -u VITE_API_BASE_URL pnpm --dir frontend build`, exit0, tsc+Vite1.39s; complete `artifacts/task6/build-normal-attribution.log`. It reports `index-pZsxZLfu.js`543.74kB/gzip170.73, identical reported size AND entry hash to Task5 accepted normal `fix-1-production-build.log`. The Vite>500kB warning remains in this unchanged setup entry. The immutable implementation HEAD is still9d29860828649c884f7b5210fe720d99df42101c; no code changes or further commit, no test suite rerun.

Named static dependency inspection: router imports existing shell/auth/layout modules at entry and registers billing through dynamic route imports. Project list/detail imports are lazy at router172–182; new linked invoice page lazy at206–218; document owning routes lazy at226–252. Contract panels/profitability/action consumers are imported inside those lazy project/document modules. No new billing feature eager import from main/router was found. New linked-route registration and status registry entries contribute to configured entry; exact per-module minified byte attribution was not measured, so +1.21kB is not falsely allocated to a single file. Evidence with exact prior/current entry log excerpts and source lines: `artifacts/task6/entry-attribution.log`. No concrete new eager-import fix is indicated by this check; reviewing configured entry/chunk budgets remains appropriate, with comparable builds. Previous unqualified inherited-warning language above has been corrected.

The normal build replaced ignored frontend/dist with unconfigured setup output; native acceptance logs/PDFs/screenshots still correspond to the explicitly configured accepted build. For future native UI work, rebuild with the documented fixture API address before launching. Controller-owned status document remains the only tracked modification.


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
