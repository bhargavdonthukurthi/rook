# Rust API Incremental Migration

This is a Rust (Axum) service designed to incrementally migrate endpoints from the FastAPI backend. It runs alongside the Python app and handles specific routes routed via Nginx.

## Local Development

1. Create an environment file:
   ```bash
   cp .env.example .env
   ```
2. Set your `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. Run the service:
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

Currently, the following read-only endpoints are served by this Rust API:

* `GET /api/v1/organizations/{org_id}`
* `GET /api/v1/organizations/{org_id}/clients`
* `GET /api/v1/organizations/{org_id}/projects`
* `GET /api/v1/organizations/{org_id}/projects/{project_id}/expenses`
* `GET /api/v1/organizations/{org_id}/projects/{project_id}/milestones`

* `POST /api/v1/organizations/{org_id}/clients` (Write endpoint with Domain Event emission)

* `PUT /api/v1/organizations/{org_id}/clients/{client_id}` (Update client)
* `DELETE /api/v1/organizations/{org_id}/clients/{client_id}` (Delete client)
* `POST /api/v1/organizations/{org_id}/projects` (Create project)
* `GET /api/v1/organizations/{org_id}/projects/{project_id}` (Get project)
* `PUT /api/v1/organizations/{org_id}/projects/{project_id}` (Update project)
* `DELETE /api/v1/organizations/{org_id}/projects/{project_id}` (Delete project)
* `GET /api/v1/organizations/{org_id}/projects/profitability-summary` (Project profitability summary)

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
