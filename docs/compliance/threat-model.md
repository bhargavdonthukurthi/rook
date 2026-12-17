# SoloHQ — Security & Compliance Threat Model

## 1. Assets Protected
- **Credentials & Sessions:** Refresh tokens (`auth_sessions.token_hash`), JWT signing key (`JWT_SECRET`), API keys (`api_keys`), active session families.
- **Restricted PII:** Employee `salary`, `national_id`, `passport_number`, `date_of_birth`, and bank details (`account_number`, `ifsc_code`, `upi_id`, `iban`) sealed in `PiiVault`.
- **Financial & Payroll Integrity:** Issued invoices, credit notes, payment allocations, payroll runs, and sequential document numbers.
- **Audit & Compliance Evidence:** `events` audit trail, `legal_acceptances`, `consent_records`, `legal_holds`, `data_subject_requests`, and backups.

## 2. Key Threats & Mitigations

| Threat | Current Risk | Mitigation | Residual Risk / Boundary |
| :--- | :--- | :--- | :--- |
| **IP spoofing via `X-Forwarded-For`** | `client_ip.rs` previously picked leftmost IP | Parse right-to-left from trusted proxy boundary (`TRUSTED_PROXY_CIDRS` / loopback); bound header sizes; ignore `X-Real-IP` | Relies on accurate `TRUSTED_PROXY_CIDRS` ops configuration |
| **Forged `x-request-id` collisions** | Client header accepted without strict validation in audit | Validate UUID format in `AuditContext`; generate fresh server UUID if absent/invalid | None |
| **Silent audit loss on critical writes** | Separate/best-effort writes or missing transaction retries | Mandatory `AuditEvent` written in same `TransactionBehavior::Immediate` tx; bounded retry on fresh tx for idempotent ops | Non-idempotent closures must not auto-retry |
| **PII plaintext exposure** | Missing `PII_ENCRYPTION_KEY` falls back to plaintext | Fail closed in production startup and `PiiVault::seal`/`open`; add plaintext inventory & remediation | Key rotation requires operator key retention until backups expire |
| **Concurrent refresh vs revocation race** | Revoked family could race with rotation | Atomic `Immediate` tx revocation check + family-level metadata + `sid` claim in JWT | Issued 15m access tokens remain valid until `exp` unless `token_version` is bumped |
| **Duplicate legal versions via SQLite NULL** | `UNIQUE` with nullable `locale`/`jurisdiction` allows duplicates | `NOT NULL` defaults (`'en'`, `'global'`) on `legal_documents` | None |
| **Legal hold vs deletion worker race** | Pre-tx hold check can be beaten by concurrent hold creation | Re-check active `legal_holds` inside the final `Immediate` deletion tx; intent+reconcile for object storage | External object storage cannot participate in SQLite 2PC |
| **DB administrator tampering with `events`** | App-level append-only does not stop direct DB access | P2 periodic signed `audit_checkpoints` (SHA-256 + `AUDIT_SIGNING_KEY`) | Without external immutable storage, a DB admin with both DB and signing key could forge checkpoints |
