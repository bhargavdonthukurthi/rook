# Document draft recovery

## Scope and persistence

The document editor stores recoverable quote or invoice drafts in browser
local storage when available. The versioned key and envelope include user ID,
organization ID, kind, existing document ID or `new`, and an optional linked
workflow source. The draft must match the scoped organization, kind, and
document ID. The store checks that the session context is current before
reading, writing, or clearing.

The editor schedules a local save 600 ms after changes when dirty, not pending,
and still active. Invalid incomplete input can remain in the live form without
being persisted. A storage failure produces a warning; the UI still allows a
server save. Local drafts can contain document data and should be treated as
sensitive browser data. The store's identity guard prevents an inactive
editor from accessing them; it does not itself prove old local-storage entries
are erased on logout or closing the editor.

## Recovery and server save

Loading returns `ready` when the saved base timestamp matches the server
timestamp, `stale` when it differs, or `missing`, `corrupt`, `unavailable`,
or `inactive` for other conditions. A successful server save causes the
editor to adopt the saved record and attempt to clear the previous local draft;
a failure to clear is reported separately. Saving, status change, and PDF
creation/upload can fail at different stages, so the editor can retain a
server-saved document while offering a retry for an unfinished later step.

This reference covers the document editor's `DraftStore`, not every local or
session-storage use in the application.

## Evidence

- [Draft store](../../../frontend/src/domain/draft-store.ts),
  [document editor](../../../frontend/src/features/documents/document-editor.tsx),
  [session identity checks](../../../frontend/src/auth/session.ts), and
  [editor recovery tests](../../../frontend/src/features/documents/editor-restore.test.tsx).