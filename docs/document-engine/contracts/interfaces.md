# D02 — Schema, bridge, render and provider contracts

Contract version: 1.0 (draft for independent review). Planning date: 2026-10-08.
Status: proposed; not implemented runtime behavior. Authority: root ARCHITECTURE.md, then D01 `contracts/domain.md` (v1.1), then this file.
Machine-readable parts live in `document-core/schema/` (JSON Schema files, a field catalog, one mixed English/Arabic example set and a validator). Where this prose and a schema disagree, the schema wins and this file is wrong; report it.

**What is verified and what is not.** Every schema validates and the example set passes the cross-file rules in `validate_examples.py` (identity, hashes, classification, required access, anchors, bridge flow, job key, suggestion scope); `--self-test` proves the validator rejects 98 kinds of broken data. Nothing was rendered: no PDF, browser, editor, signing provider or AI model was run, so the render, bridge, job and provider sections are design, not evidence. D04, D10 and D13 produce the runtime evidence.

## 1. Conventions every route and message follows

**Identifiers.** New resources use opaque IDs: a lowercase prefix, `_`, and 26 characters of lowercase Crockford base32 (16 random bytes), for example `doc_6k3q…`. Prefixes: `org doc rev tpl tplv cnt cntv art job apr grt dlv sig sug ast ses msg req`; node ids inside content are `n_` + 10 characters. IDs never contain names, titles or database integers and are not guessable. Existing integer database ids stay the native key of existing tables and appear only (a) as `{org_id}` in the route path, exactly as every current route does, and (b) inside internal snapshots as `recordId` / `sourceId` for employees, clients and projects. Opaque ids reach external parties; integers never do. Organizations have no opaque id today: D05 adds `orgs.public_id` (additive migration) before D07 builds storage keys.

**Time.** Instants are RFC 3339 UTC with a `Z` suffix and millisecond precision (`2026-10-08T07:35:00.000Z`). Dates printed on a document are `YYYY-MM-DD` with no time zone. New tables write instants in this format; they do not use the SQLite `datetime('now')` text that older tables use.

**Errors.** The response body keeps the `detail` string the Flutter client already reads (`lib/services/api_client.dart` reads `detail`) and adds `code`, `requestId`, and for some codes `errors`, `current`, `allowed`, `retryAfterSeconds` (`api.schema.json#/$defs/errorResponse`). `detail` is safe text generated from fixed templates: never a value, a protected title, caller-supplied text or a stack trace (D06 adds a test for this). Status codes (the table is `api.schema.json#/$defs/httpStatusOf`, and every example is checked against it): 400 malformed, 401 unauthenticated; 403 `forbidden`, `module_disabled`, `access_revoked`, `classification_blocked`; 404 `not_found`; 409 `version_conflict`, `invalid_transition`, `already_decided`, `stale_suggestion`, `processor_not_enabled`, `request_in_progress`; 413 `payload_too_large`; 422 `validation_error`, `org_mismatch`, `unsupported_schema_version`, `missing_value`, `classification_lowering_denied`, `idempotency_key_reuse`, `limit_exceeded`; 429 `rate_limited`; 500 `internal`. In an `invalid_transition` answer `allowed` lists actions from this fixed vocabulary: `edit`, `checkpoint`, `submit`, `approve`, `return`, `withdraw`, `reassign`, `issue`, `cancel-issue`, `revoke-issue`, `correct`, `archive`, `restore`, `delete`, `share`, `deliver`, `sign`.

**Existence hiding.** If the caller cannot read a resource (other organization, Confidential without a grant, Restricted without the capability) the answer is 404 `not_found`, identical to a missing id (D01 P01, P25, P28). 403 is used only when the caller can read the resource but may not perform the action. List and search endpoints omit what the caller cannot read; counts and cursors never leak it.

**Size limits.** Request bodies are limited to 2 MiB (413 `payload_too_large`); a string input value to 20,000 characters; the content limits in section 3.5 apply on top. Nesting depth (12) and condition depth are checked iteratively before any recursive processing, and an over-limit body gets 422 `limit_exceeded` rather than a stack overflow. Before hashing, the API rejects duplicate object keys, lone surrogates, NaN and Infinity and integers beyond 2^53-1 with 422 `validation_error` (the I-JSON profile, RFC 7493, which keeps the Python and JavaScript canonical hashes in agreement). nginx must set `client_max_body_size` to at least 9 MiB for these routes, otherwise an oversized body gets an HTML 413 instead of the JSON error (deployment prerequisite for D06 and D13).

**Organization binding.** The organization comes only from the authenticated route context (`org_context`, strict `letters` module). A request body may include `orgId` (opaque); if present and different from the context the request fails with 422 `org_mismatch`. Server responses always include it.

**Pagination.** List endpoints take `limit` (1-100, default 25) and an opaque `cursor`, and return `{items, nextCursor}` with a stable sort of (`updatedAt` descending, id). Pages are filled with items the caller can read, skipping unreadable ones inside the query, so neither the page contents, the cursor, nor the page size reveals hidden items; a cursor encodes a position, never a count. Existing routes use bare `limit`; the cursor form is new.

**Concurrency.** The working copy and settings carry an integer `version`. A write sends `expectedVersion`; success returns `version + 1`; a mismatch returns 409 `version_conflict` with `current.version`. Existing financial documents use `expected_updated_at`; the new domain deliberately does not (D01 says "version token").

**Idempotency.** `Idempotency-Key` (1-200 characters) is accepted on the POST routes that create or advance state, except `POST /artifacts/{art}/download-links`, which is not idempotent (each call mints a new short-lived link). Doc-engine routes **do not use the financial-document replay cache** (`backend/app/idempotency.py`, installed for every route through `app.router.route_class`). That cache returns stored response bytes before the route's dependencies run and keeps them 14 days, so a demoted user who repeated a request with the same key and body would be handed cached Restricted values (D01 P02), and an `issue` replayed after a revoke would still answer 200. D06 therefore mounts doc-engine routes on a separate `APIRouter` that the global route class does not wrap, with its own `DocEngineIdempotentRoute`, and adds a test that no doc-engine response body ever appears in `idempotency_keys`. The table `doceng_idempotency_keys` (organization, caller, key, method, path, request fingerprint, status code, `resultRef`, `claimedAt`; 14-day retention) stores no response body: only the fingerprint, the first status and `resultRef` (`{type, id}` of the resource the action created or advanced).

Order of events: (1) authenticate and run the route's full `org_context` dependencies exactly as for a first call; (2) claim the key with an INSERT that is unique on organization, caller and key; (3) if the key already exists: a different fingerprint gives 422 `idempotency_key_reuse`; a claim with no result younger than 60 seconds gives 409 `request_in_progress` with `Retry-After: 1`; a claim with no result older than 60 seconds is treated as abandoned and re-claimed; a claim with a result is a replay; (4) a failed (non-2xx) first run deletes its claim so the client can fix the request and retry; (5) on success the action's writes and the claim's `resultRef` are written in the same unit of work when transactional batches are enabled; until then the claim is written first and the result second, and a crash between them leaves an abandoned claim that step 3 handles.

A replay answers **200** with `Idempotent-Replay: true` (never the original 201 or 202 again). It re-checks that the caller can still read `resultRef` (otherwise 404) and returns the resource's current representation from the normal read path, redaction included. The outcome "still holds" when the resource exists, is readable and is in the action's own state or a later state on its forward path (for `issue`: `issuing` or `issued`); if the state has moved on (the issue failed or was revoked) the answer is 409 `invalid_transition` with `allowed`. Replay shapes: documents `documentSummary`; revisions the revision summary (D06 defines it); approvals `approval`; `issue` `issueResult`; render-jobs `job`; suggestions `suggestion`; recipient grants `recipientGrantReplay` (no token; a client that lost it revokes the grant and creates a new one); editor sessions `editorSessionReplay` (no handoff code); deliveries and signing follow D19 and D26. A replay never runs the action again and never returns bytes captured earlier. Lifecycle actions are also naturally idempotent (repeating `submit` returns the existing pending request). `doceng_idempotency_keys` joins export, purge and the restore drill, and its fingerprint is redacted from exports. This deviates from ARCHITECTURE.md section 10.5 ("a repeat returns the stored response"); decision request DR-12 asks the coordinator to record the carve-out there. (Separately from this contract, the existing financial `idempotency_keys` export redaction in `backend/app/tenant.py` names a column that does not exist; that existing defect is filed as its own task.)

**Module, roles, agents.** Every route uses `org_context(modules=("letters",), strict_modules=True)` and the role from the D01 permission matrix. No route is added to `scopes.py`, so API keys are denied by the existing human-only default (D01 P10, P42). Source fields additionally need the module and capability named in the catalog.

**No implicit platform access.** Today `org_context` gives any user flagged `is_super_admin` the role `owner` in every organization even without a membership (`backend/app/context.py`), and `domain.membership` and `domain.require_org` do the same. Doc-engine routes must not inherit that: they require a real, active membership in the route's organization, and a super-admin without one gets the same 404 as any outsider (D01 P01), including for Confidential and Restricted content. D06 adds an opt-out to `org_context` (for example `allow_super_admin=False`, default unchanged so existing routes behave as before) and to the membership helpers the doc-engine code uses, which must return the membership role and never promote it to owner; the doc-engine route table passes it. The tenancy matrix gains a case that a super-admin with no membership is refused on every doc-engine route. Break-glass support access is out of scope for v1 (decision request DR-11).

**Modules are strict.** Doc-engine routes pass `strict_modules=True` for `letters` and enforce every source module they touch (`employees`, `clients`, `projects`) strictly too, whatever `MODULE_ENFORCEMENT` says: the default `log` mode only records a denial, which would let a disabled module's data into a document. A field whose module is off is unavailable (hidden from the catalog and refused at resolution).

**Events.** Every mutating route records exactly one catalogued `document_engine.*` event inside the same unit of work (D01 section 6). Events added by this contract: `document.issue_started`, `document.issue_failed`, `document.classification_lowered`, `suggestion.proposed`, `suggestion.rejected`, `suggestion.undone`, `org.processor_settings_changed`, `editor_session.created`. Names must be registered in `events.EVENT_TYPES` by the task that first emits them. D06 emits `document.content_read` (D01 section 1) when a sealed Confidential or Restricted revision or artifact is read. `resolvedHash` is an unsalted hash of low-entropy values (names, dates), so it never appears in events, logs or error bodies.

## 2. Traceability to D01

| D01 rule | Where this contract carries it |
|---|---|
| Sealed revisions, working copy separate | `rook.working-copy` vs `rook.revision` (`envelope.schema.json`); revision has `sealedAt`, no further edits |
| `required_access` captured per revision | `revision.requiredAccess` (capability, source type and id, field names, never values) |
| Effective label = max of sources, `restricted_reason` | `revision.classification.{label, reason, contributors}`; catalog gives each field its label and capability |
| Hidden branches still classify; authorization before evaluation | Section 3.4 resolution order; `resolved.values` excludes fields found only in hidden branches (example proves it) |
| Issue allocates the reference once | Section 8 *Issue sequence* (step 1 binds it, step 2 prints it); `api.schema.json#/$defs/issueResult`; `settings.mark` is `preview` until issued; DR-10 proposes the matching D01 wording |
| Artifact never overwritten, label never lowered | Section 8; `artifactManifest.classification` copied from the revision; put-if-absent storage key |
| Job at-least-once, publication idempotent | Section 9; `job.schema.json` |
| Delivery/signing machines | Provider interfaces (section 11) use D01's states; anchors in the manifest feed signing |
| Agents never issue, approve or send | No agent scope; suggestions are patches only (section 10) |
| Restricted never to AI | Section 10 and `processor-checklist.md` |
| Org export, purge, key rotation | Section 12 (new tables listed) |

### 2.1 CONTRACTS.md checklist

| # | Checklist item | Where |
|---|---|---|
| 1 | Identity and envelope | Sections 1, 5; `envelope.schema.json` (org binding from context, never trusted from body) |
| 2 | Field catalog | Section 4; `field-catalog.*` |
| 3 | Lifecycle and actor-role matrix | D01 v1.1; this file adds `issueResult`, `approval`, route gates (section 6) |
| 4 | Bridge | Section 7; `bridge.schema.json` |
| 5 | Render | Section 8; `render.schema.json` |
| 6 | Jobs | Section 9; `job.schema.json` |
| 7 | API: resources, pagination, errors, examples | Sections 1, 6; `api.schema.json`; `api-examples.json` |
| 8 | Signing coordinates | Section 8 (units, origin, rotation, conversion) |
| 9 | AI patches | Section 10; `suggestion.schema.json` |
| 10 | Compatibility | Section 13 |

## 3. Document content (`document-content.schema.json`)

### 3.1 Shape

`rook.document` schema version `1.0` holds: `title`, `language` (`en`|`ar`), `direction` (`ltr`|`rtl`), `digits` (`latin`|`arabic-indic`), `page` (A4 or Letter, orientation, margins in mm, presentation `clean`/`formal`/`letterhead`, optional letterhead safe margins), `inputs` (definitions) and `body` (blocks). It carries no identity and no organization data.

Block nodes: `paragraph`, `heading` (levels 1-3), `list`, `table`, `image`, `pageBreak`, `signature`, `section`. Inline nodes: `text` (marks bold/italic/underline), `field`, `hardBreak`. Every block, list item and table row has a stable node id used by suggestions, signing anchors and comments. There are no links, scripts, raw HTML, styles or embedded data; anything not in the schema is rejected (`additionalProperties: false` everywhere).

Direction is per block (`dir`: `auto`/`ltr`/`rtl`) over a document default, so Arabic and English can sit side by side or within one paragraph (the example mixes both and puts Latin names and digits inside Arabic sentences). Digits and date style are formatting concerns resolved by document-core, never baked into text.

### 3.2 Inputs, fields and references

Input types: `text`, `multiline`, `date`, `number`, `currency`, `dropdown`, `checkbox`, `record` (an employee, client or project), `collection` (rows with typed columns). A document refers to values only through a `ref`:

| Ref | Meaning |
|---|---|
| `{kind: input, id}` | A custom input the author or user fills in |
| `{kind: source, path: "alias.field"}` | A catalog field of a record. The alias is the id of a `record` input, or `organization`; the field must exist in `field-catalog.v1.json` for that alias's entity |
| `{kind: item, id}` | A column of the current row inside a repeating table row |
| `{kind: system, id: today\|issue_date\|reference}` | `today`: the UTC date of the revision's `sealedAt` (frozen in the snapshot). `issue_date` and `reference`: the UTC date of `issueStartedAt` and the document reference, supplied only by the issued render (neither exists at checkpoint). All printed dates are UTC dates (decision DR-14) |

Custom inputs are never catalog fields and cannot read other records. A field node says what to do when a value is missing: `onMissing` `error` (default; blocks preview and issue) or `blank`. There is no silent placeholder text.

### 3.3 Conditions and repeats

A `section` prints its body only when its `condition` is true. Conditions are a small expression tree over operands (`valueRef` or `literal`): `eq ne gt gte lt lte in empty notEmpty and or not`, at most 10 arguments and 12 levels deep. There is no scripting. A table row with `repeat: {over, as: "item"}` prints once per item of a collection input (zero items prints no rows).

### 3.4 Resolution order (security-relevant)

1. Authorize the caller for the document, then for every catalog field the template or content references in any branch (static analysis). A missing capability fails the whole request before any value is read (D01 P04, P29) with an error that names no branch, option or value.
   Every `record` input is validated on the server: the record must exist in the same organization, be readable by the caller and belong to an enabled module. A foreign, deleted or unreadable record never resolves and gets the same `not_found` as a missing one (D01 P16, P17); the client never supplies a record's data, only its id.
2. Read the values of the inputs that conditions use.
3. Evaluate conditions; read source values only for fields in visible branches.
4. Record the result in `resolved.values` (keyed `source:alias.field`, `input:id`, `system:id`) with `origin` (`input`, `record`, `override`, `default`, `system`, `missing`), the record's `recordUpdatedAt` for explicit refresh, and `sourceValue` when overridden. `system:issue_date` and `system:reference` are never part of the snapshot: neither exists until issue starts, so the issued render supplies them (`settings.mark = issued`) and a preview prints "Preview / not issued" with no date or reference. Fields that use them should set `onMissing: blank`.

The classification and `requiredAccess` come from step 1 (all branches), not step 3, and the author's `declaredClassification` (raise only; default standard) is one more contributor, so a hidden salary line still makes the document Restricted. Authors who want a Standard certificate and a Restricted one should publish two templates; D14/D17 own that guidance.

**Label drops.** A checkpoint whose computed label is lower than the previous revision's label fails with 422 `classification_lowering_denied` unless an owner/admin completed a classification review (event `document.classification_lowered`, with reason) on the current working copy version. Removing the field that forced the higher label is therefore a reviewed act, not a silent one (D01 section 5). The previous revision's artifacts keep their label.

### 3.5 Limits (enforced by document-core and the API)

Canonical content at most 1,000,000 bytes; at most 500 top-level blocks, 12 nesting levels, 60 inputs, 200 collection rows, 20,000 characters per text node, 40 assets per revision, 5 MiB per image (png, jpeg or webp; no SVG), 100 pages per render.

## 4. Field catalog (`field-catalog.v1.json`)

47 fields across `organization`, `employee`, `client`, `project` and `system`, each with a stable id, type, English and Arabic labels, classification, required capability, owning module and the real source (`table`, `column`, `resolver`). All columns were checked against `backend/app/migrations.py`. Restricted fields are exactly D01's four (`salary`, `national_id`, `passport_number`, `date_of_birth`), read through the PII vault resolver so encryption and masking settings never widen access. Confidential: `employee.personal_email`, `alternate_phone`, `address`, `passport_expiry` and `project.contract_value` (decision request DR-1). Arabic labels are machine drafts (`labelReview: machine_draft`) until a named reviewer signs off. The catalog is repository data, versioned with the app, and read-only to tenants; `GET .../field-catalog` returns only entries the caller may use.

## 5. Envelopes (`envelope.schema.json`)

**Working copy** `rook.working-copy`: `documentId`, `version`, `updatedAt`, `content`, `inputValues`, `overrides` (the author's document-only overrides of source values, keyed `source:alias.field`) and the optional `declaredClassification`. One per document; saves are optimistic.

**Revision** `rook.revision` (sealed, immutable): `revisionId`, `documentId`, `orgId`, `sequence` (gap-free per document), `sealedAt`, `sealedBy`, `authoredWithCoreBuild`, `template` pin, `content`, `inputValues`, `resolved`, `assets` (id, role, mime, bytes, sha256), `branding` snapshot (names, brand colour, asset ids for logo/stamp/signature/letterhead), `provenance` (`template`, `blank`, `legacy_letter`, `import`, `correction`), `classification`, `requiredAccess`, and three hashes: `contentHash` (canonical JSON of content), `resolvedHash`, `snapshotHash` (content, inputs, resolved, assets, branding, template, classification, requiredAccess). Hashing uses RFC 8785 canonical JSON; the example validator uses a Python equivalent that is exact for this ASCII-keyed data, and production code must use a real JCS library in both Python and JavaScript.

**Template** `rook.template`: version pin, `kind` (`catalog`|`company`), `slug`, category (the four SPEC groups), tags, localized title and description, locales, declared classification, `origin`, `review` (status and named reviewers supplied by the coordinator, never invented), synthetic `sampleData`/`sampleSource` for preview, and the content. Catalog templates are read-only; customization makes a company copy that records its source version and is never overwritten by catalog updates. Reusable content is pinned per node (`contentVersions`).

**Numbers.** Everything that is hashed (content, input values, resolved values) uses the I-JSON profile: integers, strings, booleans and null only, never floating point. A decimal quantity or an amount is a string such as `"2.50"` that the resolver produces with the field's decimals (currency fields use the currency's exponent); condition operands compare numbers as decimals. Page geometry in render manifests is floating point because manifests are not hashed.

**Refresh.** Changing a source record never alters a document. `POST .../refresh-sources` returns, per source value, `{current, snapshot, changed}` for the author to accept or decline field by field; accepting copies the current record value into the working copy, and the next checkpoint captures it.

## 6. API surface

All paths are under `/api/v1/organizations/{org_id}/doc-engine` (tag `doc-engine`). "Edit" means `EDIT_ROLES` plus the D01 grant rules; "Manage" means owner/admin plus the D01 rules. Every route is human-only. Request and response bodies use the schemas named in section 14; `document-core/schema/examples/experience-certificate/api-examples.json` holds validated samples for frontend mocks.

| Method and path | Gate | Notes |
|---|---|---|
| `GET /documents`, `GET /documents/{doc}` | read | Paged `documentSummary` items; unreadable documents are absent from lists and a 404 on direct access |
| `POST /documents` | edit, idempotent | Body `createDocumentRequest` (a published template version, or a blank document with language and title); returns 201 `documentSummary` and creates working copy v1. Imports are created by the import flow (D21 to D23) |
| `GET/PUT /documents/{doc}/working-copy` | read/edit | `expectedVersion`; 409 `version_conflict`. PUT may carry `X-Editor-Session`: the server then also checks that the session is active, unexpired, for this user and document and in mode `edit` |
| `POST /documents/{doc}/resolve` | edit | Resolve inputs; returns values and missing-value errors; writes nothing |
| `POST /documents/{doc}/refresh-sources` | edit | Comparison only |
| `POST /documents/{doc}/classification-reviews` | manage | Lower the declared label (`classificationReviewRequest`); 422 `classification_lowering_denied` while any branch still needs a higher label; writes a new working copy version, never touches existing artifacts |
| `POST /documents/{doc}/revisions` | edit, idempotent | Checkpoint; `purpose` `preview` or `submit`; seals a revision |
| `GET /documents/{doc}/revisions[/{rev}]` | read | Revision includes required-access evaluation result for the caller |
| `POST /documents/{doc}/revisions/{rev}/approvals` | edit, idempotent | Submit; one pending request per revision |
| `GET /approvals` | read | Filter by `state`, reviewer |
| `POST /approvals/{apr}/decision` | assigned reviewer | `approve`/`return`; Restricted rules and `soleApproverReason` per D01 amendment |
| `POST /approvals/{apr}/withdraw`, `/reassign` | edit-own / manage | |
| `POST /documents/{doc}/revisions/{rev}/issue` | manage, idempotent | Starts issue: binds the reference and queues the issued render; answers 202 `issueResult` with `state: issuing` and the job id (section 8) |
| `GET /documents/{doc}/revisions/{rev}/issue` | read | Current `issueResult`: `issuing`, `issued` (with the issued artifact id) or `failed` (with the code); 404 only if no issue was ever started |
| `POST /documents/{doc}/revisions/{rev}/issue/cancel` | manage, idempotent | Cancels an in-progress issue: cancels the job, records `failed` with code `canceled`, revision back to `approved`, reference stays bound; 409 `invalid_transition` otherwise |
| `POST /documents/{doc}/revisions/{rev}/revoke-issue` | manage | Only for an `issued` revision (409 otherwise); reason required; D01's terminal `issue_revoked` |
| `POST /documents/{doc}/archive`, `/restore`, `/delete-request`, `/delete-restore` | manage | D01 container machine |
| `POST /documents/{doc}/revisions/{rev}/render-jobs` | read on that revision | Body `renderJobCreateRequest` (no `mark`); preview renders only (the server sets `mark: preview`); idempotent by `canonicalKey`; returns the existing job/artifact if one matches |
| `GET /jobs/{job}` | read | |
| `GET /artifacts/{art}` | read | Manifest |
| `GET /artifacts/{art}/content` | read | Proxied bytes; always for Confidential/Restricted; re-authorized every call |
| `POST /artifacts/{art}/download-links` | read, Standard only | Signed URL, at most 60 seconds; not idempotent (every call mints a new link) |
| `GET/POST/DELETE /documents/{doc}/access-grants` | manage | Internal user rights |
| `POST/GET/DELETE /artifacts/{art}/recipient-grants` | manage | Issued artifacts only. Token returned once (`recipientGrantCreated`); 256-bit random token stored only as a hash; default expiry 7 days; view-only unless `download` is set; a replayed POST returns `recipientGrantReplay` without the token |
| `POST /artifacts/{art}/deliveries`, `/{dlv}/confirm`, `/{dlv}/cancel` | manage | D01 delivery machine; D19 defines the body |
| `POST /artifacts/{art}/signing-requests`, `/{sig}/cancel` | manage | D26 defines the body |
| `GET /templates[/{tpl}]` (paged `templateSummary`), `POST /templates` (customize/create), `PUT /templates/{tpl}/draft`, `POST /templates/{tpl}/publish`, `/retire`, `/restore` | read / manage | D01 template table |
| `GET /content-items…` | read / manage | Same shape as templates (D14) |
| `GET /field-catalog` | read | Filtered to what the caller may use |
| `GET/PUT /settings` | read / owner for exception | `expectedVersion`; `orgSettings` |
| `POST /documents/{doc}/editor-sessions` | edit | Body `editorSessionCreateRequest` (`mode`, `transport` = `iframe` or `window`); window transport also returns the single-use `handoffCode` (section 7) |
| `POST /editor-sessions/redeem` | edit | Called by the host only; body `editorSessionRedeemRequest`; one use per code (section 7) |
| `POST /documents/{doc}/suggestions`, `POST /suggestions/{sug}/apply`, `/reject`, `/undo` | edit | Body `createSuggestionRequest`; 201 `suggestion`; refused with 403 `classification_blocked` before any provider call when the eligibility rules in section 10 fail; needs AI enabled |

Public recipient pages live outside the organization path (`/api/v1/share/{token}/…`, defined by D19). They accept only a token and, for Confidential/Restricted, an email one-time code; they never take an organization id.

## 7. Editor bridge (`bridge.schema.json`, protocol `rook.bridge` v1)

**Isolation.** The editor runs on its own dedicated origin (deploy-configured, for example `https://editor.<deployment>`; never the app or API origin, and it sets no cookies and must not be served from a host name that shares a domain-wide cookie scope with the app or the API). Every response from it carries `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <the exact host origin(s)>`, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. D04 may relax `style-src` only with evidence that Tiptap needs it. The editor holds no cookie, token or API URL; its only I/O is `postMessage` with the host.

**Embedding (iframe transport).** `<iframe src="https://<editor-origin>/editor/#s=<sessionId>" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" allow="">`. `allow-same-origin` is required: a sandboxed frame without it reports the origin `"null"`, which the host rejects by design. It is safe here because the frame's origin is a different origin from the host's, so it gives the frame no access to the host. The sandbox deliberately omits `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads` and `allow-pointer-lock`.

**Addressing.** The host calls `postMessage(message, editorOrigin)` with the exact origin, never `"*"`. The editor calls `postMessage(message, hostOrigin)` where `hostOrigin` is an exact origin from the editor's deployment configuration (one per environment); it is never read from a message, the referrer or `location.ancestorOrigins`, and never `"*"`. Together with `frame-ancestors` this means only the configured host can embed the editor and only the configured host receives its messages.

**Bootstrap.** The host puts the `sessionId` in the URL fragment (fragments are not sent to servers). A session id is an identifier, not a credential: all authority rests on the host's checks below. The editor reads it, includes it in every message and sends `ready` as soon as it has loaded.

**Message directions.**

| Editor to host | Host to editor |
|---|---|
| `ready`, `change`, `previewRequest`, `assetRequest`, `fieldQuery`, `handoffAck` (window transport), `error` | `init`, `saveAck`, `saveRejected`, `previewResult`, `assetResponse`, `fieldResult`, `handoff` (window transport), `error` |

**Flow.** `ready` (editor) → `init` (host: mode, version, content, inputValues, permissions, a catalog subset limited to what the user may use, theme, locale) → `change` (editor: full content, `seq`, `baseVersion`, hash; debounced) → host saves via the API → `saveAck {seq, version, contentHash, updatedAt}` or `saveRejected {seq, code, currentVersion?}`. Also `fieldQuery`/`fieldResult` (field picker; results are filtered by the same permission rules as the `init` catalog, so a field the user may not use is simply absent), `assetRequest`/`assetResponse` (bytes as base64, never a URL), `previewRequest`/`previewResult` (host checkpoints and queues a render, then reports `queued` then `ready` with the artifact id), and `error`. The editor's `contentHash` is a transport integrity check only: the host forwards it and the **server** recomputes the canonical hash and refuses a mismatch with 422 `validation_error`, so the Flutter host needs no canonical-JSON implementation (decision request DR-13).

**Host validation, in order, drop on first failure:** (1) `event.origin` equals the configured editor origin exactly; (2) `event.source` is the frame or window the host opened for this session; (3) size at most 1 MiB (the host never receives `assetResponse`; its 8 MiB limit is what the editor accepts); (4) parse and validate the envelope (unknown properties rejected); (5) `protocol` and `version` are supported; (6) `sessionId` and `documentId` match the live session; (7) for window transport the `instanceNonce` equals the nonce fixed by the first valid `ready` of this session instance (and later stored by redeem); (8) `id` is unseen; (9) `type` is one of the editor-to-host types; (10) at most 10 `change` per second; (11) the payload validates. Failures at (1) and (2) get no reply, so a foreign window learns nothing; failures from (4) on get an `error` reply to the validated source. A second window or frame that sends `ready` for the same session is ignored.

**Editor-side validation.** The editor accepts a message only if `event.origin` equals its configured `hostOrigin`, `event.source` is `window.parent` (iframe) or `window.opener` (window transport), the envelope and payload validate, `sessionId` equals the one in its URL fragment, the id is unseen and the type is a host-to-editor type. It accepts `init` once per load (a reload handshake sends a fresh `init`), limits `assetResponse` to 8 MiB, and drops everything else without a reply. A page that merely opens the editor URL sees an editor waiting for an `init` it can never deliver.

**Ordering, retries and tabs.** The host handles `change` messages per session in `seq` order. A `change` with a `seq` already acknowledged returns the earlier `saveAck` when the hash matches and `saveRejected` (`invalid_content`) when it does not. If a `saveAck` is lost the editor resends the same `seq` after 5 seconds, at most 3 times, then shows an offline notice and keeps its content. A new `ready` from the same window and nonce is a reload: the host sends a fresh `init` with the latest saved version, and the editor sends a `change` if its local content differs. Two editors on one document hold two sessions; saves are optimistic on `version`, so the later saver gets `version_conflict` and the editor offers reload (no merging in v1).

**The editor never receives source values.** `init` carries content, the author's own typed inputs and a catalog of field labels, not resolved employee, client or project values: field chips show labels, and values appear only in the rendered preview, which the host obtains through the normal authorized API. A compromised editor therefore cannot read Restricted data it was never sent.

**No generic proxy.** The host performs only the enumerated operations, each scoped to the session's document. It never forwards a path, URL, header or method supplied by the editor, and never sends credentials or tokens into the editor. Source data travels as already-resolved values in `init` or API-checked results, never with credentials.

**Sessions and the dedicated-page fallback.** `POST .../editor-sessions` (`editorSessionCreateRequest`) returns a `sessionId` valid 15 minutes, renewable only by the host; if the host window closes the session ends. When the iframe cannot be used the host sets `transport: window`, opens the editor with `window.open(url + "#s=" + sessionId)` **without** `noopener` (it needs `window.opener`), and the response includes a `handoffCode` valid 60 seconds and single use. The sequence is:

1. The editor window generates a random `instanceNonce` (128 bits) and sends `ready` carrying it.
2. The host validates the message (origin, source, nonce present) and sends `handoff {code}` to that window with the exact editor origin. The code travels only by `postMessage`, never in a URL.
3. The editor echoes it in `handoffAck {code}`.
4. The host calls `POST /editor-sessions/redeem` (`editorSessionRedeemRequest`: session id, code, `instanceNonce`, `editorOrigin`) using the user's own authenticated request. The server accepts it once, only if the code is unexpired and unused, belongs to this session, document and user, and `editorOrigin` equals the configured editor origin; it stores a hash of the nonce and marks the code used.
5. The host sends `init`. From then on every editor message must carry the same `instanceNonce`.

A stolen or replayed code is useless: redeeming needs the host's authenticated request, a code works once, and a second window cannot present the nonce of the first. The editor itself never calls the API.

**What the session enforces, and what it does not.** The session record is checked by the server on saves that carry `X-Editor-Session` (active, unexpired, same user and document, mode `edit`), which gives the 15-minute expiry real effect; everything else rests on the host's checks above, because the editor never talks to the server. The stored nonce hash proves which window redeemed the code, not more. With window transport the editor keeps `window.opener`, so a compromised editor page could navigate the host window; the editor origin is first-party code under the CSP above, and that residual risk is accepted and recorded. `hostOrigin` must differ from `editorOrigin`. The redeem call accepts `http://localhost` only when the server runs in development.

## 8. Render and artifacts (`render.schema.json`)

**One build.** A single document-core bundle (`coreBuild {version, sha256}`) is used by the editor and by the renderer. Python resolves values and hands the render page content plus resolved values; it never maps nodes to HTML itself.

**Render request.** `{revisionId, coreBuild, settings}` where settings are page size, orientation, presentation, digits and `mark`. The server chooses `mark`, never the client: `preview` prints "Preview / not issued" with no reference or issue date and is the only mark the render-jobs route produces (it rejects a client-supplied `mark`); `issued` prints the reference and the issue date and is created only by the issue action below. The worker loads the render page in headless Chromium with network access denied except an in-process asset map (CSP and request interception), injects the payload, and waits for `window.__rookRender.status` to become `ready` or `error`. `ready` means fonts are loaded (`document.fonts.ready`), every image decoded and layout unchanged for two consecutive frames. It never prints on a timer. The signal also lists `pageCount`, `anchors` and structured `errors` (`missing_value`, `missing_asset`, `font_unavailable`, `unsupported_schema_version`, `invalid_content`, `layout_overflow`, `access_revoked`).

**Issue sequence.** D01 puts reference allocation and artifact verification in one unit of work, but an issued PDF prints the reference, so it cannot be verified before the reference exists. D02 specifies two committed steps behind one human action, tracked in an issue record per revision (`attempt`, `state`, `jobId`, `issueStartedAt`, `requestedBy`; D05 owns the table) with states `issuing`, `issued` and `failed` (a revoked issue is D01's terminal `issue_revoked`). Decision request DR-10 asks the coordinator to record the wording in D01.

1. `POST .../issue` (idempotent) runs, in one unit of work: the D01 guards (approved revision, current access and source capabilities, no live or successful issue); binding the document's reference (allocated on the document's first issue with the single-statement counter update; a later attempt reuses the bound reference); creating the issue record with `attempt` one higher than the last and state `issuing`; moving the revision from `approved` to `issuing`; enqueuing a render job (`kind: render_pdf`, `mark: issued`, `issueAttempt`, `requestedBy` = the caller); and the event `document_engine.document.issue_started`. The answer is 202 `issueResult` (`issuing`, `attempt`, `reference`, `jobId`, `issueStartedAt`). Until transactional batches are enabled these are ordered writes, not one atomic unit: D05 orders them (issue record first, job last) so that a crash leaves a state the sweeper in step 3 can resolve.
2. The worker re-authorizes `requestedBy` (current membership, role, module, grants and source capabilities), renders with `mark: issued` printing the reference and `system:issue_date` (the UTC date of `issueStartedAt`, decision DR-14), verifies the result (hash, page count, anchors present, classification inherited) and commits the artifact; its manifest records what was printed in `issued`. In one conditional update it then sets the issue record to `issued` **where the state is `issuing` and `jobId` is this job's id**, stores `artifactId` and `issuedAt`, and moves the revision to `issued`, emitting `document_engine.document.issued` (a system actor acting for the requester). A stale job whose attempt was superseded or canceled changes nothing. Clients poll `GET .../issue` or the job.
3. Failure, cancel and sweep. The conditional write that marks the job `failed`, `canceled` or `expired` also sets the issue record to `failed` (codes `render_failed`, `access_revoked`, `canceled`, `timeout`) and the revision back to `approved`, and emits `document_engine.document.issue_failed`; the sweeper that expires jobs applies the same write to jobs it expires. `GET .../issue` then returns the `failed` variant. The reference stays bound to the document and the next `POST .../issue` reuses it as the next attempt, because a terminal job never blocks a new canonical key. `POST .../issue/cancel` ends an in-progress attempt the same way (code `canceled`). `revoke-issue` is valid only for an `issued` revision (409 otherwise). Archiving or requesting deletion of the document cancels an `issuing` attempt first. Approvals sit on the sealed revision and cannot change while it is `issuing`.
4. Only an `issued` artifact may be referred to by grants, deliveries and signing requests; approvals refer to the sealed revision; the preview artifact is never the issued artifact. A reference is never reused; numbering gaps appear when a document with a bound reference is abandoned or deleted, or an issue is revoked.

**Artifact manifest** `rook.artifact-manifest`: artifact, document, revision and org ids, `kind` (`rendered_pdf`, `signed_pdf`, `signing_evidence`, `import_original`, `overlay_pdf`), storage `state` (`pending` → `uploaded` → `committed`, or `quarantined`/`failed`), core build, browser name and version, fonts (family, sha256, license), settings, content schema version, `contentHash`, `resolvedHash`, `classification`, page sizes, signing `anchors`, the PDF's sha256 and size, `issued` (what an issued render printed: the reference and the UTC issue date, present exactly when `mark` is `issued`) and `storageKey`. The printed reference and date are not covered by `resolvedHash` because they do not exist at checkpoint; the manifest's `issued` block records them and `pdf.sha256` binds them to the bytes. Regeneration (new core build, new settings) always creates a new artifact id; bytes and hash of an existing artifact never change (D01 P19).

**Storage key.** `org/<org>/documents/<doc>/revisions/<rev>/artifacts/<art>` using the random part of each opaque id. No names, titles or integers. Written once with put-if-absent. Restricted content is never reachable by a signed URL.

**Signing coordinates.** Units are PDF points. Origin is the bottom-left of the page box; y grows upward. Rendered pages have rotation 0 and a crop box equal to the media box. Imported originals record real rotation and crop box and D24 defines the transform. Provider adapters convert to the provider's convention, for example normalized fractions from the top-left: `x/W`, `1 - (y+h)/H`, `w/W`, `h/H`. For the example anchor (x 90, y 150, w 170.08, h 56.69 on 595.28 × 841.89) that gives about `0.1512, 0.7545, 0.2857, 0.0673`. This conversion is illustrative; D26 confirms it against the provider's documentation. One anchor is emitted per visible `signature` node, keyed by `role`; a role with no anchor, or an anchor clipped by its page, blocks sending.

**Core build retention.** Every build referenced by a non-purged revision or issued artifact is kept (archived in object storage by sha256) so an old revision can be re-rendered identically; D10 sets the retention period (decision request DR-6). A revision whose schema major version no build supports fails with `unsupported_schema_version`.

## 9. Jobs (`job.schema.json`)

States `queued`, `claimed`, `succeeded`, `failed`, `canceled`, `expired` (`expired`: never claimed within 1 hour of creation, or the lease lapsed on the last allowed attempt; a sweeper marks it; `failed`, `canceled` and `expired` are terminal). Kinds: `render_pdf`, `scan_upload`, `import_extract`, `import_ocr`, `overlay_compose`, `ai_suggest`, `signing_reconcile`, `purge_reconcile`, `compact_previews`. A job holds references only (revision, render request, document id); never document bodies, values, tokens or credentialed URLs. It names the user it works for in `requestedBy` (always a user for a render, `system` for maintenance), and the worker re-checks that user's access. This contract defines the input shape of `render_pdf` and `compact_previews`; each other kind's owning task adds its shape with a minor version bump (D21, D22, D24, D26, D28). `canonicalKey` is unique per organization among jobs that are `queued`, `claimed` or `succeeded`; a terminal failed, canceled or expired job never blocks a new one. For rendering it is `sha256("render_pdf|<revisionId>|<coreBuild.sha256>|<sha256 of canonical settings>")`, and the settings include `mark`, so a preview and an issued render never share a key; an identical request returns the existing live or succeeded job or artifact. Whether an artifact id belongs to a job or to an attempt: one artifact id per successful job, minted when the job is created, and a retry of the same job writes the same object key only if it is absent (put-if-absent), so a non-deterministic PDF cannot replace committed bytes.

Claim: one conditional update (queued with attempts below max, or claimed with an expired lease) sets a new `leaseToken` and 120-second `leaseExpiresAt`. The worker heartbeats every 30 seconds. Publish: a conditional update that still matches the `leaseToken`; a stale worker changes nothing, and a second publish of the same job inserts nothing (artifact insert is keyed by job id). Execution is at-least-once, publication idempotent. Retries back off from 5 seconds doubling to 5 minutes, at most 3 attempts for rendering and 2 for import. Cancellation is cooperative (`cancelRequested`). The worker re-authorizes at claim and again before publishing; if access was revoked the job fails with `access_revoked` and publishes nothing (D01 P11). Limits: normal render 120 seconds, import or OCR 5 minutes, files 20 MB and 100 pages, 2 GB processing memory per slot (a budget to verify on the deployment hardware, not a measured result). Initial concurrency is 2 slots; contention on the single-writer database is a D09 load-test item.

## 10. AI suggestions (`suggestion.schema.json`)

A suggestion is bound to a working copy `baseVersion` and `baseContentHash` and is a patch or a report, not a conversation. The kinds `draft`, `rewrite` and `translate` return operations; `find`, `summarize`, `check`, `fields` and `message` return `findings` (short texts, optionally tied to a node) and no operations. Operations: `replaceInline` (new inline content for one paragraph, heading, list item or table row cell) and `insertParagraph` (text and line breaks only, never a field; its `afterNodeId` must be a top-level block or a block inside a section, not a list item or table row). Rules, all checked before anything is stored: every op's node (`nodeId`, or `afterNodeId` for an insert) must be in `scope.nodeIds`; inserted blocks need node ids that are not already in the document and are unique within the suggestion; replacement content must contain exactly the same field nodes as before, node for node and including `format` and `onMissing`, so field ids and financial facts held in fields are untouchable (a replacement that changes digits or amounts in literal text is allowed but flagged `numbers_changed` and highlighted in the preview); no op can touch inputs, conditions, signature, image, section or repeat structure; at most 50 ops; any malformed, out-of-scope or stale patch (hash differs from the current content) is rejected (`validation_error` or `stale_suggestion`). The caller previews and accepts, rejects or undoes. Applying records `applied` (the working copy version and content hash after applying, and the inverse operations as the pre-image); undo is valid only while the content still hashes to that value, otherwise the normal editor undo applies. Suggestions expire after 15 minutes.

**Eligibility and refusal.** AI help is decided per selected node, before any provider call, with `classification_blocked` (403) on refusal: a node is refused if it refers to a field above Standard (Confidential fields need the organization's `allowConfidential` consent), and a document whose Restricted label comes from `declared` or `import` gets no AI at all, because its literal text may itself be sensitive. The provider never receives a resolved value: it sees node text in which each field is an opaque placeholder, so a document that is Restricted only through PII fields (`pii_source`) can still use AI on nodes that refer to no field above Standard. D01 section 5.1 says "Restricted: denied"; this contract reads that as content that is Restricted by declaration or import, or fields above Standard, and decision request DR-15 asks the coordinator to confirm that reading or choose the stricter one (no AI on any Restricted document, which would also change the example). The organization must have enabled AI and recorded consent (`orgSettings.ai`), and the user must be able to edit.

Imported and extracted text is untrusted data: it is passed to the model only as quoted content with a provenance flag and gives it no tool authority. The model has no tools: it cannot approve, publish, send, sign or delete anything. Usage (token counts) is stored per suggestion for metering. If the provider fails or limits are hit, the manual path is unaffected.

## 11. Provider interfaces

Adapters are small Python interfaces owned by later tasks; this contract fixes their inputs, outputs and guarantees so tasks can be built and tested against fakes. Real provider accounts, endpoints and authentication details are deployment prerequisites recorded in `processor-checklist.md`; none are asserted here.

| Interface | Operations | Guarantees |
|---|---|---|
| `SigningProvider` (D26) | `create_request(artifactRef, recipients[], anchors[], options, idempotencyKey)`; `get_request(id)`; `cancel_request(id)`; `fetch_signed_artifact(id)`; `verify_webhook(headers, body) → NormalizedEvent` | Idempotent create; webhook authenticity verified before any state change; normalized events `{providerEventId, providerRequestId, type: accepted\|viewed\|partial\|completed\|declined\|expired\|canceled, occurredAt, recipientRole?}`; dedupe by `providerEventId`; unknown or out-of-order events are quarantined and never reopen a terminal state; outage leaves the request pending, no image fallback |
| `AiGateway` (D28) | `suggest(request) → Suggestion` | Org-enabled; minimum authorized content; structured output validated against `suggestion.schema.json`; `store=false` where supported (not a zero-retention guarantee); credentials server-side |
| `OtpSender` (D19) | `send_code(recipient, purpose)`; `verify_code(recipient, code)` | Rate limited; code never logged; recipients must be named for Confidential/Restricted |
| `UploadScanner` (D21) | `scan(bytes) → clean\|infected\|error` | Fails closed: `error` quarantines |
| `ImportProcessor` (D22) | `extract(original) → Revision-ready content + warnings`; `ocr(original)` | Self-hosted; original preserved on failure; critical fields flagged for confirmation |

## 12. New persistence and platform obligations introduced by D02

D01 reserved the `doceng_` tables. D02 adds three: `doceng_org_settings` (the `orgSettings` object: sole-approver exception, AI and signing consent, versioned), `doceng_editor_sessions` (session id, document, user, transport, editor origin, expiry, hashed handoff code and hashed instance nonce) and `doceng_idempotency_keys` (section 1; no response bodies). All three carry `org_id` and join D01's list for `tenant.ORG_TABLES`, export, purge and the restore drill. Hashed secrets (the recipient token hash, the handoff code hash, the instance nonce hash and the idempotency fingerprint) are excluded from the owner export by the same redaction list that already handles API key hashes (D05 adds the columns). `orgs.public_id` (opaque org id) is an additive column, not a `doceng_` table. D05 owns column and index design; no DDL is applied by D02.

## 13. Compatibility and versioning

- Every schema and every stored object carries `schemaVersion` as `MAJOR.MINOR`. A minor change is additive: old readers must ignore nothing (the schemas forbid unknown properties on the wire, so additive means a new optional property introduced together with the minor bump). A major change requires a registered pure migration `migrate(from, to)` in document-core with fixtures; stored revisions are never rewritten, they are migrated in memory when rendered or edited.
- Unsupported versions are rejected with 422 `unsupported_schema_version` at the API, `error` in the bridge, and `unsupported_schema_version` in the render signal. A reader checks `schemaVersion` before any structural validation, so a newer document fails with that code and not with a confusing `validation_error`. A new enum value or node type is a minor change only if every older reader rejects it cleanly by version; otherwise it is a major change.
- Migration tests: for each migration, a fixture of the old version, the expected new version, and a proof that the old revision still renders identically using its pinned build.
- Catalog and template migration: catalog templates are versioned by `versionNumber`; companies that customized keep their copy and see an "update available" notice, never an automatic change. Content pins update only by explicit action.
- Legacy letters stay as originals. An editable copy sets `provenance.origin = legacy_letter`, `legacyLetterId`, and never presents current employee data as the historical content (D01 P21).
- Contract changes after this version go through the D01/D02 owner and bump the versions above; no task may substitute a private unversioned contract.

## 14. Schema index

| File | Defines |
|---|---|
| `common.schema.json` | Ids, timestamps, hashes, localized text, classification, capability |
| `document-content.schema.json` | Document content: page, inputs, blocks, inline nodes, conditions, formats |
| `envelope.schema.json` | `workingCopy`, `revision`, `template`, `inputValues`, `resolvedValue`, `classification`, `requiredAccess`, `assetRef`, `branding`, `provenance` |
| `field-catalog.schema.json`, `field-catalog.v1.json` | Catalog schema and the 47-field v1 catalog |
| `bridge.schema.json` | `rook.bridge` messages |
| `render.schema.json` | `coreBuild`, `settings`, `renderRequest`, `renderSignal`, `anchor`, `artifactManifest` |
| `job.schema.json` | `job` |
| `suggestion.schema.json` | `suggestion`, `op` |
| `api.schema.json` | Errors, paging, working-copy and approval requests, `approval`, `issueResult`, `orgSettings`, editor session, recipient grant |
| `examples/experience-certificate/` | One mixed English/Arabic example set across all of the above |
| `validate_examples.py`, `build_example.py`, `schema_lib.py` | Standard-library validator, example generator and shared helpers |

## 15. Decision requests (proposed resolutions; accepted unless the coordinator objects)

- **DR-1 Field classification.** Catalog treats `employee.personal_email`, `alternate_phone`, `address`, `passport_expiry` and `project.contract_value` as Confidential and other listed fields as Standard. D01 names only four Restricted fields. A template that references a Confidential field becomes Confidential, so offer letters (home address) need an explicit grant for members. Proposal: keep as is; revisit with HR content review in D17.
- **DR-2 Route prefix.** `/doc-engine` (tag `doc-engine`), not added to any agent scope. Renaming later is cheap before D06.
- **DR-3 Opaque ids.** 26-character base32 ids with type prefixes; `orgs.public_id` added by D05. Integer `{org_id}` stays in paths.
- **DR-4 Error shape.** Keep `detail` as a string and add `code` and siblings, so the existing Flutter parser keeps working.
- **DR-5 Images.** Raster only (png, jpeg, webp) in v1; the repository's SVG stamp and signature assets are converted to PNG when added to a revision. Avoids SVG sanitization risk.
- **DR-6 Core build retention.** Keep every build referenced by an issued revision for as long as that artifact is retained; D10 records the storage and cost.
- **DR-7 Signing provider licensing.** DocuSeal's licensing and API/embedding terms are unresolved (see `dependency-license-ledger.md`). D26 must not start until a human confirms the license path or picks another provider behind the `SigningProvider` interface.
- **DR-8 Optional restricted lines.** An optional salary line makes a whole template Restricted (example). Catalog authoring guidance: publish separate templates (D14, D17).
- **DR-9 Reference format.** `<CATEGORY>-<sequence>` (for example `EXP-000124`), per organization and category, allocated at issue; category codes are chosen by D18.
- **DR-10 Issue wording in D01.** D01's issue row says the reference is allocated in the same unit of work as artifact verification, which cannot hold because the issued PDF prints the reference. Proposal (D01 amendment A2): add the revision state `issuing` (`approved` to `issuing` to `issued`; back to `approved` on failure or `cancel-issue`), the event `issue_failed`, a system actor for `document.issued` acting for the requesting user, the rule that `revoke-issue` applies only to `issued`, and the wording "reference bound and render queued in one unit of work; `issued` only after the verified artifact is committed". It also adjusts D01's "never reused after cancel": a bound reference stays with its document across failed attempts. D01 is closed, so only the coordinator can accept this.
- **DR-11 Break-glass support access.** v1 has none: platform super-admins get no implicit access to customer documents (section 1). If support access is ever needed it needs its own versioned policy, explicit customer consent, time limits and an audit event.
- **DR-12 Idempotency carve-out.** Doc-engine routes replay from live state with no stored bodies (section 1), which deviates from ARCHITECTURE.md section 10.5. Proposal: record the carve-out in section 10.5 and keep the financial cache unchanged.
- **DR-13 Canonical hash side.** The server recomputes `contentHash`; the Flutter host does not implement canonical JSON; the editor's hash is a transport check (section 7).
- **DR-14 Dates are UTC (decided by the coordinator on 2026-10-08).** `system:today` is the UTC date of `sealedAt` and `system:issue_date` the UTC date of `issueStartedAt`. An organization ahead of UTC that issues early in its morning prints the previous local date. A per-organization time zone (an `orgs.timezone` column) is a later change and a minor schema bump.
- **DR-15 AI eligibility.** Per selected node and by `restricted_reason`, never sending resolved values (section 10), instead of by document label alone. Needs the coordinator's confirmation against D01 section 5.1.

## 16. Acceptance mapping and limitations

| Packet requirement | Status |
|---|---|
| Versioned schemas and examples | Done: nine schema files, catalog, one example set; all validate; 98 negative cases rejected; each of 23 deliberate weakenings tried on the latest rules was caught |
| API examples | Done for 24 representative calls (validated against the shapes above); request bodies for deliveries, signing and import are left to D19, D26 and D22 |
| Editor protocol | Defined and validated on a 12-message iframe session and a 4-message dedicated-page fallback; not exercised in a browser |
| Dependency and license ledger | Done as an unresolved-risk ledger; several licences need human or counsel confirmation |
| Processor checklist | Done as a per-processor checklist; production values are prerequisites, not claimed |
| One mixed English/Arabic example satisfies all contracts | Done for the data contracts; rendering fidelity of Arabic shaping and bidi is unverified until D10 |
| Source data never travels with credentials | Defined (sections 7 and 8); needs proof in D04 and D10 tests |
| Contract changes are versioned | Section 13 |

Limitations: no PDF, Chromium, Tiptap, DocuSeal, AI or OCR component was run; the validator is a deliberately small JSON Schema subset (stated in `schema_lib.py`); canonical hashing is Python-only here; Arabic labels are machine drafts; the example hashes and PDF digest are synthetic. D03 must implement document-core against these schemas and add the JavaScript side of canonical hashing; D04 must prove the bridge in a browser.

### Conditions carried to downstream tasks (accepted, not fixed here)

| Item | Condition | Owner |
|---|---|---|
| Manifests for imported and signed artifacts (no browser/fonts, no crop box) | Add per-kind manifest variants and page media/crop boxes with a minor version bump | D22, D24, D26 |
| Depth and size guards, nginx body limit, put-if-absent and 60 second URLs in `ObjectStorage` | Implement and test; record the deployment settings as prerequisites | D03, D06, D07 |
| Full RFC 8785 test vectors in both languages | Shared fixtures including numbers-as-strings, duplicate keys and surrogates | D03 |
| Free-text channels (`detail`, error `message`, `nodeId` in signals) | Server-side fixed templates and a test that caller-supplied text never appears | D06, D10 |
| Request and response bodies still without schemas | Revision summary, resolve, refresh, grants, deliveries, signing, settings PUT, download links | D06, D19, D26 |
| Consent record details beyond `consentRecordedBy` and the classification allowances | Extend `orgSettings` when processors are enabled | D05, D19 |

Limitations: no PDF, Chromium, Tiptap, DocuSeal, AI or OCR component was run; the validator is a deliberately small JSON Schema subset (stated in `schema_lib.py`) and has never been compared with a standard validator; canonical hashing is Python-only here; Arabic labels are machine drafts; the example hashes and PDF digests are synthetic. The issue sequence, idempotent replay and editor handoff are designs: none has run.
