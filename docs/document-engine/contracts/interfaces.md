# D02 — Schema, bridge, render and provider contracts

Contract version: 1.0 (draft for independent review). Planning date: 2026-10-08.
Status: proposed; not implemented runtime behavior. Authority: root ARCHITECTURE.md, then D01 `contracts/domain.md` (v1.1), then this file.
Machine-readable parts live in `document-core/schema/` (JSON Schema files, a field catalog, one mixed English/Arabic example set and a validator). Where this prose and a schema disagree, the schema wins and this file is wrong; report it.

**What is verified and what is not.** Every schema validates and the example set passes the cross-file rules in `validate_examples.py` (identity, hashes, classification, required access, anchors, bridge flow, job key, suggestion scope); `--self-test` proves the validator rejects 53 kinds of broken data. Nothing was rendered: no PDF, browser, editor, signing provider or AI model was run, so the render, bridge, job and provider sections are design, not evidence. D04, D10 and D13 produce the runtime evidence.

## 1. Conventions every route and message follows

**Identifiers.** New resources use opaque IDs: a lowercase prefix, `_`, and 26 characters of lowercase Crockford base32 (16 random bytes), for example `doc_6k3q…`. Prefixes: `org doc rev tpl tplv cnt cntv art job apr grt dlv sig sug ast ses msg req`; node ids inside content are `n_` + 10 characters. IDs never contain names, titles or database integers and are not guessable. Existing integer database ids stay the native key of existing tables and appear only (a) as `{org_id}` in the route path, exactly as every current route does, and (b) inside internal snapshots as `recordId` / `sourceId` for employees, clients and projects. Opaque ids reach external parties; integers never do. Organizations have no opaque id today: D05 adds `orgs.public_id` (additive migration) before D07 builds storage keys.

**Time.** Instants are RFC 3339 UTC with a `Z` suffix and millisecond precision (`2026-10-08T07:35:00.000Z`). Dates printed on a document are `YYYY-MM-DD` with no time zone. New tables write instants in this format; they do not use the SQLite `datetime('now')` text that older tables use.

**Errors.** The response body keeps the `detail` string the Flutter client already reads (`lib/services/api_client.dart` reads `detail`) and adds `code`, `requestId`, and for some codes `errors`, `current`, `allowed`, `retryAfterSeconds` (`api.schema.json#/$defs/errorResponse`). `detail` is safe text: never a value, a protected title or a stack trace. Status codes: 400 malformed, 401 unauthenticated, 403 `forbidden`/`module_disabled`/`access_revoked`, 404 `not_found`, 409 `version_conflict`/`invalid_transition`/`already_decided`/`stale_suggestion`/`processor_not_enabled`, 413 `payload_too_large`, 422 `validation_error`/`org_mismatch`/`unsupported_schema_version`/`missing_value`/`classification_lowering_denied`/`idempotency_key_reuse`, 429 `rate_limited`.

**Existence hiding.** If the caller cannot read a resource (other organization, Confidential without a grant, Restricted without the capability) the answer is 404 `not_found`, identical to a missing id (D01 P01, P25, P28). 403 is used only when the caller can read the resource but may not perform the action. List and search endpoints omit what the caller cannot read; counts and cursors never leak it.

**Size limits.** Request bodies are limited to 2 MiB (413 `payload_too_large`); a string input value to 20,000 characters; the content limits in section 3.5 apply on top.

**Organization binding.** The organization comes only from the authenticated route context (`org_context`, strict `letters` module). A request body may include `orgId` (opaque); if present and different from the context the request fails with 422 `org_mismatch`. Server responses always include it.

**Pagination.** List endpoints take `limit` (1-100, default 25) and an opaque `cursor`, and return `{items, nextCursor}` with a stable sort of (`updatedAt` descending, id). Existing routes use bare `limit`; the cursor form is new.

**Concurrency.** The working copy and settings carry an integer `version`. A write sends `expectedVersion`; success returns `version + 1`; a mismatch returns 409 `version_conflict` with `current.version`. Existing financial documents use `expected_updated_at`; the new domain deliberately does not (D01 says "version token").

**Idempotency.** `Idempotency-Key` (1-200 characters) is accepted on every POST that creates or advances state, but doc-engine routes **do not use the financial-document replay cache**. That cache (`backend/app/idempotency.py`) returns the stored response bytes before the route's dependencies run and keeps them 14 days, so a demoted or removed user who repeats a request with the same key and body would be handed cached Restricted values, and an `issue` replayed after `revoke-issue` would still answer 200 (D01 P02, P33). Doc-engine routes use their own table, `doceng_idempotency_keys` (organization, caller, key, method, path, request fingerprint, status code, `resultRef`, created time; 14-day retention), which stores **no response body**: only the fingerprint, the status and a `resultRef` (`{type, id}` of the resource the action created or advanced). Replay order: (1) authenticate and run the route's full `org_context` dependencies (membership, role, strict module), exactly as for a first call; (2) find the key; a different fingerprint gives 422 `idempotency_key_reuse`; (3) re-check that the caller can still read `resultRef` (otherwise 404, existence hiding); (4) answer from live state: if the action's outcome still holds, return the same status with the resource's current representation produced by the normal read path (redaction included); if state has moved on (for example the issue was revoked) return 409 `invalid_transition` with `allowed`. A replay never runs the action again and never returns bytes captured earlier; it adds `Idempotent-Replay: true`. Secret-bearing creates replay without the secret: a repeated recipient-grant POST returns `recipientGrantReplay` (`tokenAlreadyShown: true`, no token; a client that lost the token revokes the grant and creates a new one), and a repeated editor-session POST returns the session without its `handoffCode`. Lifecycle actions are also naturally idempotent (repeating `submit` returns the existing pending request). `doceng_idempotency_keys` joins export, purge and the restore drill (section 12). (Separately from this contract: the existing financial `idempotency_keys` export redaction in `backend/app/tenant.py` names a column that does not exist; that is an existing defect reported as its own task.)

**Module, roles, agents.** Every route uses `org_context(modules=("letters",), strict_modules=True)` and the role from the D01 permission matrix. No route is added to `scopes.py`, so API keys are denied by the existing human-only default (D01 P10, P42). Source fields additionally need the module and capability named in the catalog.

**No implicit platform access.** Today `org_context` gives any user flagged `is_super_admin` the role `owner` in every organization even without a membership. Doc-engine routes must not inherit that: they require a real, active membership in the route's organization, and a super-admin without one gets the same 404 as any outsider (D01 P01), including for Confidential and Restricted content. D06 adds a parameter to `org_context` (for example `allow_super_admin=False`, default unchanged so existing routes behave as before) and the doc-engine route table passes it; the tenancy matrix gains a case that a super-admin with no membership is refused on every doc-engine route. Break-glass support access to customer documents is out of scope for v1 (decision request DR-11).

**Events.** Every mutating route records exactly one catalogued `document_engine.*` event inside the same unit of work (D01 section 6). Events added by this contract: `document.issue_started`, `suggestion.proposed`, `suggestion.rejected`, `suggestion.undone`, `org.processor_settings_changed`, `editor_session.created`. Names must be registered in `events.EVENT_TYPES` by the task that first emits them.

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
| `{kind: system, id: today\|issue_date\|reference}` | `today`: the date the revision was sealed (frozen in the snapshot). `issue_date` and `reference`: the date issue started and the document reference, supplied only by the issued render (they do not exist at checkpoint) |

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

### 3.5 Limits (enforced by document-core and the API)

Canonical content at most 1,000,000 bytes; at most 500 top-level blocks, 12 nesting levels, 60 inputs, 200 collection rows, 20,000 characters per text node, 40 assets per revision, 5 MiB per image (png, jpeg or webp; no SVG), 100 pages per render.

## 4. Field catalog (`field-catalog.v1.json`)

46 fields across `organization`, `employee`, `client`, `project` and `system`, each with a stable id, type, English and Arabic labels, classification, required capability, owning module and the real source (`table`, `column`, `resolver`). All columns were checked against `backend/app/migrations.py`. Restricted fields are exactly D01's four (`salary`, `national_id`, `passport_number`, `date_of_birth`), read through the PII vault resolver so encryption and masking settings never widen access. Confidential: `employee.personal_email`, `alternate_phone`, `address`, `passport_expiry` and `project.contract_value` (decision request DR-1). Arabic labels are machine drafts (`labelReview: machine_draft`) until a named reviewer signs off. The catalog is repository data, versioned with the app, and read-only to tenants; `GET .../field-catalog` returns only entries the caller may use.

## 5. Envelopes (`envelope.schema.json`)

**Working copy** `rook.working-copy`: `documentId`, `version`, `updatedAt`, `content`, `inputValues`. One per document; saves are optimistic.

**Revision** `rook.revision` (sealed, immutable): `revisionId`, `documentId`, `orgId`, `sequence` (gap-free per document), `sealedAt`, `sealedBy`, `authoredWithCoreBuild`, `template` pin, `content`, `inputValues`, `resolved`, `assets` (id, role, mime, bytes, sha256), `branding` snapshot (names, brand colour, asset ids for logo/stamp/signature/letterhead), `provenance` (`template`, `blank`, `legacy_letter`, `import`, `correction`), `classification`, `requiredAccess`, and three hashes: `contentHash` (canonical JSON of content), `resolvedHash`, `snapshotHash` (content, inputs, resolved, assets, branding, template, classification, requiredAccess). Hashing uses RFC 8785 canonical JSON; the example validator uses a Python equivalent that is exact for this ASCII-keyed data, and production code must use a real JCS library in both Python and JavaScript.

**Template** `rook.template`: version pin, `kind` (`catalog`|`company`), `slug`, category (the four SPEC groups), tags, localized title and description, locales, declared classification, `origin`, `review` (status and named reviewers supplied by the coordinator, never invented), synthetic `sampleData`/`sampleSource` for preview, and the content. Catalog templates are read-only; customization makes a company copy that records its source version and is never overwritten by catalog updates. Reusable content is pinned per node (`contentVersions`).

**Refresh.** Changing a source record never alters a document. `POST .../refresh-sources` returns, per source value, `{current, snapshot, changed}` for the author to accept or decline field by field; accepting copies the current record value into the working copy, and the next checkpoint captures it.

## 6. API surface

All paths are under `/api/v1/organizations/{org_id}/doc-engine` (tag `doc-engine`). "Edit" means `EDIT_ROLES` plus the D01 grant rules; "Manage" means owner/admin plus the D01 rules. Every route is human-only. Request and response bodies use the schemas named in section 14; `document-core/schema/examples/experience-certificate/api-examples.json` holds validated samples for frontend mocks.

| Method and path | Gate | Notes |
|---|---|---|
| `GET /documents`, `GET /documents/{doc}` | read | Paged; hides unreadable items |
| `POST /documents` | edit, idempotent | From template, blank or imported file; creates working copy v1 |
| `GET/PUT /documents/{doc}/working-copy` | read/edit | `expectedVersion`; 409 `version_conflict` |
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
| `GET /documents/{doc}/revisions/{rev}/issue` | read | Current `issueResult`: `issuing` or `issued` (with the issued artifact id); 404 before issue starts |
| `POST /documents/{doc}/revisions/{rev}/revoke-issue` | manage | Reason required |
| `POST /documents/{doc}/archive`, `/restore`, `/delete-request`, `/delete-restore` | manage | D01 container machine |
| `POST /documents/{doc}/revisions/{rev}/render-jobs` | read on that revision | Preview renders only (`mark` is server-chosen and is always `preview` here); idempotent by `canonicalKey`; returns the existing job/artifact if one matches |
| `GET /jobs/{job}` | read | |
| `GET /artifacts/{art}` | read | Manifest |
| `GET /artifacts/{art}/content` | read | Proxied bytes; always for Confidential/Restricted; re-authorized every call |
| `POST /artifacts/{art}/download-links` | read, Standard only | Signed URL, at most 60 seconds |
| `GET/POST/DELETE /documents/{doc}/access-grants` | manage | Internal user rights |
| `POST/GET/DELETE /artifacts/{art}/recipient-grants` | manage | Issued artifacts only. Token returned once (`recipientGrantCreated`); 256-bit random token stored only as a hash; default expiry 7 days; view-only unless `download` is set; a replayed POST returns `recipientGrantReplay` without the token |
| `POST /artifacts/{art}/deliveries`, `/{dlv}/confirm`, `/{dlv}/cancel` | manage | D01 delivery machine; D19 defines the body |
| `POST /artifacts/{art}/signing-requests`, `/{sig}/cancel` | manage | D26 defines the body |
| `GET /templates[/{tpl}]`, `POST /templates` (customize/create), `PUT /templates/{tpl}/draft`, `POST /templates/{tpl}/publish`, `/retire`, `/restore` | read / manage | D01 template table |
| `GET /content-items…` | read / manage | Same shape as templates (D14) |
| `GET /field-catalog` | read | Filtered to what the caller may use |
| `GET/PUT /settings` | read / owner for exception | `expectedVersion`; `orgSettings` |
| `POST /documents/{doc}/editor-sessions` | edit | Body `editorSessionCreateRequest` (`mode`, `transport` = `iframe` or `window`); window transport also returns the single-use `handoffCode` (section 7) |
| `POST /editor-sessions/redeem` | edit | Called by the host only; body `editorSessionRedeemRequest`; one use per code (section 7) |
| `POST /documents/{doc}/suggestions`, `POST /suggestions/{sug}/apply`, `/reject`, `/undo` | edit | Section 10; needs AI enabled |

Public recipient pages live outside the organization path (`/api/v1/share/{token}/…`, defined by D19). They accept only a token and, for Confidential/Restricted, an email one-time code; they never take an organization id.

## 7. Editor bridge (`bridge.schema.json`, protocol `rook.bridge` v1)

**Isolation.** The editor runs on its own dedicated origin (deploy-configured, for example `https://editor.<deployment>`; never the app or API origin, and it sets no cookies). Every response from it carries `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <the exact host origin(s)>`, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. D04 may relax `style-src` only with evidence that Tiptap needs it. The editor holds no cookie, token or API URL; its only I/O is `postMessage` with the host.

**Embedding (iframe transport).** `<iframe src="https://<editor-origin>/editor/#s=<sessionId>" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" allow="">`. `allow-same-origin` is required: a sandboxed frame without it reports the origin `"null"`, which the host rejects by design. It is safe here because the frame's origin is a different origin from the host's, so it gives the frame no access to the host. The sandbox deliberately omits `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads` and `allow-pointer-lock`.

**Addressing.** The host calls `postMessage(message, editorOrigin)` with the exact origin, never `"*"`. The editor calls `postMessage(message, hostOrigin)` where `hostOrigin` is an exact origin from the editor's deployment configuration (one per environment); it is never read from a message, the referrer or `location.ancestorOrigins`, and never `"*"`. Together with `frame-ancestors` this means only the configured host can embed the editor and only the configured host receives its messages.

**Bootstrap.** The host puts the `sessionId` in the URL fragment (fragments are not sent to servers). A session id is an identifier, not a credential: all authority rests on the host's checks below. The editor reads it, includes it in every message and sends `ready` as soon as it has loaded.

**Message directions.**

| Editor to host | Host to editor |
|---|---|
| `ready`, `change`, `previewRequest`, `assetRequest`, `fieldQuery`, `handoffAck` (window transport), `error` | `init`, `saveAck`, `saveRejected`, `previewResult`, `assetResponse`, `fieldResult`, `handoff` (window transport), `error` |

**Flow.** `ready` (editor) → `init` (host: mode, version, content, inputValues, permissions, a catalog subset limited to what the user may use, theme, locale) → `change` (editor: full content, `seq`, `baseVersion`, hash; debounced) → host saves via the API → `saveAck {seq, version, contentHash, updatedAt}` or `saveRejected {seq, code, currentVersion?}`. Also `fieldQuery`/`fieldResult` (field picker; results are filtered by the same permission rules as the `init` catalog, so a field the user may not use is simply absent), `assetRequest`/`assetResponse` (bytes as base64, never a URL), `previewRequest`/`previewResult` (host checkpoints and queues a render, then reports `queued` then `ready` with the artifact id), and `error`. The host recomputes `contentHash` from the received content and refuses a mismatch before saving.

**Host validation, in order, drop on first failure:** size at most 1 MiB (8 MiB for `assetResponse`) and at most 10 `change` per second, checked before parsing; `event.origin` equals the configured editor origin exactly; `event.source` is the frame or window the host opened for this session; the envelope validates (unknown properties are rejected); `protocol` and `version` are supported; `sessionId` and `documentId` match the live session; for window transport `instanceNonce` equals the redeemed nonce; `id` is unseen; `type` is a type the editor may send; the payload validates. Unknown or invalid messages get an `error` reply and are otherwise ignored. A second window or frame that sends `ready` for the same session is ignored.

**The editor never receives source values.** `init` carries content, the author's own typed inputs and a catalog of field labels, not resolved employee, client or project values: field chips show labels, and values appear only in the rendered preview, which the host obtains through the normal authorized API. A compromised editor therefore cannot read Restricted data it was never sent.

**No generic proxy.** The host performs only the enumerated operations, each scoped to the session's document. It never forwards a path, URL, header or method supplied by the editor, and never sends credentials or tokens into the editor. Source data travels as already-resolved values in `init` or API-checked results, never with credentials.

**Sessions and the dedicated-page fallback.** `POST .../editor-sessions` (`editorSessionCreateRequest`) returns a `sessionId` valid 15 minutes, renewable only by the host; if the host window closes the session ends. When the iframe cannot be used the host sets `transport: window`, opens the editor with `window.open(url + "#s=" + sessionId)` **without** `noopener` (it needs `window.opener`), and the response includes a `handoffCode` valid 60 seconds and single use. The sequence is:

1. The editor window generates a random `instanceNonce` (128 bits) and sends `ready` carrying it.
2. The host validates the message (origin, source, nonce present) and sends `handoff {code}` to that window with the exact editor origin. The code travels only by `postMessage`, never in a URL.
3. The editor echoes it in `handoffAck {code}`.
4. The host calls `POST /editor-sessions/redeem` (`editorSessionRedeemRequest`: session id, code, `instanceNonce`, `editorOrigin`) using the user's own authenticated request. The server accepts it once, only if the code is unexpired and unused, belongs to this session, document and user, and `editorOrigin` equals the configured editor origin; it stores a hash of the nonce and marks the code used.
5. The host sends `init`. From then on every editor message must carry the same `instanceNonce`.

A stolen or replayed code is useless: redeeming needs the host's authenticated request, a code works once, and a second window cannot present the nonce of the first. The editor itself never calls the API.

## 8. Render and artifacts (`render.schema.json`)

**One build.** A single document-core bundle (`coreBuild {version, sha256}`) is used by the editor and by the renderer. Python resolves values and hands the render page content plus resolved values; it never maps nodes to HTML itself.

**Render request.** `{revisionId, coreBuild, settings}` where settings are page size, orientation, presentation, digits and `mark`. The server chooses `mark`, never the client: `preview` prints "Preview / not issued" with no reference or issue date and is the only mark the render-jobs route produces (it rejects a client-supplied `mark`); `issued` prints the reference and the issue date and is created only by the issue action below. The worker loads the render page in headless Chromium with network access denied except an in-process asset map (CSP and request interception), injects the payload, and waits for `window.__rookRender.status` to become `ready` or `error`. `ready` means fonts are loaded (`document.fonts.ready`), every image decoded and layout unchanged for two consecutive frames. It never prints on a timer. The signal also lists `pageCount`, `anchors` and structured `errors` (`missing_value`, `missing_asset`, `font_unavailable`, `unsupported_schema_version`, `invalid_content`, `layout_overflow`, `access_revoked`).

**Issue sequence.** D01 puts reference allocation and artifact verification in one unit of work, but an issued PDF prints the reference, so it cannot be verified before the reference exists. D02 specifies two committed steps behind one human action (decision request DR-10 asks the coordinator to record the wording in D01):

1. `POST .../issue` (idempotent) runs, in one unit of work: the D01 guards (approved revision, current access and source capabilities, no existing issue); binding the document's reference (allocated on the document's first issue with the single-statement counter update; a retry after a failed issue reuses the reference already bound, so only revoke, cancel or delete ever leave gaps); moving the revision from `approved` to `issuing`; enqueuing a render job with `mark: issued`; and the event `document_engine.document.issue_started`. The answer is 202 `issueResult` with `state: issuing`, `reference`, `jobId` and `issueStartedAt`.
2. The worker re-authorizes, renders with `mark: issued` (printing the reference and `system:issue_date`, the UTC date of `issueStartedAt`), verifies the result (hash, page count, anchors present, classification inherited), commits the artifact, and in one conditional update sets the revision to `issued` with the issued `artifactId` and `issuedAt`, emitting `document_engine.document.issued`. Clients poll `GET .../issue` or the job.
3. A second `issue` call while the revision is `issuing` finds the conditional update already taken and returns the same 202 body (no second reference, no second job). `revoke-issue` while `issuing` requests cancellation of the render job and returns the revision to `approved`; an artifact that finishes after the cancel is discarded by the lease check, never published. If the render fails permanently the revision returns to `approved`; the reference stays bound to the document and the next issue reuses it. Approvals, grants, deliveries and signing requests may refer only to an `issued` artifact; the preview artifact is never the issued artifact.

**Artifact manifest** `rook.artifact-manifest`: artifact, document, revision and org ids, `kind` (`rendered_pdf`, `signed_pdf`, `signing_evidence`, `import_original`, `overlay_pdf`), storage `state` (`pending` → `uploaded` → `committed`, or `quarantined`/`failed`), core build, browser name and version, fonts (family, sha256, license), settings, content schema version, `contentHash`, `resolvedHash`, `classification`, page sizes, signing `anchors`, the PDF's sha256 and size, and `storageKey`. Regeneration (new core build, new settings) always creates a new artifact id; bytes and hash of an existing artifact never change (D01 P19).

**Storage key.** `org/<org>/documents/<doc>/revisions/<rev>/artifacts/<art>` using the random part of each opaque id. No names, titles or integers. Written once with put-if-absent. Restricted content is never reachable by a signed URL.

**Signing coordinates.** Units are PDF points. Origin is the bottom-left of the page box; y grows upward. Rendered pages have rotation 0 and a crop box equal to the media box. Imported originals record real rotation and crop box and D24 defines the transform. Provider adapters convert to the provider's convention, for example normalized fractions from the top-left: `x/W`, `1 - (y+h)/H`, `w/W`, `h/H`. For the example anchor (x 90, y 150, w 170.08, h 56.69 on 595.28 × 841.89) that gives about `0.1512, 0.7545, 0.2857, 0.0673`. This conversion is illustrative; D26 confirms it against the provider's documentation. One anchor is emitted per visible `signature` node, keyed by `role`; a role with no anchor, or an anchor clipped by its page, blocks sending.

**Core build retention.** Every build referenced by a non-purged revision or issued artifact is kept (archived in object storage by sha256) so an old revision can be re-rendered identically; D10 sets the retention period (decision request DR-6). A revision whose schema major version no build supports fails with `unsupported_schema_version`.

## 9. Jobs (`job.schema.json`)

States `queued`, `claimed`, `succeeded`, `failed`, `canceled`, `expired`. Kinds: `render_pdf`, `scan_upload`, `import_extract`, `import_ocr`, `overlay_compose`, `ai_suggest`, `signing_reconcile`, `purge_reconcile`, `compact_previews`. A job holds references only (revision, artifact, render request); never document bodies, values, tokens or credentialed URLs. `canonicalKey` is unique per organization; for rendering it is `sha256("render_pdf|<revisionId>|<coreBuild.sha256>|<sha256 of canonical settings>")`, so an identical request returns the existing job or artifact.

Claim: one conditional update (queued with attempts below max, or claimed with an expired lease) sets a new `leaseToken` and 120-second `leaseExpiresAt`. The worker heartbeats every 30 seconds. Publish: a conditional update that still matches the `leaseToken`; a stale worker changes nothing, and a second publish of the same job inserts nothing (artifact insert is keyed by job id). Execution is at-least-once, publication idempotent. Retries back off from 5 seconds doubling to 5 minutes, at most 3 attempts for rendering and 2 for import. Cancellation is cooperative (`cancelRequested`). The worker re-authorizes at claim and again before publishing; if access was revoked the job fails with `access_revoked` and publishes nothing (D01 P11). Limits: normal render 120 seconds, import or OCR 5 minutes, files 20 MB and 100 pages, 2 GB processing memory per slot (a budget to verify on the deployment hardware, not a measured result). Initial concurrency is 2 slots; contention on the single-writer database is a D09 load-test item.

## 10. AI suggestions (`suggestion.schema.json`)

A suggestion is bound to a working copy `baseVersion` and `baseContentHash` and is a patch, not a conversation. Operations: `replaceInline` (new inline content for one paragraph, heading, list item or table row cell) and `insertParagraph` (text and line breaks only, never a field). Rules, all checked before anything is stored: every op's node (`nodeId`, or `afterNodeId` for an insert) must be in `scope.nodeIds`; an inserted block needs a node id that is not already in the document; replacement content must contain exactly the same field nodes (same refs and formats) as before, so field ids and financial facts are untouchable; no op can touch inputs, conditions, signature, image, section or repeat structure; at most 50 ops; any malformed, out-of-scope or stale patch (hash differs from the current content) is rejected (`validation_error` or `stale_suggestion`). The caller previews and accepts, rejects or undoes; undo is valid only while the content is unchanged since apply, otherwise the normal editor undo applies. Suggestions expire after 15 minutes.

Imported and extracted text is untrusted data: it is passed to the model only as quoted content with a provenance flag and gives it no tool authority. The model has no tools: it cannot approve, publish, send, sign or delete anything. Restricted content is never sent; Confidential only when the organization enabled it and the user selected the content (section 4 of `processor-checklist.md`). Usage (token counts) is stored per suggestion for metering. If the provider fails or limits are hit, the manual path is unaffected.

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

D01 reserved the `doceng_` tables. D02 adds three: `doceng_org_settings` (the `orgSettings` object: sole-approver exception, AI and signing consent, versioned), `doceng_editor_sessions` (session id, document, user, transport, editor origin, expiry, hashed handoff code and hashed instance nonce) and `doceng_idempotency_keys` (section 1; no response bodies). Both carry `org_id`, join D01's list for `tenant.ORG_TABLES`, export, purge and the restore drill. `orgs.public_id` (opaque org id) is an additive column, not a `doceng_` table. D05 owns column and index design; no DDL is applied by D02.

## 13. Compatibility and versioning

- Every schema and every stored object carries `schemaVersion` as `MAJOR.MINOR`. A minor change is additive: old readers must ignore nothing (the schemas forbid unknown properties on the wire, so additive means a new optional property introduced together with the minor bump). A major change requires a registered pure migration `migrate(from, to)` in document-core with fixtures; stored revisions are never rewritten, they are migrated in memory when rendered or edited.
- Unsupported versions are rejected with 422 `unsupported_schema_version` at the API, `error` in the bridge, and `unsupported_schema_version` in the render signal.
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
| `field-catalog.schema.json`, `field-catalog.v1.json` | Catalog schema and the 46-field v1 catalog |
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
- **DR-10 Issue wording in D01.** D01's issue row says the reference is allocated in the same unit of work as artifact verification, which cannot hold because the issued PDF prints the reference. Proposal: D01 amendment A2 adds the revision state `issuing` (`approved` to `issuing` to `issued`, and `issuing` back to `approved` on permanent render failure) and rewords the guard to "reference bound and render queued in one unit of work; `issued` only after the verified artifact is committed". D02 follows section 8 meanwhile. D01 is closed, so only the coordinator can accept this.
- **DR-11 Break-glass support access.** v1 has none: platform super-admins get no implicit access to customer documents (section 1). If support access is ever needed it needs its own versioned policy, explicit customer consent, time limits and an audit event.

## 16. Acceptance mapping and limitations

| Packet requirement | Status |
|---|---|
| Versioned schemas and examples | Done: nine schema files, catalog, one example set; all validate; 53 negative cases rejected; every deliberate schema or rule weakening tried so far was caught |
| API examples | Done for 16 representative calls (validated against the shapes above); request bodies for deliveries, signing and import are left to D19, D26 and D22 |
| Editor protocol | Defined and validated on a 12-message iframe session and a 4-message dedicated-page fallback; not exercised in a browser |
| Dependency and license ledger | Done as an unresolved-risk ledger; several licences need human or counsel confirmation |
| Processor checklist | Done as a per-processor checklist; production values are prerequisites, not claimed |
| One mixed English/Arabic example satisfies all contracts | Done for the data contracts; rendering fidelity of Arabic shaping and bidi is unverified until D10 |
| Source data never travels with credentials | Defined (sections 7 and 8); needs proof in D04 and D10 tests |
| Contract changes are versioned | Section 13 |

Limitations: no PDF, Chromium, Tiptap, DocuSeal, AI or OCR component was run; the validator is a deliberately small JSON Schema subset (stated in `schema_lib.py`); canonical hashing is Python-only here; Arabic labels are machine drafts; the example hashes and PDF digest are synthetic. D03 must implement document-core against these schemas and add the JavaScript side of canonical hashing; D04 must prove the bridge in a browser.
