# SoloHQ — Known Limitations, Key Requirements & Residual Risks

## 1. Resolved vs Remaining Limitations

### Resolved in Post-Closure Hardening
- **Immediate Access-Token Revocation (Implemented & Tested):** Access tokens carry `sid` (the session `family_id`). `verify_jwt_user` performs a sargable indexed lookup on `auth_sessions(user_id, family_id, revoked_at, expires_at)` using `idx_auth_sessions_user_family_active`, immediately returning `401` on logout, `DELETE /sessions/{id}`, `revoke-others`, refresh-token reuse detection, and `token_version` bumps. Legacy JWTs without `sid` are governed by `LEGACY_JWT_ALLOW_NO_SID` (default `true` for a bounded rollout window; set `false` after 15 minutes post-deploy).
- **Audit `changes_json` 16 KiB UTF-8 Cap (Implemented & Tested):** `diff_json_fields` enforces the 16 KiB UTF-8 limit against the complete serialized `AuditChanges` payload, including single-field, multi-byte Unicode, oversized field-name, and deeply nested payloads.
- **Audit Persistence Failure Observability (Implemented & Tested):** Best-effort `auth.*` audit write failures in `routes/auth.rs` emit sanitized structured `tracing::warn!("audit_persist_failed")` events and increment `AUDIT_PERSIST_FAILURES` (`audit_persist_failure_count()`), exposed on `GET /ready` (`audit_persist_failures`) while preserving consistent auth HTTP responses.
- **External Audit Checkpoint Mirroring (Implemented & Tested):** `mirror_audit_checkpoints` asynchronously mirrors `audit_checkpoints` to OCI Object Storage using conditional creation (`If-None-Match: *`), deterministic keys (`{org_id}/audit-checkpoints/cp-{id}-v{canonical_version}.json`), SHA-256 verification (`mirror_sha256`), bounded worker retries (`mirror_attempts < 10`), exhaustion error logging (`audit_checkpoint_mirror_exhausted`), and an authorized `POST /api/v1/organizations/{org_id}/audit-checkpoints/{checkpoint_id}/retry-mirror` recovery endpoint. The database remains authoritative.

### Accepted Residual Risks & Infrastructure Prerequisites
1. **HMAC Audit Checkpoints (Symmetric Integrity Authentication):** `audit_checkpoints` use deterministic canonical JSON + SHA-256 + **HMAC-SHA256** (`AUDIT_SIGNING_KEY`). This provides symmetric integrity authentication verifiable by holders of `AUDIT_SIGNING_KEY`, not independently verifiable asymmetric digital signatures.
2. **OCI Object-Storage Recovery (Infra Prerequisite):** `rust_api/src/backup/` backs up the **libSQL database** (`backup_runs`), not external OCI Object Storage blobs (`attachments`, `employee_documents`, `documents` PDFs). OCI bucket versioning and lifecycle policies must be enabled operationally per [deployment-runbook.md](./deployment-runbook.md).
3. **Historical Backup Plaintext Exposure:** Remediating plaintext employee PII via `pii_remediate --apply` encrypts live database rows; previously generated database backups and Turso point-in-time snapshots taken before remediation still retain historical plaintext until those backups expire under retention.
4. **Cloudflare Header Trust:** `CF-Connecting-IP` is trusted when `TRUSTED_PROXY_CIDRS` or loopback matches; set `TRUST_CF_CONNECTING_IP=false` if deployed behind non-Cloudflare proxies.
5. **Auto-Deletion Disabled & P3 Deferred:** Retention automated deletion remains **disabled by default** (`dry-run` only). **P3** regional statutory integrations (UAE, India, Saudi Arabia) remain **deferred**.

## 2. Production Cryptographic Key Requirements
See [deployment-runbook.md](./deployment-runbook.md) for generation, validation, storage, and rotation procedures.
