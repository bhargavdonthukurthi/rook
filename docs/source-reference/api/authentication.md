# Authentication API

These routes are registered under `/api/v1`. The table describes the handlers
reviewed so far, not every authentication-related route; invite routes and
organization access are not included.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /auth/login` | JSON `email`, `password` strings | JSON `tokens`, `user`, `organizations` |
| `POST /auth/refresh` | JSON `session_id`, `refresh_token` strings | JSON `tokens`, `user`, `organizations` |
| `POST /auth/logout` | Authenticated user; JSON `session_id` string | `204 No Content` |
| `GET /auth/me` | Authenticated user | JSON `user`, `organizations` |
| `POST /auth/firebase/exchange` | JSON `id_token` string | JSON `tokens`, `user`, `organizations` |

Login, refresh, and Firebase exchange are registered behind authentication
rate-limit middleware. The response token object contains `access_token`,
`refresh_token`, `token_type`, `expires_in`, and `session_id`; token lifetimes
come from server configuration.

## Password login

The server trims the supplied email, looks it up case-insensitively, and
requires an active user with a usable password hash. Empty credentials and
failed authentication return `401` with `Invalid username or password`. A
successful login creates an authentication session and returns the user and
available organizations. The handler attempts login event and last-login
writes but ignores errors from those two operations.

## Refresh and logout

Refresh checks the token type and signature, session ID and user, revocation,
stored token hash, expiry, and current user token version. An immediate
transaction revokes the old session and issues a new one; on failure it rolls
back. Invalid refresh credentials return `401`, including a separate expired
token message where that branch is reached. The handler then loads the active
identity. Logout revokes the named session for the authenticated user and
invalidates that user's cached organization context. The update does not report
whether the specified session existed.

## Firebase exchange

The handler trims and verifies the ID token, looks up the resulting email
case-insensitively, and requires an existing active user. Empty tokens return
`401`, missing accounts return `404`, and inactive accounts return `403`.
Other verification errors depend on the verification path. Successful exchange
issues tokens and returns the identity and organizations.

## Evidence and limits

- [Route registration](../../../rust_api/src/routes/mod.rs),
  [handlers and request types](../../../rust_api/src/routes/auth.rs),
  [authentication and session logic](../../../rust_api/src/auth.rs), and
  [application error mapping](../../../rust_api/src/error.rs).
- Existing [authentication tests](../../../rust_api/tests/auth_test.rs) were
  not run in this audit because Cargo is unavailable in the environment.
- Authentication extractor failures, rate-limit thresholds, full identity
  schemas, and all Firebase verification failure branches remain to be audited.