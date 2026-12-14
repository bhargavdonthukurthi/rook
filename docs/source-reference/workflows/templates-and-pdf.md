# Templates and document PDFs

## Templates

Template listing and reading allow owner, admin, member, viewer, and cashier
roles when at least one of the handler's document-related modules is enabled.
Create, update, delete, set-default, and restore-version handlers require owner
or admin, with additional checks depending on template kind and schema
features. UI route boundaries may be more restrictive than these API handlers.

The server allows up to 100 templates per organization, limits the serialized
schema to 64 KiB, and limits the trimmed template name to 60 bytes. A template
update supplies the current version; a mismatch or failed conditional update
returns conflict. The update increments the version and attempts to insert a
history entry and retain the latest 50 versions. In the inspected update
function those history insert and pruning results are ignored, so a successful
update does not by itself prove both history operations succeeded.

Template kinds and schema contents have different capability checks. For
example, payment-application templates require that capability, and visible
progressive totals can require projects and `milestone_billing`. The full
schema validation, defaults, category and version-restore behavior remain to
be traced individually.

## Browser rendering

The frontend document-rendering adapter loads fonts and renders a PDF spec in
a Web Worker when available. It can fall back to main-thread rendering when a
worker is unavailable or fails. One session worker renders one spec at a time;
queued work waits, and a newer request with the same `latestKey` replaces
older waiting work. Aborting a queued request removes it; aborting a running
request rejects the caller immediately, but the worker finishes that job and
the reply is discarded before the queue advances.

If the worker cannot be created, crashes, or reports an unsupported Arabic
shaper, rendering falls back to the main thread. A worker crash disables it
for the rest of the session and retries the active render once on the main
thread. An ordinary render error is returned without disabling the worker. A
non-cloneable spec falls back for that spec only. An idle worker is terminated
after five minutes. Layout, font, asset, and PDF feature-specific limits still
need a separate renderer audit.

## Upload and download

The PDF upload handler requires edit access and the document's module. It
requires nonempty multipart data and a `reference` field matching the current
document reference. It checks the reference again under an immediate
transaction after uploading the new object. A mismatch returns conflict and
attempts to remove the newly uploaded object. After the database update, it
attempts to delete the replaced object.

If storage is unavailable and a document already has a stored PDF, upload
returns service unavailable rather than replacing it. With no existing stored
PDF and unconfigured storage, the inspected path records no storage key.
Downloading requires read access, a stored key, and a PDF reference matching
the document's current reference; a stale reference returns conflict. The
general [storage reference](../technical/storage-and-backup.md) describes the
underlying storage behavior.

## Evidence

- [Template handlers](../../../rust_api/src/routes/document_templates.rs),
  [template storage and version logic](../../../rust_api/src/db/document_templates.rs),
  and [PDF handlers](../../../rust_api/src/routes/documents.rs).
- [PDF rendering adapter](../../../frontend/src/api/render-document-pdf.ts),
  [worker render client](../../../frontend/src/document-engine/render-client.ts),
    [worker client tests](../../../frontend/src/document-engine/render-client.test.ts),
    and [template editor tests](../../../frontend/src/features/documents/templates/template-editor.test.tsx).