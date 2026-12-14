# Public customer portal

## Share links

Owner, admin, and member roles can create a share link for a document or
customer statement, with the appropriate document or clients module check.
Readers can list links; only owner or admin can revoke one. Creating a document
link ensures the document has a reference. The server creates a random token,
stores its SHA-256 hash, and returns a portal URL containing the token. The
default expiry is 30 days, clamped to 1-365 days.

Public requests use the token without an organization session. The server
requires an active organization and rejects invalid, revoked, or expired
links. The portal displays a document or statement according to the shared
entity. Treat the URL as a bearer secret; anyone with a valid link can reach
the corresponding public view.

## Quote response

A document share can accept a quote response with decision `accepted` or
`rejected` and a nonblank responder name. The target must be a quote in
`draft`, `open`, or `pending_approval`. In an immediate transaction the
server records the response, changes the quote to `approved` or `rejected`,
adds a follow-up, and emits an event. A later response against a quote already
in another status is rejected. The UI refreshes the portal data after success.

## Invoice checkout

Checkout requires configured Stripe credentials, a document link with payment
enabled, an invoice that is not draft, void, or paid, and a positive stored
balance. The server creates a Stripe Checkout session for that balance and the
UI navigates to the returned checkout URL. A separate Stripe webhook checks
incoming events and records eligible payment completion; duplicate completed
sessions return an idempotent result.

## Stripe event verification and settlement

The webhook verifies the signature against the raw request body using the
configured webhook secret. It accepts a timestamp within 300 seconds of server
UTC time; absent secret fails closed outside dev/test, where unsigned local
events are allowed. It parses only `checkout.session.completed` and
`checkout.session.async_payment_succeeded`; other event types return ignored.
The Checkout session ID must match a stored `online_payment_sessions` row or
the event is ignored. A completed session is idempotently acknowledged before
and again inside the write transaction.

An event without `payment_status = paid` is treated as awaiting payment and
does not complete the session. Paid events must exactly match the stored
session amount and case-insensitive currency or return an error. Settlement
then runs in an immediate transaction: it re-reads the session, computes the
invoice's current collectible balance after retention, approved credits and
recorded payments, and applies the lesser of session amount and remaining
collectible. A positive applied amount creates an invoice payment dated UTC
today and recomputes invoice balance/status. The session is marked completed
even if the applied amount is zero or lower than the original session amount;
the excess is not recorded as unapplied credit or automatically refunded.
The transaction recheck makes repeated/concurrent deliveries for one session
idempotent, but checkout creation itself does not set a Stripe idempotency
header, so separate checkout requests can create separate sessions.

The browser return query is not settlement evidence. Only a verified webhook
with a paid, matching session records payment; see the
[return-feedback discrepancy](../conflicts-and-gaps.md).

The checkout return query parameters and the UI's success/cancellation
message checks differ; see the [discrepancy register](../conflicts-and-gaps.md).
The browser return alone should not be treated as proof that the webhook has
completed.

## Evidence

- [Portal handlers](../../../rust_api/src/routes/portal.rs),
    [share, response, checkout and webhook logic](../../../rust_api/src/db/portal.rs),
  and [router registration](../../../rust_api/src/routes/mod.rs).
- [Public portal UI](../../../frontend/src/features/portal/public-portal-page.tsx),
  [communications adapter](../../../frontend/src/api/communications.ts), and
  [portal UI tests](../../../frontend/src/features/portal/public-portal-page.test.tsx).