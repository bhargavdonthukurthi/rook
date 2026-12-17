# SoloHQ — Compliance Control Matrix

> **Disclaimer:** Technical controls in this repository do not by themselves establish SOC 2, ISO 27001, GDPR, or statutory tax/payroll compliance. Organizational policies, legal review, access reviews, and external audits are required.

| Control Objective | Technical Implementation | Evidence / Code Location | Status | Organizational / Legal Prerequisite |
| :--- | :--- | :--- | :--- | :--- |
| Tenant isolation & RBAC | `OrgContext`, `verify_child`, `Tenancy Matrix` | `rust_api/src/auth.rs`, `tests/tenancy_matrix_test.rs` | Implemented and verified | Periodic access reviews |
| Structured transactional audit trail | `AuditContext`, `AuditChanges`, `run_immediate_tx`, Migration 82 | `rust_api/src/audit/mod.rs`, `tests/compliance_p0_test.rs` | Implemented and verified | Log retention & SIEM review policy |
| Audit tamper-evidence checkpoints | Periodic SHA-256 + HMAC-SHA256 `audit_checkpoints` | `rust_api/src/db/governance.rs`, `tests/compliance_p2_test.rs` | Implemented (same-DB storage) | External WORM archive for strong non-repudiation |
| Session forensics & revocation | Logical family metadata, `sid` JWT claim, `/auth/sessions*` + UI | `rust_api/src/auth.rs`, `account-security-section.tsx` | Implemented and verified | Incident response runbook |
| PII encryption & rotation | Fail-closed `PiiVault`, plaintext remediation, key-ID rotation | `rust_api/src/db/pii.rs`, `tests/compliance_p1_test.rs` | Implemented and verified | Key custody & retirement SOP |
| Legal documents & consent | Immutable `legal_documents`, append-only acceptances & consents | `rust_api/src/db/compliance.rs`, `tests/compliance_p1_test.rs` | Implemented and verified | Legal counsel drafting & approval |
| Retention & legal holds | `retention_policies` (dry-run), transactional `legal_holds` | `rust_api/src/db/governance.rs`, `worker/mod.rs` | Implemented (auto-delete disabled) | Legal sign-off on retention schedules |
| Data-subject requests (DSAR) | State machine, scoped export, financial-safe erasure | `rust_api/src/db/governance.rs`, `tests/compliance_p2_test.rs` | Implemented and verified | Identity verification SOP |
| Encrypted backups & restore | Streaming v2 `age` backups + `restore_backup` CLI | `rust_api/src/backup/`, `tests/storage_test.rs` | Implemented and verified (DB only) | Scheduled restore drills & OCI bucket versioning |
| Statutory e-invoicing / payroll (P3) | Deferred | — | Not implemented (P3) | Regulatory accreditation & legal review |
