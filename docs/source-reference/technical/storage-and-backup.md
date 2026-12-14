# Storage, backup, and purge

## Object storage

`ObjectStorage` treats a nonempty HTTP or HTTPS base URL as configured. It
constructs object URLs by encoding path segments and uses an HTTP client with
a 60-second default timeout. The streamed file upload has a one-hour timeout.

Configuration absence is handled differently by operation:

| Operation | Unconfigured storage |
| --- | --- |
| In-memory byte `upload` | Returns success without uploading |
| Streamed `upload_file` | Returns service unavailable |
| `download` | Returns service unavailable |
| `delete` | Returns success without deleting |

When configured, upload requires an HTTP success response. Download maps
storage 404 to a not-found error. Delete accepts success or 404. Callers may
perform additional checks; absence of storage must not be assumed to have the
same behavior in every feature.

## Automatic backup

The worker attempts an automatic backup only when storage is configured, a
backup key is present, and the interval since the latest successful backup
has elapsed. It writes a compressed, encrypted streaming backup to a temporary
file, uploads it under a dated backup key, records the run and row counts, and
then attempts retention pruning. Backup creation and upload failures are
recorded when possible. A failed expired-object deletion leaves its backup
record unmarked for deletion so a later pass can retry.

Streaming backups use format `rook-backup-v2`: rows are exported in batches of
200 from a read transaction, with a JSON-lines header/table/row/count/manifest
sequence, gzip compression, and age encryption. The existing backup key is
URL-safe-base64 decoded, required to be 32 bytes, then HKDF-derived into the
age identity. `schema_migrations`, worker leases/queues/state, rebuildable
customer-account summaries, idempotency keys, OTPs, and OAuth codes are omitted.
The legacy `rook-backup-v1` format is gzip-compressed JSON encrypted with
Fernet.

## Restore

The `restore_backup` executable requires exactly a `v1|v2` selector, backup
file, and `--confirm-empty-target`. The target URL must be `file:`,
`libsql://`, or `https://`; remote targets additionally require
`ROOK_RESTORE_AUTH_TOKEN`. `BACKUP_ENCRYPTION_KEY` is required. The executable
refuses any target that already has a non-system table, runs migrations on the
blank target, then calls the matching restore function.

Both restore functions also require every existing target table (except
`schema_migrations`) to contain no rows. They run in an immediate transaction
with deferred foreign keys. A backup with a schema version newer than the
target is rejected. V2 validates the format header, allowed table names,
columns, record order, row lengths, per-table counts, final manifest, and
trailing data before commit. V1 validates the legacy format, table shapes,
columns, row types, and blob representation before commit. V2 preserves blob
bytes using base64 in its stream; legacy JSON supports byte arrays and maps
string blob values to their UTF-8 bytes.

The executable checks that the database has no tables before applying current
migrations; restore itself checks that the migrated tables are empty. This is
destructive in effect to the target's logical state if used on a populated
database, so target selection and an isolated restore rehearsal remain
operational prerequisites. These source facts are not a production restore
runbook, and no restore drill was run in this audit.

## Organization purge

After the deletion grace period, the worker claims an organization by setting
`purge_started_at`, discovers referenced object keys, and checks that keys
belong to allowed tenant prefixes without dot path segments. If storage is
unconfigured but referenced objects or relevant URLs exist, the purge fails.
Configured storage objects are deleted before the database deletion
transaction. The transaction then removes listed tenant rows and the
organization, and clears matching default-organization references on users.

Restore is rejected once purge has started. Object deletion and database
deletion do not form one atomic transaction; a failure can therefore leave a
partially completed purge requiring a later retry.

Object keys are collected from `storage_key` on documents, attachments,
letters, payment applications, and document import jobs. URL-derived keys are
collected from organization logo/stamp/signature/letterhead URLs, employee
reimbursement receipt URLs, and employee document file URLs. Each key must
start with `{org_id}/` or `orgs/{org_id}/` and may not contain `.` or `..`
path segments. The storage client is then asked to delete each key before the
database transaction begins.

The explicit tenant deletion list covers: organization modules/members;
clients, projects, milestones, expenses, contracts/items/change orders and
invoice line sources; documents, payments, letters, applications, follow-ups,
imports, share links, email deliveries, online payment sessions, payment
allocations, quote responses and recurring schedules; templates, template
versions and client defaults; attachments, tax rates and notification drafts;
customer-account summaries/dirty markers, items, stock movements, account
entries/reference reservations, goods ledger entries, price lists/items, day
closes, POS shifts, purchases and suppliers; employees, compensation and
components, timesheets, advances, loans, reimbursements, employee ledger,
payroll runs, payslips, assignments, employee documents, departments, pay
groups, pay-rate rules, leaves and invites; plus API keys, idempotency keys and
events. Project milestones and expenses are deleted by project subqueries
before this list. Afterward, `users.default_org_id` is nulled and the
organization row is deleted. This is an explicit application list, not a
claim that every possible tenant-owned schema row is covered by foreign-key
cascades.

## Evidence

- [Object storage](../../../rust_api/src/storage/mod.rs),
  [worker purge and backup scheduling](../../../rust_api/src/worker/mod.rs),
  [backup runner and retention](../../../rust_api/src/backup/mod.rs), and
  [streaming backup and restore](../../../rust_api/src/backup/streaming.rs),
  [restore executable](../../../rust_api/src/bin/restore_backup.rs).
- Existing [storage tests](../../../rust_api/tests/storage_test.rs) have not
  been executed in this environment because Cargo is unavailable.