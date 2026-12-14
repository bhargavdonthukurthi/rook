# Password sign-in

## User flow

1. The user opens `/login` and enters an email or username and a password.
   The form trims the first field and requires 1-200 characters; the password
   requires 1-1024 characters. While submitting, the form controls are disabled.
2. The browser sends `POST /api/v1/auth/login` with JSON fields `email` and
   `password`. Although the screen labels the first field "Email or username",
   the server looks up the trimmed value against the email column, ignoring
   case. Invalid credentials produce an unauthorized response; the screen shows
   a generic credential error. Other errors are displayed through the shared
   error handling path.
3. On success, the API issues tokens and returns `tokens`, `user`, and
   `organizations`. The client stores the refresh token and session ID with a
   generated session key; the access token stays in the session store's memory.
4. The client restores the previously selected organization when it is still
   available, or selects the only organization when there is exactly one.
   Otherwise no organization is selected. After authentication, the login page
   navigates to an allowed `returnTo` organization path, the selected
   organization, or the organization picker, in that order.

## Constraints and effects

- The login route is subject to the authentication rate-limit middleware.
- The server makes best-effort writes for the login event and last-login time;
  those write results are not used to determine whether login succeeds.
- The allowed `returnTo` must start with an organization path for an
  organization in the returned list and must satisfy the login page's path
  checks. A rejected destination falls back to the selected organization or
  organization picker.
- The frontend's form limits are client-side constraints; this page does not
  assert identical limits on direct API requests.
- Google sign-in is a separate flow and has not yet been audited here.

## Evidence

- [Login page and destination validation](../../../frontend/src/auth/login-page.tsx)
- [Session storage, login, and organization selection](../../../frontend/src/auth/session.ts)
- [API login handler](../../../rust_api/src/routes/auth.rs)
- [Password authentication and token issuance](../../../rust_api/src/auth.rs)
- [Route registration and rate-limit middleware](../../../rust_api/src/routes/mod.rs)
- Existing tests: [login page](../../../frontend/src/auth/login-page.test.tsx),
  [session](../../../frontend/src/auth/session.test.ts), and
  [API authentication](../../../rust_api/tests/auth_test.rs).