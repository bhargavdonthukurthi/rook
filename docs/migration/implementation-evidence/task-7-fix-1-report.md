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
