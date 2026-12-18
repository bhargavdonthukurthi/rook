# GEMINI.md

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

## Guidance for Gemini / Antigravity CLI

Status as of 2026-12-01: the client is the **React web app** in `frontend/` (React 19, Vite, TypeScript, Tailwind 4, Radix/shadcn, TanStack Query, Vitest, Storybook, Playwright; pnpm). The Flutter client (`lib/`) and the Python backend are archived (git tag `archive/python-flutter-20261201`) and are not part of the build. The backend is Rust (`rust_api/`). Shared facts and commands: [`CLAUDE.md`](./CLAUDE.md).

### Role & Division of Labor
* **Gemini's Primary Role**: **Frontend Engineering (React client, responsive architecture, UI/UX craft, PDF previews, state management)**.
* **Backend Companion**: **Claude (Claude Code)** owns the Rust backend (`rust_api/`).
* **Master Architectural Authority**: Always adhere to [`ARCHITECTURE.md`](./ARCHITECTURE.md). Do not alter API assumptions without verifying the backend contract (routes in `rust_api/src/routes/mod.rs`, retail contract in `docs/retail-api-contract.md`).

---

## 1. Active Specialized Skills

Gemini must actively utilize the specialized UI skills installed in [`.agents/skills/`](./.agents/skills/):
1. **`ui-ux-pro-max`** ([`.agents/skills/ui-ux-pro-max/SKILL.md`](./.agents/skills/ui-ux-pro-max/SKILL.md)):
   * Design system tokens: 8pt grid, 60-30-10 color rule, WCAG 2.1 AA accessibility (48x48 touch targets), typography hierarchy.
2. **`design-taste-frontend`** ([`.agents/skills/design-taste-frontend/SKILL.md`](./.agents/skills/design-taste-frontend/SKILL.md)):
   * Anti-AI slop: Clean, high-density business UI, subtle 1px border dividers, no generic bloated cards, complete UI states (ideal, empty, loading shimmer, error).
3. **`ui-ux-design-system`** ([`.agents/skills/ui-ux-design-system/SKILL.md`](./.agents/skills/ui-ux-design-system/SKILL.md)):
   * Component states, empty and form error states.

Legacy (Flutter/Dart, kept only for reference): `flutter-ui-expert`, `flutter-ui-design-engineer`, `flutter-clean-architecture`, and the Dart-based `pdf-document-engineering`. Do not apply them to `frontend/`.

---

## 2. Frontend Responsibilities & Rules

* Follow [`frontend/AGENTS.md`](./frontend/AGENTS.md) (mandatory rules) and [`frontend/docs/design-standard.md`](./frontend/docs/design-standard.md) (design standard). The design-system import boundary, page-template rules, token rules and UI-state rules also appear in [`AGENTS.md`](./AGENTS.md).
* **Page Template & List Composition Lock**: Every new or updated route in `frontend/src/features/**` must use `<ListPage>`, `<DetailPage>` / `<RecordPage>`, `<DashboardPage>`, or `<FormPage>` from `frontend/src/layouts/page-templates.tsx` (never direct `PageHeader` imports or raw `<div className="space-y-6">` wrappers). On list pages, put `<SummaryStrip>` in `metrics`, `<ListHeader>` (with `primaryAction`) directly in `filters`, and `<DataTable>` in `children` with **no** duplicate external search `<Input>`. Add every new feature folder to `STRICT_FEATURE_DIRS` in `frontend/eslint/policy.mjs`.
* Feature screens call the API only through the typed adapters in `frontend/src/api/`; no raw `fetch` in feature code. Every tenant query/cache key carries the org identity; clear on org switch and logout.
* Navigation and screens are driven by the enabled modules from the API (`GET /api/v1/organizations/{org_id}/modules`); a disabled module is hidden, never deleted. `team` is always on. The module list and dependencies are in `rust_api/src/modules.rs`.
* Money is integer minor units (`*_minor`) from the server; format through the central currency helpers and never hardcode a symbol or `toFixed(2)`. Retail quantities are `*_milli`.
* `frontend/src/api/generated.ts` is generated (`pnpm generate:api` from `frontend/openapi.snapshot.json`); do not hand-edit it. The snapshot came from the old FastAPI schema and the Rust API has no OpenAPI source yet (TODO, see `CLAUDE.md`).
* Add Storybook states and component tests for shared UI; verify layouts at 375px and 1280px.

---

## 3. Development Commands

```bash
# From frontend/  (Node >=24.19 <25, pnpm)
pnpm install --frozen-lockfile
pnpm dev                 # Vite on http://localhost:3000 (strict port)
pnpm lint                # eslint --max-warnings 0
pnpm test                # vitest run
pnpm build               # tsc --noEmit && vite build
pnpm storybook           # Storybook on :6006
pnpm test:e2e            # Playwright (also test:e2e:identity | :retail | :templates)

# Local backend, from rust_api/
cp .env.example .env && cargo run --bin rust_api   # API on http://localhost:8081
```
