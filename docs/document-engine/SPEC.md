# Rook Documents — agreed product and implementation specification

## Baseline and scope

Create a professional Documents workspace for reusable templates, editable documents, existing business data, approvals, secure sharing and recipient signing. AI is optional assistance; all essential tasks work without it.

Target: 24 templates; English/Arabic; organization/employee/client/project bindings; custom inputs; conditions and repeating tables; drafts and immutable revisions; DOCX/PDF imports; original-layout PDF fields/overlays; approval/sharing/signing; contextual AI.

Preserve legacy letter APIs/PDFs and existing Dart invoice/quote calculations and rendering. No simultaneous coauthoring, perfect Word roundtrip, exact editable PDF reconstruction, autonomous AI actions, or native advanced editor in v1. Smaller pilot does not remove full-release commitments.

## Current source-based baseline

Existing app has nine selectable letter types, separate offer function, worker undertakings, company branding, authenticated letter history, employee attachments, permission-aware ID reveal and a standalone stamper. No general editable/template domain. Undertaking includes legacy company assumptions; stamper uses bundled assets. History is metadata/PDF rather than complete editable content. Existing financial documents table is not the new general document store. Existing archived artifact availability must be verified rather than assumed.

Prior assessment was static source inspection. D04/D13 establish runtime evidence.

## User experience

Navigation: Documents, with All documents, Templates, Needs attention. Keep existing letters module ID during compatibility period. Primary action: Create document. Start from template, blank, or uploaded file. Create a draft early and autosave.

Flow: choose -> select records -> fill missing values -> edit -> PDF preview -> save/approve/send. Contextual creation from employee/client/project preselects the record. No forced long modal wizard.

Editor: compact title/save/action bar, writing surface, contextual toolbar, optional Details/Fields/Assistant, outline only when useful. Advanced template rules remain in author mode. Native/mobile uses field-level forms, preview, approvals and signing; full authoring desktop web.

Reuse shared Flutter component family: headers, buttons, fields, status, lists, tables, dialogs and complete states. Inter, accessible organization accent, restrained depth, consistent spacing; dark chrome with light printable paper. Keyboard focus, reduced motion, 48px mobile targets and long-text scaling required. Test 360/768/1440 widths plus long names/amounts.

## Template catalog

24 original bilingual templates:
- People: offer, employment confirmation, experience, relieving, salary certificate, salary revision, promotion, appreciation.
- Projects/site: worker undertaking, general undertaking, site access, project handover, completion certificate, material acknowledgment, retention release, project status report.
- Commercial: proposal, scope of work, engagement letter, payment reminder.
- Operations: authorization, asset handover, meeting minutes, formal business letter.

Each has purpose/category/preset tags, sample data, readable inputs, preview, sensitivity, source/version and human review. Clean/Formal/Company letterhead presentation separate from wording. Letterhead safe margins configurable. Catalog immutable; customize creates company copy; updates never overwrite copies/documents. Warning/termination and jurisdiction-specific legal pack deferred to reviewed content work.

No unverified assertions. Undertaking has editable commitments and columns, no legacy company names, guessed client abbreviations or forced liability. Handover/experience facts require actual values or confirmation.

Templates support paragraphs/headings/lists/tables/images/page breaks/signature roles/sections/conditions/repeats. Inputs: text/multiline/date/number/currency/dropdown/checkbox/record/collection. Readable field picker/chips; no required token syntax. Allowlisted sources. Overrides affect document only. Refresh source data is explicit with comparison. Reusable content pinned at insertion/publish; update explicit.

Arabic: paragraph direction, mixed content, configured Latin or Arabic-Indic digits, Gregorian localized dates, reviewed RTL tables and licensed embedded fonts. No amount-in-words in v1. Translation requires acceptance/human catalog review.

## Architecture

Flutter app; isolated Tiptap desktop editor; one shared document-core JS bundle; Python API/orchestration/worker; Chromium via Playwright PDF; DocuSeal adapter; backend AI adapter.

Document-core owns schema/migrations, nodes, fields/formats, conditions/repeat expansion, shared interactive/print styling and sanitized serialization. Python resolves authorized data, does not independently map nodes to HTML. Same pinned core build in edit/render. Node is build tooling, not production renderer service.

PDF preview controls pagination; editor viewport may differ. Render waits for fonts/assets/layout readiness. Artifact records schema/core/browser/font/settings versions and hash. Regeneration creates new artifact, never replaces historical output.

Dedicated editor origin, no host/API credentials, sandbox and CSP. Host API calls; origin/source/protocol/request validation. Dedicated-page fallback uses 60s single-use document-scoped handoff via window messaging, not URL credentials. No arbitrary host API proxy.

## Data and lifecycle

Separate general documents from financial documents. Typed identity/org/status/ownership/revision fields; dedicated validated content body; metadata remains capped. Entities: templates/versions, documents/revisions, links, content/versions, originals/artifacts, jobs, approvals, grants/signing, AI suggestions/usage.

Draft updates optimistic. Durable checkpoints and lifecycle actions create versions. Submit/approve/send reference exact revision. Edit creates successor and reapproval. Snapshots include content, template, resolved values and branding. Reference allocated on external finalization, transactional category/org sequence, never reused, gaps allowed. Public verification separate random identifier, minimal approved metadata only.

## Access policy

Standard, Confidential, Restricted classification. Artifact inherits max template/source/field/section sensitivity; author can raise; lowering needs admin-reviewed new revision. Standard org roles; Confidential explicit grant/management; Restricted explicit grant plus relevant sensitive-data permission. Merely owning document is not sufficient to bypass source permission.

Every read/render/download/share reauthorized. Historical content does not preserve permissions. Revocation removes internal access, cannot revoke downloaded copies. Restricted conditional inputs classify dependent output even if branch hides value; unauthorized renders reject.

External grant is explicit for frozen artifact. Anonymous only Standard; Confidential/Restricted named recipient + email OTP. Expiring/revocable/audited grants. Archiving revokes Rook shares. Completed signed copy follows retention, not draft deletion.

## Storage, jobs and sandbox

Private key: org/{org_uuid}/documents/{document_uuid}/revisions/{revision_uuid}/artifacts/{artifact_uuid}. No names/IDs/title in keys. Pending/uploaded/committed + reconciliation. Restricted downloads proxied; authorized Standard signed URL max 60s.

Share tokens 256-bit random, hash at rest, one artifact/grant, default seven days, revoke, OTP where required, rate limits. View-only default; download explicit; not screenshot prevention. Raw activity IP retained 30 days then removed/aggregated.

Dedicated worker: conditional DB claim, lease token, 120s lease, 30s heartbeat, bounded retries, two initial concurrency slots, stale publish rejected, unique canonical render request. At-least-once execution + idempotent publication. Load-test Turso single-writer contention.

No secrets/unrestricted network/file navigation. Controlled assets; CSP/interception; subprocess/container caps. Initially 20MB/100 pages, normal render 120s, OCR/import 5min, 2GB processing-slot cap (deployment resource budget verified). Quarantine/ClamAV, type/zip limits, no macros/active actions/remote relationships. Fail closed when scanner unavailable. Originals retained private.

## Import and overlay

Self-hosted Docling English/Arabic OCR adapter to supported core nodes; dependency/model license inventory first. DOCX supported structures, unsupported notices. PDF preserve-layout fields/overlays OR editable reconstruction with side-by-side review. Original preserved on failure. Critical extracted names/IDs/dates/amounts confirmed.

30-file representative corpus; clean-scan CER target <=5%; no silent missing pages; RTL row/column meaning. Failure -> manual correction/preserved-layout path, not false success.

pypdf composition + Chromium-rendered Arabic PDF fragments. Preserve original vector/text where possible. Page sizes/crop/rotation included. License-check dependencies; no unreviewed AGPL introduction.

## Approval and signing

Single approver initially. Restricted different from author; Standard/Confidential admin self-approval explicitly recorded. Return/comments/reassignment/in-app reminders. External reminders only configured human-approved policy.

Shared render page emits role-linked anchors; final page-indexed PDF rectangles validated; unmatched/clipped roles block send. DocuSeal sandbox/adapter, recipients/order/auth/expiry/cancel, explicit confirmation, idempotent request, verified webhook and reconciliation. Provider outage preserves pending request; no image fallback. Archive PDF/evidence; meter per organization; no unlimited paid usage.

## AI/processors

Org-enabled Rook-managed AI gateway, initially OpenAI Responses adapter with deploy-configured model, limits, structured revision-bound suggestions. Find/draft/rewrite/translate/fields/summarize/check/message. Preview/accept/reject/undo. Field IDs and financial facts protected. No approve/publish/send/sign/delete tools. Imports untrusted, no tool instruction authority. Failure/limits manual baseline preserved.

Before external production processing record payload/purpose/retention/region/subprocessors/terms/org consent. Signing gets exact artifact/recipients only. AI gets minimum authorized selected content; salary/ID/PII excluded by default. Enable integrations only when contractual/residency needs satisfied. store=false where supported is not a zero-retention guarantee. Credentials server-side; tests use fake/sandbox services. No agent sends actual customer documents without human authorization.

## Migration/recovery/release

Historical letters remain originals; editable copy uses import/provenance, never current data masquerading as original. Org assets replace bundled real-company defaults. Add exports/backups/purge/retention/holds. Deleted drafts 30-day recovery; signed/sent retention explicit; provider deletion tracked, purge not complete if outstanding.

DB and object manifests reconciled; restore drill hashes and authorization. Feature-flag pilot. Retire old creation only parity, two org operating cycles, no serious issues, download availability and adoption evidence.

Targets: autosave p95 <1s excluding debounce; <=10-page render p95 <10s excluding queue; listing p95 <500ms. Measure on deployment hardware, do not invent passes. Operational metrics jobs/conflicts/delivery/webhooks/AI without bodies/PII.

Staffing planning range 32–46 engineer-weeks, 18–26 calendar weeks with two engineers and part-time design/QA/content; re-estimate after editor spike and corpus. Content/Arabic/domain reviewer identities are deployment prerequisites, not invented assignments. Five-user studies formative; resolve critical task failures, not statistical proof.
