# Letters

## Compose and save

The letters feature has generator and history views. It prepares a letter
specification in the browser, renders a PDF through the shared document
renderer, and submits multipart metadata plus the PDF to the letters API.
The API requires the letters module and edit permission. A letter payload may
belong to an employee or a client, but not both; optional `body_html` is
limited to 64 KiB. Creation requires metadata and nonempty PDF bytes. The
stored metadata includes letter type, issue date, subject, signatory, details,
template identifiers/version/name, and body HTML.

When object storage is configured, the PDF is uploaded under an organization
letter key. When storage is not configured, the inspected create path stores no
PDF key, although the database letter record still stores metadata and body
HTML. For an employee letter, the handler attempts to create a related
attachment row, but ignores that insert's result.

The employee-facing history/list read is available to backend `can_read`
roles with the letters module. Getting a record or PDF also uses `can_read`.
Updating and deleting use manager access; update requires metadata but the PDF
file is optional, and keeps the previous key when no new stored key is created.
Delete commits the record deletion before best-effort object deletion.

## Rendering and template data

The browser produces the PDF and may use organization branding and templates.
The saved record also retains HTML and template version metadata. Template
bridge capability gates depend on letter type and schema; roster-based letters
may access employee PII. The full letter-type catalog, available fields,
PII reveal requirements, and each template bridge are not yet exhaustively
documented. See the [template/PDF reference](templates-and-pdf.md) for shared
rendering behavior.

## Evidence

- [Letter handlers](../../../rust_api/src/routes/letters.rs),
  [route registration](../../../rust_api/src/routes/mod.rs),
  [letters adapter](../../../frontend/src/api/letters.ts),
  [letter generator/history UI](../../../frontend/src/features/letters/letters-page.tsx),
  [compose UI](../../../frontend/src/features/letters/compose/compose-page.tsx),
  and [template bridge](../../../frontend/src/features/letters/template-bridge.ts).
- Existing [letters UI tests](../../../frontend/src/features/letters/letters.test.tsx)
  and [compose role tests](../../../frontend/src/features/letters/compose/compose-roles.test.tsx).