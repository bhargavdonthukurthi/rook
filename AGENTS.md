# AGENTS.md
## Universal Agent Guidelines for the Rook Repository

This repository uses specialized AI coding agents to build a high-performance, modular SaaS platform:

| Agent | Specialized Domain | Guidance File | Primary Tech Stack |
| :--- | :--- | :--- | :--- |
| **Claude (Claude Code)** | **Backend & Data Engineering** | [`CLAUDE.md`](./CLAUDE.md) | Python, FastAPI, Turso libSQL (SQLite), OCI Storage, Pydantic |
| **Gemini (Antigravity CLI)** | **Frontend & UI/UX Engineering** | [`GEMINI.md`](./GEMINI.md) | Dart, Flutter, Material 3, PDF Rendering, Riverpod/Provider |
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

## Workspace Navigation
* `backend/` — FastAPI backend application, Turso pipeline client, migrations, and tests.
* `lib/` — Flutter multi-platform client (mobile, web, desktop).
* `.agents/skills/` — Skills discovered by Gemini / Antigravity CLI.
* `.claude/skills/` — Skills discovered by Claude Code.
* `.chatgpt/skills/` — Skills discovered by ChatGPT / OpenAI.
* `.chatgpt/SKILLS_MANIFEST.md` — Single-file compilation of all skills for ChatGPT Project Knowledge.

## Rook Documents Development Coordination

For document-engine work, start at [`docs/document-engine/README.md`](./docs/document-engine/README.md).
Read its specification, contracts, task packet, and coordination protocol before implementation.
Run `python3 docs/document-engine/board.py` to see dependency-derived readiness and ownership.
Claim work through the designated coordinator, use isolated branches/worktrees, and reserve shared files.
Update the assigned task's status and handoff evidence; review is not done until accepted integration.
The master `ARCHITECTURE.md` remains authoritative. The backlog is a planning package, not evidence that features exist.
