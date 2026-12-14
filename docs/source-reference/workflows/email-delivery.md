# Email and document delivery

## Settings and sending

Owner and admin can read and update organization email settings. Sending a
document requires owner, admin, or member and the document's module. The
handler verifies the document and ensures a reference in an immediate
transaction. If a stored PDF exists but its reference is stale, sending is
rejected until it is regenerated.

The request contains recipient, subject, optional message, and options to
include a portal link and allow payment. The portal link defaults to included;
payment is enabled on that link only for an invoice. When the message is
empty, the handler generates a default. A client-statement email is a separate
route requiring the invoices module and the same sender roles.

## Provider and failure boundaries

The sender validates the recipient, then chooses a configured organization
SMTP relay when the organization mode is `smtp` and a host exists; otherwise
it chooses Resend, then Postmark. With no provider it uses a development/test
sandbox in those environments and returns service unavailable elsewhere. A
selected provider failure does not fall through to the next provider. Sender
identity uses configured from name/email, then organization name, configured
global from address, organization email and a local no-reply fallback;
reply-to uses configured reply-to then organization email.

SMTP passwords are stored encrypted in organization email settings. The
encryption key is selected from `PII_ENCRYPTION_KEY`/`ROOK_PII_KEYS`, then the
backup encryption key, then a key derived from the JWT secret. The settings
response returns only `has_smtp_password`, not the password.

When a storage key is present, attachment download is attempted only if
storage is configured. A failed download is ignored and the provider may
receive the email without an attachment. The optional portal link is created
before the provider send, so a failed send can still leave a link. After a
successful provider response, the server inserts a `sent` delivery record;
follow-up and event writes are best effort. A failure to insert the delivery
record can therefore return an error after the provider accepted the message.
Provider failure attempts to record a `failed` delivery and event, then returns
the error. Do not blindly retry an uncertain send without checking its outcome.

Provider success records status `sent`, meaning accepted by the selected
provider, not confirmed delivered. The Resend webhook maps `email.delivered` to
`delivered`, `email.bounced`/`email.complained` to `bounced`, and
`email.delivery_delayed` back to `sent`. Postmark maps `Delivery` to
`delivered` and `Bounce`/`SpamComplaint` to `bounced`; other event types are
ignored. The webhook uses a shared token: production requires
`x-webhook-token` matching `EMAIL_WEBHOOK_SECRET`, while dev/test also accepts
a query token and permits no configured secret.

Webhook updates locate deliveries by `provider_message_id` only; the update
does not additionally constrain provider or organization. Repeated recognized
events update the matching row(s); the result is only whether any row changed.
This status webhook is not a provider signature verification flow. The UI's
“sent” message and timeline therefore represent submission/recorded provider
status, not a read receipt or guaranteed inbox delivery.

The document timeline returns deliveries, follow-ups, and quote responses;
the inspected handler treats a quote-response lookup failure as an empty list.
Delivery webhook authentication and provider-specific status handling remain
to be audited.

## Evidence

- [Communication handlers](../../../rust_api/src/routes/communications.rs),
  [email provider selection and delivery recording](../../../rust_api/src/email/mod.rs),
  and [document reference/PDF behavior](../../../rust_api/src/routes/documents.rs).
- [Document communication UI](../../../frontend/src/features/documents/document-communications.tsx),
  [email settings UI](../../../frontend/src/features/settings/email-settings-card.tsx),
  and [communications adapter](../../../frontend/src/api/communications.ts).