# Migration collaboration handoff

19 October 2026. Base branch: `codex/solohq-react-migration`. This is the working agreement for parallel agents and the human tester. Read repository `AGENTS.md`, `CHATGPT.md`, `ARCHITECTURE.md`, `frontend/AGENTS.md` and the evidence below before starting.

## Current status and critical path

All ten implementation tasks have completed their local independent reviews. The subsequent whole-branch review found four Important issues (R1–R4) and one minor copy issue (R5). The combined fix wave is implemented: effect-owned document cancellation, truthful unavailable draft-storage handling, client/page-owned statement previews, shared Arabic PDF preparation, and removal of obsolete editing copy. Its named affected tests, native Latin/Arabic statement cases, strict configured build and lint passed as recorded in `implementation-evidence/final-fix-report.md`.

The fix wave is committed and pushed at `28687cb1`; its one scoped independent re-review is already claimed by `/root/whole_branch_review`. Do not dispatch a duplicate reviewer; the final-rereview brief is for an explicit handoff only. **Whole-branch integration remains “With fixes”; controlled replacement remains “Not ready”.** Historical 579-test/full-suite results and 40 anonymous performance samples belong to earlier sources. The final rebuilt artifact is unmeasured. Do not describe the targeted fix checks as a new full-suite run, hosted acceptance, CI success or production readiness.

The controller owns the fix source and scoped re-review/integration. The independent tracks below can collect evidence in parallel. A track finding becomes a concrete issue for the single source owner; evidence agents do not independently patch shared runtime files.

## Separate checkout for every agent

Start only after the controller has pushed the migration branch. Record the fetched base SHA in the report. Use a unique short task name and separate worktree; do not reuse the controller's checkout, index, generated outputs or browser profile.

```bash
# Run in an existing clone; choose ONE unique pair for your track.
git fetch origin codex/solohq-react-migration
git rev-parse origin/codex/solohq-react-migration
git worktree add ../rook-auth-acceptance -b codex/auth-acceptance origin/codex/solohq-react-migration
cd ../rook-auth-acceptance
git status --short
```

Other suggested pairs are `../rook-document-qa` / `codex/document-qa`, `../rook-visual-qa` / `codex/visual-qa`, `../rook-ci-evidence` / `codex/ci-evidence`, and `../rook-final-rereview` / `codex/final-rereview`. Reviewers inspect runtime read-only and author only their assigned evidence. If the pushed branch advances, record the difference and let the controller decide whether new review/validation is necessary; do not silently merge a moving base.

## Reproducible frontend setup

Use Node 24.19.x and pnpm 11.25.0 (`frontend/package.json` pins the package manager). The commands below run from your own checkout's `frontend/` directory. Install the documented versions through your normal runtime setup first, then verify them.

```bash
cd frontend
node --version
pnpm --version
pnpm install --frozen-lockfile
cp .env.example .env.local
# Edit .env.local: VITE_API_BASE_URL=<existing backend public origin or /api/v1 URL>
pnpm dev
```

Development uses strict `http://localhost:3000`; a busy port fails rather than changing the origin. This matches the retained backend's default localhost 3000/8080 CORS allowlist. Use an origin explicitly allowed by the actual backend. `VITE_API_BASE_URL` is required at build time for actual SaaS routes; without it, the app deliberately shows setup. Optional public Firebase values are listed in `.env.example`. Never place JWTs, Turso secrets, OCI PAR capabilities or other credentials in Vite variables or committed evidence. Do not commit `.env.local`.

```bash
pnpm test --maxWorkers=1
pnpm lint
pnpm build
pnpm build-storybook

# Automated local fixture boundary only; do not deploy this output.
VITE_API_BASE_URL=http://127.0.0.1:4182 pnpm build --outDir dist-integration
pnpm exec playwright install chromium
pnpm exec playwright test --config playwright.integration.config.ts

# Separate setup-only build required by the shared-foundation browser matrix.
VITE_API_BASE_URL= pnpm build
pnpm build-storybook
pnpm test:e2e
```

The explicit empty value overrides `.env.local`. For a real backend release build, set its public address and rebuild normal `dist`; fixture builds are test artifacts. Do not use `--update-snapshots` to obtain a pass. Baselines require the recorded Linux/browser/fonts/clock/data context in `frontend/e2e/integration.spec.ts-snapshots/README.md`. See `frontend/README.md` for optional restored runtime paths and browser override; temporary paths are machine-specific and may no longer exist. Use separate processes/ports or schedule browser suites sequentially when they bind the same ports. Keep heavy checks sequential within each checkout and record actual browser/tool versions.

The backend stays separate and is not started by frontend commands. `backend/README.md` documents server-only `.env` configuration and `docker compose up --build` from `backend/`, but startup applies migrations. These instructions do **not** authorize an agent to start a configured backend or change schema. The human uses the existing test backend/account; no new credentials request or automatic live writes are needed for frontend evidence work. Backend and Flutter CI remain retained in `.github/workflows/ci.yml`.

## Ownership board

The scoped reviewer and controller are already assigned; the four independent evidence tracks are available to claim. These are assignments, not completed acceptance results. Each report/artifact directory is exclusive to that track. All unlisted paths are read-only unless the controller explicitly reassigns them.

| Track / owner role | Exclusive writable paths | Work and dependencies |
|---|---|---|
| Controller / source fixer | Agreed frontend runtime/test patch; canonical readiness/status/disposition/parity documents | Own R1–R5 source, request one scoped review, adjudicate findings, update canonical status and integrate reviewed commits. No other track edits these files. |
| Independent scoped reviewer | `implementation-evidence/collaboration/final-rereview.md`, `implementation-evidence/artifacts/collaboration/final-rereview/` | Critical path: inspect committed final fix against `final-review.md`, fix report, affected callers and exact checks. Read-only source review; record approve/with-fixes and residual limits. |
| Auth / tenant acceptance coordinator | `implementation-evidence/collaboration/auth-acceptance.md`, `implementation-evidence/artifacts/collaboration/auth-acceptance/` | Prepare concrete real-backend checklist and compare sanitized human observations to deployed SHA/contracts. Human performs actual account/provider/tenant/role writes. No service certification from fixtures. |
| Document / PDF QA | `implementation-evidence/collaboration/document-qa.md`, `implementation-evidence/artifacts/collaboration/document-qa/` | Inspect existing deterministic PDFs and add non-sensitive QA fixtures/evidence only inside assigned directory. Cover multipage, currency, Arabic/mixed text, logos/seals/letters/stamps and draft limits. Live customer-template/storage cases remain human-owned. |
| Design / accessibility QA | `implementation-evidence/collaboration/visual-qa.md`, `implementation-evidence/artifacts/collaboration/visual-qa/` | Review configured desktop/mobile light/dark, keyboard/focus/zoom/coarse targets and scoped dirty-dialog expectations. Preserve reviewed baselines; propose source fixes to controller. Manual physical-device/screen-reader acceptance remains open until performed. |
| CI / performance evidence | `implementation-evidence/collaboration/ci-performance.md`, `implementation-evidence/artifacts/collaboration/ci-performance/` | Inspect actual workflow/run status at exact SHA, reproduce relevant gates as needed, record advisories and provenance. Use existing benchmark helpers only with matching artifact/lock context. No timing improvement claim without matched final-source measurements; no workflow/runtime edits. |

Copyable briefs and the common reporting contract are in [AGENT_TASKS.md](AGENT_TASKS.md). Tracks may run before re-review completes, but cannot certify a later source they did not inspect. Report “blocked/not run” with the specific dependency when a browser, runtime, human observation or remote CI result is unavailable.

## Remaining gates and decision authority

The complete acceptance matrix and controller decisions remain authoritative in [FINAL_READINESS.md](FINAL_READINESS.md), [FINAL_REVIEW_DISPOSITIONS.md](FINAL_REVIEW_DISPOSITIONS.md) and [DECISIONS_AND_ACCEPTED_DIFFERENCES.md](DECISIONS_AND_ACCEPTED_DIFFERENCES.md). Every retained gate is still open unless fresh evidence explicitly closes it:

- Scoped independent re-review of the combined R1–R5 patch, then controller integration verdict; inspect dirty-dialog dismissal/weekly-worker selection against ruling 17 and actual UX expectations.
- Actual password/Google/cancel/refresh/multitab/CORS, roles, disabled modules, delayed organization-switch responses, revoked/deleted authority and production authority-cache timing. Record the deployed backend SHA and resolve source drift without a silent main merge.
- Vault-dependent hidden PII preservation; explicit legacy salary updates in JPY/USD/KWD; employee/document/attachment relationship authorization and real cleanup; compensation revision atomicity.
- Explicit zero-hour/rest-day/quota vectors and payroll effects; partially repaid advance summary/manual repayment; concurrent financial commands and persisted uncertain-write/replay/file effects. Frontend receipts and idempotency headers do not prove exactly-once effects.
- Real OCI expiry/CORS/tenant isolation and upload/download failures; representative customer logos/seals/signatures/letterheads/multipage/Arabic/mixed-script/stamp output. Arabic is raster/nonsearchable; vector/search fidelity remains unverified.
- Actual Flutter draft recovery on the user's browser/origin, with the old keys retained. Manual attestation cannot establish historical account ownership or cross-origin storage access.
- Manual screen-reader/physical-touch/supported-browser acceptance; authenticated final-source performance, INP, API latency, full process memory and large datasets. Anonymous historical timings cannot discharge these gates.
- Remote CI at the exact PR SHA, security/dependency acceptance, actual hosting headers/CDN/service workers, deployed rollback and controlled cutover approval. Local artifact rollback does not prove database or production rollback.

The human owns actual backend/account acceptance and supplies sanitized outcomes. Agents may prepare steps and interpret evidence; they must not access credentials, perform unrequested account writes, start migrations, change backend/schema/auth contracts, modify Flutter, deploy, cut over or retire Flutter without explicit approval specific to that action. Do not import mock records/interception into production or fabricate hosted URLs, CI passes, timings or acceptance.

## Review and integration procedure

1. Claim one track/path set and branch; record base SHA and intended commands before collecting evidence. Retain failed/aborted attempts with their context.
2. Commit only your assigned files, push your own `codex/<shorttask>` branch without force, and open a PR **targeting `codex/solohq-react-migration`**. Include source/base SHA, exact checks, evidence paths, unresolved gates and requested controller decisions. Keep secrets/PII out of logs, PDFs and screenshots.
3. Reviews inspect source read-only. A source finding identifies severity, reproducible behavior, exact file/line and affected invariant. The controller assigns one fixer; do not have several agents patch the same source or update shared canonical reports concurrently.
4. Controller reviews the diff/evidence, reconciles overlapping findings, applies accepted source fixes once, obtains the necessary scoped review and reruns affected checks. Canonical readiness changes cite the exact accepted source/evidence.
5. Merge/cherry-pick only through the controller's agreed migration integration procedure. No force push, main merge/rebase, deployment, production switch or Flutter retirement is authorized by this handoff.

## Source and evidence map

- Setup/commands: `frontend/README.md`, `frontend/package.json`, `frontend/.env.example`, `.github/workflows/ci.yml`; separate retained server: `backend/README.md`.
- Status and integration: `IMPLEMENTATION_STATUS.md`, `implementation-evidence/task-10-report.md`, `implementation-evidence/task-10-fix-1-report.md`, `implementation-evidence/task-10-review-2.md`.
- Current review/fix: `implementation-evidence/final-review.md`, `implementation-evidence/final-fix-report.md`, `implementation-evidence/artifacts/final-fix/` (exact logs/native PDFs/source context/SHA256 manifest).
- Acceptance/authority: `FINAL_READINESS.md`, `FINAL_REVIEW_DISPOSITIONS.md`, `FINAL_ACCEPTANCE_GATES_PREP.md`, `DECISIONS_AND_ACCEPTED_DIFFERENCES.md`, `SOURCE_DRIFT_2026-10-16.md`.
- Parity and performance: migration inventory/parity artifacts linked from `README.md`, `BENCHMARK_RESULTS.md`, `implementation-evidence/artifacts/task10/benchmark-final/`, and `frontend/README.md` benchmark reproduction/provenance limits. Read original source-bound evidence rather than adding historical counts together.
