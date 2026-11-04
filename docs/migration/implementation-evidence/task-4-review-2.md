### Finding Verdicts

- **Owning-module routes mount disabled client/project workflows** — ADDRESSED. Nested client/project route parents use `ModuleBoundary` (`frontend/src/app/router.tsx:145`, `frontend/src/app/router.tsx:167`), which checks the existing visibility policy before rendering the feature Outlet (`frontend/src/app/workspace.tsx:160`). Direct-list/detail tests assert no feature requests/cache entries/actions with successful shadow-mode fixture endpoints, and disable/revisit/re-enable retains records (`frontend/src/app/core-modules.test.tsx:15`, `frontend/src/app/core-modules.test.tsx:58`). No new backend authorization claim is made.
- **Persisted preferences throw before their editor mounts** — ADDRESSED. Defaults return editable strings rather than parsing them during render, with only the documented empty-currency fallback (`frontend/src/features/settings/schemas.ts:130`, `frontend/src/features/settings/schemas.ts:134`). Component regressions demonstrate empty saved currency opens and malformed saved hours remain visible, block submission inline and can be repaired while retaining unrelated values/metadata (`frontend/src/features/settings/settings.test.tsx:157`, `frontend/src/features/settings/settings.test.tsx:168`).
- **Date cells bypass shared presentation** — ADDRESSED. The new actual-consumer `DateText` uses the existing calendar validator, preserves written dates for legacy full timestamps, and interprets SQL/naive timestamps as UTC instants (`frontend/src/design-system/date-text.tsx:9`, `frontend/src/design-system/date-text.tsx:29`). Client document/project expense/overview/API-key consumers use it (`frontend/src/features/clients/client-page.tsx:104`, `frontend/src/features/projects/project-page.tsx:173`, `frontend/src/features/projects/project-page.tsx:285`, `frontend/src/features/settings/api-keys.tsx:167`). Tests cover calendar versus instant semantics, legacy offset timestamps, missing values and invalid dates (`frontend/src/design-system/date-text.test.tsx:4`, `frontend/src/design-system/date-text.test.tsx:32`).
- **Rejected branding responses retain their download body** — ADDRESSED. The outer rejection path cancels an unlocked response body and preserves the original safe error if disposal fails (`frontend/src/api/branding-assets.ts:87`). Added native ReadableStream tests observe real cancellation for unsupported content, oversized declared length, status failure and stale context (`frontend/src/api/branding-assets.test.ts:87`, `frontend/src/api/branding-assets.test.ts:122`). Existing reader cleanup, byte cap and credential omission remain intact.
- **Inherited bundle advisory/performance debt** — ADDRESSED AS DOCUMENTED DEBT, not removed or certified. Final strict build records 543.74kB/170.73kB gzip versus prior 543.32/170.44, with the >500kB advisory retained (`.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task4-fix1/task4-fix1-build-final.log`). Fix report explicitly leaves representative performance and provider/storage acceptance pending.

### New Breakage in the Fix Diff

- None found: no new Critical, Important or Minor defect identified in the scoped fix diff.
- Evidence limitation, not an asserted production defect: `frontend/e2e/core-fix1.spec.ts:69` had the disclosed desktop pending-state failure in the earlier `task4-fix1-browser-final.log` (2 passed/2 failed). The isolated traced diagnostic passed 1/1; accepted rebuilt `task4-fix1-browser-matrix.log` passed 4/4 without an increased timeout or production workaround. The fix report correctly distinguishes these runs and does not invent a root cause.

### Out-of-Scope Observations

- None newly identified. Original live authentication/permission/422/expiry, OCI CORS/tenant isolation, Arabic/raster/search and representative performance/provider gates remain pending; this scoped approval does not certify them.

### Checks

- Read the previous report, task brief, fix report and immutable `review-54a6b9b..c0f17c4.diff` in two bounded passes. Reviewed only original findings and regressions caused by the fix; no git re-derivation, code/index/branch mutation, suite repetition or subagent dispatch.
- Named focused outside-diff check: the new date parser's calendar validation contract matches `frontend/src/domain/dates.ts:4`; API-key SQL timestamps are UTC according to `backend/app/apikeys.py:32`, `backend/app/apikeys.py:64`, `backend/app/apikeys.py:103`. No further focused test was needed because existing covering tests answer the code-specific doubts.
- Inspected retained final focused log: 40/40 tests across 9 files in 8.50s (`artifacts/task4-fix1/task4-fix1-focused-final2.log`, relative to this report's scratch directory).
- Inspected accepted rebuilt browser matrix: 4/4 in 19.9s at 390/1440 light/dark, America/Los_Angeles (`artifacts/task4-fix1/task4-fix1-browser-matrix.log`); diagnostic 1/1 and earlier failing log also inspected. Inherited NO_COLOR/FORCE_COLOR warnings remain disclosed.
- Inspected final strict TypeScript/Vite build, lint with zero warnings, and successful Storybook build (`artifacts/task4-fix1/task4-fix1-build-final.log`, `task4-fix1-lint-final.log`, `task4-fix1-storybook-final.log`). No new full-suite result was inferred from the focused run.

### Verdict

**Spec compliance:** Approved for the reviewed Task4 scope, with previously recorded live acceptance gates pending.

**Task quality:** Approved.

**Fix round:** All findings addressed, no new Critical/Important breakage. No actionable finding remains open in this scoped review; inherited bundle/performance debt stays pending for final acceptance.
