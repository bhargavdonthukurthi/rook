# SoloHQ React frontend

The approved migration lives in this directory on `codex/solohq-react-migration`. It uses the existing `/api/v1` backend; Flutter remains available. Current implementation and user-owned backend acceptance are tracked in [IMPLEMENTATION_STATUS](../docs/migration/IMPLEMENTATION_STATUS.md) and the [Task10 report](../docs/migration/implementation-evidence/task-10-report.md).

Use Node24.19.x and pnpm11.25.0. Run from this directory in the migration checkout:

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
# Set VITE_API_BASE_URL to the existing backend's public address.
pnpm dev
```

Development uses **http://localhost:3000** with a strict port. This matches the retained backend's default localhost3000/8080 CORS allowlist; use that hostname, or an origin explicitly allowed by your backend. A busy3000 port produces an error instead of silently choosing another origin. `.env.example` points to localhost8000. No backend process or migrations are started by these commands. Vite public variables cannot contain JWT/Turso/OCI PAR credentials. Optional Firebase public configuration is documented in `.env.example`; backend sessions and permissions remain authoritative.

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

The existing shared-foundation matrix needs an **unconfigured** `VITE_API_BASE_URL= pnpm build` (the explicit empty value overrides `.env.local`) in `dist` plus `pnpm build-storybook`, then `pnpm test:e2e`. Other feature configurations remain available as `playwright.*.config.ts`, with test-only local servers. CI retains backend/Flutter checks and adds strict React tests/build/lint/Storybook plus shared and configured browser gates.

Routes include `/login`, organization selection/create/restore, and `/org/:orgId/dashboard`, clients, projects/contracts, quotes/invoices/payments, employees/finance, timesheets, payroll, letters, doc_stamper, team, and settings. Remembered/selected organizations enter their root after the actual workspace modules load: Dashboard when enabled, otherwise the first visible module in source order, with Team as the safe no-business-module fallback. Explicit disabled feature links remain denied and offer Return to workspace. Unknown or disabled routes show an unavailable state before feature requests. Settings is available through desktop and mobile navigation. Features and expensive document/import/provider engines load lazily.

Shared controls live in `src/design-system`; `src/layouts` owns shell/page/form structure. Entity tables declare client/server mode and stable IDs. Existing full-array APIs use client mode. Currency display preserves stored transaction minors/exponents, dates preserve date-only values, and status/permissions remain domain-specific. Every request/query/draft retains session and tenant ownership; server authorization remains required.

Document editors offer **Import Flutter draft** only through an explicit ownership confirmation. The exact old organization/kind/document key and payload must agree. The old SharedPreferences format contains no user ID: confirmation is a manual local import boundary, not proof of the original account. The imported copy uses the current React user/org/kind/document key; the Flutter original remains unchanged, and import never saves to the backend. Actual existing-user recovery still requires your browser testing.

No cutover or Flutter retirement is authorized. Real password/Google/refresh/role/tenant/provider/OCI/PII/financial/PDF acceptance remains assigned to the user; local fixture passes do not certify those services. Retained source-specific readiness gates and the exact measured performance/rollback limitations are in the Task10 report and final readiness document.

To reproduce the limited **anonymous local release benchmark**, retain/build the audited Flutter release separately, then run from this directory:

```bash
node scripts/build-benchmark-release.mjs
SOLOHQ_BENCHMARK_OUT=../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task10/benchmark-reproduction node scripts/benchmark-releases.mjs
```

The helper copies only the four already-public web Firebase options from tracked `lib/firebase_options.dart` into the React test build and records source/config hashes. Both enabled Google controls are asserted without clicking. This is a measurement build, not a production deployment recipe. The sampler permits only the source-pinned Firebase11.9.1 app/auth public JavaScript GETs needed for unchanged Flutter startup and blocks other external HTTP/HTTPS via CDP while keeping browser cache enabled. It collects10 cold+10 warm navigations per framework, raw navigation/LCP/CLS/JS transfer/heap distributions and a local artifact rollback. Anonymous fixtures have no equivalent business interaction or real API latency; INP/API latency/full-process memory remain N/A. Browser-native Flutter canvas LCP cannot be treated as equivalent content timing. Exact provenance, failed attempts, configuration differences and user-owned acceptance are in the Task10 report.
