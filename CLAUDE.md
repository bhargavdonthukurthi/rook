# CLAUDE.md

<!-- BEGIN MANAGED VERIFICATION POLICY -->
### Universal AI Agent Verification & Governance Policy
1. **Division of Responsibility**: AI agents implement code, reason, review, write tests, and diagnose defects. Developers and GitHub Actions execute application verification.
2. **Execution Prohibitions (without explicit developer authorization)**:
   - Do NOT run application tests (`cargo test`, `pnpm test`), builds (`pnpm build`, `cargo check`), lint (`pnpm lint`, `cargo clippy`).
   - Do NOT run browser acceptance or Playwright suites (`pnpm test:e2e*`).
   - Do NOT trigger or rerun CI workflows or jobs.
   - Do NOT reinstall dependencies (`pnpm install`) or clear build caches (`cargo clean`).
   - Do NOT push, merge, or deploy (`git push`, PR merges, releases).
3. **Mandatory Agent Obligations**:
   - Provide exact developer verification commands after implementation (`scripts/verify.sh <profile>`).
   - Inspect existing verification reports under `.verification/runs/latest/` instead of repeating successful checks.
   - Investigate failure reports without executing unapproved suites or unrelated changes.
   - Never fabricate passing results, weaken tests, or bypass security controls.
   - Explicitly report verification as pending (`Verification: PENDING`) when verification has not been executed.
* **Canonical Policy**: See `docs/engineering/verification-policy.md`. Synchronize with `python3 scripts/sync_agent_rules.py`.
<!-- END MANAGED VERIFICATION POLICY -->

## Guidance for Claude Code (claude.ai/code)

Status as of 2026-12-01: the backend is **Rust** (`rust_api/`) and the client is the **React web app** (`frontend/`). The old Python/FastAPI backend and the Flutter client are archived (git tag `archive/python-flutter-20261201`; the sources sat under `backup/`) and are not part of the build. Do not reintroduce them.

### Role & Division of Labor
* **Claude's Primary Role**: **Backend Engineering** (Rust/Axum API, Turso libSQL, storage, migrations, AI tool contracts).
* **Frontend Companion**: **Gemini (Antigravity CLI)** owns the React client (`frontend/`). Frontend rules: [`frontend/AGENTS.md`](./frontend/AGENTS.md) and [`frontend/docs/design-standard.md`](./frontend/docs/design-standard.md).
* **Master Architectural Authority**: [`ARCHITECTURE.md`](./ARCHITECTURE.md). Its header has a table mapping the Python names used in the text to the Rust code. Do not change schemas or client contracts without checking it.

---

## 1. Where things live (`rust_api/`)

* Axum 0.8 + `libsql` 0.10, Rust edition 2024, about 48k lines. Library crate `rust_api` plus the binaries `rust_api` (`src/main.rs`, the API) and `worker` (`src/bin/worker.rs`, the automation/backup daemon).
* `src/routes/*.rs` HTTP handlers; the router is `routes::create_router` in `src/routes/mod.rs` (all API routes under `/api/v1`, plus `/health`, `/healthz`, `/ready`). Request/response structs live beside the handlers.
* `src/db/*.rs` domain and SQL logic, one file per area (documents, payments, retail_*, payroll, ...). `db::verify_child` checks a child row belongs to the org. `db::uow` is the transaction helper; `db::events::emit_event` writes the `events` table.
* `src/auth.rs` JWT/refresh tokens, Firebase exchange, `CurrentUser`, `OrgContext`. `src/modules.rs` is the module registry, dependencies and presets. `src/capabilities.rs` feature/capability gates. `src/error.rs` is `AppError`.
* `src/migrations/mod.rs` schema migrations. `src/worker/`, `src/backup/`, `src/storage/` (OCI PAR object storage), `src/export/`.
* Tests: `rust_api/tests/*.rs` (`tests/integration.rs` builds the router over a temp local libSQL file; unverified that every test file does). Retail contract: `docs/retail-api-contract.md`; runbooks: `docs/retail-runbook.md`, `docs/OPERATIONS.md` (the latter still describes the Python stack; unverified for Rust).

## 2. Commands

```bash
# Backend (from rust_api/)
cp .env.example .env          # local default: TURSO_DATABASE_URL=file:./local.db, PORT=8081, ENVIRONMENT=development
cargo run --bin rust_api         # API on :8081; applies migrations at startup (two bins, no default-run)
cargo run --bin worker         # automation + backup worker
cargo check --all-targets
cargo test --all-targets

# Frontend (from frontend/; Node >=24.19 <25, pnpm)
pnpm install --frozen-lockfile
pnpm dev                       # Vite on http://localhost:3000 (strict port)
pnpm lint                      # eslint --max-warnings 0
pnpm test                      # vitest run
pnpm build                     # tsc --noEmit && vite build
pnpm build-storybook           # (CI builds Storybook via `pnpm exec storybook build`)
pnpm test:e2e                  # Playwright; also test:e2e:identity | :retail | :templates
```

## 3. Configuration (never print or commit secrets)

Read from the environment / `rust_api/.env` (`src/config.rs`, template `.env.example`): `TURSO_DATABASE_URL` (or `TURSO_URL`), `TURSO_AUTH_TOKEN`, `LOCAL_DB_PATH` (embedded replica), `PORT` (default 8081), `ENVIRONMENT` (`production` unless set to development/dev/local/test), `RUST_LOG`, `CORS_ORIGINS`, `JWT_SECRET` (required, at least 32 bytes), `JWT_ISSUER`, `JWT_AUDIENCE`, `ACCESS_TOKEN_MINUTES`, `REFRESH_TOKEN_DAYS`, `FIREBASE_PROJECT_ID` (required outside dev/test), `OCI_PAR_URL`, `PII_ENCRYPTION_KEY`, `PII_MASKING`, `BACKUP_ENCRYPTION_KEY`, `BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION_DAYS`, `WORKER_POLL_SECONDS`, `WORKER_LEASE_SECONDS`. The frontend takes public `VITE_*` values only (`frontend/.env.example`); never put JWT/Turso/OCI secrets in client env.

## 4. Multi-tenancy and authorization (P0 rules)

* Cross-tenant leakage is a P0 bug. Every tenant query carries `WHERE org_id = ?` (the org id comes from `OrgContext`, never from the request body).
* Org-scoped handlers take `ctx: OrgContext` (extractor in `src/auth.rs`: authenticates the user, resolves the `{org_id}` path segment, checks membership, loads enabled modules). Then call `ctx.require_module(&conn, "<module>")`, and a role guard: `require_read` / `require_counter` / `require_edit` / `require_manage` / `require_role`.
* Every new org-scoped route in `src/routes/mod.rs` **must** be registered in `rust_api/tests/tenancy_matrix_test.rs` (`tenancy_support/matrix.rs`) so non-members, foreign org IDs, and insufficient roles are verified automatically.
* Roles: `owner`, `admin`, `member`, `viewer`, `cashier`, plus platform `is_super_admin`. `cashier` is outside read/edit/manage; retail routes opt in through `can_retail_read` / `can_counter`. API keys carry `api_key_scopes` and are bound to one org.
* Child rows by id go through `db::verify_child(conn, org_id, table, id)` (allow-listed tables).
* Connections: take one per request with `state.conn()?` (busy timeout 5s); never share a connection across tasks. Use `db::uow` for multi-statement writes, and for `RETURNING`/prepared reads, fully drain the `Rows` so locks release (details in `rust_api/README.md`).
* Modules are soft toggles (`org_modules.enabled`); disabling never deletes data. `team` is the base module and always on.
* Keep `docs/retail-api-contract.md` and `frontend/src/api/` typed adapters aligned whenever routes or request/response contracts change.

## 5. Migrations

`migrations::migrate` in `src/migrations/mod.rs` runs at API startup. Each step is `if !versions.contains(&N) { ...; INSERT OR IGNORE INTO schema_migrations (version) VALUES (N) }`. **The latest is 90.** Migration 90 adds encrypted reusable portal tokens (`document_share_links.token_enc`), preserving hash verification and legacy links. Migration 89 expands email templates into instances, immutable versions, defaults and sent-content metadata; Migration 88 remains the initial tenant/system template table. Use additive, idempotent changes wherever possible (`CREATE TABLE IF NOT EXISTS`, `execute_ignore_dup` for `ALTER TABLE ADD COLUMN`) and test every migration. Migration 86 rebuilds `quote_responses` and deduplicates active portal links; back up before deploying it and verify link revocations. Migration 87 adds quotation commercial fields and tables. Never edit an applied step.

## 6. Data conventions

* Money is integer minor units in `*_minor` columns (`amount_minor`, `total_minor`, ...); retail stock and goods quantities are integer thousandths in `*_milli`. Percentages are held in thousandths of a percent; rounding is half away from zero (`pct_milli`, `percent_of`, `to_minor` in `src/db/documents.rs`). No floats for stored money; one document has one currency.
* Retail lists return the paged envelope `{data, total, limit, offset}`. Errors are `{"detail": ...}` via `AppError`.
* Extensible fields live in `meta_json` (see ARCHITECTURE.md §5); keep typed columns for ids, status and balances.
* **Modules (19, `modules::CANONICAL_MODULE_IDS`)**: `dashboard`, `projects`, `clients`, `quotes`, `invoices`, `payments`, `price_book`, `customer_accounts`, `sales`, `inventory`, `goods_ledger`, `suppliers`, `employees`, `timesheets`, `payroll`, `letters`, `payment_applications`, `doc_stamper`, `team`. Dependencies (`modules::module_dependencies`): `inventory` needs `price_book`; `customer_accounts` and `goods_ledger` need `clients`; `sales` needs `customer_accounts`; `timesheets` and `payroll` need `employees`; `payment_applications` needs `projects` and `invoices`. Presets (`subcontractor`, `agency`, `professional`, `retail`, `custom`) are in `src/modules.rs`.

## 7. Testing policy

CI (`.github/workflows/ci.yml`, jobs as of this update): `rust-tests` (`cargo check --all-targets`, `cargo test --all-targets`, also the deploy gate), `rust-lint` (`cargo fmt --all -- --check`, `cargo clippy --all-targets -- -D warnings`; advisory, `continue-on-error`, to be made required once green), `frontend-tests` (`pnpm lint`, `node --test scripts/benchmark-inputs.test.mjs`, `node scripts/check-fixture-cors.mjs`, `pnpm test`, `pnpm build`, Storybook build) and `frontend-e2e` (Playwright on PRs: `pnpm test:e2e`, `:retail`, `:templates`). Before finishing backend work run `cargo check --all-targets` and `cargo test --all-targets` (and keep `cargo fmt`/`clippy` clean); before finishing frontend work run `pnpm lint`, `pnpm test`, `pnpm build`. Add or update a test for every behaviour change.

## 8. Don'ts

* Do not hand-edit `frontend/src/api/generated.ts`. It is produced by `pnpm generate:api` from `frontend/openapi.snapshot.json`, and that snapshot came from the old FastAPI `/openapi.json`. **TODO: the Rust API has no OpenAPI source yet**, so the snapshot cannot be regenerated; changes to API types currently need a deliberate manual decision (unverified how the team wants this resolved).
* Do not query tenant data without `org_id`; do not skip `require_module` or the role guard.
* Do not alter an applied migration, drop or rewrite data, or change money units without ARCHITECTURE.md alignment.
* Do not add Python, Flutter or Dart code, or resurrect `backup/`.
* Do not log or print secrets, tokens, PII, or the contents of `.env` files.
* Do not push or open PRs; explain the git commands and let the user run them.
