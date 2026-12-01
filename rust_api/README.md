# Rook Rust API

This is the Rook backend: a Rust (Axum 0.8, `libsql`/Turso) service. It replaced the former Python/FastAPI backend, which is archived under the git tag `archive/python-flutter-20261201`. Project-wide commands, configuration, multi-tenancy and migration rules are in the repository [`CLAUDE.md`](../CLAUDE.md); the architecture reference is [`ARCHITECTURE.md`](../ARCHITECTURE.md).

Layout: `src/routes/` (HTTP handlers, router in `routes/mod.rs`), `src/db/` (domain and SQL logic), `src/migrations/` (schema migrations, latest is 48), `src/auth.rs` (JWT, `OrgContext`), `src/modules.rs` (module registry and presets), `src/worker/` and `src/bin/worker.rs` (automation and backup daemon), `tests/` (integration tests).

## Local Development

1. Create an environment file:
   ```bash
   cp .env.example .env
   ```
2. Set your `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. Set `JWT_SECRET` to a cryptographically random value of at least 32 bytes. The service refuses to start without it. `JWT_ISSUER` and `JWT_AUDIENCE` default to `solohq-api` and `solohq-web`.
4. Run the service (the package has two binaries, `rust_api` and `worker`, so name the one you want; the API listens on `PORT`, default 8081, and applies migrations at startup):
   ```bash
   cargo run --bin rust_api
   cargo run --bin worker      # optional: automation and backup daemon
   ```

## Build and Test

```bash
cargo check --all-targets
cargo test --all-targets
```

These are the commands the `rust-tests` CI job runs. The tests use temporary local libSQL files and need no Turso credentials (unverified for every test file).

## Creating a Read-Only Turso Token

To create a read-only token for this service, run this Turso CLI command against your database:

```bash
turso db tokens create <database-name> --read-only
```

## Nginx Routing

In the Docker Compose deployment, Nginx proxies `/api/`, `/health` and `/ready` to this service (`upstream backend_upstream` in `backend-upstream.conf`, `rust_api:8081`); see `nginx.conf` at the repository root. There is no longer a Python fallback upstream.

## Endpoints

All API routes are defined in [`src/routes/mod.rs`](./src/routes/mod.rs) under `/api/v1` (plus `/health`, `/healthz`, `/ready`):

* **Auth & Identity:** `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/firebase/exchange`, `GET /auth/me`
* **Organizations, Members & Modules:** CRUD on `/organizations/{org_id}`, `/members`, `/modules`, `/apply-preset`, `/branding/{asset_type}`
* **Clients & Customer Accounts:** `/clients`, `/clients/{client_id}/overview`, `/customer-accounts`, `/customer-accounts/{client_id}/statement|payments|sales|returns|adjustments|refunds|opening-balance|credit-terms`
* **Projects, Contracts, Milestones & Expenses:** `/projects`, `/projects/profitability-summary`, `/projects/{project_id}/profitability`, `/milestones`, `/expenses`, `/contracts`, `/change-orders`
* **Payment Applications:** `/payment-applications`, `/contracts/{contract_id}/payment-applications/next-baseline`, `/payment-applications/{app_id}/status`, `/payment-applications/{app_id}/convert-to-invoice`
* **Documents, Templates & Payments:** `/documents` (`/quotes`, `/invoices`), `/documents/{id}/transitions|convert-to-invoice|pdf`, `/document-templates`, `/document-templates/{id}/versions`, `/clients/{client_id}/template-defaults`, `/invoices/{id}/payments`, `/invoices/{id}/retention-release`, `/payments`
* **Workforce, Timesheets, Payroll & Letters:** `/employees`, `/employee-financials` (advances, loans, reimbursements), `/timesheets`, `/payroll/runs|payslips|pay-groups|pay-rate-rules`, `/letters`, `/attachments`
* **Retail Catalog, Stock, Sales, Reports & Exports:** `/items`, `/price-lists`, `/stock`, `/goods-held`, `/sales`, `/reports/...`, `/sales/export|daybook|tally`, `/customer-accounts/export`, `/tax-rates`, `/dashboard`, `/events`, `/workflows/...`

## Database Connection & Statement Lifecycle Rules

To prevent SQLite lock contention, `SQLITE_BUSY`, `SQLITE_NOTADB` pager collisions, and cursor leaks with `libsql`:

1. **Per-Request Connection Isolation**:
   - `AppState` stores `Arc<libsql::Database>`.
   - Route handlers and middleware obtain an isolated connection handle via `let conn = state.conn()?;` with a configured busy timeout (`5s`).
   - Never share a single `Arc<libsql::Connection>` across concurrent Tokio request tasks.

2. **Writes (`INSERT`, `UPDATE`, `DELETE`)**:
   - Always use `conn.execute(&sql, params).await?` for mutations.
   - Do NOT use `conn.prepare(...).await?.query(...)` or `conn.query(...)` with `RETURNING` clauses unless the returned `Rows` cursor is fully exhausted to `None` (`while rows.next().await?.is_some() {}`) so the underlying SQLite statement reaches `SQLITE_DONE` and releases write locks.

3. **Single-Row Lookups (`find_by_id`)**:
   - Use `conn.query(...)` directly.
   - Ensure the `Rows` cursor drops immediately after extracting `rows.next().await?`, rather than remaining in scope across subsequent `.await` points or mutations in the same handler.
