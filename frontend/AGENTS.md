# Frontend agent policy

Installed for the approved SoloHQ React migration. Backend rules, commands and multi-tenancy requirements are in `../CLAUDE.md` and `../rust_api/README.md`; `../ARCHITECTURE.md` stays authoritative. The Python backend and the Flutter client were removed and are archived under the git tag `archive/python-flutter-20261201`.

## Mandatory frontend rules

1. Read the repository AGENTS.md, CLAUDE.md, CHATGPT.md, ARCHITECTURE.md and approved migration artifacts. Preserve backend contracts, organization isolation, module soft toggles and financial semantics.
2. Do not reintroduce Flutter or Python code; work in this frontend directory. No schema/backend/auth-contract/deployment/cutover changes without approval specific to those changes.
3. Use React 19, strict TypeScript, Vite, Tailwind, shared shadcn primitives, TanStack Query/Table, React Hook Form and Zod. Pin compatible versions. Use context/local state initially; add global state only for an evidenced need.
4. Feature components must use semantic color tokens. No raw hex/RGB/HSL colors, Tailwind palette utilities, color-valued inline styles or arbitrary color utilities outside token/theme modules. User branding data is validated by the theme/document adapter.
5. Page gutters, section spacing, typography, borders/radii/shadows/motion/breakpoints come from shared tokens/templates. No independent page spacing system. Domain document sizes and drag coordinates belong to domain/layout engines with documented rationale.
6. Every route uses ListPage, DetailPage, DashboardPage or FormPage inside AppShell where appropriate. Reuse PageHeader, AppHeader, Sidebar and SettingsLayout. Documented specialized editor/stamper regions may extend these templates.
7. Use shared inputs/buttons/dialogs/status/toasts/DataTable/filter/search/date/currency/state components. No copied generic table, header, navigation or form infrastructure in features.
8. A new component variant requires a documented consumer/behavior/accessibility reason, a shared implementation and state stories. Prefer composition over unused configuration abstractions.
9. Every form uses shared RHF controls and a feature Zod schema, inline errors, accessible labels, pending/disabled handling and consistent save/unsaved behavior. Server validation remains authoritative. Preserve unknown metadata and omit hidden PII.
10. Every entity table uses DataTable with explicit client/server mode, stable row IDs, shared sorting/filter/pagination/loading/empty/error behavior, numeric alignment and aria-sort. Server mode requires a real pagination contract. Domain merged-cell grids use the reviewed DocumentTableEditor, not duplicated entity-table chrome.
11. Use central currency formatting with transaction currency and its exponent. Never hardcode a symbol or toFixed(2) for money. Never sum different currencies. Persisted server financial values are authoritative; port previews against shared fixtures and source-specific rounding. Guard JSON safe-integer limits.
12. Every status uses the centralized domain-keyed status registry with text/icon/tone and unknown fallback. Document actions use server transitions; backend permissions remain enforced.
13. Keep presentation, workflows, typed API transport, server query state, local draft state, auth/permissions and pure domain logic separate. No feature fetch calls outside typed API adapters; no cross-feature screen-internal imports.
14. Every tenant query/cache key and request captures org/session identity. Cancel and clear on switch/logout; prevent stale response commit; clear revealed PII/previews. Browser permission controls never replace backend authorization.
15. Every screen supports responsive layouts, keyboard interaction, zoom and WCAG AA. Icon-only actions need names; dialogs restore focus; status cannot depend on color alone; coarse-pointer hit targets ≥48px; drag tools need keyboard alternatives.
16. Lazy-load routes and expensive PDF/import/stamper/chart/provider dependencies. No mock data, fabricated fallback records or story/test request interception in production workflows. No unapproved auto-retry/optimistic financial writes.
17. Use authenticated file APIs; never put OCI PAR/JWT/Turso keys into client environment variables. Revoke Blob URLs, redact telemetry and test denied/expired upload/download behavior. Persist drafts only under versioned user/org/kind/document keys.
18. Maintain module inventory/parity checklist and behavior notes. Do not mark migrated/validated without source comparison, contract checks, important unit/component/browser tests and manual review evidence. Explicitly report missing tests/tooling/staging access.
19. Add Storybook states, component tests and representative visual/a11y regressions when introducing shared UI or critical workflows. Keep deterministic test fixtures outside production; run old and new required CI checks.
20. Measure performance against a recorded baseline on equivalent release builds/hardware/network/routes/datasets and keep raw evidence. Never claim improvements without measurements.
