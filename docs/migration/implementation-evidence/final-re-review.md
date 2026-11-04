# Scoped final-fix re-review

19 October 2026. This is the one scoped re-review of the combined final fix wave, not a new whole-branch audit.

**Immutable range:** `a2ebbf3b56cc722208f27fc0f3326124434b928b` → `28687cb1221eb5027a0cabfb98a2115c20910c78`.

**Package:** `.superpowers/sdd/2026-10-10-solohq-react-migration/review-a2ebbf3b..28687cb1.diff`. Original findings: `docs/migration/implementation-evidence/final-review.md`; implementation/evidence: `final-fix-report.md`. Controller dispositions and Ruling17 were read. Applicable repository/frontend policy and original migration constraints continue to apply.

Paths below are relative to `/home/bhargav/.codex/worktrees/solohq-react-migration/rook`.

## Strengths and scope

The patch fixes the ownership boundaries rather than disabling StrictMode, weakening renderer guards or changing financial/API contracts. Client detail is now keyed to immutable record/session identity; font/shaper preparation is shared while source-specific statement content and document branding remain separate. Storage failure handling preserves server editing and provides truthful persistent feedback without inventing an in-memory draft cache.

Reviewed all changed runtime files, the three authored regression test files, native browser test/configuration, relevant unchanged cancellation/workflow/shaper interfaces, source provenance, selected covering/final/native/build/lint logs and the recorded Latin/Arabic render images. No helpers, source/index/HEAD changes, live requests, new test execution, repeated suites or regenerated diff. Unrelated collaboration documentation produced concurrently is outside this immutable review target.

## Finding dispositions

### R1 — ADDRESSED

`frontend/src/features/documents/document-editor.tsx:121`, `document-page.tsx:79` and `table-import-dialog.tsx:45` now allocate a fresh AbortController in effect setup and abort the captured owner in cleanup. StrictMode replay therefore replaces its discarded owner. Detail/preview/import operations capture their owner through asynchronous work; import also checks it after lazy table preparation before publishing. Root StrictMode and session guards remain enabled.

`final-lifecycle.test.tsx` uses the real route/session/adapters under root StrictMode for autosave and actual document POST, plus live download signal/URL cleanup and deferred editor/import unmount cancellation. The real custom-table consumer is retained in the import test. Recorded final30/30 includes all9 lifecycle/storage cases; existing workflow/detail tests are included in the earlier93 scope. Source inspection supports the reported repair, with no new affected-interface defect established.

### R2 — ADDRESSED

`frontend/src/domain/draft-store.ts:10` guards the localStorage getter and returns nullable storage; DraftStore load/save/clear handle absence as well as method exceptions. The editor and explicit legacy import use this acquisition path (`document-editor.tsx:106`, `:486`; `legacy-draft.ts:34`). Existing exact scope, attestation, identity and legacy-key preservation logic remains in place.

The editor shows unavailable recovery/autosave feedback at `document-editor.tsx:567` and preserves that state through successful server save; clear failure has truthful generic wording. Actual route regressions cover getter denial, all storage methods denied, failed legacy import, successful server POST despite those failures, persistent warning after save, and setItem quota failure preserving live values. The final30 scope follows the feedback refinement, which closes the intermediate warning-loss regression. No optional storage failure now blocks the reviewed server form path.

### R3 — ADDRESSED

`frontend/src/features/clients/client-page.tsx:44` keys ClientDetail by session/user/generation/org/client identity. Its effect owner and URL ref (`:63–79`) govern each preview. Rendering captures that owner, checks both session and abort state before publishing, and creates the URL only when current (`:364–381`). Close, replacement and unmount revoke owned URLs. Download naming belongs to the same immutable client detail.

The final4/4 statement lifecycle tests explicitly wait for each deferred renderer to start before client change, route exit or tenant change, then assert no late URL/preview. The normal close/reopen/exit test checks exactly-once revocation of each owned URL and the record filename. These directly cover both original wrong-client output and post-unmount leak, including StrictMode operation. No new ownership defect established.

### R4 — ADDRESSED

`frontend/src/api/render-document-pdf.ts:6–54` centralizes fixed public Inter loading, Arabic text detection across title/reference/branding details and nested blocks, native shaper preparation, guarded render completion, and finally-based disposal. Both statement generation and the existing invoice/quote PDF adapter consume it. The extracted document adapter retains its original organization/source validation and branding construction. Statements gain no unrelated logo/letterhead requests or financial changes.

The16 adapter tests cover13 Arabic-only text surfaces, Latin avoiding the native shaper, disposal on renderer rejection and disposal when cancellation follows preparation. The renderer itself remains real in these tests; Node substitutes only fixed I/O and native shaping. Recorded native2/2 exercises actual client route/spec/shared preparation/fonts/browser shaper/pdf-lib for Latin and Arabic, checks font-count restoration, readable structural extraction and URL revocation. I inspected both recorded raster outputs: the fixture's joined Arabic client/contact lines and statement tables are visibly present and contained. This closes deterministic rejection, not the broader linguistic/vector/template acceptance gate.

### R5 — ADDRESSED

The obsolete “Invoice and quote editing routes are pending” notice is removed from `frontend/src/features/clients/client-page.tsx` without changing the functioning workflow links. No additional copy-only test is required.

## New issues

**Critical:** None established in the patch or affected interfaces.

**Important:** None established in the patch or affected interfaces.

**Minor:** No new actionable regression established. Previously triaged dependency/peer-range/chunk/tooling warnings remain disclosed debt, not resolved by this patch or newly promoted to functional defects.

## Evidence assessment

I independently recomputed the thirteen authored file SHA256 values in `artifacts/final-fix/source-context.json`; every value matches the reviewed checkout, including runtime, unit tests and native test/config. HEAD was confirmed as28687cb1. This is source/evidence association, not a rerun of the commands or a claim to rehash every historical artifact.

Read raw final ownership4/4, feedback/draft/engine30/30, covering93/93, native2/2 and final build/lint output; inspected their tests and native outputs. The initial13 scope and subsequent93/30/4 scopes overlap and must not be added into a new aggregate or described as a full-suite result. The report accurately identifies the nonexistent draft-store.test.ts filter; actual domain/document.test.ts coverage is in final30. Setup-only/no-match attempts are not RED evidence. Native GREEN preceded only the final editor feedback refinement; statement/shared adapter source was unchanged afterward. Final configured build and lint cover that refinement.

The configured build retains chunk warnings. Source28687cb1 and its rebuilt artifact are **unmeasured**. Historical579 and original40 anonymous samples keep their original provenance; this review makes no updated performance or full-suite claim.

## Declined to judge before verdict

The original sixteen declined behaviors have individual controller dispositions in `docs/migration/FINAL_REVIEW_DISPOSITIONS.md`; none is silently dropped or treated as passed here. Within this scoped follow-up, the following considered behavior remains outside the local fix verdict:

1. Deployed identity/provider/role/revocation/CORS behavior and newer/deployed-backend compatibility remain actual-account/source-drift gates (original1–2); no live calls were authorized for this review.
2. Backend hidden-PII preservation, changed legacy salary synchronization, file relationship authorization, compensation atomicity, partial-advance/payroll consistency and actual uncertain-write effects remain backend/user acceptance gates (original3–8); frontend ownership/storage/shaping repairs do not establish persisted backend behavior.
3. Real OCI expiry/CORS/isolation and broad Arabic/mixed-script/diacritic/vector-search/customer-template fidelity remain open (original9–10). The two local native fixtures close R4's missing integration only.
4. Actual historical draft ownership/origin recovery remains the accepted attestation boundary (original11); the nullable storage adapter does not authenticate old drafts or provide cross-origin access.
5. Final-source/authenticated/large-dataset performance, deployed rollback/hosting/retirement, physical-device/manual screen-reader/browser acceptance, and dependency/security certification remain open (original12–14,16); this scoped review neither measured nor certified them.
6. Dirty-dialog dismissal and weekly-worker-selection UX remain subject to Ruling17's explicit scoped user acceptance before replacement (original15). The accepted preservation of existing dismissal and route/browser guards was not changed or silently certified safe by this fix.

No additional set-aside behavior was introduced by this patch. Existing individual controller dispositions remain the acceptance ledger for these items.

## Verdict

**Scoped fix approval: APPROVED. R1, R2, R3, R4 and R5 are ADDRESSED.** No further source fix is requested by this scoped re-review. Together with the completed whole-branch review and recorded dispositions, the local branch integration review can move from With fixes to approved.

**Controlled replacement readiness: NOT READY.** User-owned live/backend/provider/storage/security/template/accessibility/performance/hosting gates remain open, including Ruling17 UX acceptance. This is suitable for the user-authorized collaboration branch checkpoint/push; it does not approve merge, deployment, cutover or Flutter retirement. The controller owns any push and collaboration setup.
