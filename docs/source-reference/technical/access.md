# Sessions, access, and modules

This page describes shared helpers, not a guarantee that every endpoint calls
the same helpers. Check each handler for its actual guards.

## Session lifecycle

- Password login is described in the [sign-in workflow](../workflows/sign-in.md).
  The store also supports exchanging a Google ID token through
  `POST /api/v1/auth/firebase/exchange`.
- The persisted session contains a session key, session ID, and refresh token;
  the access token is held in the store's memory. When Web Locks are available,
  the browser persistence helper uses local storage and serializes refreshes
  across tabs. Without Web Locks it uses session storage; an exception while
  selecting storage falls back to in-memory storage with a warning. A later
  storage write failure also raises a warning.
- Startup reads the persisted session and rotates the refresh token. When the
  refresh response does not provide both identity and organizations, the store
  fetches `/auth/me`. Authentication or authorization failure clears the
  session; other failures leave a recoverable error state.
- Requests carrying a current session context retry once after a `401`, using
  an already-updated access token or a refresh. A second `401` clears the
  current session. Requests can opt out of refreshing.
- Logout clears local session state and cache first. The server logout call is
  attempted when tokens exist, but local sign-out completes even if it fails.
- Organization switching is allowed only for an organization in the session's
  list. A switch increments the session generation, cancels requests and
  clears the query cache. Query keys include session key, user ID, generation,
  organization ID, and resource, so different contexts use distinct keys.
- For paths matching `/organizations/{numeric_id}`, the browser API client
  requires the same organization ID in the request context. This is a client
  safeguard; it does not replace server authorization.

## Server role helpers

The following describes the role helpers on `OrgContext`:

| Guard | Roles accepted |
| --- | --- |
| `require_manage` | owner, admin |
| `require_edit` | owner, admin, member |
| `require_read` | owner, admin, member, viewer, cashier |
| `require_counter` | owner, admin, member, cashier |
| `require_role` | The explicit list passed by the handler |

The separate `can_read` helper excludes cashier, while `require_read` uses
`can_retail_read` and includes cashier. Do not infer the role floor of a route
from its name: read the actual handler. The UI permission helpers govern
visibility and interaction; the server's handler and context govern API access.

## Modules and API keys

The canonical module registry contains `dashboard`, `projects`, `clients`,
`quotes`, `invoices`, `payments`, `price_book`, `customer_accounts`, `sales`,
`inventory`, `goods_ledger`, `suppliers`, `employees`, `timesheets`, `payroll`,
`letters`, `payment_applications`, `doc_stamper`, and `team`. `team` is the
base module. The legacy ID `payment-applications` normalizes to
`payment_applications`.

The dependency registry declares: inventory needs price book; customer
accounts and goods ledger each need clients; sales needs customer accounts;
timesheets and payroll each need employees; payment applications need projects
and invoices. The registry also declares business-type presets and two known
feature flags. The presets in the current canonical registry are:

| Preset | Default modules |
| --- | --- |
| `subcontractor` | dashboard, projects, clients, quotes, invoices, payments, payment applications, doc stamper, team |
| `agency` | dashboard, projects, clients, quotes, invoices, payments, team, employees |
| `professional` | dashboard, clients, quotes, invoices, payments, letters, doc stamper, team |
| `retail` | dashboard, clients, invoices, payments, team, price book, customer accounts, sales, suppliers |
| Other/custom | All canonical modules |

The known feature-flag names are `milestone_billing` and `seal_stamping`.
Actual enablement, feature-flag storage, and mutation behavior must be checked
in the specific organization handler.

`require_module` rejects disabled modules. When an API key has scopes, it also
requires at least one scope beginning with that module's scope prefix and a
colon; quotes and invoices use the `documents` prefix. Other checks may apply
in individual handlers. A `has_module` check only asks whether the module is
enabled and does not apply the API-key scope test used by `require_module`.

## Evidence

- [Session store](../../../frontend/src/auth/session.ts),
  [browser persistence](../../../frontend/src/auth/provider.tsx), and
  [API client](../../../frontend/src/api/client.ts).
- [Backend organization context and guards](../../../rust_api/src/auth.rs),
  [module registry](../../../rust_api/src/modules.rs), and
  [frontend permission helpers](../../../frontend/src/auth/permissions.ts).
- Existing tests include [session tests](../../../frontend/src/auth/session.test.ts)
  and [permission tests](../../../frontend/src/auth/permissions.test.ts).