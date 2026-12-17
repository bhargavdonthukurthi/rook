# SoloHQ — Backup & Disaster Recovery Verification

## 1. Existing Backup Architecture
- **Schedule & Format (`rust_api/src/backup/mod.rs`, `streaming.rs`):** Streaming v2 (`rook-backup-v2`) NDJSON + gzip + `age` X25519 encryption (HKDF-SHA256 derived from `BACKUP_ENCRYPTION_KEY`), uploaded to `ObjectStorage` (`OCI_PAR_URL`) under `backups/{YYYY}/{MM}/`. Default retention: `BACKUP_RETENTION_DAYS=30`.
- **Restore CLI (`rust_api/src/bin/restore_backup.rs`):** `restore_backup <v1|v2> <backup-file> --confirm-empty-target` enforces empty target DB, schema compatibility, row-count manifest checks, and zero unauthenticated trailing bytes.

## 2. Recovery Verification Checklist
When restoring into an isolated staging/recovery environment:
1. Disable outbound email (`EMAIL_ENABLED=false` / unset SMTP/Resend), payment webhooks, and background worker auto-execution (`WORKER_ENABLED=false`) before starting services.
2. Restore DB via `restore_backup` into an empty database.
3. Verify `PRAGMA quick_check`, migration version (`schema_migrations` = 84), tenant row isolation, financial document totals, payroll run totals, `events` audit records, and `PiiVault` decryption (`PII_ENCRYPTION_KEY`).
4. **Deletion Reconciliation:** Before re-enabling traffic, replay any `org.deletion_requested` / completed `data_subject_requests` (erasure) recorded after the backup timestamp so erased personal data does not reappear.

## 3. Documented Recoverability Gaps
- **Object Storage Attachments:** `rust_api/src/backup/` backs up the **libSQL database** (`backup_runs`), not the external OCI object storage bucket (`attachments`, `employee_documents` files, `documents` PDFs). Object storage durability relies on OCI bucket versioning/replication outside this repository.
- **RPO / RTO:** Actual RPO/RTO depend on `BACKUP_INTERVAL_HOURS` (default 24h) and database size; measure restore timings on production-sized snapshots before publishing SLA targets.
