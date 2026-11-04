# Settings Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Redesign all nine existing Settings sections into a compact consistent workspace without covering content or losing behavior.
**Architecture:** Shared SettingsSection/SettingsFormActions presentation, scoped settings.css, existing SettingsLayout/page templates and API workflows. Main-header override applies only while Settings is mounted.
**Tech Stack:** Existing React19/TypeScript, RHF/Zod, TanStack Query/Table, shared design primitives and semantic CSS tokens.
**Spec:** docs/superpowers/specs/2026-10-26-settings-redesign-design.md

## Global constraints

Preserve current fields, validation, unknown metadata, tenant/role/query/recovery/pending behavior. No backend/schema/math/dependency/Flutter/deployment changes. Dedicated existing migration checkout reused because it contains dirty dependencies; exact before snapshots replace broad Git diffs. No commits or broad staging. User's collaborative-work authorization permits disjoint parallel section owners, after root publishes shared contracts.

## Review focus

1. Scroll/zoom must not place the organization header or save controls over fields (root browser geometry).
2. Dirty forms must still block exit; saved/failed states must remain truthful (organization owner existing profile/flow tests).
3. Module changes remain soft, confirmed and role-limited; taxes retain VAT/TRN checks (modules owner).
4. Empty/error states cannot conceal denied requests or introduce send actions (activity owner).
5. Narrow viewports/long names must wrap without hiding controls (root browser deep-link/axe tests).

### Task 1 — shared workspace foundations (root)
- [x] Snapshot settings/layout files; add accessible shared SettingsSection and SettingsFormActions tests.
- [x] Implement shared components and scoped tokens/layout; normal-flow header/actions, bounded content and quiet navigation.
- [x] Verify component tests and actual desktop/mobile scroll behavior.

### Task 2 — profile/general/branding (organization owner)
- [x] Snapshot organization-sections.tsx; use shared section/action contracts, preserve business logic.
- [x] Flatten general preferences into ordered sections; remove duplicated labels and oversized nested cards.
- [x] Run profile/settings/payload/validation tests; add only meaningful save-feedback regression coverage.

### Task 3 — modules/taxes (modules owner)
- [x] Snapshot taxes-modules.tsx; compact presets and module rows using shared sections.
- [x] Retain all role, confirmation, soft-toggle, keyboard-switch and TRN safeguards.
- [x] Run relevant settings actions/module keyboard/tax tests.

### Task 4 — activity/API/data (activity owner)
- [x] Snapshot activity-sections.tsx/api-keys.tsx/data-section.tsx; shared flat sections and small toolbars.
- [x] Keep populated/loading/error/empty states, send/approve/revoke/export/delete behavior and disclosures.
- [x] Run existing action/permission tests; meaningful compact empty-state coverage.

### Task 5 — integrate and verify (root)
- [x] Focused settings suite, scoped lint/strict TypeScript/build (full frontend lint findings recorded separately), local browser coverage across all nine routes.
- [x] Check actual scrolling and focus, mobile/dark/compact high-DPI geometry (actual browser zoom not claimed); inspect screenshots and independent bounded review.
- [x] Record exact results and deliver screenshots. No live cutover or production-readiness assertion.
