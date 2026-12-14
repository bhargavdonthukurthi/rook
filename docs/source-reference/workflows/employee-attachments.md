# Employee attachments

## Upload

An employee attachment upload requires the employees module and edit
permission, and verifies that the employee belongs to the organization. The
handler reads the first multipart field and limits its content to 5 MiB. An
absent field is rejected; the inspected handler does not explicitly reject a
present but empty field or restrict its MIME type.

When object storage is configured, the handler uploads the bytes there and
stores a key. Otherwise it stores the bytes in the attachment database row.
It then attempts to create a related employee-document record and emits an
attachment event. The related-document insert is best effort, and the upload,
database writes and event are not wrapped in one explicit transaction.

## Download and delete

Content download permits owner, admin, member, and viewer, requires the
employees module, and verifies the attachment belongs to the organization.
The response sanitizes the filename for the download header. When a storage
key exists and storage is configured, it downloads from object storage;
otherwise it reads the database blob columns. If a storage-only record is read
while storage is unconfigured, the fallback may return empty bytes rather than
the original object.

Deletion requires owner or admin. The handler attempts object deletion when
configured, deletes the attachment row, attempts to delete its related
employee-document row, and emits an event. Object and related-document deletion
errors are ignored by this handler; its response does not guarantee both
cleanups succeeded.

## Employee compliance-document linkage

There are two related paths: the multipart attachment endpoint creates a file
and best-effort `employee_documents` row, while the employee-document API can
create a compliance record and optionally link an existing attachment. The
linking path verifies attachment ownership (`owner_type=employee`, matching
employee ID) and rejects archived or deletion-started files. Listing employee
documents synchronizes unlinked active employee attachments into
`employee_documents` rows; the sync query/insert is best-effort and happens
during the list request. The employee-files UI then hides attachments already
represented by a document row.

The newer archive workflow is distinct from direct attachment deletion.
Employee-document archive is transactional. A file cannot be archived while an
active employee-document row links it; restore of a document is blocked while
its file remains archived. Permanent deletion requires archive first. A linked
document cannot be deleted while its file is active, and a file cannot be
deleted while any employee-document row still references it, including an
archived row. Therefore archive the document, archive the file, permanently
delete the archived document, then delete the archived file.

Permanent object deletion uses a retry marker: the helper checks archive state
and references, writes `deletion_started_at`, commits, deletes the object, then
deletes the database row in a second transaction. If object deletion fails,
the row remains marked in progress and a later delete retry can resume; archive
and restore are rejected during that state. Database-backed files skip object
deletion but use the same marked two-phase delete. The general attachment
handler has a simpler, non-atomic delete path that ignores object/document
cleanup errors, so the two endpoints do not provide identical guarantees.

## Evidence

- [Attachment handlers](../../../rust_api/src/routes/attachments.rs),
  [employee document persistence](../../../rust_api/src/db/employees.rs),
  [archive/delete lifecycle](../../../rust_api/src/db/employee_file_archives.rs),
  [employee attachment routes](../../../rust_api/src/routes/mod.rs), and
  [object storage](../../../rust_api/src/storage/mod.rs).
- Existing [attachment tests](../../../rust_api/tests/attachments_test.rs)
  were not run because Cargo is unavailable in this environment.