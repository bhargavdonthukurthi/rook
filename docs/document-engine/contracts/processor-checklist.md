# Rook Documents - processor and subprocessor checklist (D02)

Date: 2026-10-08. This is a checklist to complete, not a record of agreements. Every "Recorded value" below is blank on purpose: the human coordinator fills it from real contracts and deployment facts. Fixtures and sandboxes may support development; an empty row means the integration is **not enabled in production**, and no document, test or demo may send a real person's data to it.

## 1. Gate that applies to every external processor

Before an organization can enable a processor in production, all of these are recorded in this file (or the deployment record it points to) and in the organization's `doceng_org_settings` consent fields:

1. **Purpose** - the one task it performs.
2. **Payload** - exactly which fields or files are sent, with the classification allowed (see section 4).
3. **Retention** - how long the processor keeps the data, and whether it can be shortened to zero.
4. **Region** - where it stores and processes data, and whether the organization's residency needs are met.
5. **Subprocessors** - the processor's own subprocessors, and how changes are announced.
6. **Terms** - the signed data processing agreement or equivalent, with date and signer.
7. **Consent** - who in the organization consented, when, and for which classifications; stored with a timestamp and user id (`orgSettings.ai.consentRecordedBy`, `orgSettings.signing.processorAgreementRecordedBy`).
8. **Failure mode** - what the product does when the processor is down, slow or refuses; the manual path must keep working.
9. **Deletion** - how data is deleted on request, how deletion is confirmed, and how organization purge tracks outstanding provider-side deletions (a purge is not complete while one is outstanding).
10. **Credentials** - where the secret lives (server-side environment only), who can rotate it, and the rotation date.
11. **Test posture** - which fake or sandbox the tests use. No test calls a production processor.

## 2. Processors

| Processor | Purpose | Payload and classification | Retention / region / subprocessors / terms | Enabled by | Failure mode | Recorded value |
|---|---|---|---|---|---|---|
| AI provider through the Rook AI gateway (initially an OpenAI Responses adapter; model and limits set by deployment) | Draft, rewrite, translate, summarize, check and message suggestions (D28) | Minimum selected content only. Standard: allowed when the organization enabled AI. Confidential: only user-selected content and only when `allowConfidential` is on. Restricted: never in v1. Salary, ID, passport and date of birth are never included | `store=false` is requested where the API supports it; that is not a zero-retention guarantee, so current retention terms must be read and recorded before enabling. Region and subprocessors: to be recorded | Organization owner via settings (`ai.enabled`, `consentRecordedAt`) | Suggestion fails with `processor_not_enabled` or a safe error; editing, preview, approval and signing are unaffected | _not recorded_ |
| Signing provider (DocuSeal in the current plan; see licensing options in the ledger) | Recipient signing and evidence (D26) | The exact issued artifact PDF and named recipients' names and emails for that request. Restricted only with a recorded organization processor agreement and a current capability at request and at dispatch | Retention of signed copies and audit trail, region, subprocessors and terms: to be recorded. Provider deletion is tracked; org purge waits for it | Organization owner via settings (`signing.enabled`, `processorAgreementRecordedAt`) | Request stays `requested`; reconciliation retries; no image-based fallback; the user sees the real state | _not recorded_ |
| Email delivery for recipient one-time codes and optional notifications (provider not yet chosen) | Send OTPs for Confidential/Restricted shares (D19) and, only under a human-approved policy, reminders | Recipient email address and a one-time code; never the document body | Provider, region, retention of message logs, terms: to be recorded. Codes are never logged | Platform operator | Recipient cannot open a protected share until the code arrives; the owner is told; no fallback to an unprotected link | _not recorded_ |
| Cloudflare (proxy in front of the app and API, ARCHITECTURE.md section 11 edge) | Transit only: TLS termination, DDoS protection, routing | Every request and response, including document bytes, proxied downloads and signed URLs, passes through it, so Restricted bytes transit a third party; configure it to bypass caching for `/api/` and to keep no request or response bodies | Log retention, region, subprocessors and terms: to be recorded; whether Cloudflare's own terms meet the organization's residency needs for Restricted content is a decision for the human coordinator | Platform operator | Site unavailable; no document-specific fallback | _not recorded_ |
| Object storage (Oracle Cloud Infrastructure bucket, accessed with the existing pre-authenticated URL setting) | Store originals, artifacts, signed copies | Artifact bytes of any classification. Restricted bytes are only proxied by the API, never exposed by signed URL | Region, retention and encryption at rest: to be recorded. Keys contain only opaque ids | Platform operator | Uploads stay `pending`; reconciliation retries; downloads fail with a safe error | _not recorded_ |
| Turso (database) | Persistence of all document records | Everything except file bytes; Restricted snapshot values use the PII vault encryption | Region, retention and backups: to be recorded in the operations runbook | Platform operator | Existing behavior | _not recorded_ |
| Axiom (observability) | Operational metrics and logs | No bodies, titles, values, tokens or PII; metrics are counts and statuses | Region and retention: to be recorded | Platform operator | Logging degrades; product unaffected | _not recorded_ |

## 3. Self-hosted components (no external processor, still need capacity and license records)

| Component | Purpose | Notes | Recorded value |
|---|---|---|---|
| Headless Chromium render worker | PDF rendering | No outbound network; two concurrent slots; 2 GB processing cap per slot is a budget to verify on the deployment hardware | _not recorded_ |
| ClamAV daemon | Upload scanning | Fails closed when unavailable; signature update source to be recorded | _not recorded_ |
| Docling and OCR stack | Import extraction and Arabic OCR | Self-hosted; weights and their licenses recorded before download; 5 minute limit | _not recorded_ |

## 4. What may leave Rook, by classification

Mirrors D01 section 5.1. Restricted never goes to an AI provider. Restricted goes to the signing provider only with the agreement above and a capability check at request and dispatch. Confidential goes to AI only with the extra consent flag and user selection. Standard may go to an enabled processor with consent. Self-hosted components receive any classification and never forward it.

## 5. Evidence to attach when an integration is enabled

Signed agreement reference, consent record (who, when, classifications), the retention and region values above, the sandbox test results, and the date of the last credential rotation. Missing evidence keeps the integration off. D31 checks this table is complete for every integration the release enables.
