# Offline sync: spike and recommendation

Status: proposal for Gemini (Flutter owner) to review. No code yet. Source requirement: `ARCHITECTURE.md` §11, "Offline".

## Problem

Field crews work with poor or no signal. Today every action is an HTTP call, so logging an expense or attaching a site photo fails on site and is lost unless the person retries later.

## Scope: append-only first

Start with the entities that are **created, never edited by two people at once**:

| Entity | Why it fits | Server endpoint |
| :--- | :--- | :--- |
| Project expense | a log line; new rows only | `POST .../projects/{id}/expenses` |
| Site photo / attachment | a file with a timestamp; new rows only | `POST .../employees/{id}/attachments` today; a project attachment endpoint is needed |

**Stay online-only:** invoices, quotes, payments, anything that changes money totals or statuses. Their rules (lifecycle, money lock) need the server's view, and two people editing offline would produce conflicts with financial meaning.

## Design

1. **Local outbox** (a small SQLite table or `sqflite`/`drift` store): `id` (client-generated UUID), `entity`, `org_id`, `payload_json`, `file_path` (for photos), `created_at`, `attempts`, `last_error`, `state` (`pending`, `sent`, `failed`).
2. **Write path:** the screen saves to the outbox and shows the item immediately with a "waiting to sync" badge; it does not wait for the network.
3. **Sync loop:** on app start, on connectivity change and every few minutes while the app is open, send pending items oldest-first, one at a time, with exponential backoff. A network error keeps the item pending; a `4xx` marks it `failed` with the server's message so the user can fix or discard it.
4. **Duplicates:** send every create with an `Idempotency-Key` header equal to the item's UUID. The server already stores and replays the first response (Phase 11), so a retry after a timeout never creates a second expense.
5. **Ordering and references:** an outbox item may refer only to ids the server already knows (an existing project). Creating a *new project* offline is out of scope.
6. **Photos:** compress on capture (longest side about 1600 px), store under the app's documents directory, upload as multipart when online, delete the local file after a successful send. The server already caps attachment size (`MAX_ATTACHMENT_BYTES`, 5 MB).
7. **Conflicts:** none for create-only entities. If an expense is later edited, send `expected_updated_at` (the server returns 409 when stale) and ask the user; do not merge silently.
8. **Visibility:** a "Sync" status row in Settings (pending count, last success, failed items with retry/discard) so nothing is lost silently.
9. **Security:** the outbox holds business data on the device; clear it on sign-out and never store tokens in it.

## Server work needed (small, Claude)

- A project-level attachment endpoint (today attachments hang off employees).
- `Idempotency-Key` already works for human clients on any org-scoped POST, **but the server keeps keys for only 2 days** (`_RETENTION` in `app/idempotency.py`). An item retried after that could be created twice, so either raise the retention to cover the longest allowed offline period (say 14 days) or make the client warn and ask before sending items older than 48 hours.

## Questions for the team

- Which devices matter (Android only, or iOS and web too)? Flutter web needs IndexedDB-backed storage (`drift` with web support) rather than files.
- Is a photo without a project acceptable (a "general" site photo)?
- How long may an item stay pending before we warn the user (suggested: 24 hours)?

## Recommended first milestone

Expenses only, text fields, outbox + idempotent retry + status row. Add photos once that is proven on a real device with airplane mode.
