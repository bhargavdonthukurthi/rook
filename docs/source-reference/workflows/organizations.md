# Organization lifecycle

## Create and select

An authenticated user can open `/organizations/new`, choose a business type,
modules, currency, timezone, and company details. The UI requires a trimmed
name of 1-255 characters, validates its currency and timezone choices, and
selects prerequisite modules when enabling a dependent module. The form
prepares country and preset defaults and, after creating the organization,
refreshes the session's organization list and navigates to the new workspace.

`POST /api/v1/organizations` requires a current user and rejects a blank
organization name. It resolves the preset and requested modules, creates the
organization, adds the creator as owner, records module flags, and emits an
organization-created event. Quote and invoice starting numbers must be at
least one. The organization insert occurs before the unit of work that adds
membership and modules, so this page does not claim that the entire creation
sequence is one transaction.

## Modules and presets

`PUT /api/v1/organizations/{org_id}/modules` requires owner or admin. The
server rejects unknown module IDs and selections missing declared
dependencies, adds the base `team` module, updates module enabled flags, emits
an event, and invalidates the organization's cached context. The selection
helper accepts `plan_id` but does not enforce a plan tier there. The UI's
creation form locks both `dashboard` and `team`; the server's base module
registry lists only `team`. These are different layers, not a universal
server guarantee that dashboard is always selected.

Applying a preset also requires owner or admin. Its `dry_run` option is passed
to the database operation; the complete preset update effects require further
review. Module updates write flags rather than deleting business records in the
inspected update function. Other module-dependent side effects have not been
fully audited.

## Delete and restore

An owner requests deletion by passing the organization's slug in the
`confirm` query parameter to `DELETE /api/v1/organizations/{org_id}`. The
comparison trims the confirmation and ignores case. For an active org the
server sets `pending_deletion`, revokes unrevoked API keys, emits an event,
and returns a purge date 30 days later. The background worker separately
performs the purge after the grace period.

Owners can list their pending-deletion organizations; a super-admin can list
all of them. The restore endpoint checks that the caller may see the pending
organization and restores it only if purge has not started. Restoration
returns the organization to `active`; the inspected restore function does not
unrevoke API keys. The full purge and storage deletion behavior remains to be
audited.

## Evidence

- [Create form](../../../frontend/src/features/organizations/create-page.tsx),
  [form presets](../../../frontend/src/features/organizations/presets.ts),
  and [organization adapter](../../../frontend/src/api/organizations.ts).
- [Organization handlers](../../../rust_api/src/routes/organizations.rs),
  [organization database logic](../../../rust_api/src/db/organizations.rs),
  [tenant handlers](../../../rust_api/src/routes/tenant.rs),
  [deletion and restoration](../../../rust_api/src/db/tenant.rs), and
  [module registry](../../../rust_api/src/modules.rs).
- Existing [module creation tests](../../../frontend/src/features/organizations/create-modules.test.tsx)
  and [module contract tests](../../../frontend/src/features/organizations/module-contract.test.ts).