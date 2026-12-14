# Background worker

The worker is a separate process from the HTTP server. Its executable opens
separate work and lease connections, configures the same five-second busy
timeout on each, initializes storage, and starts the polling loop. With a
local `file:` database, configured backup key and storage URL, it enables WAL
for streaming backups before starting.

## Lease and pass

The worker uses the `automation-worker` database lease. Acquisition succeeds
when the holder owns the lease after attempting to create or renew an expired
lease. The executable runs with a separate renewal connection; lease duration
must be at least three seconds and renewal runs at one third of the lease
duration. A failed or lost renewal interrupts that pass. The loop logs pass
errors and continues after the polling interval; shutdown attempts to release
the lease.

For a pass that acquires the lease, the runner executes these steps in order:

1. Detect overdue invoices, using default thresholds of 1, 7, 14 and 30 days.
2. Detect retention due and project budget thresholds, using default budget
   thresholds of 80, 90 and 100 percent.
3. Consume up to 200 events for notification drafts and expire stale drafts.
4. Generate due recurring invoices for up to 200 active schedules in active
   organizations with the invoices module enabled. Individual schedule
   generation failures are logged and skipped; the remaining schedules
   continue. The generator creates one invoice per call and advances one
   period in the same immediate transaction.
5. Purge organizations past the runner's 30-day grace period.
6. When storage and a backup key are present, storage is configured, and the
   backup is due, attempt an automatic backup. A backup failure is logged and
   does not itself fail the pass.
7. Attempt to write a heartbeat and return a summary. Heartbeat write errors
   are ignored by this runner.

An earlier detector, consumer, expiry, or recurring-schedule query error stops
the remainder of that pass. Per-schedule invoice generation and backup errors
are logged without stopping the pass. Detector eligibility and draft handling are detailed below;
purge contents and restore operations are described in the
[storage and backup reference](storage-and-backup.md).

## Detector eligibility and deduplication

- **Overdue invoices:** the detector processes at most 200 queued invoice IDs
   whose `next_check_day` is due. It requires an active organization, enabled
   `invoices` module, an overdue-eligible status (`approved`, `overdue`, or
   `partially_paid`), positive outstanding balance, and `meta_json` not setting
   `auto_reminders` to false. Default thresholds are 1, 7, 14 and 30 days. A
   nonempty organization `reminder_days` integer array replaces the defaults;
   source code does not sort or validate that array. Each matched threshold
   emits a system event keyed by invoice ID and threshold. The next check is
   scheduled for the nearest future threshold; when all thresholds match, the
   queue item has no next check. A changed global threshold set or a date moving
   backwards resets pending checks.
- **Retention due:** eligible invoices must belong to active organizations
   with `invoices` enabled, have an issued status, held retention with positive
   amount, and a parseable release date no later than today. The detector emits
   one system event per invoice using a permanent invoice-ID idempotency key.
- **Project budget:** when the configured threshold list changes, all projects
   are queued. Up to 200 pending projects are processed per pass. Events require
   an active project, positive contract value, active organization and enabled
   `projects` module. Spent amount is the sum of project expense minor units;
   threshold comparison is integer arithmetic against contract value. Each
   project/threshold pair has an idempotency key. A processed project is
   removed from the pending queue whether eligible or not.

## Notification draft consumer

The consumer reads only `invoice.overdue`, `retention.due`, and
`budget.threshold_crossed` events, in ascending event-ID order after its saved
cursor, with a default batch limit of 200. It creates drafts, not outbound
messages. The cursor advances to the last event read only after the batch is
processed, so a failed pass can revisit events; event-based dedupe keys and
database uniqueness prevent duplicate drafts. The consumer handles an event
by checking the current invoice/project row again, so stale events may be
discarded.

Overdue reminders require a non-void, non-draft invoice with positive balance,
a nonempty client email containing `@`, and no existing pending reminder for
that invoice. Retention events create internal-channel drafts only while the
invoice is not void and retention remains held. Budget events create a budget
alert draft from the current project and event percentages. Draft creation
silently treats insert errors as `not created`; the consumer still advances
its cursor after reading that event. A pending invoice reminder also blocks
another reminder draft for the invoice, regardless of which overdue threshold
triggered it.

Draft listing is organization-scoped and limits the requested page to 1..500.
Decision requires the current state to be `pending`, then records the supplied
decision, actor, and timestamp and emits `notification_draft.decided`.
Automated expiry is not age-based: it expires pending invoice-reminder drafts
when their linked document is void or has no positive balance. Retention and
budget drafts are not expired by this function.

## Evidence

- [Worker executable](../../../rust_api/src/bin/worker.rs),
  [lease, detector, consumer and pass implementation](../../../rust_api/src/worker/mod.rs),
   [recurring schedule processor](../../../rust_api/src/db/recurring.rs),
   [draft listing and decision handlers](../../../rust_api/src/routes/tenant.rs), and
  [configuration defaults](../../../rust_api/src/config.rs).
- The worker source contains lease and purge tests. They have not been run in
  this environment because Cargo is unavailable.