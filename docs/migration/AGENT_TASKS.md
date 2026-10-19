# Copyable migration agent briefs

19 October 2026. These independent evidence tasks start from the **pushed** `origin/codex/solohq-react-migration` SHA in separate worktrees and `codex/<shorttask>` branches. Follow [COLLABORATION.md](COLLABORATION.md) for setup, ownership, gates and integration. All ten tasks have local reviews; final Important R1–R4/minor R5 fixes at `28687cb1` have named passing targeted checks, with its one scoped re-review approved. Local whole-branch integration is approved; replacement is Not ready.

## Common contract — include with every brief

Read root `AGENTS.md`, `CHATGPT.md`, `ARCHITECTURE.md`, `frontend/AGENTS.md`, `frontend/README.md`, `docs/migration/FINAL_READINESS.md`, `FINAL_REVIEW_DISPOSITIONS.md`, `implementation-evidence/final-review.md` and `final-fix-report.md`. Record fetched base/source SHA, branch, exact commands, runtime/browser/platform/configuration, observed pass/fail/skipped counts and raw artifact paths/hashes. Preserve failures and report blocked/unrun cases honestly. Use only synthetic/sanitized non-sensitive evidence. Never commit credentials, environment secrets, real PII or OCI capabilities.

Write only the assigned report/artifact paths below, relative to `docs/migration/`. Production/runtime/tests/baselines/workflows and canonical status/readiness/parity documents are read-only. Report source defects to the controller with severity, reproduction, exact location and invariant; the controller owns a single coordinated fix. Do not start configured backend services/migrations, perform live account writes, change backend/schema/auth contracts/Flutter, force push, merge main, deploy or cut over. Human owns actual backend/account acceptance. Fixture passes cannot close live gates.

Report: outcome (`review approved`, `with fixes`, `evidence collected`, or `blocked`), immutable source scope, checks/observations and evidence, actionable findings, untouched deferred gates, requested controller decisions. Do not self-certify production readiness. Commit/push only your own branch and propose a PR targeting `codex/solohq-react-migration`; no shared index/worktree use.

## Completed: scoped final re-review (reference only)

Completed and approved by `/root/whole_branch_review`; see implementation-evidence/final-re-review.md. Do not rerun this review. The brief below is historical context; the four evidence tracks can start immediately.

```text
Act as the independent final-fix reviewer. Create codex/final-rereview in a separate worktree from the pushed migration branch; record its SHA. Review the combined R1–R5 patch against final-review.md and final-fix-report.md. Inspect actual ownership/cancellation and StrictMode call sites, denied/unavailable draft storage feedback including after server save, immutable client/session/page statement URL lifetime, shared Arabic preparation/disposal/all-text scan, and removed obsolete copy. Inspect affected invoice/quote/import/statement callers and meaningful named regression evidence. Run only checks needed for unresolved affected concerns; do not rerun unrelated historical suites by default. Keep runtime source read-only. Write implementation-evidence/collaboration/final-rereview.md and artifacts only under implementation-evidence/artifacts/collaboration/final-rereview/. Give an explicit scoped approve/with-fixes verdict with findings and retained live/performance/template gates. Do not confuse local integration approval with replacement readiness.
```

Acceptance: each original finding has a reasoned disposition against committed code and evidence; new regressions have concrete reproduction/file references; unsupported live conclusions are excluded. Depends on the committed/pushed fix SHA. Other tracks can proceed in parallel.

## Auth and tenant acceptance coordination

```text
Own codex/auth-acceptance and implementation-evidence/collaboration/auth-acceptance.md plus implementation-evidence/artifacts/collaboration/auth-acceptance/. Read identity/transport/session/tenant boundaries and existing fixture coverage without edits. Prepare a concise human-run checklist for actual password/Google cancel/refresh/multitab, owner/admin/member/viewer, disabled modules, org-switch late replies, revocation/deletion and current backend compatibility. Record the deployed backend SHA when the human supplies it; consider production authority-cache timing and CORS rather than test-mode-only behavior. The human performs real account/backend actions; do not request secrets, access accounts or issue live writes. Record sanitized observed results separately from planned/unrun cases. Hand concrete frontend findings to the single controller fixer; backend remediation needs separate approval.
```

Acceptance: every identity/tenant gate has an exact step, expected observable result, actual evidence or explicit pending human dependency. No fixture-based claim of provider, deployed revocation or server isolation certification. Depends on human observations/deployed SHA for actual acceptance.

## Document and PDF QA

```text
Own codex/document-qa and implementation-evidence/collaboration/document-qa.md plus implementation-evidence/artifacts/collaboration/document-qa/. Inspect existing final-fix native statement PDFs and representative Task3–Task10 document evidence. Build a non-sensitive fixture/inspection matrix covering Latin/Arabic/mixed scripts, currency exponents and separated currencies, multipage tables, logo/seal/letterhead/signature proportions, letters and stamp placement. Keep new fixtures inside your artifact directory; do not edit engines, tests, production assets or golden baselines. Record visual findings with PDF/page/PNG evidence and distinguish raster Arabic appearance from unverified searchable/vector fidelity. Live OCI/customer templates and actual Flutter-origin draft recovery remain human-owned gates. Report adapter/ownership/financial defects to the controller with reproducible inputs.
```

Acceptance: inspected artifacts and input provenance are explicit; representative appearance failures have page/region evidence; missing customer/storage/mixed-script coverage remains open. Depends on available deterministic artifacts/runtime; no live service needed for local inspection.

## Design and accessibility QA

```text
Own codex/visual-qa and implementation-evidence/collaboration/visual-qa.md plus implementation-evidence/artifacts/collaboration/visual-qa/. Review the configured app and existing pinned visual/a11y evidence for desktop/mobile light/dark, 200% zoom, coarse 48px actions, keyboard order, dialogs/focus restoration, unavailable/error/empty/pending states and module-aware navigation. Inspect dirty-dialog explicit dismissal/weekly-worker selection against ruling17; record actual UX expectations and risks rather than inventing a universal extra-prompt contract. Preserve production source and reviewed snapshot files; do not use --update-snapshots to make tests pass. Store captures/check outputs only in your assigned artifact directory. State browser/fonts/clock/data/viewport and exact source. Report bounded actionable defects to the controller. Manual screen-reader, physical touch-device and broader supported-browser acceptance stay pending until actually performed.
```

Acceptance: failures identify route/state/input and visible/focus/accessibility effect; automated checks and manual observations are distinguished; no broad accessibility certificate. Depends on configured local fixture build/browser context or human-owned live observations.

## CI and performance evidence

```text
Own codex/ci-evidence and implementation-evidence/collaboration/ci-performance.md plus implementation-evidence/artifacts/collaboration/ci-performance/. Inspect .github/workflows/ci.yml and actual remote run status if available at the exact PR SHA. Record backend/Flutter retention and React lint/unit/Storybook/build/foundation/configured browser gate results without inventing a remote pass. Reproduce relevant local commands from frontend/README.md if useful, preserving failed/advisory output and keeping heavy runs sequential. For benchmark work use only existing scripts with explicit matching fresh Flutter build context/resolved lock/artifact hashes; do not alter Flutter/generated tracked files or benchmark helpers. A rebuilt final-source React artifact requires new measurements and cannot inherit historical40 anonymous samples. Keep anonymous versus authenticated, cold versus warm, source/browser/network/dataset and unsupported INP/API/full-memory metrics explicit. Report missing tooling/CI/authenticated data as pending. Do not change workflows/dependencies/runtime source or deploy.
```

Acceptance: each result links an exact run/source/configuration/artifact; provenance mismatches stop measurement; no unsupported timing improvement or live parity claim. Depends on remote run visibility and matching benchmark artifacts/toolchain; authenticated benchmarks require human-owned acceptance coordination.
