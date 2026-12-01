# Operations runbook

Companion to `ARCHITECTURE.md` §10.6 and §11. Everything here is something the operator does; the code that supports it is named in each section. The backend is the Rust (Axum) service in `rust_api/` (API binary `rust_api`, background binary `worker`); the Python/FastAPI backend and its scripts were removed and are archived under the git tag `archive/python-flutter-20261201`. Commands run from the repository root unless stated. Statements marked **unverified** were not checked against the code or a running system.

## 1. Environments

| Environment | Branch | Compose file | Env file | Database | Ports |
| :--- | :--- | :--- | :--- | :--- | :--- |
| local | any | none (`cargo run --bin rust_api` in `rust_api/`) | `rust_api/.env` (copy of `rust_api/.env.example`) | a scratch Turso database or the local file `file:./local.db`, never production | 8081 |
| staging | `develop` | `docker-compose.staging.yml` (project `rook-staging`) | `backend/.env.staging` | its own Turso database or a branch of production | 8080 / 8443 (nginx container) |
| production | `main` | `docker-compose.yml` | `backend/.env` | production Turso | 80 / 443 (nginx container) |

- Compose runs three services: `rust_api` (port 8081, exposed only to the compose network), `rust_worker` (command `/app/worker`) and `web` (nginx, the only service with published ports). The React app is not served by compose: `deploy.yml` builds `frontend/` and publishes it to Cloudflare Pages.
- `.github/workflows/deploy-staging.yml` deploys `develop` to staging; `deploy.yml` deploys `main` to production. Migrations are applied by the API at startup, so **watch the staging API logs after every deploy (`docker compose -f docker-compose.staging.yml logs rust_api`) and promote to `main` only when they are clean**.
- One-time setup: create the Turso database (`turso db create rook-staging`, or `turso db create rook-staging --from-db <production>` for a branch), create a token, and add the repository secrets `STAGING_BACKEND_ENV` (the full contents of `backend/.env.staging`) and `STAGING_API_BASE_URL`. Use different `JWT_SECRET`, `PII_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY` values from production so a staging leak cannot decrypt production data.
- Environment name: `ENVIRONMENT` (or `APP_ENV` / `ROOK_ENV`) defaults to `production` when unset. Only `development`, `dev`, `local` and `test` relax the startup checks; any other value requires a `JWT_SECRET` of at least 16 characters (not a known development default) and a `FIREBASE_PROJECT_ID`. Independently, the process panics at start if `JWT_SECRET` is shorter than 32 bytes (`rust_api/src/config.rs`).
- The Rust API serves no interactive API docs or OpenAPI schema (no such route exists in `rust_api/src/routes/mod.rs`), so there is no docs switch to turn off.

**Run locally.**

```
cd rust_api
cp .env.example .env        # set TURSO_DATABASE_URL (or TURSO_URL), TURSO_AUTH_TOKEN, JWT_SECRET
cargo run --bin rust_api    # API on PORT (default 8081); applies migrations at startup
cargo run --bin worker      # optional: automation and backup daemon
cargo check --all-targets && cargo test --all-targets    # what CI runs
```

**Run or redeploy with compose.**

```
docker compose up -d --build rust_api rust_worker web
docker compose -f docker-compose.staging.yml up -d --build
docker compose logs -f rust_api rust_worker
```

## 2. Backups and the restore drill

**What runs.** Turso point-in-time recovery is the primary safety net (check the retention window on your Turso plan). As a second, independent copy the worker takes a full logical backup every `BACKUP_INTERVAL_HOURS` (default 24): a JSON dump of every table except `schema_migrations`, `worker_leases`, `idempotency_keys`, `auth_otps` and `oauth_codes`, format `rook-backup-v1`, gzip-compressed and Fernet-encrypted with `BACKUP_ENCRYPTION_KEY`, uploaded to object storage as `backups/YYYY/MM/rook-<timestamp>.json.gz.enc`. Copies older than `BACKUP_RETENTION_DAYS` (default 30) are deleted. Each run is recorded in the `backup_runs` table (`status` `ok` or `failed`, `object_key`, `size_bytes`, `row_counts_json`). It runs only when both `BACKUP_ENCRYPTION_KEY` and `OCI_PAR_URL` are set (`rust_api/src/backup/mod.rs`, `rust_api/src/worker/mod.rs`). Whether the worker logs a warning at startup when it is off: **unverified** (none found in `rust_api/src/bin/worker.rs`).

**Turn it on.**
1. Generate a Fernet key (URL-safe base64 of 32 random bytes) and store it somewhere other than the server (a password manager): `openssl rand -base64 32 | tr '+/' '-_'` (**unverified** against the `fernet` crate; any valid Fernet key works). **Losing this key makes every backup unreadable.**
2. Put it in `backend/.env` as `BACKUP_ENCRYPTION_KEY=...` and run `docker compose up -d --build rust_worker`.
3. There is no on-demand backup command: the Python `run_backup.py` was removed with the Python backend and no Rust equivalent exists. The first backup runs on the worker's first pass after start (the worker polls every `WORKER_POLL_SECONDS`, default 300). Prove it worked: `docker compose logs rust_worker` shows a `Worker pass completed` line whose `backup` field is not null, and `SELECT object_key, status, error FROM backup_runs ORDER BY id DESC LIMIT 1` shows `status = 'ok'`. A failure logs `Automatic backup failed` and writes a `failed` row.
4. Make sure the bucket behind `OCI_PAR_URL` is private. A backup holds password hashes and every tenant's data (it is encrypted, but the bucket is the second lock).

**Targets.** RPO 1 hour (Turso PITR), RTO 4 hours. The nightly copy covers the case where PITR is unavailable or the damage was noticed outside its window; its RPO is 24 hours.

**Restore: there is no restore tool in `rust_api/`.** `rust_api::backup::unseal` decrypts and validates a backup file (it checks the `rook-backup-v1` format), and `rust_api::backup::dump_database` produces the dump, but no binary or script loads a dump into a database. The Python tooling that did (`backup/backend/scripts/restore_backup.py`, `run_backup.py`, `encrypt_employee_pii.py`, `verify_turso_transactions.py`) exists only in the archive tag: `git show archive/python-flutter-20261201:backup/backend/scripts/restore_backup.py`. Whether that script still reads a backup written by the Rust worker is **unverified** (the format name and Fernet+gzip layering match by reading the Rust code only). Until a restore tool is built and drilled, treat Turso PITR as the only tested recovery path and the quarterly drill below as **not currently possible as written**.

**Restore drill (intended, once a restore tool exists): quarterly, into a scratch database.**
1. Create a scratch database: `turso db create rook-restore-drill`; create a token for it.
2. Download the latest backup object from the bucket (`backup_runs` lists the keys: `SELECT object_key FROM backup_runs WHERE status='ok' ORDER BY id DESC LIMIT 1`).
3. Decrypt and load it into the scratch database with the restore tool, never against the production URL (`TURSO_URL` / `TURSO_DATABASE_URL`).
4. Compare per-table row counts with `row_counts` in the dump.
5. Point a local API at the scratch database and sign in; open one organization, one invoice PDF and one employee (their PII needs the production `PII_ENCRYPTION_KEY`).
6. Record the result below, then delete the scratch database.

| Date | Backup used | Rows restored | Count check | Sign-in / spot check | Time taken | By |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| _first drill: pending_ | | | | | | |

**Real disaster, in order.** (1) Stop the API and worker (`docker compose stop rust_api rust_worker`). (2) Try Turso PITR to a point before the damage. (3) If that is not possible, create a new database and restore the newest good backup into it (needs the restore tool above), then point `TURSO_URL` / `TURSO_AUTH_TOKEN` at it. (4) Start the API (migrations are a no-op on a restored current schema), then the worker. (5) Tell users how much was lost (the RPO above).

## 3. Secrets and rotation

Secrets live in GitHub repository secrets and on the server container env file (`backend/.env`); nothing sensitive is committed (`backend/.env*` and `rust_api/.env*` are ignored in Git, except `rust_api/.env.example`).

**Automated CI/CD Secrets Injection:**
The deployment workflows (`deploy.yml` and `deploy-staging.yml`) run `python3 scripts/generate_env.py` during deployment to construct the target `.env` file automatically:
- Individual secrets configured in GitHub Actions (`JWT_SECRET`, `ENVIRONMENT`, `CORS_ORIGINS`, `FIREBASE_PROJECT_ID`, `OCI_PAR_URL`, `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_EDGE_URL`, `TURSO_URL`, `TURSO_AUTH_TOKEN`) are injected directly.
- If `BACKEND_ENV` is provided, discrete secrets override any corresponding key in `BACKEND_ENV`, while preserving un-overridden credentials.
- The React build gets its API address from the `API_BASE_URL` secret, passed as `VITE_API_BASE_URL` in the `build-web` job of `deploy.yml`, and is published to Cloudflare Pages with `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and optionally `CLOUDFLARE_PROJECT_NAME`.
- The Rust API does not read the `AXIOM_*` variables (none appear in `rust_api/src`); `scripts/generate_env.py` still copies them into the env file. See section 7.

| Secret | Rotate when | Effect | Procedure |
| :--- | :--- | :--- | :--- |
| `JWT_SECRET` | suspected leak; yearly | **every signed-in user is signed out** | Generate 32+ random bytes, update GitHub repository secret `JWT_SECRET` (or `backend/.env`), trigger deploy or `docker compose up -d --build rust_api rust_worker`. Warn users first. |
| `TURSO_AUTH_TOKEN` | suspected leak; when staff leave | none if done in this order | `turso db tokens create <db>` -> update `TURSO_AUTH_TOKEN` secret / `backend/.env` -> redeploy rust_api and rust_worker -> `turso db tokens invalidate <db>` (revokes older tokens, so do it last). |
| `OCI_PAR_URL` | expiry date; suspected leak | uploads/downloads fail until updated | Create a new pre-authenticated request on the bucket, update `OCI_PAR_URL` secret, redeploy. |
| `PII_ENCRYPTION_KEY` | yearly; suspected leak | none | `PII_ENCRYPTION_KEY` accepts a comma-separated list: the first key seals, every key is tried when opening (`rust_api/src/db/pii.rs`). Set `<new>,<old>`, restart. Existing rows stay readable with the old key but are only re-sealed under the new one when a record is rewritten: there is no bulk re-seal tool in `rust_api/` (the Python `encrypt_employee_pii.py` is in the archive tag, see section 2), so keep `<old>` until every employee row has been saved again or a bulk tool exists. |
| `BACKUP_ENCRYPTION_KEY` | yearly; suspected leak | old backups need the old key | Keep the old key until the last backup made with it has aged out (30 days by default), then discard it. There is no multi-key restore; an older file needs the key it was written with. |
| Agent API keys (`rk_live_...`) | per agent; suspected leak | that agent stops working | Revoke in the app (or `DELETE /api/v1/organizations/{org_id}/api-keys/{key_id}`) and create a new one. Deleting an organization revokes its keys. |
| Firebase project / Google sign-in | rarely | | Update `FIREBASE_PROJECT_ID` secret; `FIREBASE_PROJECT_ID` is not secret. |
| Axiom Logging (`AXIOM_*`) | suspected leak | none known: the Rust API does not read them | Update the GitHub secrets if they are still used elsewhere; otherwise remove them. |

After any rotation, check `GET /health` (or `/ready`) and sign in once.

## 4. Employee PII encryption

National ID, passport number, date of birth and salary are sealed into `employees.pii_enc` (Fernet) when `PII_ENCRYPTION_KEY` is set (`ROOK_PII_KEYS` is accepted as an alias); the plain columns are blanked. **Until the key is set the API stores them in plain text.** Whether a startup warning is logged in that case is **unverified** (none found in `rust_api/src/main.rs`).

Rollout:
1. Generate a key (same command as in section 2) and save it in the password manager. Losing it makes the data unrecoverable.
2. Set `PII_ENCRYPTION_KEY` in the env file and restart `rust_api` and `rust_worker`. New and edited employees are sealed from now on.
3. Existing rows are not sealed in bulk: there is no seal script in `rust_api/` (the Python `encrypt_employee_pii.py` is in the archive tag). Whether editing a record seals it: **unverified**.
4. Masking is separate and **off by default** (`PII_MASKING=false`, alias `ROOK_PII_MASKING`): with it on, lists show masked national ID and passport numbers and null salary / date of birth, and the full record comes only from `GET /api/v1/organizations/{org_id}/employees/{employee_id}/pii` (owner/admin, audited as `employee.pii_viewed`). **Roll out in this order:** (a) deploy the current web build; (b) make sure every cached older client build has updated, because an old build could save a masked employee with a salary of 0; (c) only then set `PII_MASKING=true`.
5. Backups copy the ciphertext, so they do not widen the exposure; the export endpoint decrypts (owner only, audited as `org.exported`).

If a record cannot be decrypted (wrong key) the API returns it with `pii_unavailable: true` and blank PII fields. Whether a write is refused in that state (the old Python API answered 503): **unverified**.

## 5. Tenant export and offboarding

- **Export:** an owner calls `GET /api/v1/organizations/{id}/export` (add `?include_files=true` for attachment contents). It returns one JSON document with everything the organization owns. Each export is audited (`org.exported`). Whether PII is decrypted in it and whether password and API-key hashes are excluded: **unverified** (read `rust_api/src/db/tenant.rs` `export_org` before promising either to a customer).
- **Delete:** `DELETE /api/v1/organizations/{id}?confirm=<the org slug>` (owner only). API keys are revoked immediately and the organization is purged 30 days later by the worker (the grace period is fixed at 30 days in code; there is no `ORG_DELETION_GRACE_DAYS` setting in the Rust API), which also deletes stored objects before removing the rows. Suggest an export first.
- **Restore within the grace period:** `GET /api/v1/deleted-organizations` lists the organizations pending deletion, and `POST /api/v1/deleted-organizations/{id}/restore` brings one back. Revoked API keys stay revoked (**unverified** in the Rust code; true of the Python implementation).
- Whether a purge leaves an `org.purged` event: **unverified** (no such event name found in `rust_api/src`). User accounts are never deleted by an organization purge (**unverified** for the Rust worker).

## 6. The worker

`docker compose logs -f rust_worker` shows one `Worker pass completed` line per pass (every `WORKER_POLL_SECONDS`, default 300). The compose files disable the container healthcheck for the worker (`healthcheck: test: ["NONE"]`), so `docker compose ps` does not report its health; the worker still writes a timestamp to `WORKER_HEARTBEAT_FILE` (default `/tmp/rook-worker-heartbeat`) after each pass, which an external check could read. Only one instance works at a time (database lease in `worker_leases`); a crashed worker is replaced automatically when its lease expires (`WORKER_LEASE_SECONDS`, default 900 = 15 minutes). Its passes (`rust_api/src/worker/mod.rs`): overdue-invoice, retention and budget detectors, draft creation and expiry, organization purge, nightly backup.

## 7. Observability and alerts

Both binaries write JSON logs to stdout (`docker compose logs rust_api`); every API response carries an `x-request-id` header. Shipping those logs anywhere (the previous setup used Axiom through `AXIOM_*` variables) is not implemented in `rust_api/src`; whether the host or Docker daemon forwards them is **unverified**. Monitors worth creating in whatever log service you use: (a) the share of 5xx responses over 5 minutes above 2%; (b) the worker going silent (no `Worker pass completed` log for 15 minutes); (c) any `Automatic backup failed` warning or `backup_runs` row with `status = 'failed'`; (d) `Worker pass error` warnings. None of these monitors exists in the repository.

## 8. Server-side module checks

The Rust API always enforces module switches: a request to a module an organization has switched off is answered 403 (`CurrentUser`/`OrgContext` module checks in `rust_api/src/auth.rs`). The old `MODULE_ENFORCEMENT=log|enforce` rollout switch does not exist in the Rust API, so there is no shadow-logging stage. Which routes call the check: **unverified** (audit `rust_api/src/routes/` for the module guard before relying on it for a specific route).

## 9. Tests

`cargo test --all-targets` in `rust_api/` runs the integration tests in `rust_api/tests/` and is what CI runs (`rust-tests` job in `.github/workflows/ci.yml` and `verify-backend` in `deploy.yml`). The Python-era procedure for testing against a real libSQL server (`ROOK_TEST_LIBSQL_URL`, `scripts/verify_turso_transactions.py`) has no Rust equivalent: no test in `rust_api/tests/` reads a libSQL server URL (checked by search for `ROOK_TEST` and `libsql-server`). To check behaviour that a local file database cannot prove, run the API against a scratch Turso database from section 1 and exercise it by hand.
