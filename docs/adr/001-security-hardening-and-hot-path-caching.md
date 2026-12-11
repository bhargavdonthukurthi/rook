# ADR 001: Security Hardening and Hot-Path Caching

## Context
A point-in-time security and architecture review ([SECURITY-REVIEW.md](../../SECURITY-REVIEW.md)) identified several high-leverage improvements across the Rust API (`rust_api/`) and React web client (`frontend/`):
- `OrgContext::require_any_module` validated module enablement without enforcing `api_key_scopes`.
- `TraceLayer` logged raw `request.uri()` strings, risking exposure of capability tokens and webhook query tokens.
- CORS allowed arbitrary `https://*.pages.dev` subdomains with `allow_credentials(true)`.
- `extract_client_ip` trusted `CF-Connecting-IP` and `X-Forwarded-For` without verifying the TCP peer.
- Hot write/read paths executed `PRAGMA table_info(...)` per request, updated `api_keys.last_used_at` synchronously on every read, opened 3 separate DB connections on `OrgContext` cache misses, and lacked HTTP response compression and frontend vendor chunk splitting.

## Decision
1. **Unified Module + Scope Enforcement**: Share `OrgContext::has_scope_for_module` across `require_module` and `require_any_module` so scoped API keys must hold a matching prefix for at least one enabled module.
2. **Trace & Secret Hygiene**: Log Axum `MatchedPath` (or sanitized paths redacting `/public/portal/{token}` and `/auth/invites/{token}`) without query strings; require `x-webhook-token` header on email webhooks outside dev/test.
3. **Boundary Hardening**: Restrict `pages.dev` CORS matching to `rook-web.pages.dev` and single-label `*.rook-web.pages.dev` preview hosts; require loopback or `TRUSTED_PROXY_CIDRS` peer validation before honoring forwarding headers; add keyed per-IP rate limiting on auth and public token routes plus security response headers (`X-Content-Type-Options`, `Referrer-Policy`, `Cache-Control: no-store`).
4. **Hot-Path Performance**: Cache migrated table columns in-process after startup migrations (`enable_schema_column_cache`), consolidate JWT `OrgContext` DB reads onto one connection, throttle `api_keys.last_used_at` writes to a 5-minute window, push SQL filters into `reports::aging`, add Migration 60's `meta_json` `$.po_number` expression index, enable `CompressionLayer`, and split frontend vendor chunks in `vite.config.ts`.

## Consequences
- **Positive**: Closes API-key scope bypasses, eliminates token leakage in logs, removes per-request schema introspection round-trips in production, reduces SQLite write contention on API-key reads, and lowers API & JS bundle transfer sizes.
- **Trade-offs**: Email webhook providers must send `x-webhook-token` via header in production; non-loopback proxies must be declared via `TRUSTED_PROXY_CIDRS`; rate limits and `OrgContextCache` remain process-local unless backed by shared state for multi-replica deployments.

## Compliance
Enforced by Rust unit/integration tests (`cargo test --all-targets`), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --all -- --check`, and frontend `pnpm lint` + `pnpm build`.
