# SoloHQ React frontend

This directory is the Rook (SoloHQ) React frontend. It talks to the Rust API in `../rust_api` (Axum) over `/api/v1`; project-wide rules and commands are in [`../CLAUDE.md`](../CLAUDE.md) and the API is described in [`../rust_api/README.md`](../rust_api/README.md). The former Python/FastAPI backend and the Flutter client were removed and are archived under the git tag `archive/python-flutter-20261201`. Current implementation and user-owned backend acceptance are tracked in [IMPLEMENTATION_STATUS](../docs/migration/IMPLEMENTATION_STATUS.md) and the [Task10 report](../docs/migration/implementation-evidence/task-10-report.md).

A committed `.env.development` supplies `https://api.nikithtechservice.com` and the public Firebase web settings for `pnpm dev`. You can run `pnpm install --frozen-lockfile` and `pnpm dev` directly against that hosted API. An existing `.env.local` overrides these defaults. Production builds still require their own public API configuration.

For a local API, copy `../rust_api/.env.example` to `../rust_api/.env`, fill in the database settings, and generate a private `JWT_SECRET` (at least 32 bytes) before following [`../rust_api/README.md`](../rust_api/README.md) (`cargo run --bin rust_api` from `rust_api/`, port 8081 by default). The template alone cannot connect to a hosted database. Backend startup applies migrations; use a scratch database, never production.

Use Node 24.19.x and pnpm 12.15.0 (the `packageManager` field in `package.json`; CI reads the same field). Run from this directory:

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
# Set VITE_API_BASE_URL to the existing backend's public address.
pnpm dev
```

Development uses **http://localhost:3000** with a strict port. The Rust API allows any `http://localhost` or `http://127.0.0.1` origin when `ENVIRONMENT` is `development`, `dev`, `local` or `test`, and otherwise only the origins listed in its `CORS_ORIGINS` setting; use `localhost:3000` or an origin that list contains. A busy3000 port produces an error instead of silently choosing another origin. `.env.example` points to `https://api.nikithtechservice.com`. No backend process or migrations are started by these commands. Vite public variables cannot contain JWT/Turso/OCI PAR credentials. Optional Firebase public configuration is documented in `.env.example`; backend sessions and permissions remain authoritative.

Without a valid `VITE_API_BASE_URL`, the build deliberately exposes the setup screen. Set the address **at build time** for the actual SaaS routes; setup-only bundle sizes cannot represent the configured application.

```bash
pnpm test --maxWorkers=1
pnpm lint
pnpm build
pnpm build-storybook
VITE_API_BASE_URL=http://127.0.0.1:4182 pnpm build --outDir dist-integration
pnpm exec playwright install chromium
pnpm exec playwright test --config playwright.integration.config.ts
```

The integration build above is for **local automated tests only**, using the HTTP fixture server started by Playwright. Production source contains no fixture bootstrap or interception. To build against your existing backend, substitute its public URL and use the normal `dist` output. Do not deploy fixture builds.

For the restored local runtime, prepend the existing Node/pnpm paths if necessary:

```bash
export PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH
export SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome
```

The temporary browser may disappear; verify its actual version before use. Task10 pins Chrome156.0.8078.4. `playwright.integration.config.ts` asserts reviewed Linux screenshot baselines for the configured dashboard/table/form/mobile dialog, light/dark, plus axe, zoom, navigation and explicit Flutter-draft import. Run without `--update-snapshots` for regression comparisons. The baseline README records browser/fonts/clock/data/platform. Updating images is a separate reviewed change, not proof of a regression pass.

The existing shared-foundation matrix needs an **unconfigured** `VITE_API_BASE_URL= pnpm build` (the explicit empty value overrides `.env.local`) in `dist` plus `pnpm build-storybook`, then `pnpm test:e2e`. Other feature configurations remain available as `playwright.*.config.ts`, with test-only local servers. CI runs the Rust backend checks (`cargo check`, `cargo test`, advisory `fmt`/`clippy`) and the React lint, tests, build and Storybook build, plus the Playwright browser gates.

Routes include `/login`, organization selection/create/restore, and `/org/:orgId/dashboard`, clients, projects/contracts, quotes/invoices/payments, employees/finance, timesheets, payroll, letters, doc_stamper, team, and settings. Remembered/selected organizations enter their root after the actual workspace modules load: Dashboard when enabled, otherwise the first visible module in source order, with Team as the safe no-business-module fallback. Explicit disabled feature links remain denied and offer Return to workspace. Unknown or disabled routes show an unavailable state before feature requests. Settings is available through desktop and mobile navigation. Features and expensive document/import/provider engines load lazily.

Shared controls live in `src/design-system`; `src/layouts` owns shell/page/form structure. Entity tables declare client/server mode and stable IDs. Existing full-array APIs use client mode. Currency display preserves stored transaction minors/exponents, dates preserve date-only values, and status/permissions remain domain-specific. Every request/query/draft retains session and tenant ownership; server authorization remains required.

Document editors offer **Import Flutter draft** only through an explicit ownership confirmation. The exact old organization/kind/document key and payload must agree. The old SharedPreferences format contains no user ID: confirmation is a manual local import boundary, not proof of the original account. The imported copy uses the current React user/org/kind/document key; the Flutter original remains unchanged, and import never saves to the backend. Actual existing-user recovery still requires your browser testing.

Flutter has been retired (see the archive tag above). Real password/Google/refresh/role/tenant/provider/OCI/PII/financial/PDF acceptance remains assigned to the user; local fixture passes do not certify those services. Retained source-specific readiness gates and the exact measured performance/rollback limitations are in the Task10 report and final readiness document.

The Flutter-versus-React release benchmark helpers (`build-flutter-benchmark.mjs`, `build-benchmark-release.mjs`) were removed together with the Flutter client. The accepted measurements are archived in [BENCHMARK_RESULTS](../docs/migration/BENCHMARK_RESULTS.md). `scripts/benchmark-releases.mjs` and `scripts/benchmark-inputs.mjs` remain in this directory but need a Flutter web artifact, so they cannot run against the current repository.
