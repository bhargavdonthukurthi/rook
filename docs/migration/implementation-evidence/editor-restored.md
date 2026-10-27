# Simpler invoice and quote editor restored — 2026-10-27

Restored the approved simpler edit structure, with compact PDF layout and template preset selectors, one Customize template action, client/document details together at top, full-width items and financial/terms fields below. Removed sender/paper mock header and oversized template ribbon. Existing template builder, bank details, source cells, save/recovery, permissions, approval gate and rates-only mode remain intact. Restoration uses targeted presentation edits, not a Git rollback or replacement of current business logic.

Validation: 37 tests across five files pass (new template-persistence/layout cases for both quote/invoice, rates-only flow, current document save/recovery/lifecycle and metadata). Eight native browser checks pass for new/edit quote/invoice at desktop and mobile-dark sizes; template selection, geometry/overflow and one customization entry verified. Strict TypeScript, changed editor/test/browser lint and production Vite build pass. Existing chunk warnings remain. Existing unrelated styling-policy issues in invoice-summary-panel were not suppressed or changed. No backend/live-data/schema changes, commit, push or deployment.

[Desktop quote preview](artifacts/editor-restored/desktop-quote.png) · [Mobile quote preview](artifacts/editor-restored/mobile-quote.png)

Logs and pre-task snapshots: `.superpowers/sdd/2026-10-27-editor-restore/`.
