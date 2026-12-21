# SoloHQ Email & Communication Experience

> Current source checkpoint (20 December 2026): reusable encrypted share links, read-only contextual previews and shared preview/send rendering are implemented in the unverified working tree. See [backend completion details](engineering/ui-ux-implementation-handover.md#backend-email-completion--20-december-2026). Migration 90 has not been applied by this task. Verification: PENDING; historical results below do not cover these changes.

## Git baseline

Implementation branch: `feat/email-communication-experience`

Logical commits:

- `aac0def4` — configurable email provider foundation
- `be6b413f` — email provider settings UI
- `a8d58a99` — shared renderer, purpose identities and SMTP multipart foundation
- `ca7bd5ad` — dedicated composer and template management
- `5d323361` — unrelated authentication cleanup
- `5ba1c6f8` — unrelated database lint cleanup
- `15615aec` — browser acceptance script and migration guidance
- `d66dbde3` — final verification and regression fixes

The completed quotation commits remain preserved on the parent branch.

## Implemented scope

- Typed email template identifiers and purposes.
- Shared server-side 600px HTML renderer and plaintext equivalent.
- Safe HTML escaping, header-injection validation and validated public URLs.
- Resend, Postmark and custom SMTP delivery compatibility.
- SMTP multipart HTML/plaintext plus existing PDF attachments.
- Platform, custom Resend and custom SMTP provider settings.
- Purpose-specific platform sender and Reply-To configuration.
- Customer, portal, account, payroll and general template library structure.
- Migration 88 tenant/system `email_templates` table.
- Migration 89 organization-owned template instances, immutable versions, one default per purpose and historical delivery snapshots.
- Multiple named custom templates per purpose with create, edit, duplicate, archive, restore and eligible deletion.
- Organization default per purpose with system-template fallback.
- Centrally controlled OTP/account security template restrictions.
- Version history with previous-version preview and changed-field comparison; restoring content creates a new version.
- Typed variable registry with purpose-aware compatibility checks and authoritative backend values.
- Encrypted historical subject/HTML/plaintext snapshots with authentication-secret redaction.
- Dedicated document email composer route with desktop/mobile/dark-mode/plain-text previews.
- Composer automatic default selection, compatible active-template listing and stale-version send protection.
- Variable picker, search/category filters and full lifecycle controls in the template library.
- Unsaved-change protection and send confirmation.
- Existing document-send PDF preparation and portal/payment behavior preserved.

## Coverage matrix

| Email type | Status |
|---|---|
| Quotation issued | Implemented template and existing document send trigger |
| Revised quotation | Implemented template; revision-aware trigger in document send |
| Invoice issued | Implemented template and existing document send trigger |
| Credit note | Implemented template and existing generic send workflow |
| Customer statement | Implemented template and existing statement send trigger |
| Overdue payment reminder | Implemented professional fallback template |
| Quote approval/rejection/change notification | Implemented templates |
| Portal OTP | Implemented HTML/plaintext/template |
| Generic document communication | Implemented template |
| Notification-draft communication | Implemented HTML/plaintext fallback |
| Provider test email | Implemented template |
| Payment certificate | Inspected; no dedicated existing trigger found; generic document sending remains available, not a new workflow |
| Due-soon/due-today, payment receipt, approval receipt, internal approval, account lifecycle, team invitation, employee invitation, payslip ready | Template availability is documented; delivery triggers remain unavailable |

## Sender configuration

Platform sender identities are purpose-specific:

- `quotation`
- `billing`
- `account_security`
- `payroll`
- `general`

Custom Resend and SMTP continue to use their explicitly configured authorized sender and do not fall back to platform delivery.

Production requires:

- `PUBLIC_APP_URL=https://canonical-frontend-origin`
- `EMAIL_FROM_ADDRESS` unless custom providers are used
- Verified Resend/Postmark sender domain or authorized custom SMTP identity
- `PII_ENCRYPTION_KEY` or `ROOK_PII_KEYS` for organization credentials
- Appropriate business/support/HR Reply-To addresses

No sender addresses or domains are assumed verified.

## API and database changes

Migration 88 creates `email_templates` for organization overrides and centrally controlled metadata. Migration 89 adds `email_template_instances`, `email_template_versions`, `email_template_defaults`, and delivery-snapshot columns. It is gated by `schema_migrations`, uses `CREATE TABLE IF NOT EXISTS` / `execute_ignore_dup`, preserves all Migration 88 organization overrides by converting them to organization-owned instances and versions, enforces one default per `(org_id, purpose)`, and protects version uniqueness with `UNIQUE(org_id, template_id, version_number)`. All rows are scoped by `org_id`; system rows use `org_id = 0`. Deliveries keep the selected template ID/version, rendered subject, encrypted rendered HTML/plaintext, sender identity, attachment references and a redaction manifest. Historical snapshots are immutable: later template edits never rewrite sent content.

Added routes:

- `GET /api/v1/organizations/{org_id}/email-templates`
- `PUT /api/v1/organizations/{org_id}/email-templates/{template_key}`
- `POST /api/v1/organizations/{org_id}/email-templates/{template_key}` for restore
- `POST /api/v1/organizations/{org_id}/email-templates/{template_key}/preview`
- `GET` / `POST /api/v1/organizations/{org_id}/email-template-instances`
- `PUT` / `DELETE /api/v1/organizations/{org_id}/email-template-instances/{template_id}`
- `POST .../email-template-instances/{template_id}/duplicate`
- `POST .../email-template-instances/{template_id}/archive`
- `POST .../email-template-instances/{template_id}/restore`
- `POST .../email-template-instances/{template_id}/default`
- `GET .../email-template-instances/{template_id}/versions`
- `POST .../email-template-instances/{template_id}/versions/{version_id}/restore`

Document sends accept `template_id: "instance:<id>"` and an optional `expected_template_version`; a mismatch after preview returns 409 instead of silently sending content from a different version. The existing email-settings and document-send routes remain tenant-scoped and role guarded, and all new routes are registered in the tenancy matrix.

## Verification

- Targeted email template override/security test: 1 passed.
- Targeted purge-policy test: 1 passed.
- Targeted frontend settings/composer tests: 23 test suites, 168 passed, 0 failed.
- Browser acceptance: `ok: true`, `mobileOverflow: false`, `pageErrors: []`.
- Rust formatting (`cargo fmt --all -- --check`), Clippy (`cargo clippy --all-targets -- -D warnings`), and all-target check: passed.
- Final Rust all-target suite: 462 tests across 43 suites, 0 failed.
- Frontend lint (`eslint . --max-warnings 0`) and typecheck (`tsc --noEmit`): passed.
- Final frontend Vitest suite: 5,157 tests across 400 test files, 0 failed (808.26s).
- Frontend production build (`vite build`): passed (3,685 modules transformed).
- Browser acceptance artifacts (`/tmp/opencode/email-acceptance-final`):
  - `email_settings_desktop.png`
  - `email_templates_desktop.png`
  - `email_templates_mobile.png`
  - `email_template_editing_desktop.png`
  - `email_composer_desktop.png`
  - `email_composer_mobile.png`
  - `email_preview_desktop.html`
  - `email_preview_plain.txt`

The reusable script is [scripts/email-experience-acceptance.mjs](../scripts/email-experience-acceptance.mjs).

## Security review

- Organization and purpose sender values are validated.
- Header-injection characters are rejected.
- SMTP hosts are SSRF-restricted.
- Credentials remain encrypted and excluded from API/audit payloads.
- HTML is escaped and iframe previews are sandboxed.
- Unsafe or loopback customer-facing URLs are rejected in production.
- Security/account/OTP templates cannot be overridden, duplicated, archived or deleted by tenants.
- Template variables are checked against a purpose-specific registry; unknown, malformed and incompatible references are rejected.
- Historical snapshots redact tokens, OTPs, reset codes, session values and payment tokens before encryption and never log rendered content.
- Template versions are immutable; updates and restores append new versions and compare `expected_version` to prevent lost updates.
- Deletion is limited to archived templates with no delivery references; archived templates can be restored.
- Tenant template and settings routes use existing org authorization and role guards.

## Missing workflow limitations

The following triggers are not implemented:

- Quotation follow-up and expiry emails
- Payment due-soon/due-today emails
- Payment receipts and approval receipts
- Customer-facing quotation response confirmations
- Internal approval request/outcome emails
- Account verification and password reset/change emails
- Team and employee invitation delivery
- New sign-in alerts
- Subscription lifecycle emails
- Payslip-ready notifications

No queues, retries, webhooks, scheduling, authentication workflows or subscription billing features were added.

## Remaining deployment decisions

- Confirm purpose-specific verified sender identities and domains.
- Set canonical HTTPS `PUBLIC_APP_URL`.
- Set verified `EMAIL_FROM_ADDRESS` fallback.
- Configure Resend, Postmark or organization SMTP credentials as appropriate.
- Apply Migrations 88–89 with the normal verified backup and startup migration process; verify preserved template overrides and default mappings after Migration 89.

No deployment, push or merge was performed.
