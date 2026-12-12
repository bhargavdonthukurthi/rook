# Rook Rust API

This is the Rook backend: a Rust (Axum 0.8, `libsql`/Turso) service. It replaced the former Python/FastAPI backend, which is archived under the git tag `archive/python-flutter-20261201`. Project-wide commands, configuration, multi-tenancy and migration rules are in the repository [`CLAUDE.md`](../CLAUDE.md); the architecture reference is [`ARCHITECTURE.md`](../ARCHITECTURE.md).

Layout: `src/routes/` (HTTP handlers, router in `routes/mod.rs`), `src/db/` (domain and SQL logic), `src/migrations/` (schema migrations, latest is 71), `src/auth.rs` (JWT, `OrgContext`), `src/modules.rs` (module registry and presets), `src/worker/` and `src/bin/worker.rs` (automation and backup daemon), `tests/` (integration tests).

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

## API-key and deletion compatibility

API keys are restricted to their own organization and explicitly mapped method/route/scope combinations in [`src/db/apikeys.rs`](./src/db/apikeys.rs). Unmapped operations return 403, even if a key has an administrative scope; in particular, account identity and team administration require a user session. The legacy catalogue still lists some scopes with no enabled routes, including `documents:draft`, `sales:write`, `inventory:write`, `inventory:adjust`, `timesheets:write`, and `settings:write`. Existing integrations should check the mapping before deployment. An `org:read` key can discover only its bound organization.

Organization profiles and exports omit private email settings. The owner/admin email-settings endpoint returns only the masked settings.

The worker marks an expired organization as purge-started before removing managed objects; restoration is then refused, including after a failed cleanup. Fix the storage/database error and retry the worker rather than clearing the marker: some objects may already be gone. A purge without configured storage fails when stored keys or file URLs are present. Rows and the organization are deleted in a database transaction only after object cleanup succeeds; user accounts remain shared. Migrations 61–71 must be applied before running the new API or worker. Historical orphans require a separate, reviewed inventory and cleanup.

Automatic quote and invoice numbers start at 1 for a new organization and are assigned when a draft is opened, approved, prepared for delivery, or shared. Explicit references and existing numbered drafts are preserved. Abandoned unnumbered drafts do not consume numbers; manually assigned references and later voids can still produce gaps. Settings updates cannot move the next number backward; refresh stale settings before saving.

Migration 71 advances quote and invoice counters beyond retained references and usable document events matching the current prefix without changing existing references. References absent from the counter, retained documents, and usable events cannot be recovered.

Migration 70 records the reference associated with each stored PDF. PDF uploads must include a multipart `reference` field containing the reference used to render the file, including an empty field for an unnumbered draft. The API rejects stale uploads and will not download or email a PDF after its reference changes. Clients can call `POST /documents/{id}/reference` before rendering a PDF for delivery, then regenerate and upload it using the returned reference.

Credit-note sequences start at 1 per organization. Migration 68 initializes each counter from retained `CN-` references in documents and creation events without changing existing references; references deleted before migration and absent from those records cannot be recovered. Explicit numeric `CN-` references advance the counter.

Migration 69 reserves customer-account references from retained entries and creation events. New entries reserve references transactionally, including after an entry is deleted. References deleted before migration and absent from those records cannot be recovered.

Supplier bill and payment references advance from retained entries and recorded creation events. Deleted historical entries without a corresponding reference in the event log cannot be recovered.

Employee codes and advance, loan, and reimbursement references start at 1 for an empty sequence and advance beyond retained records and recorded reference events; existing references are unchanged. Historical references missing from both sources cannot be recovered.

Payroll runs use a sequence per month, such as `PAY-2030-01-0001`; existing run numbers are unchanged. Deleted historical runs without a number in their creation event cannot be recovered.

Payment applications use per-contract application numbers and suggested organization-wide annual references (`PA/year/001`); existing references remain unchanged. Suggestions do not reserve a number, so conflicting concurrent saves are rejected and must be retried.

SKU suggestions advance per category prefix using retained items and recorded SKU events. Suggestions are not reservations; deleted historical SKUs absent from both sources cannot be recovered.

Recurring invoices reject projects outside their organization. Existing schedules with missing or foreign projects cannot generate invoices; delete and recreate them with an accessible project or no project.

Budget and overdue detection each process at most 200 queued records per worker poll. Initial migration and configuration changes may require multiple polls. The queues and customer-account summary cache are rebuildable and excluded from backups. Customer summaries are refreshed transactionally when accounts change or their overdue date advances; the first request after migration or a large batch of changes may be expensive.

The worker writes snapshot-based v2 streaming backups; v1 backups remain restorable. See the [backup and historical inventory runbook](../docs/OPERATIONS.md#2-backups-and-the-restore-drill) before deploying or restoring.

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
