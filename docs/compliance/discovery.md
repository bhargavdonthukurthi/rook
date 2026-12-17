# SoloHQ — Phase 0 Compliance & Security Discovery Report

> **Claims Boundary:** This document records verified technical findings in the SoloHQ repository as of 2026-12-16. Implementing technical controls does not by itself confer SOC 2, ISO 27001, GDPR, or statutory tax/payroll certification.

## 1. Current Architecture Summary

- **Backend:** Rust (`rust_api/`, Edition 2024, Axum `0.8.9`, Tokio `1.54.1`, `libsql = "0.10.0"` with `replication` feature).
- **Database Modes (`rust_api/src/db/mod.rs:321–449`):** Local SQLite (`new_local`), embedded replica (`new_remote_replica` with `read_your_writes(true)`, 120s sync interval, `busy_timeout(5s)`), and direct remote (`new_remote`). Latest migration is **81** (`rust_api/src/migrations/mod.rs:3751`).
- **Frontend:** React 19 (`frontend/`), TypeScript `5.9.3`, Vite `8.4.2`, TanStack Query `5.108.7`, governed by `STRICT_FEATURE_DIRS` in `frontend/eslint/policy.mjs`.
- **Auth:** Hybrid HttpOnly rotating refresh cookies (`__Secure-solohq_refresh`, `SameSite=Lax`, `Path=/api/v1/auth`) + in-memory HS256 JWTs (`access_token_minutes = 15`) with `token_version` and family-based reuse detection (`rust_api/src/auth.rs`).

## 2. Existing Reusable Controls

| Area | Existing Implementation | Location |
| :--- | :--- | :--- |
| Tenant & Role Guard | `OrgContext` (`FromRequestParts`), `OrgContextCache`, `require_manage/edit/counter/read`, `require_module` | `rust_api/src/auth.rs:1551–2214` |
| Child Scoping | `db::verify_child` with explicit allowlist | `rust_api/src/db/mod.rs:57–135` |
| Trusted IP Extraction | `ClientIp`, `extract_client_ip_with_trusted` (`TRUSTED_PROXY_CIDRS` + loopback) | `rust_api/src/client_ip.rs:85–139` |
| Request Correlation | `SetRequestIdLayer` / `PropagateRequestIdLayer` (`x-request-id` UUID) | `rust_api/src/main.rs:149–175` |
| Log Redaction | `is_exportable_field` strips secrets, tokens, PII, `ip_address`, `user_agent` from Axiom | `rust_api/src/observability.rs:131–163` |
| Atomic UoW | `UnitOfWork` (`TransactionBehavior::Immediate`) emits events in-tx | `rust_api/src/db/uow.rs:73–168` |
| PII Encryption | `PiiVault` (multi-key Fernet `Vec<Fernet>`, `mask_text`, `shape_employee`) | `rust_api/src/db/pii.rs:7–183` |
| Encrypted Backups | Streaming v2 `ndjson.gz.age` (HKDF-SHA256 + `age`) + `restore_backup` CLI | `rust_api/src/backup/mod.rs`, `streaming.rs`, `bin/restore_backup.rs` |
| Org Deletion Purge | 30-day grace period, DB + object storage purge, `every_tenant_table_has_an_explicit_purge_policy` | `rust_api/src/db/tenant.rs:722–888`, `worker/mod.rs:1036–1198, 1419–1495` |
| Financial Locks | `issued_invoice_changes` locks issued invoice fields; `is_period_locked_by_payroll` locks timesheets | `rust_api/src/db/documents.rs:1243+`, `2745` |

## 3. Confirmed Vulnerabilities & Compliance Gaps

### P0 — Critical Security & Integrity Risks
1. **Audit attribution missing (`rust_api/src/db/events.rs:34–83`):** `events` has `ip_address` and `user_agent` columns (Migration 6) and `export_events` (`db/exports.rs:3289`) queries `ip_address`, but `emit_event_full` never inserts `ip_address` or `user_agent`, and `events` lacks `request_id`, `correlation_id`, `actor_type`, `session_id`, `source`, `category`, `outcome`, `changes_json`, and `schema_version`.
2. **Naive `X-Forwarded-For` leftmost parsing (`rust_api/src/client_ip.rs:107–116`):** Takes `raw.split(',').next()` (leftmost IP) instead of walking right-to-left from the trust boundary, and has no header-length bounds.
3. **No retry-whole-closure helper for `UnitOfWork` (`rust_api/src/db/uow.rs:119–127`):** `UnitOfWork::commit` does not retry transient `SQLITE_BUSY` / locked errors with a fresh transaction, whereas `auth::rotate_refresh_token` (`auth.rs:1053–1094`) does.
4. **PII plaintext fallback (`rust_api/src/db/pii.rs:51–56`, `config.rs:270–298`):** If `PII_ENCRYPTION_KEY` is unset outside tests, `PiiVault::is_enabled()` is `false` and `save_employee` falls back to plaintext columns without failing startup or writes.
5. **Missing session forensics & user session management (`migrations/mod.rs:253–290`, `auth.rs:321–331`):** `auth_sessions` lacks IP, User-Agent, and device label; `Claims` lacks `sid` (logical `family_id`); users cannot list active sessions or revoke other sessions.

### P1 — High-Value Compliance Foundation
6. **No structured before/after diffs (`events.payload_json`):** 242 `emit_event` call sites emit ad-hoc JSON without standardized redacted `before`/`after` field diffs.
7. **No server-side paginated/filtered audit API (`db/analytics.rs:754–799`):** `list_events` caps at `LIMIT 500` without cursor pagination, outcome/category/resource filtering, or diff inspection.
8. **No PII key-versioning or rotation worker (`db/pii.rs`):** Multi-key decryption exists, but there is no key-ID metadata or bounded optimistic-concurrency rotation job.
9. **No versioned legal documents, acceptances, or consent history:** Neither backend tables nor frontend UI exist for ToS/Privacy/DPA acceptance or purpose-specific consent.

### P2 — Advanced Governance
10. **No retention policies or legal holds (`worker/mod.rs:1036–1198`):** Org purge deletes all tenant rows after 30 days without checking legal holds or preserving mandatory financial/audit records.
11. **No DSAR workflow (access/export/erasure):** Org-level export exists, but no subject-scoped verified request workflow, expiring restricted export, or financial-safe anonymization.
12. **No tamper-evident audit checkpoints:** `events` has no periodic signed batch checkpoints.
13. **Backup restore verification lacks compliance-invariant & deletion-reconciliation coverage:** `storage_test.rs` tests backup/restore mechanics, but lacks a formal restore runbook covering disabled integrations, deletion-request reconciliation, and object-storage attachment coverage documentation.

### P3 — Deferred Statutory Integrations
14. **Regional statutory modules (UAE VAT/WPS, India GST/TDS, Saudi ZATCA):** Deferred until explicitly approved after regulatory verification.

## 4. Proposed Schema Changes & Migration Risks
- **Migration 82 (P0):** Additive `ALTER TABLE` on `events` (with `legacy_unknown` / `legacy` / `unknown` / `schema_version=0` defaults to preserve historical accuracy) and `auth_sessions`, plus composite indexes on `events`. Low lock risk (metadata-only `ALTER TABLE ADD COLUMN` in SQLite/libSQL; index creation is bounded by table size).
- **Migration 83 (P1):** New tables `legal_documents` (non-null `locale`, `jurisdiction` to prevent SQLite NULL uniqueness bypass), `legal_acceptances`, `consent_records`.
- **Migration 84 (P2):** New tables `retention_policies`, `legal_holds`, `data_subject_requests`, `audit_checkpoints`, `storage_deletion_intents`.

## 5. Implementation Roadmap
1. **P0:** Audit context & `client_ip` hardening, Migration 82, `db::tx::run_immediate_tx`, critical mutation audit coverage, session metadata & `/api/v1/auth/sessions*` + Account Security UI, fail-closed `PiiVault` + plaintext inventory, backup restore verification.
2. **P1:** Migration 83, PII key-ID envelope & optimistic-concurrency rotation, Legal & Consent API, cursor-paginated Audit Trail API, Compliance Centre V1 UI.
3. **P2:** Migration 84, retention dry-run worker + legal holds + org purge reconciliation, DSAR export/erasure workflow, signed `audit_checkpoints`, Compliance Centre P2 UI, full `docs/compliance/` suite.
