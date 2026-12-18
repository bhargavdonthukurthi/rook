# SoloHQ — Production Hardening & Deployment Runbook

This runbook separates **code-level controls** (implemented and verified in automated tests) from **infrastructure-level controls** (must be executed and verified by an operator in OCI/hosting before production cutover).

---

## 1. Control Verification Matrix

| Control | Status | Verification Scope |
| :--- | :--- | :--- |
| Immediate access-token revocation (`sid` + sargable index + `LEGACY_JWT_ALLOW_NO_SID`) | **Implemented & Tested** | `compliance_hardening_test` + `EXPLAIN QUERY PLAN` |
| PII remediation CLI (`pii_remediate --dry-run` / `--apply`) | **Implemented & Tested** | `compliance_hardening_test` against local libSQL |
| Audit 16 KiB UTF-8 payload cap & failure counter (`/ready` `audit_persist_failures`) | **Implemented & Tested** | `audit::tests` + `health_and_observability_test` |
| External checkpoint mirroring (`If-None-Match: *` + retry-mirror endpoint) | **Implemented & Tested** | `compliance_hardening_test` against local mock OCI PAR |
| Resend / Postmark / SMTP provider selection & `generate_env.py` forwarding | **Implemented & Tested** | `compliance_hardening_test` against mock Resend/Postmark |
| Centralized `client_ip_middleware` & Cloudflare `TRUSTED_PROXY_CIDRS` | **Implemented & Tested** | `compliance_hardening_test` + `client_ip::tests` |
| Production startup config & format validation | **Implemented & Tested** | `config_test` |
| Live Resend delivery with verified production domain | **Pending Operational Verification** | Operator must verify `RESEND_API_KEY` + `EMAIL_FROM_ADDRESS` |
| Live Cloudflare `CF-Connecting-IP` attribution behind `cloudflared` | **Pending Operational Verification** | Operator must verify `TRUSTED_PROXY_CIDRS` on Oracle VM |
| OCI bucket versioning, privacy, and lifecycle policies | **Pending Operational Verification** | Operator must execute Section 3 in OCI |
| Production secret provisioning & rotation | **Pending Operational Verification** | Operator must execute Section 2 in hosting env |
| Live-environment backup restoration drill | **Pending Operational Verification** | Tested locally; operator must run against staging/prod backup |

---

## 2. Cryptographic Keys: Generation, Storage & Rotation

All production keys must be **independently generated** and stored in the hosting secret manager (never committed to git, never logged, never silently auto-generated at startup).

```bash
# 1. JWT signing secret (>= 32 random bytes, hex)
openssl rand -hex 32

# 2. Fernet key generator (run twice: once for PII_ENCRYPTION_KEY, once for BACKUP_ENCRYPTION_KEY)
python3 -c "import os, base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"

# 3. Audit HMAC signing key (>= 32 random bytes, hex) + key identifier
openssl rand -hex 32
```

| Environment Variable | Consumer & Format | Startup Validation |
| :--- | :--- | :--- |
| `JWT_SECRET` | HS256 JWT signing (`>= 16` chars, non-default; recommend 64 hex chars) | Fails startup outside dev/test |
| `PII_ENCRYPTION_KEY` | Comma-separated Fernet keys (`32` urlsafe base64 bytes each; newest key first) | Fails startup outside dev/test if missing or any entry invalid |
| `BACKUP_ENCRYPTION_KEY` | Fernet key -> HKDF-SHA256 `age` X25519 identity | Fails startup if set and invalid Fernet format |
| `AUDIT_SIGNING_KEY` | HMAC-SHA256 key (`>= 32` chars) | Fails startup if set and `< 32` chars |
| `AUDIT_SIGNING_KEY_ID` | Key ID recorded in `audit_checkpoints.key_id` | String identifier (e.g. `audit-2026-12`) |

**Key Rotation & Recovery:**
- **PII_ENCRYPTION_KEY:** Prepend the new Fernet key (`NEW_KEY,OLD_KEY`), deploy, run the PII key-rotation worker until all rows re-encrypt, and **retain `OLD_KEY` until all backups encrypted under `OLD_KEY` expire**.
- **BACKUP_ENCRYPTION_KEY:** Retain old backup keys in an offline/vaulted secret archive alongside the backups they encrypted.

---

## 3. OCI Object Storage Hardening (Operator Action)

### Required IAM Policy Statements
Grant the SoloHQ service/operator principal only least-privilege access to the target compartment/bucket:
```text
Allow group solohq-ops to manage buckets in compartment <compartment-name> where target.bucket.name='<bucket-name>'
Allow dynamic-group solohq-api-par to manage objects in compartment <compartment-name> where target.bucket.name='<bucket-name>'
```
*(API/worker runtime only needs object read/write/delete via scoped PAR or instance principal; `RETENTION_RULE_CREATE` is administrative only.)*

### Verified OCI CLI Commands
1. **Verify bucket privacy is `NoPublicAccess` and enable Versioning:**
   ```bash
   oci os bucket get \
     --namespace-name <oci-namespace> \
     --name <bucket-name> \
     --query 'data.{"public-access-type":"public-access-type",versioning:versioning}'

   oci os bucket update \
     --namespace-name <oci-namespace> \
     --name <bucket-name> \
     --public-access-type NoPublicAccess \
     --versioning Enabled
   ```
2. **Configure Lifecycle Policy for Non-Current Object Versions (example: retain previous versions 90 days):**
   ```bash
   oci os object-lifecycle-policy put \
     --namespace-name <oci-namespace> \
     --bucket-name <bucket-name> \
     --items '[{
       "name": "delete-old-versions-90d",
       "action": "DELETE",
       "timeAmount": 90,
       "timeUnit": "DAYS",
       "isEnabled": true,
       "target": "previous-object-versions"
     }]'
   ```
3. **Compatibility Warning for OCI Retention Rules:**
   - **Do NOT lock irreversible OCI Retention Rules** (`oci os retention-rule create ...` with `time-rule-locked`).
   - OCI Retention Rules block **all** object overwrites and deletes (including DSAR erasure, attachment deletion, and `storage_deletion_intents` reconciliation) until the retention duration expires, and locked rules cannot be shortened or removed.
   - Only enable **unlocked** retention rules on dedicated audit-checkpoint prefixes (`*/audit-checkpoints/*`) after validating compatibility with bucket versioning and legal-hold/DSAR workflows.

---

## 4. Cutover, Remediation & Rollback Sequence

1. **Pre-Cutover Encrypted Backup:**
   Trigger a manual or scheduled backup before running any remediation or migration, and record the backup artifact location.
   *(Note: backups created prior to PII remediation still contain historical plaintext for un-remediated rows until those backups expire.)*

2. **Plaintext PII Inventory & Remediation (Before Strict Production Enforcement):**
   ```bash
   # Step 2a: Dry-run inventory (exits 0 only if 0 plaintext rows remain; never prints PII)
   DATABASE_URL="libsql://..." DATABASE_AUTH_TOKEN="..." \
     ./target/release/pii_remediate --dry-run

   # Step 2b: Apply bounded, idempotent remediation if dry-run reports > 0 rows
   DATABASE_URL="libsql://..." DATABASE_AUTH_TOKEN="..." PII_ENCRYPTION_KEY="..." \
     ./target/release/pii_remediate --apply --batch-size 100
   ```

3. **Isolated Backup Restoration Verification:**
   Restore the encrypted backup into a **blank** isolated database (`ROOK_RESTORE_DATABASE_URL`) and confirm schema + PII decryption before cutover:
   ```bash
   ROOK_RESTORE_DATABASE_URL="file:/tmp/isolated_restore.db" BACKUP_ENCRYPTION_KEY="..." \
     ./target/release/restore_backup v2 /path/to/backup.bin --confirm-empty-target
   ```

4. **Deploy API & Worker (Migrations 86–89):**
   - Migration 86 rebuilds `quote_responses` to retain revision, approval-round, receipt, and OTP evidence fields. It also deduplicates active document/quotation-family portal links by revoking older duplicates and keeping the newest active link. This is a data-changing table rebuild/deduplication, not a purely additive migration.
   - Migration 87 adds quotation commercial-stage, ownership, follow-up, withdrawal, transition-history, and internal-approval schema.
   - Migration 88 adds the additive `email_templates` table for tenant overrides and centrally controlled template metadata. No existing email data is rewritten.
   - Migration 89 creates template instances, immutable versions, purpose defaults and delivery snapshot columns. Existing Migration 88 organization overrides are migrated into organization-owned instances without deletion.
   - Before deployment, take and verify an encrypted backup. In staging, confirm that response rows are retained and review portal links that Migration 86 revokes; communicate replacement links to customers if needed. Migrations run at API startup.
   - Set `ENVIRONMENT=production`, `AUTH_COOKIE_SECURE=true`, `TRUSTED_PROXY_CIDRS`, `CORS_ORIGINS`, `FIREBASE_PROJECT_ID`, and all Section 2 keys.
   - Set `PUBLIC_APP_URL` to the canonical customer-facing frontend origin used by portal links. Configure a real outbound email provider and verified sender for OTP delivery; no customer email is sent by this acceptance review.
   - Keep `LEGACY_JWT_ALLOW_NO_SID=true` during the initial deploy so in-flight 15-minute access tokens issued before cutover do not fail mid-request.
   - Verify `startup_integration_diagnostics` in structured logs shows expected `email_provider`, `oci_storage_configured=true`, `backup_key_configured=true`, `audit_signing_configured=true`, and `pii_key_count >= 1`.

5. **Post-Deploy Smoke Tests:**
   - Login -> `GET /api/v1/auth/me` -> `200 OK`.
   - `POST /api/v1/auth/logout` -> `GET /api/v1/auth/me` with same token -> `401 Unauthorized`.
   - Create an audit checkpoint -> verify `mirror_status='mirrored'` and object exists in OCI under `{org_id}/audit-checkpoints/`.

6. **Close Legacy JWT Compatibility Window (T + 20 minutes):**
   - **Window start:** Begins at initial production deploy with `LEGACY_JWT_ALLOW_NO_SID=true` so already-issued access tokens (maximum lifetime `ACCESS_TOKEN_MINUTES`, default 15 minutes) do not fail mid-flight.
   - **Mandatory cutoff:** At `T + 20 minutes` (after `ACCESS_TOKEN_MINUTES` has elapsed), set `LEGACY_JWT_ALLOW_NO_SID=false` and restart/redeploy API instances. This flag does **not** auto-expire.
   - **Verification:** Confirm `startup_integration_diagnostics` logs `legacy_jwt_allow_no_sid=false` and verify an access token lacking `sid` receives `401 Unauthorized`.
   - **Rollback:** If an emergency rollback to a pre-`sid` binary is required, temporarily set `LEGACY_JWT_ALLOW_NO_SID=true` only for the duration of the rollback and re-disable once forward-fixed.

7. **Outbound Email Provider (Multi-Tenant + Platform), Trusted Proxy (Cloudflare Option A) & Rate Limiting:**
   - **Email Precedence & Modes:** Organizations explicitly choose `platform`, `resend` (Custom Resend), or `smtp` (Custom SMTP) in Organization Settings without silent fallback on custom provider failure. `EMAIL_FROM_ADDRESS` remains the default platform-managed sender, with global `RESEND_API_KEY` or `POSTMARK_SERVER_TOKEN` -> `dev_sandbox` (`ENVIRONMENT=development|test` only) -> `503 ServiceUnavailable`.
   - **Outbound Email Rate Limits:** Process-local per-minute limits default to `EMAIL_ORG_RATE_LIMIT_PER_MIN=10`, `EMAIL_TEST_RATE_LIMIT_PER_MIN=3`, and `EMAIL_PLATFORM_RATE_LIMIT_PER_MIN=30`. Invalid, zero, negative, or out-of-bounds overrides fail startup validation. Before horizontal scaling or significant customer growth, migrate these process-local limiters to shared persistent rate limiting and subscription-based daily/monthly quotas.
   - **Email Credential Key Separation:** Organization Resend API keys and SMTP passwords are encrypted with `PII_ENCRYPTION_KEY` (or `ROOK_PII_KEYS` key ring). `BACKUP_ENCRYPTION_KEY` is never used to seal new credentials and is retained only as a legacy decryption fallback; to re-encrypt any legacy credential onto `PII_ENCRYPTION_KEY`, re-save the credential in Organization Settings while both keys are configured.
   - **Resend Sender & Idempotency:** Verify the sending domain in Resend and set `EMAIL_FROM_ADDRESS` (or org `from_email`) to an address on that verified domain. Resend receives a deterministic `Idempotency-Key` header when `Idempotency-Key` is supplied by the caller or `draft_id` is present (Postmark does not support header-based idempotency). Confirm `startup_integration_diagnostics` logs `email_provider="resend"` and `email_from_configured=true`. Never log `RESEND_API_KEY`.
   - **Local Email Troubleshooting:** If local requests report `No outbound email provider configured`, check (a) `frontend/.env.local` sets `VITE_API_BASE_URL=http://localhost:8081` rather than hitting production from `frontend/.env.development`, (b) no empty `RESEND_API_KEY=""` shell variable shadows `rust_api/.env`, and (c) `ENVIRONMENT=development` vs `production` matches the intended path.
   - **Cloudflare Architecture (Option A):** Browser requests go directly to `https://api.nikithtechservice.com` -> Cloudflare Edge -> `cloudflared` tunnel -> `127.0.0.1:8081` -> Docker bridge -> `rust_api:8081`. Option B (Pages Function proxy) is rejected as redundant.
   - **Trusted Proxy Boundary:** Never trust broad private ranges (`172.16.0.0/12`, `10.0.0.0/8`, `0.0.0.0/0`); `validate_api_startup()` rejects IPv4 prefixes `< 24` and IPv6 prefixes `< 64` outside dev/test, and rejects `TRUST_CF_CONNECTING_IP=true` without explicit `TRUSTED_PROXY_CIDRS`. Configure `TRUSTED_PROXY_CIDRS` to the exact Docker gateway `/32` observed by the `rust_api` container (e.g. `docker network inspect <net> -f '{{(index .IPAM.Config 0).Gateway}}/32'`) plus `127.0.0.1/32,::1/128`, and bind `127.0.0.1:8081` on the host. For defense-in-depth when other containers exist on the host, configure `INGRESS_PROXY_SECRET` (`>= 16` chars) and inject `X-Origin-Proxy-Secret` at the Cloudflare/cloudflared ingress.
   - **Rate-Limit Fallback:** `rate_limit_middleware` keys by `ip:<resolved_ip>` -> `peer:<socket_ip>` -> `auth:<sha256_prefix>` -> bounded `unattributed:anon`, with `MAX_RATE_LIMIT_BUCKETS = 16384` (pruning expired entries before rejecting new overflow keys).
   - **Checkpoint Exhaustion Recovery:** If `mirror_attempts` reaches `10`, `audit_checkpoint_mirror_exhausted` is logged and `POST /api/v1/organizations/{org_id}/audit-checkpoints/{checkpoint_id}/retry-mirror` resets the checkpoint for bounded retry.

8. **Rollback Procedure:**
   - If an application regression occurs, roll back the `rust_api` and `frontend` binaries only after validating their compatibility with the migrated quotation schema. Migration 86 rebuilds response storage and revokes duplicate active links; those revoked links are not restored by rolling binaries back.
   - If schema/data rollback is required, restore the verified pre-deployment backup into a fresh target using `restore_backup` and repoint `DATABASE_URL`. Do not attempt to reverse the table rebuild or portal-link deduplication with ad hoc SQL.
