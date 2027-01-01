# AGENTS.md

<!-- BEGIN MANAGED VERIFICATION POLICY -->
### Universal AI Agent Verification & Governance Policy
1. **Division of Responsibility**: AI agents implement code, reason, review, write tests, and diagnose defects. Developers and GitHub Actions execute application verification.
2. **Execution Prohibitions (without explicit developer authorization)**:
   - Do NOT run application tests (`cargo test`, `pnpm test`), builds (`pnpm build`, `cargo check`), lint (`pnpm lint`, `cargo clippy`).
   - Do NOT run browser acceptance or Playwright suites (`pnpm test:e2e*`).
   - Do NOT trigger or rerun CI workflows or jobs.
   - Do NOT reinstall dependencies (`pnpm install`) or clear build caches (`cargo clean`).
   - Do NOT push, merge, or deploy (`git push`, PR merges, releases).
3. **Mandatory Agent Obligations**:
   - Provide exact developer verification commands after implementation (`scripts/verify.sh <profile>`).
   - Inspect existing verification reports under `.verification/runs/latest/` instead of repeating successful checks.
   - Investigate failure reports without executing unapproved suites or unrelated changes.
   - Never fabricate passing results, weaken tests, or bypass security controls.
   - Explicitly report verification as pending (`Verification: PENDING`) when verification has not been executed.
* **Canonical Policy**: See `docs/engineering/verification-policy.md`. Synchronize with `python3 scripts/sync_agent_rules.py`.
<!-- END MANAGED VERIFICATION POLICY -->

## Universal Agent Guidelines for the Rook Repository

Status as of 2026-12-01: the backend is **Rust** (`rust_api/`: Axum 0.8, libsql/Turso) and the client is the **React web app** (`frontend/`: React 19, Vite, TypeScript, Tailwind 4, Radix, TanStack Query, Vitest, Storybook, Playwright; pnpm). The Python/FastAPI backend and the Flutter client are archived (git tag `archive/python-flutter-20261201`) and are no longer part of the build. The full facts, commands and rules are in [`CLAUDE.md`](./CLAUDE.md); read it first.

This repository uses specialized AI coding agents to build a high-performance, modular SaaS platform:

| Agent | Specialized Domain | Guidance File | Primary Tech Stack |
| :--- | :--- | :--- | :--- |
| **Claude (Claude Code)** | **Backend & Data Engineering** | [`CLAUDE.md`](./CLAUDE.md) | Rust, Axum, Turso libSQL (SQLite), OCI Storage, serde |
| **Gemini (Antigravity CLI)** | **Frontend & UI/UX Engineering** | [`GEMINI.md`](./GEMINI.md) | React 19, Vite, TypeScript, Tailwind CSS 4, Radix/shadcn, PDF rendering |
| **ChatGPT (OpenAI)** | **Full-Stack, Architecture & Copilot** | [`CHATGPT.md`](./CHATGPT.md) | Full-stack, Code Review, Testing, System Architecture |

---

## Single Source of Truth
All agents must adhere to the master specification in **[`ARCHITECTURE.md`](./ARCHITECTURE.md)** (its header maps the Python names used in the text to the Rust code):
* **The Base Engine**: Multi-tenancy (every query scoped by `org_id` through `OrgContext`), authentication, dynamic module entitlements, and centralized event logging.
* **Extensibility Model**: Stripe/Shopify-style `meta_json` on all primary tables (`orgs`, `clients`, `projects`, `documents`, `invoice_payments`) with SQLite virtual column indexing.
* **Business Presets**: Subcontracting, Digital Agency, Professional Services, Direct Sales, and Custom (`rust_api/src/modules.rs`).
* **Soft Toggling**: Safe, non-destructive module enabling/disabling.
* **AI Tool Ready**: Deterministic request/response structs and event bus subscriptions.
* **Conventions**: money is integer `*_minor`, retail quantities are `*_milli`; migrations are sequential and idempotent. Migration 86 includes a documented `quote_responses` table rebuild and active portal-link deduplication; Migration 87 adds quotation pipeline fields; Migration 88 adds tenant/system email-template records; Migration 89 adds template instances, versions, defaults and sent snapshots; Migration 90 adds encrypted reusable share-link tokens alongside existing token hashes.

---

## Frontend Design System & UI Architecture Rules (`frontend/`)

1. **Strict Design System Import Boundary**:
   - Feature files (`src/features/**`) must **only** import UI components from `src/design-system/*` (e.g., `Button`, `Badge`, `Input`, `Dialog`, `DataTable`).
   - Feature files must **never** directly import raw primitives from `src/design-system/primitives/*` or third-party component libraries.
2. **Component Reuse & shadcn MCP First**:
   - Always check `src/design-system/` first before creating new UI elements.
   - Use the official `shadcn` MCP server to discover, scaffold, and install standard primitives into `src/design-system/primitives/` rather than writing custom interactive widgets from scratch.
3. **Design Tokens Over Arbitrary Values**:
   - Always use `--space-*` tokens or Tailwind's standard spacing scale (`gap-2`, `p-4`, etc.).
   - **Never** use arbitrary pixel values (e.g. `p-[13px]`, `mt-[22px]`).
4. **Page Templates, Layout Architecture & List Composition (`frontend/docs/design-standard.md` §4)**:
   - **Mandatory Page Shells**: Every route in `src/features/**` must use `<ListPage>`, `<DetailPage>` / `<RecordPage>`, `<DashboardPage>`, or `<FormPage>` from `src/layouts/page-templates.tsx` (or `<SettingsShell>` in settings). **Never** import `PageHeader` directly in `src/features/**` or wrap a route in an ad-hoc `<div className="space-y-6">`.
   - **List Page Slot Contract**: Pass `<SummaryStrip>` (<=4 tiles) to `ListPage`'s `metrics` prop and `<ListHeader>` (with `primaryAction` holding the `+ New ...` button) directly to `ListPage`'s `filters` prop. **Never** wrap `<ListHeader>` inside a `flex` div next to an `<Input>`, and **never** add a separate search `<Input>` above `<DataTable>` (`DataTable` already renders the single built-in search bar).
   - **ESLint Ratchet**: Add every new `src/features/<name>` folder to `STRICT_FEATURE_DIRS` in `frontend/eslint/policy.mjs`.
   - **Zero Fixed Heights on Content**: Never use fixed `h-*` on headers, cards, or text wrappers. Use `min-h-*` with padding (`min-h-14 py-2`, `p-6`) so bilingual (English/Arabic) text and wrapped labels expand naturally without clipping.
   - **One Unified Content Width Across Settings Tabs**: Never apply per-page `max-w-*` overrides inside `src/features/settings/**`. Every settings route must inherit the exact same container width from `<SettingsShell>` (`max-w-6xl mx-auto`).
   - **Standard Responsive Grids**: Multi-field form sections must use standard responsive grids (`grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6` or `.settings-field-grid`) so desktop forms stay compact while stacking cleanly on mobile/tablet viewports (< 768px).
5. **Responsive & UI State Completeness**:
   - Verify all layouts at mobile (`375px`) and desktop (`1280px`) viewports.
   - Always implement complete UI states: Ideal, Loading (shimmer/skeleton), Empty, Filtered-Empty, and Error states.

---

## Backend Engineering & API Contract Rules (`rust_api/`)

1. **Multi-Tenancy, Module Gate & Role Guard (`P0`)**:
   - Every org-scoped handler must extract `ctx: OrgContext`, call `ctx.require_module(&conn, "<module>")`, and enforce the exact role guard (`require_read`, `require_counter`, `require_edit`, `require_manage`, or `require_role`).
   - Scope every tenant SQL query by `WHERE org_id = ?` using `ctx.org_id` (never trust an `org_id` from a request body) and verify child IDs with `db::verify_child`.
   - **Tenancy Matrix Gate**: Register every new org-scoped route in `rust_api/tests/tenancy_matrix_test.rs` (`tenancy_support/matrix.rs`) so non-member, foreign-org, and role-floor rejections are tested automatically.
2. **Database Connections & Migrations**:
   - Acquire one connection per request via `state.conn()?`, wrap multi-statement writes in `db::uow`, and drain `Rows` completely on `RETURNING`/prepared reads.
   - Migrations (`rust_api/src/migrations/mod.rs`) must be strictly sequential and idempotent, using additive changes where possible and tests. Migration 86's table rebuild and active-link deduplication are documented exceptions; never modify an applied migration.
3. **Data & API Contract Discipline**:
   - Store money as integer `*_minor` and retail quantities/percentages as integer `*_milli`; use `AppError` (`{"detail": ...}`) and paged `{ data, total, limit, offset }` envelopes for retail/paged lists.
   - Keep `frontend/src/api/` typed adapters (and `docs/retail-api-contract.md` where applicable) aligned whenever backend routes or payloads change.
   - **Credentialed Auth & CSRF Contract**: Any new `/auth/*` route calling `verify_cookie_csrf` must be added to `CREDENTIALED_AUTH_PATHS` in `frontend/src/api/client.ts` (so `X-Requested-With: solohq` is sent) and registered in `EXEMPT_ROUTES` or `ORG_ROUTES` in `rust_api/tests/tenancy_support/matrix.rs`.
   - **Known Schema & Layout Identifiers**: The `users` table stores a user's name in `display_name` (not `full_name`). In `frontend/src/layouts`, `<AuthPage>` takes `description` (not `subtitle`).
4. **Required Backend Verification Gate**:
   - Run `cargo fmt --all -- --check`, `cargo clippy --all-targets -- -D warnings`, `cargo check --all-targets`, and `cargo test --all-targets` before completing backend work.

---

## Workspace Navigation
* `rust_api/` — Rust (Axum) backend: routes, db logic, migrations, worker, tests (`rust_api/README.md`).
* `frontend/` — React 19 + Vite + TypeScript + Tailwind 4 web application (`frontend/AGENTS.md`).
* `docs/` — retail API contract, runbooks, operations notes (some still describe the old Python stack).
* `.agents/skills/` — Skills discovered by Gemini / Antigravity CLI.
* `.claude/skills/` — Skills discovered by Claude Code.
* `.chatgpt/skills/` — Skills discovered by ChatGPT / OpenAI.
* `.chatgpt/SKILLS_MANIFEST.md` — Single-file compilation of all skills for ChatGPT Project Knowledge.
* Some skills (`saas-fastapi-backend`, `fullstack-saas-architect`, the `flutter-*` skills, `pdf-document-engineering`) are legacy FastAPI/Flutter guidance; where they conflict with `CLAUDE.md` the Rust/React facts win.
