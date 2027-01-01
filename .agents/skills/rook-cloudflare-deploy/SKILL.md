---
name: rook-cloudflare-deploy
description: Operational runbook for Rook's Cloudflare Free-Tier WAF/Rate Limiting/Turnstile setup and fast Rust CI/Docker builds on Oracle VM. Use when configuring Cloudflare security rules, debugging 403/CORS auth errors, or optimizing GitHub Actions and Docker deploys.
---

# Rook Cloudflare & Deployment Runbook

## 1. Cloudflare WAF & Rate Limiting (Free Plan)
- **Rate Limiting vs Custom Rules:** Rate limiting lives under **Security → Security rules → Rate limiting rules** (1 free rule per zone, 10s window/block). Never put a rate-limit path into **Custom rules** (`firewallCustom`), which blocks 100% of matching requests with `403` and no CORS headers (causing `"Unable to connect"` in the browser).
- **Never block `OPTIONS` preflight:** Always scope API rules with `http.request.method eq "POST"` (or `ne "OPTIONS"`).
- **Wirefilter expression syntax:** `contains` is an infix operator (`http.request.uri.path contains "/otp/"`), not a function. Do not use deprecated `cf.threat_score`.
- **Actions on `api.*` routes:** Use `Block` rather than `Managed Challenge` or `Interactive Challenge` on `fetch()` API endpoints (background `fetch()` cannot render challenge HTML).

## 2. Turnstile & Backend Env
- `VITE_TURNSTILE_SITE_KEY` is wired in `.github/workflows/deploy.yml` (public site key).
- `TURNSTILE_SECRET_KEY` is stored only in GitHub Secrets and synced via `scripts/generate_env.py` (`KNOWN_SETTINGS_KEYS`). Never commit secret keys.
- Backend `verify_turnstile` in `rust_api/src/routes/auth.rs` returns `Ok(())` when `TURNSTILE_SECRET_KEY` is unset so local dev and CI tests pass without network calls.

## 3. Fast Rust CI & Oracle VM Docker Builds
- **CI (`deploy.yml` / `ci.yml`):** Use `rui314/setup-mold@v1` (`RUSTFLAGS="-C link-arg=-fuse-ld=mold"`), `taiki-e/install-action@nextest`, `CARGO_INCREMENTAL: "0"`, `CARGO_PROFILE_TEST_DEBUG: "0"`, and `Swatinem/rust-cache@v2` (`cache-on-failure: true`, `save-if: ${{ matrix.shard == 1 }}` when sharded). Avoid slow runner `rm -rf` disk cleanup steps unless disk is actually low.
- **Test DB speed:** Feature/tenancy harnesses (`rust_api/tests/tenancy_support/mod.rs`) copy an atomic pre-migrated SQLite template file instead of re-running all migrations per test; migration tests still run `migrate(&conn)` from scratch.
- **Docker (`rust_api/Dockerfile` & `.dockerignore`):** Copy `Cargo.toml` and `Cargo.lock` and build dummy entrypoints first to cache dependency compilation, then `COPY . .` and build `--bin rust_api --bin worker` only.
