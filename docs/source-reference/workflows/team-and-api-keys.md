# Team and API keys

## Members

Member listing uses the backend `can_read` role helper. Adding members,
changing roles, resetting passwords, and removing members require manager
access in their handlers. The server ranks viewer and employee below cashier,
then member, admin, and owner. A non-owner cannot grant a role equal to or
higher than their own or manage an existing member at that level. The last
owner cannot be removed or demoted. Some operations re-read the manager's role
inside a transaction, and organization context is invalidated after changes.

New member payload defaults role to `member` and `create_hr_employee` to true.
Email is trimmed/lowercased; blank display name falls back to the email local
part. Existing users are attached to the organization or have their role
updated after rank checks. New users get a sanitized unique username from the
email local part. If no password is supplied, the server generates a random
password; the add-member response does not include it, so the member needs a
separate password setup/reset path. A requested HR employee record is created
only when no matching email/name exists; employee creation is best-effort.
The new user row and organization membership use separate unit-of-work commits,
so they are not one atomic creation.

This is direct account creation/attachment, not an emailed membership invite:
there is no pending membership or token acceptance step. The UI's
`create_hr_employee` checkbox defaults off and is sent explicitly, while the
API defaults it on when the field is omitted. The add-member form checks email
length but not email syntax; the server trims/lowercases without syntax
validation. Supplied add-member passwords have no server-side minimum length.
The reset form requires eight characters when a value is supplied, but the
reset endpoint also accepts any nonempty password. A reset returns the new
password once and revokes existing sessions; an empty reset request generates
a password and returns it in the response.

A non-super-admin cannot reset the password of an account that belongs to
another organization. Password reset updates the password hash, increments the
user token version, and revokes active sessions; the response contains the
new password. Removing a member also revokes that user's API keys in the
organization. Employee invitations are a separate [self-service flow](self-service-timesheets.md).
The full member creation and role-validation paths remain to be audited.

## API-key lifecycle

Owner and admin may list scopes and keys, create keys, and revoke them. A key
requires at least one recognized scope. The server generates a secret with the
`rk_live_` prefix, stores its hash and a display prefix, and returns the full
secret in the create response; list responses do not include it. The UI shows
the secret after creation and filters some scopes that lack mapped endpoints.

The server rejects creation when 20 keys in the organization have no
`revoked_at`; this count includes expired keys that have not been revoked.
An optional expiry in days is converted into an expiry timestamp. The create
function does not itself impose the UI's fixed expiration choices or require a
nonblank name; negative/zero expiry values are accepted and produce already
expired keys. Revoking a key records a revocation timestamp and emits an event.

## Authentication and scope checks

API keys are supplied as bearer credentials. The authentication extractor
hashes the presented key, rejects revoked or expired keys and keys for
inactive organizations, and checks the exact matched HTTP method and route
against `required_route_scope`. An unmapped route is denied. An org-scoped path
must match the key's organization. The resulting identity is associated with
the key creator, so handler role and module checks still matter. Module checks
can additionally require a matching scope prefix.

The extractor updates `last_used_at` no more than once every five minutes.
Route scopes are exact, not hierarchical: `GET /clients` requires
`clients:read`, for example, while a different method or unlisted path is
denied. The 32-scope catalogue is broader than the active route map; the UI
omits `documents:draft`, `sales:write`, `inventory:write`, `inventory:adjust`,
`timesheets:write`, and `settings:write`, which have no mapped route in this
matcher. The API still accepts known-but-unmapped scopes, but they grant no
route access.

The [scope catalogue and method/path map](../../../rust_api/src/db/apikeys.rs)
are different: a scope can be listed in the catalogue without a currently
mapped route. Consult the map for the specific operation rather than assuming
that a scope name grants every similarly named endpoint.

## Evidence

- [Membership handlers](../../../rust_api/src/routes/organizations.rs),
  [membership rules](../../../rust_api/src/db/organizations.rs),
  [API-key handlers](../../../rust_api/src/routes/tenant.rs),
  [API-key implementation](../../../rust_api/src/db/apikeys.rs), and
  [authentication extractor](../../../rust_api/src/auth.rs).
- [API-key settings UI](../../../frontend/src/features/settings/api-keys.tsx)
  and existing [settings tests](../../../frontend/src/features/settings/settings.test.tsx).
- The [add-member UI and password dialogs](../../../frontend/src/features/team/member-dialogs.tsx)
  and [member form schemas](../../../frontend/src/features/team/schemas.ts)
  show the client-side defaults and password constraints.