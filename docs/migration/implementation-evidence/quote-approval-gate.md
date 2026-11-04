# Quote approval gate — 2026-10-27

User requested that invoices/projects be created only after quote acceptance. The existing API lifecycle uses `approved` as its final positive quote status. This change requires that status; it does not add or claim separate recorded customer acceptance.

## Changes

- Both creation buttons remain visible but disabled until approved, with an explanation. Conversion/review/project callbacks also check approval.
- Direct linked quote invoice editor entry waits for fresh source data and blocks all non-approved states.
- Both dedicated backend creation functions reject non-approved sources with 422 before staging documents/projects or events. Organization and role/module enforcement remain unchanged.
- Existing approved conversions, review editing and recovery steps remain intact. The tenancy event test explicitly approves its source quote before testing successful conversion events.

## Validation

New regression tests first reproduced eight backend and eight frontend failures. After implementation:

- Backend lifecycle and document suites: 209 passed.
- Quote-specific tenancy/API matrix: 18 passed.
- Frontend billing and document-detail suites: 32 passed.
- Strict TypeScript and changed-file ESLint: exit 0.
- Rejection tests verify unchanged documents, projects, events and source status. Positive tests retain approved invoice/project creation.

Logs and exact production before snapshots: `.superpowers/sdd/2026-10-27-quote-acceptance/`.

## Scope and limits

Rates-only pricing mode and actual-quantity invoice generation remain proposed, not implemented by this status gate. Ordinary standalone invoice creation has no source-quote contract; this change governs the existing quote-derived UI and dedicated conversion endpoints. No separate customer acceptance evidence is recorded by the current `approved` lifecycle. No schema, financial calculation, Flutter or live-data changes; no deployment/push. Existing unrelated working-tree edits preserved.
