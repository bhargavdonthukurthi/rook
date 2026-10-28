# SoloHQ React Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the approved React frontend incrementally while preserving Flutter business behavior and backend contracts.

**Architecture:** Separate `frontend/` React SPA; typed resource adapters, tenant-scoped server cache, shared design primitives/layouts, explicit domain/workflow engines. Retain Flutter, FastAPI and Turso. Approval received in this chat after reviewable spec and roadmap delivery.

**Tech Stack:** React 19, strict TypeScript/Vite, Tailwind/shadcn, TanStack Query/Table, RHF/Zod, React Router; Vitest/Testing Library/Playwright/Storybook.

**Spec:** `docs/migration/ARCHITECTURE_AND_DESIGN.md`, `AUDIT.md`, `VALIDATION_AND_ROADMAP.md`, `migration-inventory.csv`, `functional-parity.csv`.

## Global Constraints

- Preserve Flutter, existing backend contracts and database schema. No production cutover or external service writes.
- No production mocks or invented financial records. Use authenticated existing `/api/v1` APIs.
- Feature components use semantic tokens and shared page templates/components; standardized money/date/status rendering.
- Tenant/session identity scopes every API request and query cache; server permissions remain authoritative.
- Financial semantics come from source/fixtures. Do not silently change calculations, validation, status or metadata.
- Use tests before behavior implementation; record red/green evidence, execute build/lint/tests and obtain independent task review. Configuration/generated scaffolding is governed by build checks.
- Subagents do not spawn subagents; controller dispatches review. Follow report/ledger contracts. Commit only reviewed task scope plus needed infrastructure; do not push.
- Existing runtime/provider/storage/performance acceptance checks stay pending until actually verified.

## Review Focus

Tenant-switch late responses; rotation across tabs; decimal/JSON integer precision; masked PII payload omission; partial save/PDF failure; full-array APIs represented honestly; source defaults and transition endpoints; draft storage compatibility.

## Task 1: Frontend toolchain and shared design foundations

**Files:** create `frontend/package.json`, lockfile, configs, `AGENTS.md`, `src/design-system/`, `src/layouts/`, minimal `src/app/`, Storybook and test/e2e support. Use approved token/component specification, do not build feature screens yet.

**Interfaces:** shared exports `Button`, `IconButton`, `Input`, `FormField`, `Select`, `Dialog`, `ConfirmDialog`, `StatusBadge`, `MoneyText`, `DateField`, `EmptyState`, `ErrorState`, `LoadingState`, `DataTable`, `FilterBar`, `SearchBar`, `StatCard`, `DetailPanel`; layouts `AppShell`, `Sidebar`, `AppHeader`, `PageHeader`, `ListPage`, `DetailPage`, `DashboardPage`, `FormPage`. Keep APIs idiomatic and document actual signatures in report for subsequent tasks. Browser entry displays an honest setup/connection state, no fictional business content.

- [ ] Read approved design, proposed AGENTS and current UI tokens; choose pinned compatible dependencies and documented runtime commands using bundled Node/pnpm.
- [ ] Install supported toolchain in `frontend/`, strict/noUncheckedIndexedAccess config, Tailwind Vite integration and semantic token CSS. Keep node_modules/dist/test artifacts ignored locally.
- [ ] Write failing component tests for dialog focus/confirmation, table sorting/filter/page/reset, currency exponent display, form labels/errors and loading/error states; run RED.
- [ ] Implement shared primitives/layouts, one TanStack Table surface with explicit client/server mode, token-based theme and status namespaces. Use actual shadcn/Radix accessible primitives. Install proposed AGENTS policy.
- [ ] Provide Storybook examples and Playwright representative visual/a11y test scaffold, ESLint checks for feature color literals/transport boundaries, production build and test scripts. No test interception in app entry.
- [ ] Run test/build/lint/Storybook build; fix findings; self-review; report exact results and red/green evidence. Commit task files only.

## Task 2: Authentication, typed API and organization shell

**Files:** `frontend/src/api/`, `auth/`, organization/team features, `app/router.tsx`, shell integration.
**Interfaces:** ApiClient accepts immutable request context, abort and JSON/multipart/blob; ApiError stores safe message/status/field errors. AuthProvider exposes session/bootstrap/login/Google/logout/switch/refresh; use org/session query keys. `VITE_API_BASE_URL` is public API address only. Use existing bearer refresh-session persistence as a compatibility boundary, document browser-readable storage risk. Shared design APIs come from Task 1 report.

- [ ] Read Flutter auth/session/client/org onboarding/team, backend auth/context and request schemas.
- [ ] Write/run failing transport/session tests for single-flight refresh, no infinite retry, foreign org selection, stale response, logout cleanup, Google cancel, masked identity and 422 mapping.
- [ ] Implement real API adapters, auth bootstrap/password/lazy Firebase exchange, validated tenant picker/create/restore, role/module-aware shell/team; route IDs must capture tenant before request. Isolate caches by session; reset PII/forms on org switch.
- [ ] Test real-adapter interactions with fixture-only MSW; execute frontend suite/build/lint. Record real staging Google/login as pending when unavailable; commit/report.

## Task 3: Money, document drafts, spreadsheet and PDF engine contracts

**Files:** `frontend/src/domain/`, `import-engine/`, `document-engine/` and tests.
**Interfaces:** port money.ts equivalent to money.dart fixtures; typed DocumentDraft/CustomTable; draft store user/org/kind/document keys; importer outputs rectangular tables with merge markers; renderer produces PDF Blob preserving all pages/branding/currency. Don't choose a library without fixture/license compatibility checks.

- [ ] Read full relevant Dart sources and Python money/loan differences; copy shared fixtures to test scope.
- [ ] Run failing domain tests for half-away rounding/percent/order/0-2-3 exponents, merged tables/clipboard, import bounds/cache formulas/append and draft corruption/stale handling.
- [ ] Port exact helpers with safe-integer guards and explicit date-only types; add worker import and lazy PDF renderer; compare PDF content/layout in tests.
- [ ] Record feasibility limitations for Arabic/shaping/multi-page merges/vector export; don't mark parity without evidence. Run tests/build/lint; commit/report.

## Task 4: Settings, clients and project core

**Files:** settings/client/project features and resource adapters; use Tasks 1–3 interfaces.
- [ ] Read all associated Flutter screen actions/validators and schemas, preserving metadata and relationships.
- [ ] Write/run failing tests for profile prefs/tax/modules/key/notification/export owner restrictions, client CRUD/statement and project milestone/expense CRUD.
- [ ] Implement each real endpoint workflow using shared templates/forms/tables; handle denied optional modules, show-once secret and slug-confirmed offboarding.
- [ ] Test adapters and components; full suite/build/lint; record source-specific behavior notes and parity evidence; commit/report.

## Task 5: Quotes, invoices and payments

**Files:** document/quote/invoice/payment features, shared authoring grid and workflows.
- [ ] Read forms/details/lists and backend schema/lifecycle; map every option, keyboard/draft guard and money field.
- [ ] Write/run failing tests for source defaults, issue/submit/lock/duplicate/allowed-transitions, due/summary boundaries, payment rounding/overpay/removal and save-success/PDF-upload-failure.
- [ ] Implement real create/edit/detail/list/payment workflows, multi-table editor and PDF; optional expected_updated_at concurrency; no optimistic financial changes or unapproved auto-retries.
- [ ] Verify comparison to source fixtures and payloads; full suite/build/lint; record pending live validation; commit/report.

## Task 6: Contract billing and linked financial workflows

**Files:** contract/project billing/profitability, quote conversion/milestone/retention adapters.
- [ ] Read source flows/dedicated endpoints; record differences in authorization/defaults/atomicity before implementation.
- [ ] Write/run failing tests for SOV/change order/contract totals, unbilled work, repeated conversions/retention/milestone actions and denied modules.
- [ ] Implement source-compatible workflow UI and existing dedicated APIs only where semantics are verified; unresolved behavior changes require specific approval, independent paths continue.
- [ ] Verify persisted-state expectations in contract tests; full suite/build/lint; commit/report.

## Task 7: Workforce and compensation

**Files:** employee directory/form/detail/PII/documents/assignments/compensation features.
- [ ] Read entire employee screen/profile/quick-add and payload omission, including termination/restore and attachment visibility.
- [ ] Write/run failing tests for essential-only create, untouched-field preservation, hidden PII omission/reveal/reset, compensation effective windows and lifecycle restrictions.
- [ ] Implement all workforce workflows using shared foundations; authenticated file download/upload and actual schemas.
- [ ] Run suite/build/lint, reconcile attachment visibility via existing APIs, update parity with evidence; commit/report.

## Task 8: Timesheets and employee finance

**Files:** timesheet week and advance/loan/reimburse/ledger features.
- [ ] Read Dart multi-project weekly quota allocation and source-specific EMI preview/backend rounding.
- [ ] Write/run failing tests for workweek/rest-day/day-order/row-order/blank-delete and partial failure, lifecycle/rejection/lock, repayment caps and currency ledgers.
- [ ] Implement real weekly and finance workflows including all source actions; use server totals for persistence and explicit partial-failure feedback.
- [ ] Run suite/build/lint; capture boundary evidence; commit/report.

## Task 9: Payroll, payslips, letters and stamping

**Files:** payroll/letter/stamper features, lazy document tooling.
- [ ] Read source exceptions/overrides/approval/pay/cancel and all LetterType templates/stamp placement transforms.
- [ ] Write/run failing tests for payroll states/no duplicate payout, all template conditional fields/PII, stamp selected-page placement and unchanged nonselected-page transforms.
- [ ] Implement all real endpoint and local-document actions with shared pages; preserve keyboard alternatives and source file quality contracts.
- [ ] Verify PDFs via extraction/render; suite/build/lint; record live/provider limitations; commit/report.

## Task 10: Dashboard, browser validation and measured rollout readiness

**Files:** dashboard, e2e/benchmark scripts, CI frontend gates (retain old checks), migration evidence docs.
- [ ] Write/run failing tests for grouped-currency KPIs/retention/project/activity and navigation behavior.
- [ ] Implement server-backed dashboard and lazy route imports; expose every migrated route safely.
- [ ] Run release builds/tests/lint/Storybook/Playwright/a11y, verify old backend/Flutter baseline where tools work, measure seven benchmark metrics with raw artifacts on equivalent datasets. Without staging/access, mark those checks pending and preserve acceptance gate.
- [ ] Update inventory/parity only with observed evidence, rehearse rollback compatibility without deploying; commit/report.
- [ ] Controller performs whole-branch review/fix wave and reports actual implemented scope plus unresolved acceptance gates. Do not cut over or retire Flutter.
