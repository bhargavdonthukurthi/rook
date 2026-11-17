# AGENTS.md
## Universal Agent Guidelines for the Rook Repository

This repository uses specialized AI coding agents to build a high-performance, modular SaaS platform:

| Agent | Specialized Domain | Guidance File | Primary Tech Stack |
| :--- | :--- | :--- | :--- |
| **Claude (Claude Code)** | **Backend & Data Engineering** | [`CLAUDE.md`](./CLAUDE.md) | Python, FastAPI, Turso libSQL (SQLite), OCI Storage, Pydantic |
| **Gemini (Antigravity CLI)** | **Frontend & UI/UX Engineering** | [`GEMINI.md`](./GEMINI.md) | React 19, Tailwind CSS 4, Radix/shadcn, Dart, Flutter, PDF Rendering |
| **ChatGPT (OpenAI)** | **Full-Stack, Architecture & Copilot** | [`CHATGPT.md`](./CHATGPT.md) | Full-stack, Code Review, Testing, System Architecture |

---

## Single Source of Truth
All agents must adhere to the master specification in **[`ARCHITECTURE.md`](./ARCHITECTURE.md)**:
* **The Base Engine**: Multi-tenancy, authentication, dynamic module entitlements, and centralized event logging.
* **Extensibility Model**: Stripe/Shopify-style `meta_json` on all primary tables (`orgs`, `clients`, `projects`, `documents`, `invoice_payments`) with SQLite virtual column indexing.
* **Business Presets**: Subcontracting, Digital Agency, Professional Services, Direct Sales, and Custom.
* **Soft Toggling**: Safe, non-destructive module enabling/disabling.
* **AI Tool Ready**: Deterministic Pydantic schemas and event bus subscriptions.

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
4. **Responsive & UI State Completeness**:
   - Verify all layouts at mobile (`375px`) and desktop (`1280px`) viewports.
   - Always implement complete UI states: Ideal, Loading (shimmer/skeleton), Empty, and Error states.

---

## Workspace Navigation
* `backend/` — FastAPI backend application, Turso pipeline client, migrations, and tests.
* `frontend/` — React 19 + Vite 8 + Tailwind 4 web application.
* `lib/` — Flutter multi-platform client (mobile, web, desktop).
* `.agents/skills/` — Skills discovered by Gemini / Antigravity CLI.
* `.claude/skills/` — Skills discovered by Claude Code.
* `.chatgpt/skills/` — Skills discovered by ChatGPT / OpenAI.
* `.chatgpt/SKILLS_MANIFEST.md` — Single-file compilation of all skills for ChatGPT Project Knowledge.
