### Finding Verdicts

- **Reset detail UI and in-flight work when document identity changes — ADDRESSED.** `frontend/src/features/documents/document-page.tsx:45` keys the inner DocumentDetail by captured session/user/generation/org/kind/document ID; record reads, payment/status dialogs, action state and preview lifecycle live within that remounted scope (`:59`, `:73`). Unmount invokes the existing abort/URL cleanup and late-response guard, so A cannot populate B's preview and a new payment dialog gets fresh RHF defaults. `detail-lifecycle.test.tsx:49` exercises cached A/B/back navigation with pristine dialogs, exact balance defaults and actual invoice-9 POST; `:102` releases A's real delayed HTTP PDF response after cached navigation to B and asserts no dialog/iframe leak.
- **Detect Arabic across all rendered PDF text — ADDRESSED.** `frontend/src/features/documents/pdf.ts:227` includes title, reference, primary branding name, branding details and full blocks before selecting the shaper. `frontend/src/document-engine/text-shaping.ts:2` preserves the renderer's exact original predicate; `renderer.ts:35` imports it rather than maintaining a divergent copy. `pdf-rendering.test.ts:41` keeps the real adapter/renderer and parses real PDF bytes for the isolated Arabic-only name/reference cases; native browser tests isolate those same fields (`frontend/e2e/documents-review.spec.ts:3`, `:22`, `:39`) and collect actual PDF Blobs.
- **Align rowHeights on insertion and duplication — ADDRESSED.** `frontend/src/features/documents/table-editor.tsx:608` inserts default height 40 with a blank inserted row, and `:624` inserts the original row's height/default alongside its duplicate. Optional chaining preserves null/absent dimension arrays. `editor.test.tsx:70` checks both paired row contents and heights [70,40,110,110] after the real actions.
- **Prevent viewer keyboard/direct save entry points — ADDRESSED.** `frontend/src/features/documents/document-editor.tsx:239` guards the central save handler against viewer role/inactive context; `:293` guards Ctrl/Cmd+S. Therefore both the shared form submit entry point and issue callbacks reach the same no-write guard. `documents.test.tsx:575` triggers the shortcut and a direct form submit event and asserts zero document writes/no save notice.

### New Breakage in the Fix Diff

- None identified. The production changes are a record-scoped detail wrapper, a lightweight shared predicate with unchanged renderer ranges, save guards, and paired row-dimension insertions. Backend/API/financial calculation behavior is not altered by the fix diff.

### Out-of-Scope Observations

- No new observations entirely outside the fix diff. Previously disclosed bundle/Vitest/Storybook advice remains non-blocking recorded debt for Task 10. The new native browser run contains no NO_COLOR/FORCE_COLOR warning; historical evidence is retained.
- Existing live FastAPI authorization/module/concurrency/payment/PDF/storage gates, OCI CORS/expiry/tenant isolation, provider/auth/PII runtime acceptance, representative templates, broader language/native-raster/search acceptance, and performance/rollout remain unverified. This scoped re-review does not certify those gates or perform a new whole-task/whole-branch audit.

### Checks

- Read the immutable `review-3ca7c6d..0e9361b.diff` once in two bounded passes; fix base 3ca7c6d6baff4918c2c022f388d271182b9282d0, head 0e9361be689c97cfe1af061a6af29796d3eb3e4b. Read task-5-fix-1-report.md and the appended fix section of task-5-report.md. No unchanged source crawl, git re-derivation, checkout/index/HEAD/branch mutation, subagent, or reported-suite rerun.
- Located named covering evidence under `.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task5/`: fix-1-covering-tests.log shows 6 files/45 tests passing in 24.78s; fix-1-route-final.log shows the affected final route file's 2 tests passing in 4.26s after test-only type repairs; fix-1-arabic-green.log shows 3 files/21 tests passing; fix-1-native-browser.log shows all four primary-name/reference desktop/mobile native cases passing in 25.5s with one worker and no color-environment warning. fix-1-final-lint.log contains the zero-warning lint invocation with no error output; fix-1-production-build.log ends in a successful build and the disclosed existing >500kB warning.
- Functional RED evidence is retained: fix-1-route-red-2.log fails both leaked-dialog cases; fix-1-route-editor-red.log records viewer writes 2 versus 0 and missing height insertion; fix-1-arabic-red-2.log records unsupported-text for both isolated primary-name/reference cases. The report separates malformed fixture/type-check attempts from functional failures and accepted outputs.
- No focused test rerun was needed: the implementation and retained covering evidence answer the four specific doubts from the first review. Only this report was written.

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage.

**Resulting spec compliance:** ✅ Compliant for the locally reviewable Task 5 gate, combining the original full diff review with this scoped fix verification. ⚠️ The explicitly listed live/cross-task acceptance requirements remain pending.

**Resulting task quality:** Approved for the Task 5 gate. The original two Important findings and the two authorized code minors are closed; inherited advice remains recorded and does not block this gate.
