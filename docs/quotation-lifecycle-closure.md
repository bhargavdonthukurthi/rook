# Quotation Lifecycle Closure

## Delivered

Quotation lifecycle support includes immutable revisions and revision-bound invoice conversion; persistent customer portal links, decisions, OTP verification and receipts; internal approval policy and role hierarchy; manual decisions with evidence; commercial stages, employee assignment and follow-ups; Kanban, expiry/follow-up events, withdrawal, transition history, revision comparison and pipeline analytics.

## Architecture Decisions

- Issued quotation content is immutable; changed terms use a new revision.
- Customer response and approval evidence is revision/approval-round bound.
- Approval thresholds use integer minor units. A quote in a currency different from the organization's base currency fails closed and requires an authorized approver; no implicit exchange-rate conversion is attempted.
- Draft edits and invalidation of approvals for that same draft revision share the document update transaction. Conflicting saves preserve approval evidence; prior revision evidence is retained.
- Follow-up and expiry reminders generate deduplicated events. Event generation does not itself deliver email or other notifications.

## Verification

Final full regression passed: Rust formatting, Clippy, all-target check and tests (`455` passed across `43` suites); frontend lint, tests (`5,157` passed across `400` files) and production build. Real-backend Playwright acceptance passed with `ok: true`, no browser errors, and no mobile or desktop overflow. The acceptance script is [scripts/quotation-acceptance.mjs](../scripts/quotation-acceptance.mjs).

Acceptance screenshots were saved locally, not committed: settings policy, commercial/overdue desktop and mobile, transition history, and Kanban desktop and mobile.

## Deployment and Recovery

- Take and verify an encrypted backup before applying Migrations 86–87. They run at API startup.
- Migration 86 rebuilds `quote_responses` and revokes older active duplicate portal links, keeping the newest active link. Review staging link revocations and issue replacement links where required. Migration 87 creates quotation commercial, transition-history and internal-approval schema.
- Configure production `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, a strong `JWT_SECRET`, `CORS_ORIGINS`, `AUTH_COOKIE_SECURE=true`, and `PUBLIC_APP_URL` as the canonical frontend origin. Set `FIREBASE_PROJECT_ID` for production authentication.
- OTP delivery requires a configured outbound email provider and verified sender (`RESEND_API_KEY` or `POSTMARK_SERVER_TOKEN` with `EMAIL_FROM_ADDRESS`, or organization-managed SMTP/Resend settings). Keep `PII_ENCRYPTION_KEY` available for encrypted organization email credentials. No live email was sent during acceptance.
- Binary rollback alone does not restore portal links revoked by Migration 86. For schema/data rollback, restore the pre-migration backup into a fresh database and repoint the service; do not reverse the table rebuild or deduplication with ad hoc SQL.

## Operational Limitations

Live provider delivery, production Turso, and OCI storage were not exercised. Worker follow-up/expiry events are not proof of notification delivery. No production deployment, merge or push was performed.
