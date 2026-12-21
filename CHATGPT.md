# CHATGPT.md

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

## Guidance for ChatGPT & OpenAI Coding Agents

Status as of 2026-12-01: the backend is **Rust** (`rust_api/`: Axum 0.8, libsql/Turso) and the client is the **React web app** (`frontend/`: React 19, Vite, TypeScript, Tailwind 4, pnpm). The Python/FastAPI backend and the Flutter client are archived (git tag `archive/python-flutter-20261201`) and are not part of the build. Commands, configuration, multi-tenancy and migration rules: [`CLAUDE.md`](./CLAUDE.md).

### Role & Division of Labor
* **ChatGPT's Primary Role**: **Full-Stack SaaS Architecture, Cross-Tier Verification, Code Reviews & AI Copilot Integration**.
* **Companion Agents**:
  * **Claude (Claude Code)**: Backend & Data Engineering, Rust ([`CLAUDE.md`](./CLAUDE.md)).
  * **Gemini (Antigravity CLI)**: Frontend & UI/UX Engineering, React ([`GEMINI.md`](./GEMINI.md)).
* **Master Architectural Authority**: Always adhere to the master specification in **[`ARCHITECTURE.md`](./ARCHITECTURE.md)**. Never alter database schemas, API assumptions, or financial math without consulting it.

---

## 1. Skills Library Access for ChatGPT

All 14 specialized skills are installed and accessible in the repository. Skills marked *(legacy: FastAPI/Flutter; backend is Rust now)* describe the archived stack; where they conflict with `CLAUDE.md`, the Rust/React facts win:

### Access Paths
* **Directory of Individual Skills**: [`.chatgpt/skills/`](./.chatgpt/skills/) (or [`.agents/skills/`](./.agents/skills/))
* **Unified Single-File Manifest**: [`.chatgpt/SKILLS_MANIFEST.md`](./.chatgpt/SKILLS_MANIFEST.md) *(Ideal for pasting into ChatGPT Custom GPT instructions or Project Knowledge)*

### Active Skills Index

| Category | Skill Name & Link | Core Capabilities |
| :--- | :--- | :--- |
| **System Architecture** | [`software-architect`](./.chatgpt/skills/software-architect/SKILL.md) | Domain-Driven Design (DDD), Dual-Zone Schema (`meta_json`), Transactional Outbox, ADRs. |
| **API Architecture** | [`api-system-architect`](./.chatgpt/skills/api-system-architect/SKILL.md) | RESTful standards, `Idempotency-Key` headers, RFC 7807 problem details, cursor pagination, MCP tools. |
| **Database Architecture** | [`database-architect`](./.chatgpt/skills/database-architect/SKILL.md) | SQLite/Turso generated virtual columns, tenant-first indexing, zero-downtime expand-contract migrations. |
| **Fullstack SaaS** | [`fullstack-saas-architect`](./.chatgpt/skills/fullstack-saas-architect/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* Multi-tenant isolation, dynamic module entitlements, RBAC, Redis async workers, rate limiting. |
| **Financial Engine** | [`financial-billing-engine`](./.chatgpt/skills/financial-billing-engine/SKILL.md) | Construction retention withholding, calculation order parity, payment allocation, rounding math. |
| **PDF Engineering** | [`pdf-document-engineering`](./.chatgpt/skills/pdf-document-engineering/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* WinAnsi glyph safety (₹, €, £, AED), `pw.NewPage` page break protection, DocStamper vector/raster compositing. |
| **AI Copilot** | [`ai-agent-copilot`](./.chatgpt/skills/ai-agent-copilot/SKILL.md) | MCP atomic tool contracts (The Hands), append-only `events` stream (The Eyes), Human-in-the-Loop guardrails (The Conscience). |
| **Backend Implementation** | [`saas-fastapi-backend`](./.chatgpt/skills/saas-fastapi-backend/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* Async FastAPI, Pydantic v2 schemas, Turso pipeline client, JWT auth with rotating sessions. |
| **Frontend Architecture** | [`flutter-clean-architecture`](./.chatgpt/skills/flutter-clean-architecture/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* Presentation / Domain / Data layer decoupling, typed repository pattern, state management hygiene. |
| **Flutter Layout Expert** | [`flutter-ui-expert`](./.chatgpt/skills/flutter-ui-expert/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* Zero `RenderFlex` overflow defense, bounded dialog sizing, `LayoutBuilder` responsive desktop vs mobile. |
| **Flutter Theming** | [`flutter-ui-design-engineer`](./.chatgpt/skills/flutter-ui-design-engineer/SKILL.md) | *(legacy: FastAPI/Flutter; backend is Rust now)* `ThemeExtension` encapsulation, semantic color palettes, Material 3 theming. |
| **Design Tokens** | [`ui-ux-pro-max`](./.chatgpt/skills/ui-ux-pro-max/SKILL.md) | 8pt spatial grid, 60-30-10 chromatic balance, WCAG 2.1 AA 48x48dp touch targets, typography scale. |
| **UI Aesthetics** | [`design-taste-frontend`](./.chatgpt/skills/design-taste-frontend/SKILL.md) | Anti-AI-slop tenets, crisp 1px borders, high-density business UI, tabular numbers, 4-state lifecycle. |
| **Component Systems** | [`ui-ux-design-system`](./.chatgpt/skills/ui-ux-design-system/SKILL.md) | 6 component states, empty and form error states, modular scale. |

---

## 2. Core Architectural Invariants

Whenever generating or reviewing code for Rook:
1. **Tenant Scoping**: Every database query must be strictly scoped to `org_id` (taken from `OrgContext` in `rust_api/src/auth.rs`, with module and role checks on every handler). Cross-tenant leakage is a P0 bug.
2. **Dual-Zone Schema**: Core relational fields (`id`, `org_id`, `status`, financial balances) are typed SQL columns; flexible extensions live in `meta_json` (max 16KB).
3. **Financial Invariant**:
   $$\text{balance\_due} = \text{total} - \text{retention\_amount} - \sum(\text{payments\_received})$$
   Money is integer minor units (`*_minor`); retail quantities are `*_milli`.
4. **Soft-Toggling**: Disabling a module must never delete database records; it only hides the module in the UI navigation.
5. **Migrations**: additive and idempotent, appended in `rust_api/src/migrations/mod.rs` (latest is 90); never edit an applied step.
6. **PDF Glyph Safety**: the Flutter helpers `_safeCurrencySymbol()` / `_safeText()` went away with Flutter. The web client builds PDFs with pdf-lib and fontkit; check currency-symbol glyph coverage when touching PDF output (unverified for every symbol).

---

## 3. Essential Development & Testing Commands

```bash
# --- Backend (Rust), from rust_api/ ---
cp .env.example .env              # local SQLite file by default
cargo run --bin rust_api          # API on http://localhost:8081
cargo check --all-targets
cargo test --all-targets

# --- Frontend (React), from frontend/ ---
pnpm install --frozen-lockfile
pnpm dev                          # http://localhost:3000
pnpm lint && pnpm test && pnpm build
pnpm test:e2e                     # Playwright (also :retail, :templates, :identity)
```
