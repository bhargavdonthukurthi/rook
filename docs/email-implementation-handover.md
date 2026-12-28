# Email template implementation handover

> Current source checkpoint (20 December 2026): reusable encrypted share links, read-only contextual previews and shared preview/send rendering are implemented in the unverified working tree. See [backend completion details](engineering/ui-ux-implementation-handover.md#backend-email-completion--20-december-2026). Migration 90 has not been applied by this task. Verification: PENDING; historical results below do not cover these changes.

Status checkpoint: 2026-12-18. Branch `feat/email-communication-experience`.

## Current status

Successfully recovered and completed the interrupted working tree without resetting, stashing, or discarding user work. All functional and security requirements for email template instances, immutable version history, organization-level and system fallback defaults, variable validation, composer integration, sensitive token redaction, and browser acceptance flow are implemented and verified.

## Fixes made

- `rust_api/src/email/mod.rs`: serialize the inserted delivery row with `row_to_json` before draining the `Rows` stream. libSQL invalidates previously read row values when the stream advances, which caused the null delivery response and test panic in `sent["delivery"]["provider_message_id"].unwrap()`.
- `rust_api/src/routes/communications.rs`: fully drain the template-instance and organization queries in `send_document_email` before sending, so no read stream holds locks during subsequent writes.
- `rust_api/tests/phase3_workflows_test.rs`: removed temporary debug output, preserved historical snapshot assertions, and explicitly drain/drop the delivery verification stream before logging a follow-up to eliminate database locking.
- `rust_api/src/email/mod.rs`: fixed `redact_snapshot`, which looped forever when sensitive query parameters were found because the search offset was not advanced past the replacement token.
- `rust_api/src/backup/streaming.rs` & `rust_api/src/backup/mod.rs`: exempt migration-seeded system rows (`email_template_defaults`, `email_template_instances`, `email_template_versions` where `org_id = 0`) from empty-target verification and duplicate insertion in streaming and legacy backup restores while preserving all tenant-owned rows (`org_id > 0`). Verified with `compliance_closure_test` and `storage_test`.
- `rust_api/src/email/mod.rs`: updated `get_template_instance` to join with `email_template_versions` and `email_template_defaults`, returning full version fields (`version_number`, `subject`, `preheader`, `message`, `cta_label`, `closing_content`, `variable_refs_json`, `is_default`).
- `frontend/src/api/communications.ts`: updated `emailTemplateInstanceSchema` and `emailTemplateVersionSchema` to accept both stringified and parsed JSON arrays for `compatible_document_types_json` and `variable_refs_json`, matching dynamic JSON row serialization.
- `frontend/src/features/documents/email-composer-page.tsx`:
  - Added human-readable labels to `templateOptions` and rendered them in the dropdown.
  - Added `supportsDocumentType` to filter custom active templates against the document kind.
  - Bound `onClick={onSubmit}` on the `Send email` action button in `FormPage` so submitting triggers the confirmation dialog.
  - Linked `sendMutation.onError` to display user-visible inline error banners.
- `frontend/src/features/settings/email-templates-section.tsx`:
  - Scoped variable picker choices to the purpose-specific allowlist (`quotation`, `billing`, `account_security`, `payroll`, `general`).
  - Added `invalidateInstances` to refetch `instancesQuery` immediately upon create, update, duplicate, archive, restore, delete, and version restore actions.
- `scripts/email-experience-acceptance.mjs`:
  - Added `chooseComboboxOption` helper to interact with searchable Combobox dropdowns according to design system conventions.
  - Added explicit assertion for automatic default template selection.
  - Fixed AlertDialog confirmation click to target the `alertdialog` container.
  - Captured rendered desktop HTML (`srcdoc`) and plain-text email previews alongside desktop/mobile screenshots.
  - Verified historical delivery immutability, protected template rejection, and cross-tenant access rejection.

## Verification results

Backend suites:
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --all-targets -- -D warnings`: passed (0 warnings).
- `cargo check --all-targets`: passed.
- Focused tests:
  - `email::tests`: 11 passed (0 failed).
  - `test_email_dispatch_timeline_and_delivery_webhook`: 1 passed.
  - `email_template_instances_support_crud_defaults_versions_and_tenant_isolation`: 1 passed.
  - `email_send_rejects_stale_template_version`: 1 passed.
  - `test_schema_migrations_runner_and_idempotence`: 1 passed.
  - `encrypted_backup_restore_and_pre_82_migration_verify_all_invariants`: 1 passed.
  - `streaming_backup_restores_raw_data_and_rejects_truncation`: 1 passed.
  - `legacy_backup_can_still_be_restored`: 1 passed.
- Final Rust regression suite: `cargo test --all-targets`: 462 passed across 43 test suites, 0 failed.

Frontend suites:
- `pnpm lint` (`eslint . --max-warnings 0`): passed.
- `pnpm exec tsc --noEmit`: passed.
- Focused Vitest: `src/features/settings` and `src/features/documents/email-composer-page`: 23 suites, 168 tests passed, 0 failed.
- Full frontend Vitest regression suite: 400 test files, 5,157 passed, 0 failed (808.26s).
- Production build: `pnpm build` (`tsc --noEmit && vite build`): passed.

Browser acceptance flow (`scripts/email-experience-acceptance.mjs`):
- Executed against isolated ephemeral database (`TURSO_DATABASE_URL=file:...`), dev backend port 18083, dev app port 13002.
- Result: `ok: true`, `mobileOverflow: false`, `pageErrors: []`.
- Artifacts generated in `/tmp/opencode/email-acceptance-final`:
  - `email_settings_desktop.png` (137.9 KB)
  - `email_templates_desktop.png` (338.9 KB)
  - `email_templates_mobile.png` (280.6 KB)
  - `email_template_editing_desktop.png` (371.1 KB)
  - `email_composer_desktop.png` (99.7 KB)
  - `email_composer_mobile.png` (73.9 KB)
  - `email_preview_desktop.html` (1.9 KB)
  - `email_preview_plain.txt` (161 bytes)
