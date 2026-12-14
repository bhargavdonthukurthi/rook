# Document imports

## Upload and extraction

An editor can create a document import job with a multipart upload and kind
`invoice` or `quote`; invoice is the handler's default. The server requires
edit access and the matching document module. It rejects missing or empty
files, uploads exceeding 10 MiB, and unsupported types. The handler's error
lists PDF, XLSX, CSV, PNG, JPEG, and WEBP. The router also has a 10 MiB default
body limit, which applies to the multipart request as a whole.

The handler sanitizes the source name, uploads the bytes to object storage,
creates a job, starts an in-process task, and returns `202 Accepted`. The task
marks the job processing, uses the configured Gemini extractor for eligible
non-CSV media or a deterministic extraction path otherwise, and records ready
or failed status. The source object is uploaded before the job row is created;
if job creation fails, the import path does not delete the already-uploaded
object. Extraction failure also leaves the object in storage. Extracted data
should be reviewed; extraction details and provider failure modes are not
fully audited here.

## Format-specific parsing

The normal editor UI handles `.xlsx` and `.csv` locally before creating a
server job. It parses spreadsheets in a browser worker, builds custom-table
sections, and previews computed subtotals using the selected currency. A user
can mark the first row as headers and change currency to recalculate the
reconciliation. These spreadsheet drafts are saved through the normal document
endpoint, not recorded as `document_import_jobs`.

The server import endpoint also accepts files when called directly. Supported
extensions are PDF, XLSX, CSV, PNG, JPG/JPEG, and WEBP; a supported MIME type
can also admit an otherwise unknown extension. The route checks extension or
declared MIME, not file magic bytes. CSV deterministic parsing requires UTF-8,
a header and at least one nonblank data row; it parses comma-separated cells
with quotes on each physical line, pads shorter rows to the maximum width, and
recognizes `amount`, `total`, `total amount`, `net amount`, `net total`, or
`line total` as an amount column. Quoted newlines are not assembled across
physical lines by this parser.

For a server job, PDFs/images are sent to Gemini only when the configured
extractor is available and the media type canonicalizes to PDF or image. XLSX
and non-AI fallback jobs return staging metadata (`awaiting_extractor`) with
no parsed table. Gemini requests use a fixed extraction prompt and JSON schema,
temperature zero, and a 60-second timeout. The prompt asks for ordered tables,
uniform row widths, merged-cell markers, amount-column index, hints and a
reported pre-tax total. Normalization drops malformed/empty tables, trims and
pads cells to header width, infers the amount column from the header when
needed, and keeps only a normalized three-letter currency code. It creates
custom-table payloads and compares the reported total with the table subtotal
computed using the supplied currency exponent. This is a reconciliation hint,
not an automatic correction; the editor remains the review point.

## Monitor and recover

Users with `can_read` can list jobs, read a job, or subscribe to import events
for their organization. The server-sent event stream sends `connected`,
`import_job`, and in some lag cases `resync`; a job-filtered subscription also
receives an initial database snapshot. Events are carried by the API
process's broadcast channel. This does not establish cross-process delivery.

The API starts a stale-job sweep at startup and repeats it every 120 seconds.
Jobs left queued or processing for more than ten minutes are marked failed
with an instruction to upload again. A failed import cannot be committed.
Extraction runs in the API process, not the separate automation worker. The
database status can survive an API restart, but the in-memory task and
broadcast channel do not; the stale sweep marks abandoned work failed. The
standalone dialog tries SSE plus polling for up to 90 seconds; if no terminal
status arrives, the user may check again or continue when a shared watcher is
available.

## Commit a draft

The commit endpoint requires edit permission. It accepts an optional JSON
object of overrides, merges them into the parsed payload, and unconditionally
sets document status to `draft`. The endpoint checks the resulting document
module and creates the document and marks the job committed in an immediate
transaction. It returns `201` with the job and document.

An already-committed job returns conflict; queued or processing jobs also
return conflict, and failed jobs return an unprocessable error. This commit
status check is separate from the client-generated idempotency header; do not
assume an identical replay response.
Commit merges overrides at the top level, then forces `status = draft` even
if parsed data or overrides requested another status. The document save and
job transition to committed occur in the same immediate transaction. The
import source object is not automatically deleted by this commit path. The
import module has no per-job source deletion path for failed, stale, or
committed jobs; any later removal depends on external object lifecycle or
organization-purge behavior, not this workflow.

## Evidence

- [Import routes and commit](../../../rust_api/src/routes/document_imports.rs),
  [job processing and stale sweep](../../../rust_api/src/db/document_imports.rs),
  [API startup](../../../rust_api/src/main.rs), and
  [event channel](../../../rust_api/src/state.rs).
- [Frontend import adapter](../../../frontend/src/api/document-imports.ts) and
  [browser import dialog](../../../frontend/src/features/documents/draft-import-dialog.tsx),
  [spreadsheet parser](../../../frontend/src/import-engine/), and
  [import dialog tests](../../../frontend/src/features/documents/draft-import-dialog.test.tsx).