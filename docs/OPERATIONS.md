# Operations runbook

Companion to `ARCHITECTURE.md` §10.6 and §11. Everything here is something the operator does; the code that supports it is named in each section. Commands run from `backend/` unless stated.

## 1. Environments

| Environment | Branch | Compose file | Env file | Database | Ports |
| :--- | :--- | :--- | :--- | :--- | :--- |
| local | any | none (`uvicorn`) | `backend/.env` | a scratch Turso database, never production | 8000 |
| staging | `develop` | `docker-compose.staging.yml` (project `rook-staging`) | `backend/.env.staging` | its own Turso database or a branch of production | 8080 / 8443 |
| production | `main` | `docker-compose.yml` | `backend/.env` | production Turso | 80 / 443 |

- `.github/workflows/deploy-staging.yml` deploys `develop` to staging; `deploy.yml` deploys `main` to production. Migrations are applied by the API at startup, so **watch the staging API logs after every deploy and promote to `main` only when they are clean**.
- One-time setup: create the Turso database (`turso db create rook-staging`, or `turso db create rook-staging --from-db <production>` for a branch), create a token, and add the repository secrets `STAGING_BACKEND_ENV` (the full contents of `backend/.env.staging`) and `STAGING_API_BASE_URL`. Use different `JWT_SECRET`, `PII_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY` values from production so a staging leak cannot decrypt production data.
- Pushes deploy only the affected components: `rust_api/`, deployment scripts and compose files select the backend; `frontend/` and `wrangler.toml` select the frontend. Changes to deployment workflows or the shared selector deploy both. Documentation-only changes deploy neither. The selector compares all commits in the push and deploys both if it cannot determine the changes.
- To redeploy after a failed deploy or a secret/configuration change, open the relevant GitHub Actions deployment workflow, choose **Run workflow**, and select `backend`, `frontend`, or `all` (the default). A later unrelated push does not automatically retry a failed deployment.
- Set `ENVIRONMENT=production` in the production env file. It turns off `/docs`, `/redoc` and the OpenAPI schema (override with `ENABLE_API_DOCS=true` only for a short, deliberate debugging window).

## 2. Backups and the restore drill

**What runs.** Turso point-in-time recovery is the primary safety net. When `BACKUP_ENCRYPTION_KEY` and `OCI_PAR_URL` are set, the Rust worker creates an encrypted logical backup every `BACKUP_INTERVAL_HOURS` (default 24) and prunes copies older than `BACKUP_RETENTION_DAYS` (default 30). Monitor `backup_runs` and worker logs; verify successful uploads and restores in staging. Database backups do not include files stored separately in object storage.

New `.ndjson.gz.age` files use the `rook-backup-v2` format: a consistent database snapshot, paged reads, gzip, and authenticated age encryption. The existing Fernet key derives the age identity; retain that key securely. An encrypted temporary file is used during upload, so provision enough temporary disk space. For standalone local databases, the worker enables SQLite WAL mode when backups are configured, allowing lease renewal during snapshot reads. Legacy `.json.gz.enc` Fernet backups remain readable, but their old JSON serialization may already have normalized or replaced malformed JSON fields.

**Turn it on.**
1. Generate a Fernet key using your approved secret-management process and store a recovery copy separately. Losing it makes the backups unreadable.
2. Set `BACKUP_ENCRYPTION_KEY` and `OCI_PAR_URL` in the worker's secure environment; restart the worker and check `backup_runs` after a pass.
3. Keep the bucket private. Backups contain password hashes and tenant data.

**Targets.** RPO 1 hour (Turso PITR), RTO 4 hours. The nightly copy covers the case where PITR is unavailable or the damage was noticed outside its window; its RPO is 24 hours.

**Restore drill: quarterly, into a scratch database.**
1. Create a **blank, isolated** scratch database and a token for it. Never select a live database as the restore target.
2. Download a backup object (`backup_runs` lists successful keys). Supply `ROOK_RESTORE_DATABASE_URL`, `ROOK_RESTORE_AUTH_TOKEN` for a remote database, and the original `BACKUP_ENCRYPTION_KEY` through a secure environment, not command-line arguments.
3. From `rust_api/`, run `cargo run --bin restore_backup -- v2 <backup-file> --confirm-empty-target`. Use `v1` for legacy `.json.gz.enc` files. The command refuses databases containing tables, applies migrations, and restores in a transaction. If a restore fails, discard the scratch database and start with a new blank target; migrations may already have been applied. V1 restoration loads the legacy archive into memory.
4. Compare counts and representative raw JSON, binary attachments and financial records. Separately verify files in object storage. Test sign-in and employee PII only in an appropriately secured drill environment.
5. Record the result below and dispose of the scratch database according to policy. No real Turso or OCI restore drill has yet been verified by the local tests.

| Date | Backup used | Rows restored | Count check | Sign-in / spot check | Time taken | By |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| _first drill: pending_ | | | | | | |

**Real disaster, in order.** Stop the API and worker, try Turso PITR, and if necessary restore a verified backup into a new isolated database using the procedure above. Validate database and object-storage data before changing application connections.

## 3. Secrets and rotation

Secrets live in GitHub repository secrets and on the server container env file (`backend/.env`); nothing sensitive is committed (`backend/.env*` is ignored in Git).

**Automated CI/CD Secrets Injection:**
The deployment workflows (`deploy.yml` and `deploy-staging.yml`) use `scripts/generate_env.py` during deployment to construct the target `.env` file automatically:
- Individual secrets configured in GitHub Actions (`JWT_SECRET`, `ENVIRONMENT`, `CORS_ORIGINS`, `FIREBASE_PROJECT_ID`, `OCI_PAR_URL`, `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_EDGE_URL`, `TURSO_URL`, `TURSO_AUTH_TOKEN`) are injected directly.
- If `BACKEND_ENV` is provided, discrete secrets override any corresponding key in `BACKEND_ENV`, while preserving un-overridden credentials.
- Frontend secrets (`API_BASE_URL`, `OCI_PAR_URL`) are injected into the Flutter web release build via `--dart-define=ROOK_API_URL` and `--dart-define=ROOK_OCI_PAR_URL`.

| Secret | Rotate when | Effect | Procedure |
| :--- | :--- | :--- | :--- |
| `JWT_SECRET` | suspected leak; yearly | **every signed-in user is signed out** | Generate 32+ random bytes, update GitHub repository secret `JWT_SECRET` (or `backend/.env`), trigger deploy or `docker compose up -d --build api worker`. Warn users first. |
| `TURSO_AUTH_TOKEN` | suspected leak; when staff leave | none if done in this order | `turso db tokens create <db>` -> update `TURSO_AUTH_TOKEN` secret / `backend/.env` -> redeploy api and worker -> `turso db tokens invalidate <db>` (revokes older tokens, so do it last). |
| `OCI_PAR_URL` | expiry date; suspected leak | uploads/downloads fail until updated | Create a new pre-authenticated request on the bucket, update `OCI_PAR_URL` secret, redeploy. |
| `PII_ENCRYPTION_KEY` | yearly; suspected leak | none | Set `PII_ENCRYPTION_KEY=<new>,<old>` (new first), restart, run `python scripts/encrypt_employee_pii.py --yes` (re-seals everything with the new key), confirm the dry run reports `rotated=0`, then drop `<old>`. |
| `BACKUP_ENCRYPTION_KEY` | yearly; suspected leak | old backups need the old key | Keep the old key until the last backup made with it has aged out. Set the appropriate old key in the secure restore environment when restoring older files. |
| Agent API keys (`rk_live_...`) | per agent; suspected leak | that agent stops working | Revoke in the app (or `DELETE .../api-keys/{id}`) and create a new one. Deleting an organization revokes its keys. |
| Firebase project / Google sign-in | rarely | | Update `FIREBASE_PROJECT_ID` secret; `FIREBASE_PROJECT_ID` is not secret. |
| Axiom Logging (`AXIOM_*`) | suspected leak | logs stop shipping | Update `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_EDGE_URL` secrets in GitHub, redeploy. |

After any rotation, check `GET /health` and sign in once.

## 4. Employee PII encryption

National ID, passport number, date of birth and salary are sealed into `employees.pii_enc` (Fernet) when `PII_ENCRYPTION_KEY` is set; the plain columns are blanked. **Until the key is set the API stores them in plain text and logs a warning at startup.**

Rollout:
1. Generate a key (same command as in section 2) and save it in the password manager. Losing it makes the data unrecoverable.
2. Set `PII_ENCRYPTION_KEY` in the env file, restart api and worker. New and edited employees are sealed from now on.
3. Seal the existing rows: `python scripts/encrypt_employee_pii.py` (dry run), then `--yes`. Re-run is safe.
4. Masking is separate and **off by default** (`PII_MASKING=false`): with it on, lists show `••••1234` and null salary / date of birth, and the full record comes only from `GET .../employees/{id}/pii` (owner/admin, audited as `employee.pii_viewed`). The current app handles masked records (reveal button, hidden fields never written back) and letters fetch the real ID numbers. **Roll out in this order:** (a) deploy the current web/mobile build; (b) make sure every installed older build has updated, because an old build would save a masked employee with a salary of 0; (c) only then set `PII_MASKING=true`.
5. Backups copy the ciphertext, so they do not widen the exposure; the export endpoint decrypts (owner only, audited as `org.exported`).

If a record cannot be decrypted (wrong key) the API returns it with `pii_unavailable: true` and refuses to overwrite it (503) rather than destroying it.

## 5. Tenant export and offboarding

- **Export:** an owner calls `GET /api/v1/organizations/{id}/export` (add `?include_files=true` for attachment contents). It returns one JSON document with everything the organization owns, decrypted PII included, without password hashes or API-key hashes. Each export is audited.
- **Delete:** `DELETE /api/v1/organizations/{id}?confirm=<the org slug>` (owner only). The organization disappears immediately (every request answers 404, API keys are revoked, the worker ignores it) and is **purged `ORG_DELETION_GRACE_DAYS` (30) days later** by the worker, which also deletes the stored invoice and letter PDFs. Suggest an export first.
- **Restore within the grace period:** `GET /api/v1/deleted-organizations` lists the organizations the caller owns that are pending deletion, and `POST /api/v1/deleted-organizations/{id}/restore` brings one back until the worker starts purging it. Once cleanup starts, restoration is refused even if the purge fails; resolve the error and retry the worker because some objects may already have been deleted. Revoked API keys stay revoked.
- The Rust worker removes the organization's events along with its other tenant rows. User accounts are never deleted, since they may belong to other organizations.
- Attachments' files stored only in the database go with the rows. The purge also deletes the stored invoice, letter and attachment files and the organization's current branding images; replacing a branding image or an invoice PDF deletes the previous file at once. Files orphaned before this behaviour existed can only be found by listing the bucket's `<org id>/` prefix by hand.
- **Historical inventory:** against an approved snapshot or staging copy, provide `ROOK_AUDIT_DATABASE_URL` and, for remote access, a read-only `ROOK_AUDIT_AUTH_TOKEN` through the secure environment. From `rust_api/`, run `cargo run --bin audit_orphans`. It reports aggregate missing-organization and selected invalid-reference counts without modifying data; it does not inspect object storage. Review the counts and plan any repair separately. No production inventory has been run.

## 6. The worker

`docker compose logs -f worker` shows one line per pass. `docker compose ps` shows its health (a heartbeat file, unhealthy after three silent poll intervals). Only one instance works at a time (database lease); a crashed worker is replaced automatically when its lease expires (`WORKER_LEASE_SECONDS`, 15 minutes). Its passes: overdue / retention / budget detectors, draft creation, organization purge, nightly backup.

## 7. Observability and alerts

The Rust API and worker write structured JSON logs to stdout. When both `AXIOM_TOKEN` and `AXIOM_DATASET` are set, they also batch operational log records to Axiom's documented OTLP/HTTP logs endpoint (`/v1/logs`). `AXIOM_EDGE_URL` defaults to `https://api.axiom.co` and can point at an approved Axiom edge origin. Export is best-effort: a bounded in-memory queue prevents backpressure on requests; records may be dropped if the queue fills or Axiom is unavailable, while stdout logging continues. The exporter omits message/error text, client IP, request/response bodies, authorization values, tenant/user IDs and fields with common PII/secret names. It includes timestamp, service, environment, release, level, target, request ID and other allow-listed structured fields such as method, route, status and latency.

The API generates and returns `X-Request-ID`; the ID is included in the HTTP request span only when it is a valid UUID. Client IP is deliberately not included in that span. `APP_VERSION` is set to the deployment commit SHA by CI and labels backend records.

The browser reporter is opt-in through `VITE_SENTRY_DSN` (production secret `SENTRY_DSN`; staging `STAGING_SENTRY_DSN`, falling back to production). It reports route crashes and network/5xx API failures, tags server request IDs when present, disables tracing/session replay, and strips user data, request headers/body, URL query strings, and breadcrumbs' data before sending. `VITE_APP_ENV` distinguishes production and staging; `VITE_APP_RELEASE` is the deployment commit SHA. Without a DSN, reporting is disabled. Browser source maps are not uploaded by these workflows, so production stack traces may remain minified.

Create and verify Axiom monitors for: (a) 5xx response share above 2% over 5 minutes; (b) Firebase exchange failures; (c) p95 latency above 500 ms; (d) worker silence for 15 minutes; and (e) failed backups. These monitors are configured in Axiom, not in the repository. Validate ingestion and alert queries in staging before relying on them in production.

## 8. Turning on server-side module checks

`MODULE_ENFORCEMENT` is `log` by default: a request to a module an organization has switched off is allowed and logged as `module.access_denied_shadow`. The current app loads each section of a screen only for modules that are on (the client overview, project documents), so it no longer trips over disabled modules. To enforce: deploy the current app build, watch for `module.access_denied_shadow` in Axiom for a week (it should be silent), then set `MODULE_ENFORCEMENT=enforce`. Employee routes are always enforced.

## 9. Testing against a real libSQL server

The unit tests use a sqlite fake. To check behaviour the fake cannot prove, run a throwaway local libSQL server (the same HTTP protocol Turso speaks) and point the tests at it. The test switch refuses anything that is not localhost, because it drops every table before each test.

```
docker run -d --name rook-libsql -p 8081:8080 ghcr.io/tursodatabase/libsql-server:latest
cd backend
ROOK_TEST_LIBSQL_URL=http://127.0.0.1:8081 ROOK_TEST_LIBSQL_TX=1 python -m pytest tests/test_libsql_integration.py tests/test_numbering.py
TURSO_URL=http://127.0.0.1:8081 TURSO_AUTH_TOKEN=local python scripts/verify_turso_transactions.py --yes
```

Each test re-runs the migrations over HTTP, so a full run takes many minutes; use it for the files that touch SQL. A few tests assert the sqlite fake's own error types and internals and are expected to fail there (`test_events.py` helpers, `test_presets.py` retry check, the worker no-network test).
