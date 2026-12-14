# Runtime and configuration

## Startup

The API constructs configuration from the environment, validates startup,
initializes logging and the database, runs migrations, creates storage and
application state, starts the stale-import sweeper, and serves the router.
The worker is a separate executable. It initializes its own database
connections, storage and lease settings before starting the worker loop.

The configuration loader tries `.env`, then reads environment variables. A
nonempty `TURSO_URL` takes precedence over `TURSO_DATABASE_URL`; one must be
set. `JWT_SECRET` must be set and the constructor requires at least 32 bytes.
Outside development/test, the additional API startup validator rejects
default or weak secrets and requires `FIREBASE_PROJECT_ID`. The validator's
own minimum is 16 characters, but the normal constructor's 32-byte check runs
first. Do not copy secret values into documentation or logs.

`ENVIRONMENT`, then `APP_ENV`, then `ROOK_ENV` determines environment mode;
the fallback is production. The development/test names are `development`,
`dev`, `local`, and `test`. `HOST` must be an IP address and defaults to
loopback; `PORT` defaults to 8081 and must parse as a `u16`.

## Selected defaults

| Setting | Default | Scope |
| --- | --- | --- |
| `ACCESS_TOKEN_MINUTES` | 15 | Access-token lifetime |
| `REFRESH_TOKEN_DAYS` | 30 | Refresh-token lifetime |
| `AUTH_RATE_LIMIT_PER_MIN` | 20 | Authentication limiter; nonpositive values use the default |
| `PUBLIC_RATE_LIMIT_PER_MIN` | 60 | Public limiter; nonpositive values use the default |
| `WORKER_POLL_SECONDS` | 300 | Worker polling interval |
| `WORKER_LEASE_SECONDS` | 900 | Worker lease duration |
| `BACKUP_INTERVAL_HOURS` | 24 | Worker backup interval |
| `BACKUP_RETENTION_DAYS` | 30 | Worker backup retention setting |

The source contains additional integration, CORS, storage and observability
settings; this is not yet a complete environment-variable inventory.

## Database and HTTP behavior

`AppState::conn` creates a connection and applies a five-second busy timeout.
For `file:` database URLs, `init_db` opens a local database; other connection
and replica branches have separate behavior and need further review.

The router sets a 10 MiB default request body limit, adds `nosniff` and a
referrer policy, and applies `Cache-Control: no-store` to API responses that
do not already supply it. The API executable also adds request IDs, tracing,
compression, and CORS. Explicitly configured wildcard CORS uses any origin;
the other branch uses an origin predicate and allows credentials. Individual
handlers or middleware may add their own limits and error responses.

## Evidence

- [Configuration](../../../rust_api/src/config.rs),
  [API startup and CORS](../../../rust_api/src/main.rs),
  [worker startup](../../../rust_api/src/bin/worker.rs),
  [application state](../../../rust_api/src/state.rs),
  [database initialization](../../../rust_api/src/db/mod.rs), and
  [router middleware](../../../rust_api/src/routes/mod.rs).