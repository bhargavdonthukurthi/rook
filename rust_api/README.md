# Rust API Incremental Migration

This is a Rust (Axum) service designed to incrementally migrate endpoints from the FastAPI backend. It runs alongside the Python app and handles specific routes routed via Nginx.

## Local Development

1. Create an environment file:
   ```bash
   cp .env.example .env
   ```
2. Set your `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. Set `JWT_SECRET` to a cryptographically random value of at least 32 bytes. The service refuses to start without it. `JWT_ISSUER` and `JWT_AUDIENCE` default to `solohq-api` and `solohq-web`.
4. Run the service:
   ```bash
   cargo run
   ```

## Creating a Read-Only Turso Token

To create a read-only token for this service, run this Turso CLI command against your database:

```bash
turso db tokens create <database-name> --read-only
```

## Nginx Routing

To route the migrated path to this Rust service while keeping the rest pointing to Python, update your `nginx.conf`:

```nginx
location /api/v1/organizations/ {
    proxy_pass http://localhost:8081;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_addrs;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Request-ID $request_id;
}

# Python fallback for everything else
location /api/ {
    proxy_pass http://localhost:8000;
    # ...
}
```

## Migrated Endpoints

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
