# D02 independent review checklist

Task: D02 - Schema, bridge, render and provider contracts. Prepared by the D02 author on 2026-10-08 for an independent reviewer.
**Round 2** (after the first independent review returned *changes requested*; see section 13 for what changed and what is still open). Review target: branch `claude/doc-D02-contracts`, every commit after `48daaa0` (list them with `git log --oneline 48daaa0..HEAD`; the first is the claim-only checkpoint). Record the full SHA you reviewed in section 12.

**Rules for the reviewer.**

- You are not the author. Do not accept a claim in `status/D02.json`, `tasks/D02.md` or `interfaces.md` without running or reading the thing it refers to. Record what you ran and what it printed.
- Record findings, do not edit the author's files. Fixes are the author's or the coordinator's decision.
- A "pass" needs evidence in the Result column (command output, file and line, or the reason you are satisfied). "Not checked" is an allowed and honest result.
- Section 8 lists what the author could not verify. Those items are yours to settle or to record as still open.
- Never run real documents, real employee data or real provider credentials through anything here.

Result column legend: `P` pass, `F` fail (log it in section 11), `N` not checked, `?` unclear (ask the author).

## 1. Scope and mechanical checks

Run from the repository root of the branch.

| # | Check | Command | Expected | Result |
|---|---|---|---|---|
| 1.1 | Only the intended paths changed | `git diff --name-only 48daaa0..HEAD` | Only `docs/document-engine/contracts/`, `docs/document-engine/reviews/`, `docs/document-engine/tasks/D02.md`, `docs/document-engine/status/D02.json`, `document-core/schema/`. No `backend/`, `lib/`, `ARCHITECTURE.md`, lockfiles | |
| 1.2 | No code outside the validator tooling | `git diff --stat 48daaa0..HEAD -- '*.py' '*.dart' '*.js'` | Only `document-core/schema/{schema_lib,build_example,validate_examples}.py` | |
| 1.3 | Validator passes | `cd document-core/schema && python validate_examples.py` | Line starting `ok: 11 example files valid`, 16 bridge messages, 16 API examples | |
| 1.4 | Validator can fail | `python validate_examples.py --self-test` | `self-test passed: 53 broken-data cases were all rejected` | |
| 1.5 | Examples are reproducible | `python build_example.py` then `git diff --exit-code -- examples` | No diff (CR/LF warnings are fine) | |
| 1.6 | Board test | `python docs/document-engine/test_board.py` | `OK` (4 tests) | |
| 1.7 | Board state | `python docs/document-engine/board.py` | D02 in REVIEW, owner Claude | |
| 1.8 | All JSON parses | open each `*.json` under `document-core/schema` with any JSON parser | No errors | |
| 1.9 | No secrets or real data | search the folders in 1.1 for `password`, `secret`, `token`, `key`, `@`, `+9`, `+1` and read each hit | Only prose about secrets, synthetic `example.test` addresses, invented names | |
| 1.10 | Whitespace | `git diff --check 48daaa0..HEAD` | Only carriage-return warnings on CRLF-managed files | |

## 2. Independent schema validation (the most valuable check, not done by the author)

The author's validator is a hand-written subset of JSON Schema, so a green run proves the examples match the author's reading of the schemas, not that the schemas mean what a standard validator thinks. Validate the same files with a real 2020-12 implementation, in a throwaway environment outside the repository. This snippet is untested by the author; adjust it as needed.

```python
# pip install jsonschema referencing   (in a temporary venv)
import json, pathlib
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012
base = pathlib.Path("document-core/schema")
reg = Registry().with_resources([
    (p.name, Resource.from_contents(json.loads(p.read_text("utf-8")), default_specification=DRAFT202012))
    for p in base.glob("*.schema.json")])
def check(file, ref):
    data = json.loads((base / file).read_text("utf-8"))
    errs = sorted(Draft202012Validator({"$ref": ref}, registry=reg).iter_errors(data), key=str)
    print(file, "OK" if not errs else errs[:3])
ex = "examples/experience-certificate/"
check(ex + "revision.json", "envelope.schema.json#/$defs/revision")
check(ex + "template.json", "envelope.schema.json#/$defs/template")
check(ex + "working-copy.json", "envelope.schema.json#/$defs/workingCopy")
check(ex + "artifact-manifest.json", "render.schema.json#/$defs/artifactManifest")
check(ex + "job.json", "job.schema.json#/$defs/job")
check(ex + "suggestion.json", "suggestion.schema.json#/$defs/suggestion")
check("field-catalog.v1.json", "field-catalog.schema.json#/$defs/catalog")
for m in json.loads((base / ex / "bridge-session.json").read_text("utf-8")):
    Draft202012Validator({"$ref": "bridge.schema.json#/$defs/message"}, registry=reg).validate(m)
```

| # | Check | Result |
|---|---|---|
| 2.1 | Every example validates under a standard validator | |
| 2.2 | Take 10 of the 53 broken variants in `validate_examples.py --self-test` (read the code), apply them by hand, and confirm the standard validator also rejects them | |
| 2.3 | Look for `oneOf` ambiguity: a value matching two variants (for example a `field` node vs a `hardBreak`, or two `valueRef` kinds). Standard validators reject double matches; the author's does too, but check the schemas, not only the examples | |
| 2.4 | `$ref` with sibling keywords (for example `"$ref": ..., "description": ...`) and `allOf` + `if/then` behave as intended | |
| 2.5 | The `bridge.schema.json` `message` union: does a message with the right `type` but a wrong `payload` always fail (and not slip through because `payload` is `{type: object}` in the envelope)? | |
| 2.6 | Optional: validate a JavaScript-side implementation (`ajv` with draft 2020) against the same files | |

## 3. The three packet acceptance criteria

### 3.1 "One mixed English/Arabic example satisfies all contracts"

| # | Check | Result |
|---|---|---|
| 3.1.1 | Open `examples/experience-certificate/revision.json`. Arabic and English text appear in the same document, with mixed direction per block and Latin values inside an Arabic sentence. Judge whether this is a fair "mixed" example | |
| 3.1.2 | The set touches each contract: content, inputs, working copy, revision, template, catalog, render request, manifest, job, bridge session, suggestion, API samples. List any contract with no example | |
| 3.1.3 | Cross-file integrity: one org, document, revision and artifact id across files; hashes recompute; manifest copies revision hashes; job key follows the documented recipe; suggestion hash equals the hash of the content saved by the bridge `change` message. Recompute one hash yourself (canonical JSON, sorted keys, no whitespace, SHA-256) | |
| 3.1.4 | Classification: the hidden salary branch makes the document Restricted (`pii_source`) and `requiredAccess` lists the employee and field name only, never a value. `resolved.values` has no salary. Confirm against D01 section 5 and P04 | |
| 3.1.5 | Coverage the example does **not** have (author disclosure): input types `multiline`, `date`, `number`, `currency` and `dropdown`; nodes `list` and `pageBreak`; a `resolved` entry with origin `override` or `default`; `digits: arabic-indic`; an imported or `legacy_letter` provenance; a render with `mark: issued`. Decide whether "satisfies all contracts" requires these; if so log a finding | |
| 3.1.6 | Rendering fidelity (Arabic shaping, bidi, RTL table column order) is **not** demonstrated by anything here. Confirm the documents say so | |

### 3.2 "Source data never travels with credentials"

Trace every place data can move and look for a field that could carry a credential, token, cookie, signed URL or API URL.

| # | Where | What to look for | Result |
|---|---|---|---|
| 3.2.1 | Bridge `init`, `change`, `assetResponse` (`bridge.schema.json`) | `init` carries content, typed inputs and a label-only catalog, not resolved source values; assets are bytes, not URLs; no token fields | |
| 3.2.2 | Editor sessions (`api.schema.json` `editorSessionCreate`; `interfaces.md` section 7) | Handoff code is 60 s, single use, bound to document, user and origin, delivered by `postMessage`, never in a URL. Check the redeem step really prevents the editor from holding a reusable credential | |
| 3.2.3 | Job input and render request | References only; no values, tokens or credentialed URLs | |
| 3.2.4 | Artifact manifest and storage key | No URL, no name, no title, no integer id | |
| 3.2.5 | Downloads | Signed URLs only for Standard and at most 60 s; Restricted/Confidential always proxied and re-authorized | |
| 3.2.6 | Recipient grants | Token appears once in the creation response, hashed at rest, 256 bits; `Idempotency-Key` replay does not store it (section 1) | |
| 3.2.7 | Error bodies and events | `detail` is documented as safe text; events carry ids and statuses only. Search the schemas for any free-text field where a value could leak | |
| 3.2.8 | Provider interfaces (`interfaces.md` section 11) | No credential appears in an interface signature; credentials live server-side | |
| 3.2.9 | Render page | Network denied apart from an in-process asset map; confirm nothing needs a credential to reach data | |

### 3.3 "Contract changes are versioned"

| # | Check | Result |
|---|---|---|
| 3.3.1 | Every stored or wire object has a version: `rook.document` `schemaVersion`, `rook.working-copy`, `rook.revision`, `rook.template`, `rook.artifact-manifest`, `rook.job`, `rook.suggestion`, `rook.field-catalog` (+ `catalogVersion`), `rook.bridge` (`version: 1`). List any that has none | |
| 3.3.2 | Author disclosure: the API request and response shapes in `api.schema.json` (errors, paging, approvals, settings) carry no version of their own and rely on the `/api/v1` URL version. Is that acceptable? | |
| 3.3.3 | Rules for minor vs major changes, migrations, unsupported-version rejection, retained core builds and catalog/template migration exist (section 13). Are they testable? Does anything contradict itself (for example "additive" changes vs `additionalProperties: false`)? | |

## 4. Deliverables in the packet

| # | Deliverable | Check | Result |
|---|---|---|---|
| 4.1 | Versioned schemas and examples | Nine schema files, catalog, example set exist and are listed in section 14 | |
| 4.2 | API examples | 16 samples; covers errors, concurrency conflict, existence hiding, approval, issue, paging, settings, editor session, recipient grant, classification review. Judge whether a frontend could mock against them | |
| 4.3 | Editor protocol | Section 7 plus `bridge.schema.json`; walk the 12-message iframe session and the 4-message dedicated-page fallback and ask what happens on reconnect, on a lost `saveAck`, on two tabs, and on an out-of-order `saveAck` | |
| 4.4 | Dependency and license ledger | Honest about what is verified? Spot-check at least three rows against the primary source (the project's own LICENSE or terms): Playwright, Tiptap, and DocuSeal. Confirm the Verification column matches what you find | |
| 4.5 | Processor checklist | Every processor has purpose, payload, retention, region, subprocessors, terms, consent, failure mode. Are the "recorded value" cells honestly blank? Is any processor missing (for example an email provider for OTP, or OCR weights hosting)? | |

## 5. Conformance to D01 (v1.1)

D01 is the authority below this contract. For each row, find the D02 hook and judge whether it makes the D01 rule enforceable and testable, or contradicts it. Scenarios not listed are state/role rules that D02 only gates (see the route table).

| D01 scenario | D02 hook to check | Result |
|---|---|---|
| P01 foreign org id | Context-only org, `org_mismatch`, existence hiding (`interfaces.md` section 1) | |
| P02 demoted author | `requiredAccess` re-evaluated on every read; proxied downloads | |
| P03 plaintext PII mode | Catalog `resolver: pii_vault` for the four Restricted fields | |
| P04, P29 hidden condition on salary | Section 3.4 step 1 (authorize all branches first); example has the hidden salary branch; confirm no error path reveals branch or option counts, including `renderSignal.errors` (it has an optional `nodeId`) | |
| P08 edit after approval | `provenance.origin = correction`, `previousRevisionId`; new revision | |
| P09 pinned content | `template` pin and `contentVersions` | |
| P10, P42 agent keys denied | No agent scope (section 1); no schema field lets a suggestion approve, send or sign | |
| P11, P34 capability revoked before dispatch | Job re-authorizes at claim and before publish, `access_revoked` | |
| P12-P14 signing reconciliation | `SigningProvider` normalized events and quarantine. Author disclosure: the signed-copy archive state (`pending/available/failed_retryable`) has no schema yet; D26 defines it | |
| P16, P17 deleted or foreign records | Record inputs validated server-side (section 3.4) | |
| P19 new core build | New artifact id on regeneration; hashes never change | |
| P20, P32, P33 reference | `issueResult.reference`; allocated only inside issue. Author disclosure: the sequence table design is D05's | |
| P21 legacy letters | `provenance.legacy_letter` with `legacyLetterId` | |
| P22 reviewer race | `already_decided` 409 plus idempotent submit | |
| P23 lowering a label | `classificationReviewRequest`, `classification_lowering_denied`, `declaredClassification` raises only | |
| P24 external grant after demotion | `recipientGrantCreated`; named recipient for Confidential/Restricted | |
| P25-P28 existence hiding, module off | 404 rule, filtered lists, `module_disabled`, catalog filtering | |
| P30, P31 sole approver, declared Restricted | `approvalDecisionRequest.soleApproverReason`, `orgSettings.soleApproverException`, route gates | |
| P35-P37 delivery, archive, template retire | Only the D01 state tables; D02 supplies route shapes (delivery bodies are D19, signing bodies D26) | |
| P38-P40 export, purge, key rotation | Section 12: two new tables, `orgs.public_id`; confirm nothing in D02 stores sensitive values outside the vault | |
| P41 AI with Restricted content | Section 10 and processor checklist section 4; check whether the contract says **where** the refusal happens (before any provider call) | |
| P43 preview compaction | Job kind `compact_previews` exists; body of the rule is D01 | |
| P44 module off | Catalog `module` field and filtered `GET /field-catalog` | |

Also check D01's list of reserved tables against section 12 (adds `doceng_org_settings`, `doceng_editor_sessions`) and D01's event namespace against the events D02 adds.

## 6. Conformance to SPEC.md and CONTRACTS.md

| # | Figure or rule | Where in D02 | Result |
|---|---|---|---|
| 6.1 | Inputs: text, multiline, date, number, currency, dropdown, checkbox, record, collection | `inputDef.type` | |
| 6.2 | Templates support paragraphs, headings, lists, tables, images, page breaks, signature roles, sections, conditions, repeats | `block` oneOf, `condition`, `repeat` | |
| 6.3 | Arabic: paragraph direction, mixed content, configured digits, no amount-in-words | `dir`, `digits`; confirm nothing implies amount-in-words | |
| 6.4 | Lease 120 s, heartbeat 30 s, two slots, bounded retries, unique canonical request | Section 9, `job.schema.json` | |
| 6.5 | Share token 256-bit, hashed, default 7 days, revocable; signed URL at most 60 s | `recipientGrantCreated`, section 6 | |
| 6.6 | Limits 20 MB / 100 pages, render 120 s, import/OCR 5 min, 2 GB slot cap | Sections 3.5 and 9; confirm 2 GB is stated as a budget to verify, not a result | |
| 6.7 | Storage key `org/{org}/documents/{doc}/revisions/{rev}/artifacts/{art}`, no names | `artifactManifest.storageKey` pattern | |
| 6.8 | Render waits for fonts, assets, layout; artifact records schema, core, browser, font, settings versions and hash | `renderSignal`, `artifactManifest` | |
| 6.9 | Dedicated editor origin, no credentials, sandbox, CSP, 60 s single-use handoff via window messaging | Section 7 | |
| 6.10 | AI: find/draft/rewrite/translate/fields/summarize/check/message; preview, accept, reject, undo; protected field ids | `suggestion.kind`, section 10 | |
| 6.11 | Processors: payload, purpose, retention, region, subprocessors, terms, org consent | `processor-checklist.md` section 1 | |
| 6.12 | CONTRACTS.md checklist items 1-10 | Table in `interfaces.md` section 2.1: every pointer correct? | |
| 6.13 | Root `AGENTS.md` / `ARCHITECTURE.md`: no ad-hoc schema change, no conflict with existing conventions (existing `detail` error, `Idempotency-Key`, `org_context`) | Compare `interfaces.md` section 1 with `backend/app/idempotency.py`, `scopes.py`, `lib/services/api_client.dart` | |

## 7. Try to break it (on paper)

For each, state the exact attack, which sentence or schema stops it, or log a finding.

1. **Bridge spoofing.** A page on another origin, or a nested frame, posts a valid-looking `change`. Which validation step rejects it, in what order?
2. **Handoff replay.** The handoff code is intercepted within 60 s. Can it open a second editor? What does the redeem call bind?
3. **Editor as an oracle.** The editor sends `fieldQuery` for `employee.salary` as a member. What does `fieldResult` contain, and can result counts or ordering reveal the field exists?
4. **Patch escape.** An AI `replaceInline` targets a table row without `cellIndex`, a `section`, or a `signature` node. An `insertParagraph` is anchored just outside scope, reuses an id, or carries a field node. Which rule stops each?
5. **Field smuggling.** A replacement keeps the same field refs but changes `format` or `onMissing`. Does "same field nodes (same refs and formats)" cover `onMissing`?
6. **Stale apply.** Two suggestions are proposed on the same version; one is applied. Does the second fail with `stale_suggestion`, and does undo of the first still work?
7. **Mark spoofing.** A client asks for an `issued` render before issue. What stops it (section 8)?
8. **Foreign record.** A template points a `record` input at an employee id from another org. Which step rejects it and with what status?
9. **Label lowering by edit.** An author removes the salary node from the working copy, checkpoints, and gets a Standard revision. Is that allowed by D01, and is the old Restricted artifact still protected? Is the `classificationReviewRequest` path the only way to lower?
10. **Hidden branch leakage.** Can `resolved.values`, `requiredAccess`, an error, a validation message or a job failure reveal a value or the presence of a hidden branch?
11. **Idempotency abuse.** Same `Idempotency-Key` with a different body; same key across two organizations; replay of an `issue` after a revoke. What does each return?
12. **Cursor and list leaks.** Do cursors, counts or sort order reveal items the caller cannot read?
13. **Storage key guessing.** Can the key of one artifact be derived from another's? Is put-if-absent enough to stop an overwrite race?
14. **Version skew.** A document authored with core build A is rendered with build B. What is guaranteed, and what does the manifest say?
15. **Job race.** Two workers claim the same job; the first stalls past its lease and then publishes. What does the conditional publish do, and can two artifacts exist for one job?
16. **Webhook forgery and replay.** A forged or repeated provider event arrives out of order. What is checked first, and can a terminal signing state be reopened?
17. **Size and depth.** A 2 MiB body of deeply nested sections; a 20,000-character string; 200 collection rows with 8 long columns. Which limit rejects it and with which code?
18. **Unicode.** RTL override or bidi control characters inside text, and non-ASCII keys: is anything but ASCII allowed in keys, and does canonical hashing stay valid?

## 8. What the author did not verify (yours to settle or record as open)

- No Chromium, PDF, Tiptap, bridge, DocuSeal, AI, OCR or email run exists; every statement about their behavior is design. Section 7 and 8 of `interfaces.md` need proof in D04, D10 and D13.
- The author's validator is a custom subset; see section 2 above.
- Canonical hashing (RFC 8785) is implemented only in Python and only checked for ASCII-keyed data; JavaScript equivalence is untested.
- License rows marked Memory or Web-checked are unconfirmed against primary sources; DocuSeal licensing, DocuSeal API gating and OCR model licenses are unresolved.
- Arabic labels in the catalog are machine drafts; nobody has reviewed them.
- The two bundled fonts have no license text in the repository.
- The 2 GB per-slot cap, 120 s render time, and p95 targets are budgets from SPEC, not measurements.
- The route table is a design: no OpenAPI, no handler, no matrix test exists. Some bodies are deferred to D06, D19, D22, D26 (deliveries, signing, import).
- The decision requests DR-1 to DR-9 were proposed by the author; none has been accepted by the coordinator.
- Four gaps in the original handoff were found and fixed by the author before review (record ownership, render mark, size limits, AI insert rules) and three more (declared classification, classification review, preview compaction job). Treat that as a sign more may remain.

## 9. Decision requests for the coordinator

Mark each Accept, Change (with text) or Reject. All are proposals in `interfaces.md` section 15.

| ID | Proposal | Decision |
|---|---|---|
| DR-1 | Employee personal email, alternate phone, home address, passport expiry and project contract value are Confidential; other catalog fields Standard | |
| DR-2 | Route prefix `/doc-engine`, never in an agent scope | |
| DR-3 | Opaque 26-character prefixed ids; `orgs.public_id` added by D05 before D07 | |
| DR-4 | Errors keep `detail` as a string and add `code` and siblings | |
| DR-5 | Raster images only in v1 (no SVG) | |
| DR-6 | Retain every core build referenced by an issued revision | |
| DR-7 | Signing provider licensing: choose DocuSeal cloud, self-hosted DocuSeal, or another provider; blocks D26 | |
| DR-8 | An optional Restricted line makes the whole template Restricted; publish separate templates | |
| DR-9 | Reference format `<CATEGORY>-<sequence>`, category codes chosen by D18 | |

## 10. Verdict

Choose one and give reasons:

- **Accept.** All section 1 checks pass, the three acceptance criteria hold, no open Fail items, decisions recorded. The coordinator then records the integrated commit and marks D02 done; this releases D03, D05 and D11.
- **Accept with conditions.** List conditions that may be carried into D03/D05/D11 without invalidating them (for example the example coverage gaps) and who owns each.
- **Changes requested.** List each required change with a pointer; the author amends and returns it to review.

## 11. Findings log

| # | Where (file and line or section) | Finding | Severity (blocks done / should fix / note) | Proposed fix | Owner |
|---|---|---|---|---|---|
| | | | | | |

## 12. Sign-off

Reviewer identity and role (named by the human coordinator): ____________________  Date: ____________

Commit reviewed (full SHA): ____________________

Commands run and where output is kept: ____________________

Verdict: ____________________

## 13. Round 2: what changed since the first independent review

The first review (commit `455066a`, verdict *changes requested*) raised R1 to R19. The author amended R1, R2, R3 and R10 first. Re-verify each by reading the new text and trying to break it; do not trust this table.

| Finding | What changed | Where to re-verify |
|---|---|---|
| R1 Idempotent replay skipped authorization and cached Restricted values | Doc-engine routes no longer use the financial replay cache. New table `doceng_idempotency_keys` stores a fingerprint, status and `resultRef`, never a body. Replay re-runs `org_context`, re-checks read access, answers from live state, and returns 409 `invalid_transition` if state moved on. Secret-bearing creates replay without the secret (`recipientGrantReplay`) | `interfaces.md` section 1 *Idempotency* and section 12; `api.schema.json` `recipientGrantReplay`; API examples "Replaying issue after the issue was revoked" and "Replaying a recipient grant creation". Try: every POST in the route table; a replay by a demoted user; a replay after archive; a lost secret |
| R2 Issue flow contradicted itself (reference vs verified artifact vs preview mark) | Issue is two committed steps: step 1 binds the reference, sets `issuing` and queues an issued render (202); step 2 renders with `mark: issued`, verifies, commits and sets `issued`. New `system:issue_date`; `system:today` now means the sealed date. `issueResult` is a two-variant union. DR-10 asks the coordinator to record the wording in D01 | `interfaces.md` section 8 *Issue sequence*, section 3.2, DR-10; `api.schema.json` `issueResult`; examples `issue` (202, GET, replay after revoke); `field-catalog.v1.json` `system.*`. Try: failure in step 2, two simultaneous issues, a revoke during `issuing`, which date prints |
| R3 Editor handoff had no carrier; sandbox vs origin check; no targetOrigin rule | Exact sandbox flags and CSP, exact `targetOrigin` both ways, fragment bootstrap, new `handoff`/`handoffAck` messages, `instanceNonce`, redeem request/response schemas, strict envelope, direction table, size checked first, host recomputes `contentHash` | `interfaces.md` section 7; `bridge.schema.json`; `api.schema.json` `editorSession*`; `bridge-fallback.json`; redeem example. Try: the 18 scenarios again, especially 1, 2, 3 |
| R10 Super-admin gets `owner` everywhere | Doc-engine routes require real membership; `org_context` needs an opt-out parameter (D06); tenancy test required; break-glass is out of scope (DR-11) | `interfaces.md` section 1 *No implicit platform access*; `backend/app/context.py` line ~166 |

**Still open from round 1 (not amended in this round; each needs a fix or an explicit accepted condition):**

| ID | One line |
|---|---|
| R4 | Canonical JSON: floats (`3.0` vs RFC 8785 `3`), lone surrogates raise, duplicate keys last-wins, row-object keys in `resolvedValue` unconstrained |
| R5 | Job `input` fits only `render_pdf`; `expired` undefined; no delivery-dispatch or archive job kinds; artifact id per job vs per attempt undefined |
| R6 | AI: `find/summarize/check/fields/message` cannot be expressed (ops required); undo has no pre-image; `onMissing` not covered by the field-preservation rule; duplicate insert ids within one suggestion |
| R7 | Most route bodies and the document list item have no schema; `overrides` mentioned but not defined; `{type, id}` vs `{recordType, recordId}` wording |
| R8 | Label drop by removing a field has no review gate or event; AI refusal for Restricted has no stated location or error code |
| R9 | Manifest cannot describe imported or signed artifacts (browser/fonts required, no crop/media box) |
| R11 | Nesting and condition-depth limits are prose only; nginx `client_max_body_size`; storage has no put-if-absent or short signed URLs |
| R12 | Remaining bridge gaps: reconnect, lost `saveAck`, two tabs |
| R13 | Schemas accept more than the prose: sample data with record refs, `override` without `sourceValue`, `legacyLetterId` with another origin, Restricted with no contributors, anonymous Standard grants, Python `$` newline |
| R14 | Cloudflare missing from the processor list; `orgSettings` lacks consenting user and classification scope |
| R15-R19 | Notes: free-text channels, cursor leak mechanism, mutation count wording, version rules for enum additions, event-name consistency and smaller items |

Section 8 above still applies. The author's validator now rejects 53 broken variants and every deliberate weakening tried so far was caught, but four weakenings the first reviewer tried survived the older 37-case self-test (a suggestion `applied` rule, a template review rule, anchors `maxItems`, `errorResponse` extra properties); check whether the new self-test closes them.
