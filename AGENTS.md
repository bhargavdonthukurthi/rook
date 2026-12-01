# AGENTS.md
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
* **Conventions**: money is integer `*_minor`, retail quantities are `*_milli`; migrations are additive and idempotent (latest is 48 in `rust_api/src/migrations/mod.rs`).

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
4. **Layout Architecture & Responsive Form Guidelines**:
   - **Zero Fixed Heights on Content**: Never use fixed `h-*` on headers, cards, or text wrappers. Use `min-h-*` with padding (`min-h-14 py-2`, `p-6`) so bilingual (English/Arabic) text and wrapped labels expand naturally without clipping.
   - **One Unified Content Width Across Settings Tabs**: Never apply per-page `max-w-*` overrides inside `src/features/settings/**`. Every settings route must inherit the exact same container width from `<SettingsShell>` (`max-w-6xl mx-auto`).
   - **Standard Responsive Grids**: Multi-field form sections must use standard responsive grids (`grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6` or `.settings-field-grid`) so desktop forms stay compact while stacking cleanly on mobile/tablet viewports (< 768px).
5. **Responsive & UI State Completeness**:
   - Verify all layouts at mobile (`375px`) and desktop (`1280px`) viewports.
   - Always implement complete UI states: Ideal, Loading (shimmer/skeleton), Empty, and Error states.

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
