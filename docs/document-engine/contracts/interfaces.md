# D02 — Schema, bridge, render and provider contracts

Contract version: 1.0 (draft for independent review). Planning date: 2026-10-08.
Status: proposed; not implemented runtime behavior. Authority: root ARCHITECTURE.md, then D01 `contracts/domain.md` (v1.1), then this file.
Machine-readable parts live in `document-core/schema/` (JSON Schema files, a field catalog, one mixed English/Arabic example set and a validator). Where this prose and a schema disagree, the schema wins and this file is wrong; report it.

**What is verified and what is not.** Every schema validates and the example set passes the cross-file rules in `validate_examples.py` (identity, hashes, classification, required access, anchors, bridge flow, job key, suggestion scope); `--self-test` proves the validator rejects 37 kinds of broken data. Nothing was rendered: no PDF, browser, editor, signing provider or AI model was run, so the render, bridge, job and provider sections are design, not evidence. D04, D10 and D13 produce the runtime evidence.

## 1. Conventions every route and message follows

**Identifiers.** New resources use opaque IDs: a lowercase prefix, `_`, and 26 characters of lowercase Crockford base32 (16 random bytes), for example `doc_6k3q…`. Prefixes: `org doc rev tpl tplv cnt cntv art job apr grt dlv sig sug ast ses msg req`; node ids inside content are `n_` + 10 characters. IDs never contain names, titles or database integers and are not guessable. Existing integer database ids stay the native key of existing tables and appear only (a) as `{org_id}` in the route path, exactly as every current route does, and (b) inside internal snapshots as `recordId` / `sourceId` for employees, clients and projects. Opaque ids reach external parties; integers never do. Organizations have no opaque id today: D05 adds `orgs.public_id` (additive migration) before D07 builds storage keys.

**Time.** Instants are RFC 3339 UTC with a `Z` suffix and millisecond precision (`2026-10-08T07:35:00.000Z`). Dates printed on a document are `YYYY-MM-DD` with no time zone. New tables write instants in this format; they do not use the SQLite `datetime('now')` text that older tables use.

**Errors.** The response body keeps the `detail` string the Flutter client already reads (`lib/services/api_client.dart` reads `detail`) and adds `code`, `requestId`, and for some codes `errors`, `current`, `allowed`, `retryAfterSeconds` (`api.schema.json#/$defs/errorResponse`). `detail` is safe text: never a value, a protected title or a stack trace. Status codes: 400 malformed, 401 unauthenticated, 403 `forbidden`/`module_disabled`/`access_revoked`, 404 `not_found`, 409 `version_conflict`/`invalid_transition`/`already_decided`/`stale_suggestion`/`processor_not_enabled`, 413 `payload_too_large`, 422 `validation_error`/`org_mismatch`/`unsupported_schema_version`/`missing_value`/`classification_lowering_denied`/`idempotency_key_reuse`, 429 `rate_limited`.

**Existence hiding.** If the caller cannot read a resource (other organization, Confidential without a grant, Restricted without the capability) the answer is 404 `not_found`, identical to a missing id (D01 P01, P25, P28). 403 is used only when the caller can read the resource but may not perform the action. List and search endpoints omit what the caller cannot read; counts and cursors never leak it.

**Size limits.** Request bodies are limited to 2 MiB (413 `payload_too_large`); a string input value to 20,000 characters; the content limits in section 3.5 apply on top.

**Organization binding.** The organization comes only from the authenticated route context (`org_context`, strict `letters` module). A request body may include `orgId` (opaque); if present and different from the context the request fails with 422 `org_mismatch`. Server responses always include it.

**Pagination.** List endpoints take `limit` (1-100, default 25) and an opaque `cursor`, and return `{items, nextCursor}` with a stable sort of (`updatedAt` descending, id). Existing routes use bare `limit`; the cursor form is new.

**Concurrency.** The working copy and settings carry an integer `version`. A write sends `expectedVersion`; success returns `version + 1`; a mismatch returns 409 `version_conflict` with `current.version`. Existing financial documents use `expected_updated_at`; the new domain deliberately does not (D01 says "version token").

**Idempotency.** `Idempotency-Key` is accepted on every POST that creates or advances state, using the existing mechanism (scoped to caller and organization, 14-day retention, same key and different body gives 422 `idempotency_key_reuse`). Lifecycle actions are also naturally idempotent: repeating `submit` for the same sealed revision returns the existing pending request; repeating `issue` returns the existing issue result and reference. Responses that contain secrets (recipient tokens, handoff codes) are never stored for replay.

**Module, roles, agents.** Every route uses `org_context(modules=("letters",), strict_modules=True)` and the role from the D01 permission matrix. No route is added to `scopes.py`, so API keys are denied by the existing human-only default (D01 P10, P42). Source fields additionally need the module and capability named in the catalog.

**Events.** Every mutating route records exactly one catalogued `document_engine.*` event inside the same unit of work (D01 section 6). Events added by this contract: `suggestion.proposed`, `suggestion.rejected`, `suggestion.undone`, `org.processor_settings_changed`, `editor_session.created`. Names must be registered in `events.EVENT_TYPES` by the task that first emits them.

## 2. Traceability to D01

| D01 rule | Where this contract carries it |
|---|---|
| Sealed revisions, working copy separate | `rook.working-copy` vs `rook.revision` (`envelope.schema.json`); revision has `sealedAt`, no further edits |
| `required_access` captured per revision | `revision.requiredAccess` (capability, source type and id, field names, never values) |
| Effective label = max of sources, `restricted_reason` | `revision.classification.{label, reason, contributors}`; catalog gives each field its label and capability |
| Hidden branches still classify; authorization before evaluation | Section 3.4 resolution order; `resolved.values` excludes fields found only in hidden branches (example proves it) |
| Issue allocates the reference once | `api.schema.json#/$defs/issueResult`; render `settings.mark` is `preview` until issued |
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
| `{kind: system, id: today\|reference}` | The render date, or the document reference (only after issue) |

Custom inputs are never catalog fields and cannot read other records. A field node says what to do when a value is missing: `onMissing` `error` (default; blocks preview and issue) or `blank`. There is no silent placeholder text.

### 3.3 Conditions and repeats

A `section` prints its body only when its `condition` is true. Conditions are a small expression tree over operands (`valueRef` or `literal`): `eq ne gt gte lt lte in empty notEmpty and or not`, at most 10 arguments and 12 levels deep. There is no scripting. A table row with `repeat: {over, as: "item"}` prints once per item of a collection input (zero items prints no rows).

### 3.4 Resolution order (security-relevant)

1. Authorize the caller for the document, then for every catalog field the template or content references in any branch (static analysis). A missing capability fails the whole request before any value is read (D01 P04, P29) with an error that names no branch, option or value.
   Every `record` input is validated on the server: the record must exist in the same organization, be readable by the caller and belong to an enabled module. A foreign, deleted or unreadable record never resolves and gets the same `not_found` as a missing one (D01 P16, P17); the client never supplies a record's data, only its id.
2. Read the values of the inputs that conditions use.
3. Evaluate conditions; read source values only for fields in visible branches.
4. Record the result in `resolved.values` (keyed `source:alias.field`, `input:id`, `system:id`) with `origin` (`input`, `record`, `override`, `default`, `system`, `missing`), the record's `recordUpdatedAt` for explicit refresh, and `sourceValue` when overridden. `system:reference` is never part of the snapshot: the reference does not exist until issue, so the issued render supplies it (`settings.mark = issued`) and a preview prints "Preview / not issued" instead.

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
| `POST /documents/{doc}/revisions/{rev}/issue` | manage, idempotent | Allocates the reference; returns `issueResult` |
| `POST /documents/{doc}/revisions/{rev}/revoke-issue` | manage | Reason required |
| `POST /documents/{doc}/archive`, `/restore`, `/delete-request`, `/delete-restore` | manage | D01 container machine |
| `POST /documents/{doc}/revisions/{rev}/render-jobs` | read on that revision | Idempotent by `canonicalKey`; returns the existing job/artifact if one matches |
| `GET /jobs/{job}` | read | |
| `GET /artifacts/{art}` | read | Manifest |
| `GET /artifacts/{art}/content` | read | Proxied bytes; always for Confidential/Restricted; re-authorized every call |
| `POST /artifacts/{art}/download-links` | read, Standard only | Signed URL, at most 60 seconds |
| `GET/POST/DELETE /documents/{doc}/access-grants` | manage | Internal user rights |
| `POST/GET/DELETE /artifacts/{art}/recipient-grants` | manage | Token returned once (`recipientGrantCreated`); 256-bit random token stored only as a hash; default expiry 7 days; view-only unless `download` is set |
| `POST /artifacts/{art}/deliveries`, `/{dlv}/confirm`, `/{dlv}/cancel` | manage | D01 delivery machine; D19 defines the body |
| `POST /artifacts/{art}/signing-requests`, `/{sig}/cancel` | manage | D26 defines the body |
| `GET /templates[/{tpl}]`, `POST /templates` (customize/create), `PUT /templates/{tpl}/draft`, `POST /templates/{tpl}/publish`, `/retire`, `/restore` | read / manage | D01 template table |
| `GET /content-items…` | read / manage | Same shape as templates (D14) |
| `GET /field-catalog` | read | Filtered to what the caller may use |
| `GET/PUT /settings` | read / owner for exception | `expectedVersion`; `orgSettings` |
| `POST /documents/{doc}/editor-sessions`, `POST /editor-sessions/redeem` | edit | Section 7 |
| `POST /documents/{doc}/suggestions`, `POST /suggestions/{sug}/apply`, `/reject`, `/undo` | edit | Section 10; needs AI enabled |

Public recipient pages live outside the organization path (`/api/v1/share/{token}/…`, defined by D19). They accept only a token and, for Confidential/Restricted, an email one-time code; they never take an organization id.

## 7. Editor bridge (`bridge.schema.json`, protocol `rook.bridge` v1)

**Isolation.** The editor runs on a dedicated origin (deploy-configured, never the app or API origin), sandboxed, with a strict CSP that allows no outbound network. It holds no cookie, token or API URL. Its only I/O is `postMessage` with the host.

**Flow.** `ready` (editor) → `init` (host: mode, version, content, inputValues, permissions, a catalog subset limited to what the user may use, theme, locale) → `change` (editor: full content, `seq`, `baseVersion`, hash; debounced) → host saves via the API → `saveAck {seq, version, contentHash, updatedAt}` or `saveRejected {seq, code, currentVersion?}`. Also `fieldQuery`/`fieldResult` (field picker), `assetRequest`/`assetResponse` (bytes as base64, never a URL), `previewRequest`/`previewResult` (host checkpoints and queues a render, then reports `queued` then `ready` with the artifact id), and `error`.

**Host validation, in order, drop on first failure:** `event.origin` equals the configured editor origin exactly; `event.source` is the window the host opened; the envelope validates; `protocol` and `version` are supported; `sessionId` and `documentId` match the live session; `id` is unseen; `type` is one the host handles; payload validates; size at most 1 MiB (8 MiB for `assetResponse`); at most 10 `change` per second. Unknown or invalid messages get an `error` reply and are otherwise ignored.

**The editor never receives source values.** `init` carries content, the author's own typed inputs and a catalog of field labels, not resolved employee, client or project values: field chips show labels, and values appear only in the rendered preview, which the host obtains through the normal authorized API. A compromised editor therefore cannot read Restricted data it was never sent.

**No generic proxy.** The host performs only the enumerated operations, each scoped to the session's document. It never forwards a path, URL, header or method supplied by the editor, and never sends credentials or tokens into the editor. Source data travels as already-resolved values in `init` or API-checked results, never with credentials.

**Sessions.** `POST .../editor-sessions` returns a `sessionId` valid 15 minutes (renewable only by the host). Dedicated-page fallback (iframe not usable): the response also includes a `handoffCode` valid 60 seconds and single use, bound to the document, the user and the editor origin. The host delivers it to the editor window with `postMessage`; it is never placed in a URL. `POST /editor-sessions/redeem` is called by the host (not the editor) to confirm the editor instance and bind it to the session; a second redeem fails. If the host window closes the session ends.

## 8. Render and artifacts (`render.schema.json`)

**One build.** A single document-core bundle (`coreBuild {version, sha256}`) is used by the editor and by the renderer. Python resolves values and hands the render page content plus resolved values; it never maps nodes to HTML itself.

**Render request.** `{revisionId, coreBuild, settings}` where settings are page size, orientation, presentation, digits and `mark` (chosen by the server from the revision's state, never by the client: `preview` until the revision is issued, `issued` afterwards; the render-jobs route rejects a client-supplied `mark`) (`preview` prints "Preview / not issued" and no reference; `issued` prints the reference). The worker loads the render page in headless Chromium with network access denied except an in-process asset map (CSP and request interception), injects the payload, and waits for `window.__rookRender.status` to become `ready` or `error`. `ready` means fonts are loaded (`document.fonts.ready`), every image decoded and layout unchanged for two consecutive frames. It never prints on a timer. The signal also lists `pageCount`, `anchors` and structured `errors` (`missing_value`, `missing_asset`, `font_unavailable`, `unsupported_schema_version`, `invalid_content`, `layout_overflow`, `access_revoked`).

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

D01 reserved the `doceng_` tables. D02 adds two: `doceng_org_settings` (the `orgSettings` object: sole-approver exception, AI and signing consent, versioned) and `doceng_editor_sessions` (session id, document, user, editor origin, expiry, hashed handoff code). Both carry `org_id`, join D01's list for `tenant.ORG_TABLES`, export, purge and the restore drill. `orgs.public_id` (opaque org id) is an additive column, not a `doceng_` table. D05 owns column and index design; no DDL is applied by D02.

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

## 16. Acceptance mapping and limitations

| Packet requirement | Status |
|---|---|
| Versioned schemas and examples | Done: nine schema files, catalog, one example set; all validate; 37 negative cases rejected; 10 schema mutations caught |
| API examples | Done for 12 representative calls (validated against the shapes above); request bodies for deliveries, signing and import are left to D19, D26 and D22 |
| Editor protocol | Defined and validated on a 12-message session; not exercised in a browser |
| Dependency and license ledger | Done as an unresolved-risk ledger; several licences need human or counsel confirmation |
| Processor checklist | Done as a per-processor checklist; production values are prerequisites, not claimed |
| One mixed English/Arabic example satisfies all contracts | Done for the data contracts; rendering fidelity of Arabic shaping and bidi is unverified until D10 |
| Source data never travels with credentials | Defined (sections 7 and 8); needs proof in D04 and D10 tests |
| Contract changes are versioned | Section 13 |

Limitations: no PDF, Chromium, Tiptap, DocuSeal, AI or OCR component was run; the validator is a deliberately small JSON Schema subset (stated in `schema_lib.py`); canonical hashing is Python-only here; Arabic labels are machine drafts; the example hashes and PDF digest are synthetic. D03 must implement document-core against these schemas and add the JavaScript side of canonical hashing; D04 must prove the bridge in a browser.
