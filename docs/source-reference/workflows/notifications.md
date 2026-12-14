# Notification drafts

## Generation and review

The worker consumes `invoice.overdue`, `retention.due`, and
`budget.threshold_crossed` events and can create notification drafts for
review. The worker pass and default thresholds are described in the
[background worker reference](../technical/worker.md). These drafts are not
automatically sent by the inspected consumer.

Owner, admin, and member may list drafts; the handler defaults to `pending` and
the database clamps the requested limit to 1-500. Owner and admin may approve
or dismiss. The UI also requires one of its listed notification-related
modules before loading the page; the inspected list and decision handlers do
not explicitly check a module.

## Decide and optionally send

Only a pending draft can be decided. Approval defaults to recording approval
without sending; `send_email: true` requests an email and requires a recipient
that passes the handler's preliminary check. The shared email sender performs
its own validation and provider selection. Dismissal records `dismissed`.
Decisions record the user and time and emit a decision event.

For approve-and-send, the provider send occurs before the draft is marked
approved. A send or subsequent decision failure can leave an uncertain outcome;
the inspected path does not establish an atomic, exactly-once send. The route
checks `pending` before sending, then the database decision path separately
reads `pending` and updates by draft ID without a conditional status predicate
or transaction. Two concurrent approvals can both send before either records
the decision; a race can also overwrite the final decision state. Delivery
rows include the draft ID but are inserted after provider success and are not
used to enforce idempotency. The worker also expires pending invoice reminders
whose linked document is void or has no remaining balance. Detector eligibility
is documented in the worker reference; simultaneous decision behavior remains
a concurrency risk.

## Evidence

- [Notification routes](../../../rust_api/src/routes/tenant.rs),
  [decision logic](../../../rust_api/src/db/automation.rs),
  [worker consumer](../../../rust_api/src/worker/mod.rs), and
  [email sender](../../../rust_api/src/email/mod.rs).
- [Notification UI](../../../frontend/src/features/notifications/notifications-page.tsx)
  and [settings adapter](../../../frontend/src/api/settings.ts).