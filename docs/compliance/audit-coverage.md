# SoloHQ — Audit Coverage Inventory

Verified baseline: `grep -rn "emit_event" rust_api/src/routes/ rust_api/src/db/` reports **242** references across routes and database modules. All new structured audit writes use `schema_version = 1`; historical rows retain `schema_version = 0` (`actor_type = 'legacy_unknown'`, `source = 'legacy'`, `outcome = 'unknown'`).

Existing `DETECTOR_EVENTS` (`invoice.overdue`, `retention.due`, `budget.threshold_crossed`) consumed by `worker/mod.rs` (`event_consumers`) remain unchanged to preserve notification automation.

| Domain | Operation / Endpoint | Resource | Existing Event | Target Standardized Action | Actor & Tenant | Transactional Guarantee | Sensitive-Field Handling | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Auth | Password / Firebase login | `auth_session` | `auth.login_success` / `auth.login_failed` | `auth.login.succeeded` / `auth.login.failed` | User or Anonymous; `org_id = NULL` | Success in session tx; failure non-tx | No passwords, hashes, tokens, cookies | P0 Target |
| Auth | Token refresh & reuse | `auth_session` | `auth.token_refreshed` / `auth.refresh_reuse_detected` | `auth.token.refreshed` / `auth.refresh.reuse_detected` | User; `session_id = family_id` | Atomic inside `Immediate` tx | No refresh token or hash | P0 Target |
| Auth | Logout & session revoke | `auth_session` | `auth.logout` | `auth.logout` / `auth.session.revoked` | User; `session_id = family_id` | Atomic revocation + audit | No secrets | P0 Target |
| Auth | Password change / reset | `user` | Partial (`reset_member_password`) | `auth.password.changed` | User/Admin | Atomic with `token_version` bump | Never log password/hash | P0 Target |
| Org | Member invite / role / remove | `org_member` | `org.member_*` | `organization.member.invited` / `organization.role.changed` / `organization.member.removed` | `OrgContext` | Atomic in `Immediate` tx | Before/after role diff | P0 Target |
| Org | Settings / modules update | `org` | `org.settings_changed` | `organization.settings.updated` | `OrgContext` | Atomic in `Immediate` tx | Redact `bank_details` / secrets | P0 Target |
| Org | Deletion request / cancel / purge | `org` | `org.deletion_requested` / `org.deletion_cancelled` | `organization.deletion.requested` / `cancelled` / `purged` | Owner / Worker | Atomic with org status change | No PII in payload | P0 Target |
| Finance | Invoice / Quote / Credit Note | `document` | `document.*` | `document.invoice.issued` / `voided` / `document.credit_note.issued` | `OrgContext` | Atomic in `Immediate` tx | Minor-unit integers (`*_minor`) | P0 Target |
| Finance | Payment record / reverse | `payment` | `payment.*` | `payment.recorded` / `payment.reversed` | `OrgContext` | Atomic in `Immediate` tx | Minor-unit integers | P0 Target |
| Finance | Day close / POS shift / Tax | `day_close`, `tax_rate` | `day_close.*`, `tax.*` | `finance.day_close.completed` / `finance.tax_rate.updated` | `OrgContext` | Atomic in `Immediate` tx | Minor-unit integers | P0 Target |
| HR / Payroll | Employee create / salary / bank / PII | `employee` | `employee.pii_viewed`, `employee.*` | `employee.created` / `employee.salary.updated` / `employee.bank_details.updated` / `employee.pii.viewed` | `OrgContext` | Atomic in `Immediate` tx | Redact salary/bank/ID values (`changed: true, redacted: true`) | P0 Target |
| HR / Payroll | Employee documents | `employee_document` | `employee.document.*` | `employee.document.created` / `deleted` | `OrgContext` | Atomic in `Immediate` tx | Masked document numbers only | P0 Target |
| HR / Payroll | Payroll run approve / pay / reopen | `payroll_run` | `payroll.*` | `payroll.run.approved` / `paid` / `reopened` | `OrgContext` | Atomic in `Immediate` tx | Totals in minor units; no employee bank numbers | P0 Target |
| Security | Audit / PII export & denials | `export`, `authz` | None for denials | `security.audit.exported` / `security.permission.denied` | `OrgContext` / Anonymous | Non-tx for 403 denials | Redact query secrets | P0/P1 Target |
| Privacy | Legal acceptance & consent | `legal_acceptance`, `consent_record` | None | `privacy.legal.accepted` / `privacy.consent.recorded` / `withdrawn` | User / `OrgContext` | Atomic in `Immediate` tx | Document hash + version only | P1 Target |
| Governance | Retention, legal hold, DSAR | `legal_hold`, `data_subject_request` | None | `governance.legal_hold.created` / `released`, `privacy.dsar.*` | `OrgContext` / Worker | Atomic in `Immediate` tx | Exclude 3rd-party PII | P2 Target |
