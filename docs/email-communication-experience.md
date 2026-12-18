# SoloHQ Email & Communication Experience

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
- Organization-specific customer template overrides with restore-default behavior.
- Centrally controlled OTP/account security template restrictions.
- Dedicated document email composer route with desktop/mobile/plain-text previews.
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

Migration 88 creates `email_templates` for organization overrides and centrally controlled metadata.

Added routes:

- `GET /api/v1/organizations/{org_id}/email-templates`
- `PUT /api/v1/organizations/{org_id}/email-templates/{template_key}`
- `POST /api/v1/organizations/{org_id}/email-templates/{template_key}` for restore
- `POST /api/v1/organizations/{org_id}/email-templates/{template_key}/preview`

The existing email-settings and document-send routes remain tenant-scoped and role guarded.

## Verification

- Targeted email template override/security test: 1 passed.
- Targeted purge-policy test: 1 passed.
- Targeted frontend settings/composer/cashier tests: 51 passed.
- Browser acceptance: `ok: true`, `mobileOverflow: false`, no page errors.
- Rust formatting, Clippy and all-target check: passed.
- Final Rust all-target suite: 462 tests across 43 suites, 0 failed.
- Frontend lint: passed.
- Final frontend Vitest suite: 5,157 tests across 400 files, 0 failed.
- Frontend Vitest duration: 1013.71 seconds.
- Frontend production build: passed.
- Browser screenshots:
  - `/tmp/rook-email-acceptance-final/email_settings_desktop.png`
  - `/tmp/rook-email-acceptance-final/email_templates_desktop.png`
  - `/tmp/rook-email-acceptance-final/email_templates_mobile.png`
  - `/tmp/rook-email-acceptance-final/email_composer_desktop.png`
  - `/tmp/rook-email-acceptance-final/email_composer_mobile.png`

The reusable script is [scripts/email-experience-acceptance.mjs](../scripts/email-experience-acceptance.mjs).

## Security review

- Organization and purpose sender values are validated.
- Header-injection characters are rejected.
- SMTP hosts are SSRF-restricted.
- Credentials remain encrypted and excluded from API/audit payloads.
- HTML is escaped and iframe previews are sandboxed.
- Unsafe or loopback customer-facing URLs are rejected in production.
- Security/account/OTP templates cannot be overridden by tenants.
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
- Apply Migration 88 with the normal verified backup and startup migration process.

No deployment, push or merge was performed.
