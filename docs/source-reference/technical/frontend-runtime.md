# Frontend request and action lifecycle

## Workspace and route entry

The route tree applies session and organization boundaries before rendering
workspace pages. Organization IDs are validated against the authenticated
session's organization list and switching organizations updates the session
generation. The normal workspace loads organization profile and enabled
modules; employee-role users have a separate self-service shell. Route module
boundaries control navigation and page access, but do not replace backend role
and module checks.

The module registry controls which modules appear for each role. It treats
team as visible and applies extra dependencies for timesheets, payroll, and
payment applications. Cashiers have a restricted retail module set and do not
receive settings or general back-office navigation. These are UI routing and
visibility decisions; each endpoint's server guard remains authoritative.

## Requests and response parsing

`ApiClient` accepts relative paths, optional request context, query values,
JSON or multipart bodies, abort signals, and an optional Zod response schema.
It rejects malformed relative paths and checks that a numeric org path matches
the captured request context. It sends credentials without browser cookies,
uses `cache: no-store`, rejects redirects, and tracks abort controllers so a
session change can cancel in-flight calls.

Successful JSON responses are parsed by the supplied schema. Malformed JSON or
schema mismatch is surfaced as a 502-style client error. Non-success responses
are mapped through `ApiError`; network failures become status 0. For a current
authenticated context the client may refresh once after a 401 and resend the
request. There is no general automatic retry for other failures.

## Query and action lifecycle

The session `queryKey` includes session key, user ID, generation, org ID,
resource, and additional key parts. Session changes and organization switches
cancel queries and clear the query cache. Common resource hooks use TanStack
Query and set `retry: false` in the inspected shared hooks.

`useResourceAction` runs a scoped write directly rather than placing its
result in mutation cache. It blocks duplicate concurrent calls for that hook,
tracks pending state, invokes its error callback, and invalidates named
resource query keys after success. By default it awaits the invalidated query
refresh; callers can instead report write success before background refresh.
It only reports outcomes or toasts while the captured session context remains
current. This helper's in-flight guard is local to that hook instance, not a
server concurrency or idempotency guarantee.

## Date-only values

`DateOnly` validates a real Gregorian calendar date represented as
`YYYY-MM-DD`; it is not an instant. UI defaults use the organization's IANA
timezone when valid, otherwise the browser's local timezone. Formatting
date-only strings uses UTC to avoid shifting the displayed calendar day.
Backend processes may use different timezone rules; compare each server
handler for date-sensitive behavior.

## Evidence

- [Router](../../../frontend/src/app/router.tsx),
  [workspace boundary](../../../frontend/src/app/workspace.tsx),
  [module registry](../../../frontend/src/app/module-registry.ts),
  [API client](../../../frontend/src/api/client.ts),
  [query and action helpers](../../../frontend/src/api/resource-hooks.ts),
  [session query keys](../../../frontend/src/auth/session.ts), and
  [date-only domain](../../../frontend/src/domain/dates.ts).