# API errors and retries

## Server errors

`AppError` maps application failures to JSON with a `detail` property. It
includes 400, 401, 403, 404, 409, 413, 422, 500, and 503 cases. A 422 detail
can be a structured JSON value, not just a string. Internal and database errors
are logged server-side and return a generic internal-server-error detail. This
description applies to `AppError`; framework extraction errors and other
middleware may have different response bodies.

## Browser handling

The API client converts unsuccessful responses to `ApiError`. A malformed JSON
success response or a response that fails the caller's runtime schema becomes
a 502-style client error. Network failures become status 0; aborted or stale
requests are handled separately. The error display layer exposes selected
known details and recognized structured errors while falling back to generic
messages for other responses. A valid UUID request ID may be retained for
diagnostics.

For a current authenticated context, the client can refresh once after a 401
and retry the request. Individual calls can disable refresh. This is not a
general retry mechanism for network errors or arbitrary status codes.

## Idempotency and uncertain writes

The frontend client sends `Idempotency-Key` when an adapter supplies one.
That header alone does not establish server replay protection. The inspected
customer-account sale handler validates an optional key, hashes its path and
payload, and checks a record scoped by organization, principal and key. A
matching saved response can be replayed; a different request hash for the same
key returns 422. The sale and its idempotency record are staged together.

The source search for the header in Rust route handlers found explicit
handling in the sale route. Other adapters also send keys, but their replay
guarantees must be verified individually; the inspected router does not
establish a universal replay middleware. Do not retry an uncertain financial
write on the assumption that a client-generated key is sufficient.

Some UI workflows use scoped in-memory write recovery. It tracks unresolved
outcomes and receipts without retaining payloads or query data; a session or
organization generation change discards the old scope. The individual screen
determines when the user must refresh and reconcile the outcome.

## Evidence

- [Server error mapping](../../../rust_api/src/error.rs),
  [sale handler](../../../rust_api/src/routes/customer_accounts.rs),
  [sale idempotency lookup](../../../rust_api/src/db/customer_accounts/context.rs),
  and [router layers](../../../rust_api/src/routes/mod.rs).
- [Browser API client](../../../frontend/src/api/client.ts),
  [error handling](../../../frontend/src/api/errors.ts), and
  [write recovery](../../../frontend/src/api/write-recovery.ts).