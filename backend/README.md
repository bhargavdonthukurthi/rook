# Rook API

The FastAPI service is the trusted boundary for Rook. It is the only runtime
that receives Turso, OCI, and Zoho credentials.

## Local development

1. Copy `.env.example` to `.env` and provide server-only secrets.
2. Run `docker compose up --build` from this directory.
3. Visit `http://localhost:8000/docs` for the generated OpenAPI documentation.

The service applies idempotent, versioned Turso migrations during startup. The
first migration baselines the current Rook schema without deleting or copying
records; later versions add backend-owned auth tables.

## Production cutover

Deploy the API behind an HTTPS reverse proxy (e.g. Nginx or Cloud Load Balancer), set the Flutter `apiBaseUrl` to use `https://`, then rotate all credentials that were previously shipped in the mobile/web app. The FastAPI service incorporates `ProxyHeadersMiddleware` to handle `X-Forwarded-Proto` and `X-Forwarded-For` headers sent by Nginx. Configure only production web origins and OAuth return URLs in the environment. `/health` checks process liveness; `/ready` verifies Turso connectivity.

