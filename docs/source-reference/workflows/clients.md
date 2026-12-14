# Client records

## List and access

The clients screen loads the organization's client list, displays a client-side
status filter, and offers table search and other table state. The status filter
includes `Active`, `Inactive`, and any other values found in the returned rows.
The UI shows the detail link only when `canReadBackOffice` allows it; this
function excludes cashier and employee roles. It shows add/edit actions to
owner, admin, and member roles, and the delete action to owner and admin,
except when the row has `meta_json.walk_in === true`.

The list API handler requires an organization context and the `clients`
module. It does not itself call an explicit role guard. It accepts optional
integer `limit` and `offset` query parameters and returns a JSON array, not a
paged envelope. Its SQL filters by `org_id` and orders by `created_at` and
`id`, both descending. A supplied limit is clamped to 1-500; offset is clamped
to zero or greater. With no limit, the query is unlimited, including when an
offset is supplied.

## Create and edit

1. An authorized user opens **Add client** or **Edit**. The dialog offers legal
   and display names, contact details, status, address, industry, tax number,
   and notes.
2. The browser requires a nonblank trimmed legal name. It validates a nonblank
   email and website, caps the tax number at 50 characters, and applies the
   shared structured-address validation. Normal status choices are `Active`
   and `Inactive`; an existing different value remains selectable.
3. The client builds a payload, merging structured address, display name, and
   salutation into existing metadata, and sends a POST for a new client or a
   PUT for an existing client. The server requires the `clients` module and
   `require_edit`. Updates first look up the client within the current org.
4. The database writes the record, emits `client.created` or `client.updated`,
   and reads the saved row back. The dialog invalidates the clients resource,
   closes on success, and displays errors on failure.

The browser's validation is not a statement of equivalent server validation.
In particular, the Rust payload defines `name` as a required string, defaults
the other named text fields to empty strings and status to `Active`, and does
not define the UI's `tax_id` field. The UI sends that field, but the client
insert and update statements do not write the `tax_id` column. See the
[discrepancy register](../conflicts-and-gaps.md).

## Delete and overview

- The UI asks for confirmation before deletion. The API requires the
  `clients` module and `require_manage`, checks the record belongs to the
  organization, deletes it, emits `client.deleted`, and returns
  `{"status":"deleted"}`. Database restrictions or failures are not yet
  fully audited. The UI's walk-in suppression alone does not establish a server
  restriction.
- The overview endpoint explicitly permits `owner`, `admin`, `member`, and
  `viewer`, requires the clients module, and verifies the client belongs to the
  organization. It includes projects only when the projects module is enabled,
  and quotes or invoices only when their respective modules are enabled.

## Endpoint index

All paths below start with `/api/v1/organizations/{org_id}`.

| Method and path | Handler outcome |
| --- | --- |
| `GET /clients` | Client array; optional `limit` and `offset` |
| `POST /clients` | Create and return a client |
| `PUT /clients/{client_id}` | Replace the payload fields and return the client |
| `DELETE /clients/{client_id}` | Delete and return a status object |
| `GET /clients/{client_id}/overview` | Client plus permitted project and document collections |

Other client-related routes, including template defaults, have not yet been
audited. Exact errors, address rules, and the complete row schema also remain
to be reviewed.

## Evidence

- [Client page](../../../frontend/src/features/clients/clients-page.tsx),
  [dialog](../../../frontend/src/features/clients/client-dialog.tsx),
  [form schema and payload](../../../frontend/src/features/clients/schemas.ts),
  and [UI permission helpers](../../../frontend/src/auth/permissions.ts).
- [Client API adapter](../../../frontend/src/api/clients.ts),
  [Rust handlers and payload](../../../rust_api/src/routes/clients.rs), and
   [database operations](../../../rust_api/src/db/clients.rs), including the
   [shared pagination helper](../../../rust_api/src/db/mod.rs).
- Existing tests include [client UI tests](../../../frontend/src/features/clients/clients.test.tsx)
  and [form schema tests](../../../frontend/src/features/clients/schemas.test.ts).