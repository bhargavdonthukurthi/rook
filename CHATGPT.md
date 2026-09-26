# CHATGPT.md
## Guidance for ChatGPT & OpenAI Coding Agents

### Role & Division of Labor
* **ChatGPT's Primary Role**: **Full-Stack SaaS Architecture, Cross-Tier Verification, Code Reviews & AI Copilot Integration**.
* **Companion Agents**:
  * **Claude (Claude Code)**: Backend & Data Engineering ([`CLAUDE.md`](./CLAUDE.md)).
  * **Gemini (Antigravity CLI)**: Frontend & UI/UX Engineering ([`GEMINI.md`](./GEMINI.md)).
* **Master Architectural Authority**: Always adhere to the master specification in **[`ARCHITECTURE.md`](./ARCHITECTURE.md)**. Never alter database schemas, API assumptions, or financial math without consulting it.

---

## 1. Skills Library Access for ChatGPT

All 14 specialized engineering and architectural skills are installed and accessible in the repository:

### Access Paths
* **Directory of Individual Skills**: [`.chatgpt/skills/`](./.chatgpt/skills/) (or [`.agents/skills/`](./.agents/skills/))
* **Unified Single-File Manifest**: [`.chatgpt/SKILLS_MANIFEST.md`](./.chatgpt/SKILLS_MANIFEST.md) *(Ideal for pasting into ChatGPT Custom GPT instructions or Project Knowledge)*

### Active Skills Index

| Category | Skill Name & Link | Core Capabilities |
| :--- | :--- | :--- |
| **System Architecture** | [`software-architect`](./.chatgpt/skills/software-architect/SKILL.md) | Domain-Driven Design (DDD), Dual-Zone Schema (`meta_json`), Transactional Outbox, ADRs. |
| **API Architecture** | [`api-system-architect`](./.chatgpt/skills/api-system-architect/SKILL.md) | RESTful standards, `Idempotency-Key` headers, RFC 7807 problem details, cursor pagination, MCP tools. |
| **Database Architecture** | [`database-architect`](./.chatgpt/skills/database-architect/SKILL.md) | SQLite/Turso generated virtual columns, tenant-first indexing, zero-downtime expand-contract migrations. |
| **Fullstack SaaS** | [`fullstack-saas-architect`](./.chatgpt/skills/fullstack-saas-architect/SKILL.md) | Multi-tenant isolation, dynamic module entitlements, RBAC, Redis async workers, rate limiting. |
| **Financial Engine** | [`financial-billing-engine`](./.chatgpt/skills/financial-billing-engine/SKILL.md) | Construction retention withholding, calculation order parity, payment allocation, rounding math. |
| **PDF Engineering** | [`pdf-document-engineering`](./.chatgpt/skills/pdf-document-engineering/SKILL.md) | WinAnsi glyph safety (₹, €, £, AED), `pw.NewPage` page break protection, DocStamper vector/raster compositing. |
| **AI Copilot** | [`ai-agent-copilot`](./.chatgpt/skills/ai-agent-copilot/SKILL.md) | MCP atomic tool contracts (The Hands), append-only `events` stream (The Eyes), Human-in-the-Loop guardrails (The Conscience). |
| **Backend Implementation** | [`saas-fastapi-backend`](./.chatgpt/skills/saas-fastapi-backend/SKILL.md) | Async FastAPI, Pydantic v2 schemas, Turso pipeline client, JWT auth with rotating sessions. |
| **Frontend Architecture** | [`flutter-clean-architecture`](./.chatgpt/skills/flutter-clean-architecture/SKILL.md) | Presentation / Domain / Data layer decoupling, typed repository pattern, state management hygiene. |
| **Flutter Layout Expert** | [`flutter-ui-expert`](./.chatgpt/skills/flutter-ui-expert/SKILL.md) | Zero `RenderFlex` overflow defense, bounded dialog sizing, `LayoutBuilder` responsive desktop vs mobile. |
| **Flutter Theming** | [`flutter-ui-design-engineer`](./.chatgpt/skills/flutter-ui-design-engineer/SKILL.md) | `ThemeExtension` encapsulation, semantic color palettes, Material 3 theming. |
| **Design Tokens** | [`ui-ux-pro-max`](./.chatgpt/skills/ui-ux-pro-max/SKILL.md) | 8pt spatial grid, 60-30-10 chromatic balance, WCAG 2.1 AA 48x48dp touch targets, typography scale. |
| **UI Aesthetics** | [`design-taste-frontend`](./.chatgpt/skills/design-taste-frontend/SKILL.md) | Anti-AI-slop tenets, crisp 1px borders, high-density business UI, tabular numbers, 4-state lifecycle. |
| **Component Systems** | [`ui-ux-design-system`](./.chatgpt/skills/ui-ux-design-system/SKILL.md) | 6 component states, empty and form error states, modular scale. |

---

## 2. Core Architectural Invariants

Whenever generating or reviewing code for Rook:
1. **Tenant Scoping**: Every database query must be strictly scoped to `org_id`.
2. **Dual-Zone Schema**: Core relational fields (`id`, `org_id`, `status`, financial balances) are typed SQL columns; flexible extensions live in `meta_json` (max 16KB).
3. **Financial Invariant**:
   $$\text{balance\_due} = \text{total} - \text{retention\_amount} - \sum(\text{payments\_received})$$
4. **Soft-Toggling**: Disabling a module must never delete database records; it only hides the module in the UI navigation.
5. **PDF Glyph Safety**: Never render raw unescaped currency symbols or special characters directly in Base-14 PDF fonts; route through `_safeCurrencySymbol()` and `_safeText()`.

---

## 3. Essential Development & Testing Commands

```bash
# --- Backend (Python / FastAPI) ---
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
PYTHONPATH=backend pytest tests/

# Run local backend server
uvicorn app.main:app --reload --port 8000

# --- Frontend (Dart / Flutter) ---
flutter pub get
flutter analyze
flutter test
flutter run --dart-define=ROOK_API_URL=http://localhost:8000
```
