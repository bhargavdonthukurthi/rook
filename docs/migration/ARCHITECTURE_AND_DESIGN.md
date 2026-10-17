# Proposed React architecture and design system

Historical approved preimplementation design. The React implementation now exists in the separate migration frontend; [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) records current evidence and remaining acceptance gates. The design below remains the contract, not a claim of live certification.

## Technology and boundaries

Use React 19, strict TypeScript, Vite, Tailwind CSS, shadcn/ui, TanStack Query/Table, React Hook Form and Zod as requested. Add React Router for browser URLs, nested layouts, navigation blockers and lazy feature routes. Start with context/reducers for auth/theme/navigation preferences and component state for editors; add a small store only if profiling or workflow sharing demonstrates a need. No Redux, SSR framework, new backend or database is required for the authenticated SPA.

Pin exact compatible versions in a lockfile after approval, including a supported Node version; check browser targets and React peer dependencies in CI. React 19 is a stable release line ([official release](https://react.dev/blog/2024/12/05/react-19)). Vite's current guide requires Node 20.19+ or 22.12+ ([guide](https://vite.dev/guide/)); use a supported compatible LTS at setup. The official shadcn Vite setup uses CSS/Tailwind integration ([installation](https://ui.shadcn.com/docs/installation/vite)); verify the locked Tailwind major's configuration rather than copying a legacy config. Query keys are serializable arrays and must include fetch dependencies ([TanStack guidance](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys)). These sources validate integration choices, not SoloHQ performance.

```text
frontend/
  AGENTS.md
  src/
    app/                 bootstrap, providers, router, error boundaries
    auth/                token adapter, bootstrap, session reducer, permissions
    api/                 fetch, error decoding, generated DTOs, per-resource adapters
    domain/              money, dates, document/default/table contracts
    design-system/       tokens, theme, ui primitives, status registry
    layouts/             AppShell and page templates
    features/
      organizations/ dashboard/ clients/ projects/ contracts/
      documents/ quotes/ invoices/ payments/
      employees/ employee-finance/ timesheets/ payroll/
      letters/ doc-stamper/ settings/ team/
    document-engine/     PDF renderer, templates, fonts, preview, stamping adapters
    import-engine/       spreadsheet parsing worker, bounds and transformations
    test/                fixture adapters, test providers and browser support
  stories/               shared states and representative pages
  e2e/                   role/tenant/journey/visual scenarios
```

UI → feature workflow hook → typed resource API → existing FastAPI. Query hooks manage fetched records; form schemas/drafts describe edit state; pure domain functions compute previews; backend response determines persisted truth. Shared design/layout code cannot import feature modules. Features may share document workflows/types but must not import another feature's screen internals. Generate DTOs from a development/test OpenAPI snapshot (production docs are gated), review/check the snapshot into the frontend, and use explicit adapters where response schemas are incomplete. Do not change production docs exposure just to generate types.

Transport handles JSON/multipart/blobs, sanitized errors, AbortSignal, bounded refresh and response validation. Keep actual FastAPI `detail` forms and 422 validation location arrays; normalize to an internal ApiError instead of pretending the current backend returns RFC 7807. Decode 401/403/404/409/422/429/503 distinctly. Suppress automatic mutation retries where delivery is uncertain; use stable Idempotency-Key only on endpoints covered by the existing route wrapper. API-key creation is intentionally excluded from stored idempotent responses. A request identity must retain its org and user throughout refresh/retry.

Organization URLs use `/org/:orgId/...`; validate the chosen org against `/auth/me` before rendering. Login/org bootstrap cannot flash another organization's content. Intended destinations are validated internal URLs. Every query key includes user/session identity when relevant, org ID, resource ID and normalized filters. Cancel on tenant change and gate completion against the current session generation. Clear cache and revealed PII on sign-out; refresh entitlements on module change; no persisted sensitive server cache.

Define stale times by resource: immutable assets may cache, dashboards briefly cache, money/lifecycle/PII use conservative freshness and invalidation after mutations. Fetch only mounted routes; lazy-load charts, document engine, spreadsheet engine, Firebase provider and stamper. Route errors have shared retry/re-auth/no-permission views. Never optimistically mark invoices paid, change balances or approve payroll.

Use React Hook Form and Zod consistently; feature schemas live beside workflows and map exactly to backend request adapters. Keep decimal money input as strings until deliberate contract conversion. Represent date-only values as YYYY-MM-DD strings; timestamp values remain UTC strings with explicit display timezone. Preserve unknown meta_json fields on roundtrip. Use expected_updated_at where existing document contracts support it and show a reload/compare conflict UI, never overwrite automatically.

Port money preview with guarded safe-integer transport, integer sums and BigInt percent multiplication. Preserve Flutter/backend shared fixtures and legacy-null fallback rules. If existing JSON values exceed safe precision, stop and propose a lossless decoder/additive contract; do not silently alter schema or misrepresent BigInt precision. Loan rounding and server payroll calculations retain their own source-defined rules. Persisted totals/retention/balances/ledger come from the server.

Local draft storage is versioned, user+org+kind+document scoped. Preserve old draft decoding/export/recovery explicitly: Flutter shared_preferences web keys/storage envelopes need a read-only compatibility fixture before any handover. Do not overwrite legacy keys. Show stale draft comparison and storage-failure feedback where useful; retaining a draft must never block a server save. Full offline financial mutation sync remains outside this migration.

Session persistence proposal: begin with a backend-compatible bearer adapter. Keep access token in memory, implement explicit refresh-session persistence and cross-tab rotation coordination following an approved policy. Whether persistent sign-in uses existing browser-readable tokens or an additive HttpOnly-cookie backend contract is a security/product decision before auth rollout. Do not label localStorage a security improvement. Firebase remains an identity exchange, not the authoritative business session.

## Semantic tokens

One token file owns values; Tailwind maps names to CSS custom properties. Features use semantic names only. Light/dark modes and organization branding share the same component contracts. The following palette is a proposed starting point to be contrast-tested, not a claim of finished visual QA.

| Token family | Initial specification |
|---|---|
| Background/surface | light background #F8FAFC; surface #FFFFFF; raised #FFFFFF; subtle #F1F5F9. Dark background #0F172A; surface #172033; raised #1E293B; subtle #253247 |
| Text | light primary #172033, secondary #475569, muted #64748B; dark primary #F1F5F9, secondary #CBD5E1, muted #94A3B8 |
| Border/focus | light border #CBD5E1; dark border #475569; strong border and focus derived/tested separately for interactive controls |
| Brand | default seed #12467F; `brand`, `brand-hover`, `brand-subtle`, `on-brand`, `focus-ring`; org seed accepted through validated contrast-safe derived pairs |
| Feedback | success, warning, danger, info each has foreground/background/border/icon aliases; never derive meaning from brand seed |
| Typography | Inter UI; system fallback; ArabicNoto for document Arabic. Display 36/40, h1 28/34, h2 22/28, h3 18/24, body 14/20, form 16/24, small 12/16; weight 400/500/600/700; tabular numbers for finance |
| Spacing | named numeric scale 0, 2, 4, 8, 12, 16, 24, 32, 48, 64px; 2px only optical/icon detail. Page templates own 16px compact and 24px desktop gutters and 24px section gaps |
| Layout | sidebar 232px/collapsed 64px, header 56px; form max 960px, detail max 1200px, list fluid; optional aside 320px; min-width:0 grid/flex rules |
| Controls/touch | desktop visual heights 32/36/40px; compact/coarse-pointer contexts provide 48px hit targets; icon-only buttons require visible tooltip and accessible name |
| Borders/radius | 1px dividers; control 8px, panel 12px, badge 6px, dialog 16px; no ad hoc per-feature rounding |
| Shadows | none, overlay-sm, dialog; neutral theme-aware values defined centrally; use borders for normal business panels |
| Motion | fast 100ms, normal 160ms, overlay 200ms; ease-out; reduced-motion removes transforms/shimmer and nonessential transitions |
| Breakpoints | compact <600px, medium 600–839px, wide ≥840px; sidebar auto-collapse below 1100px. Feature container queries may adapt table/editor density with documented overflow requirements |

Audit contrast for every actual pair and arbitrary organization brand seeds: normal text ≥4.5:1, large text and necessary control boundaries ≥3:1. Provide system/light/dark preference without initial theme flash. If a seed cannot meet contrast, retain original branding in document/logo assets and use a safe UI pair. Numeric draft/table canvas dimensions and user-specified PDF sizes are domain values, not violations of token policy.

## Shared components and real consumers

shadcn primitives are maintained in the shared UI layer; feature modules use reviewed wrappers/exports. Centralize variants rather than copying components into each feature. Six interaction states (rest/hover/pressed/focus/loading/disabled), empty/error/success feedback and focus restoration are documented in stories.

| Component | Contract and initial consumer |
|---|---|
| Button/IconButton | primary/secondary/ghost/destructive; pending preserves width; explicit submit type; invoice actions, team removal |
| FormField/Input/Textarea/Checkbox/Radio | label, hint, required, aria-invalid/describedby, inline error; shared RHF adapter; client/employee forms |
| Select/Combobox/DropdownMenu | native select for simple choices; searchable combobox for entity pickers; keyboard selection and selected ID; document client/project |
| Dialog/ConfirmDialog | labelled heading, focus trap/restore, mobile scroll safe, destructive confirmation; payment removal/tenant deletion |
| StatusBadge | domain-specific status key → text/icon/tone; unknown value fallback; document, timesheet, payroll, employee-finance statuses |
| Toast/InlineAlert | announcements with sensible live priority; persistent actionable errors; mutation results and PDF-upload failure |
| CurrencyField/MoneyText | raw decimal draft + currency exponent; locale-aware display; right-aligned totals; no generic toFixed(2) |
| DateField/DateRange | date-only contract, keyboard/native picker, optional clearing; invoices/timesheets/payroll |
| LoadingState/EmptyState/ErrorState | stable dimensions, no-data vs no-filter-results, error retry and permissions; every list |
| Pagination | range/count/next/previous; explicit client/server mode; accessible labels and filter reset; entity lists |
| DataTable | TanStack Table state/controller, shared markup/cells/toolbars; unique row IDs; sorting/filter/page URL state, money/date/status cells; clients/invoices/employees |
| SearchBar/FilterBar | labelled search, debounce only network reads, clear/reset/chips, keyboard; list templates |
| StatCard/MetricStrip | explicit currency/date/aggregation scope; skeleton, label and accessible value; dashboard/payroll |
| DetailPanel | labelled sections and consistent key-value rows/actions; employee/client/invoice details |

TanStack Table is a headless controller behind one visual DataTable. Use explicit client mode for current full-array APIs and manual server mode only when backend contract supports it. Never paginate a partially loaded array as if it were the complete dataset. Align text left/numbers right; headers expose aria-sort. Filters/page sizes persist in URL, reset cursor/page when filters change, and don't issue redundant requests. Separate row focus from action menus; support column visibility and mobile responsive views through the same column metadata. Virtualize only measured large tables with accessibility coverage. The merged-cell document editor is a distinct domain component with grid semantics and keyboard rules; it must not be forced into a read-only entity DataTable or duplicate generic list chrome.

Status keys must include domain namespace: invoice paid, payroll PAID, reimbursement PAID, employee active and contract status have different transitions. Server transition response controls document menus. Do not invent one universal lifecycle enum.

## Page templates

- **AppShell/Sidebar/AppHeader:** tenant context, authorized module registry, workspace switch, theme/account/menu, route outlet; preserve responsive access to every module. Search/bell placeholders need honest disabled/labelled treatment until separately implemented.
- **PageHeader:** title/breadcrumb, description, primary/secondary actions, responsive wrap; only shared implementation owns page title spacing.
- **ListPage:** header → optional metrics → filter bar → DataTable/empty/error/loading → pagination. Invoices, quotes, clients, employees, payments, team.
- **DetailPage:** header/lifecycle actions → summary → tabs → main content/optional DetailPanel. Invoice, client, employee, project, payroll run.
- **DashboardPage:** consistent responsive metrics and content sections; dashboard and portfolio profitability.
- **FormPage:** header → labelled sections → optional summary → sticky save actions and unsaved-state guard. Onboarding, invoice/quote, employee, preferences.

Templates compose children without hiding business flows in excessive configuration. SettingsLayout reuses templates and team module, not a second Team implementation. Small create/edit flows reuse FormSection inside Dialog; dedicated long financial editors use FormPage. Stamper and spreadsheet get documented specialized content regions inside the shared shell/template.

## Accessibility and consistency enforcement

Use landmarks, one h1/page, skip link, logical focus/order, keyboard menus/dialogs/tabs, touch targets, text labels for status, readable error messages, 200% text zoom and 320px responsive coverage. Grid and stamp drag actions need keyboard alternatives (cell navigation and position/size controls). Reserve loading space. Implement RTL-aware document shaping without forcing the whole application to RTL.

After approval, install the proposed frontend AGENTS.md, strict/noUncheckedIndexedAccess TypeScript, ESLint react-hooks/jsx-a11y/import-boundary rules, and narrowly scoped AST lint checks for feature color literals/arbitrary Tailwind color values/raw money formatting/direct transport access. Lint must allow user-entered PDF/domain dimensions in the document engine. Enforce page-template imports through route metadata checks plus component/page review. Automated lint cannot prove visual consistency: Storybook and browser reviews remain mandatory.

Storybook examples: all button/field/dialog states; long names; empty/filter-empty/errors; every status domain; 0/2/3 decimal money; light/dark and several tenant brand seeds; narrow layouts; sticky form summary; DataTable sorting/page/network modes; keyboard spreadsheet/stamper controls. Representative Playwright screenshots: shell/list, invoice form/detail, employee profile/finance, timesheet week, payroll run, letter preview and stamper at 390/768/1440px light/dark. Control fonts, clock, animation and seeded data to keep snapshots deterministic. Fixtures belong to tests/stories only and never production routes.
