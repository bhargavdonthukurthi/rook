# D01 — General document domain, lifecycle and authorization

Contract version: 1.1 (amendment A1, 2026-10-08: issue action, split delivery/signing machines, template publication table, Restricted causes, processor policy, organization lifecycle). Planning date: 2026-10-06.
Status: proposed for integration review; not implemented runtime behavior.
Authority: root ARCHITECTURE.md. This contract is an additive specification for the new general-document domain, not a change to financial documents.

## 1. Existing evidence and compatibility

- `backend/app/domain.py` defines READ_ROLES owner/admin/member/viewer, EDIT_ROLES owner/admin/member, MANAGE_ROLES owner/admin.
- `backend/app/context.py` resolves user/agent principals, organization membership, module visibility/entitlements and event actor context.
- `backend/app/main.py` employee PII endpoint requires MANAGE_ROLES and strict employees-module enforcement.
- `backend/app/pii.py` classifies salary, national_id, passport_number and date_of_birth as PII. Masking/configuration are deployment-controlled; encryption disabled does not grant wider document access.
- ARCHITECTURE §7.3 and §10.5 prohibit agent issue/approval/transmission. API keys currently cannot access letters/employees; this contract does not expand their scopes.
- Existing `documents` table and lifecycle are financial. Existing letters are archived PDFs/metadata, not reconstructible editable originals.

Default sensitive-field capability is human owner/admin plus employees entitlement/visibility. Do not invent a delegated HR role. Future delegated capabilities require an explicit versioned policy change. All new general-document routes use OrgContext and strict letters-module checks. Module off prevents new access/work, never deletes records. Existing legacy APIs retain their current behavior until their migration task changes them.

### 1.1 Module availability

All general-document routes require the `letters` module with strict enforcement. Employee-source fields additionally require `employees`; with that module off the field catalog hides employee sources instead of erroring. Today only the `professional` preset enables `letters`, and only the `agency` preset enables `employees`, so no preset enables both; HR documents such as a salary or experience certificate need both modules. D12/D16 decide whether the `subcontractor` and `agency` presets add `letters` (and `employees` for HR-bearing flows); existing organizations are not changed automatically, so the workspace shows an explicit "turn on Documents" prompt instead of a bare 403.

## 2. Domain objects and immutable boundaries

| Object | Responsibility | Immutable boundary |
|---|---|---|
| General document | Stable organization-owned identity, owner, current draft pointer, archive/deletion control | Identity never repurposed across orgs |
| Revision | Content, template/section versions, resolved values, source provenance, assets, classification, required access capabilities | Sealed before submission, issue or any externally rendered distribution |
| Draft working copy | Editable current content with optimistic version token | Concurrent update must compare token |
| Template | Organization-owned authoring identity or read-only Rook catalog identity | Published versions immutable |
| Template version | Published schema/content/input definitions and sensitivity/access requirements | Customization produces company copy |
| Content item/version | Reusable clause/section | Templates pin a version; upgrades explicit |
| Artifact | Exact bytes/hash/render manifest for one sealed revision | Never overwrite bytes or downgrade label |
| Approval request | One reviewer decision against one sealed revision | Decision and referenced revision immutable |
| Recipient grant | Explicit external access to one artifact for one purpose | No live pointer to latest document |
| Delivery/signing request | External workflow for frozen revision/artifact | Replacement is separate request |
| Job | Retryable processing intent for fixed input | Canonical publication idempotent |

Render a draft by creating a sealed preview checkpoint; the working copy remains editable. Approval, signing and grants cannot point to mutable editor state. One current working copy per document initially; no live multi-author collaboration. Old sealed revisions remain available to authorized readers.

Content-bearing output (JSON, PDF, thumbnails, extraction, metadata/title and exports) follows the same access boundary. A restricted title or thumbnail cannot leak through list/search/cache APIs.

## 3. State machines

Transitions not listed are denied. All lifecycle mutations use optimistic concurrency, actor checks and events. Same idempotent request can return its original result; it must not emit duplicate decisions/jobs.

### Definitions

- **Management access**: an owner/admin reads and edits Confidential documents of their own organization without a per-document grant. It does not extend to Restricted, and it never bypasses a source capability. Reads of sealed Confidential/Restricted revisions record `document_engine.document.content_read` (IDs and actor only, no content).
- **Issue**: the single human action that makes an approved revision externally usable. Issuing allocates the document reference, verifies the artifact and freezes it. It is the only "finalization" in this contract; any older wording that says "external finalization" means issue.
- **Eligible approver** (per document): an active owner/admin of the organization with access to the revision and every source capability in its `required_access`.

### Document container

| From | Action | To | Actor and conditions |
|---|---|---|---|
| none | create | active | Human EDIT_ROLES, strict module, template/source access |
| active | edit/save | active | Authorized EDIT_ROLES; only working copy changes |
| active | archive | archived | Owner/admin; preserve revisions, revoke Rook grants, cancel queued deliveries; active signing cancellation workflow |
| archived | restore | active | Owner/admin; grants remain revoked, external sends do not restart |
| active/archived | request delete | deleted | Owner/admin; no hold or blocking retention/active signing; revoke grants, tombstone |
| deleted | restore within 30 days | archived | Owner/admin; recheck retained sources/capabilities; no grants restored |
| deleted | purge | removed | System retention job; eligibility and provider/object reconciliation required |

Archived revisions can be read by authorized internal users. No edit/send from archived/deleted; restore first. Holds prohibit deletion/purge, not access revocation. Delete requests blocked by retention return actionable policy reason; they never silently erase signed evidence.

### Revision and approval

Revision content status is `draft` or `sealed`; approval is a separate request state.

| From | Action | To | Guard |
|---|---|---|---|
| draft working copy | save | draft | Authorized human editor + expected version |
| draft | checkpoint/preview | new sealed revision | Capture values/assets/provenance/classification; access complete |
| sealed preview | submit | pending approval | Human EDIT_ROLES; required fields valid; select authorized owner/admin |
| pending | approve | approved | Assigned human owner/admin; still has revision access; Restricted approver != author unless the sole-approver exception below applies |
| pending | return | returned | Same authorized approver; comment; successor draft may be created |
| pending | withdraw | withdrawn | Requester or owner/admin; no later decision |
| pending | reassign | pending | Owner/admin; new reviewer access checked, old decision privilege removed |
| approved | create correction | new draft + new approval request later | Old approval remains evidence only for its old revision |
| returned/withdrawn | resubmit | new pending request | New request ID; updated sealed revision when content changed |
| pending | approve (Restricted, sole-approver exception) | approved | Org setting enabled; actor is the only eligible approver; reason text required; emits `document_engine.approval.self_approved_restricted`, distinct from ordinary self-approval |
| pending | document archived | withdrawn | System, as part of the archive action. Restore requires fresh submission |
| approved | issue | issued | Human owner/admin; revision access and every required source capability held now; artifact built and hash-verified; reference allocated in the same unit of work. One issue per revision |
| issued | create correction | new draft | Issued artifact, grants and deliveries untouched; the correction is a new revision with its own approval and its own issue. Same document reference, new revision identity |
| issued | revoke issue | issue_revoked | Human owner/admin with a reason. Revokes Rook grants, cancels queued deliveries, requests signing cancellation. Reference is never reused. Terminal for that revision |

No reopening/rewriting approval decisions. Standard/Confidential author owner/admin may submit and self-approve explicitly. Members cannot finalize by skipping approval. Issue requires an approved revision, a valid artifact and an authorized human owner/admin; sharing, delivery and signing require an issued artifact. Pending approval never transfers automatically to newer content. Archiving withdraws pending reviews; restoring requires fresh submission.

Reference assignment happens only inside `issue`, with one conditional counter update per (org, category), the same single-statement claim used for invoice numbers (`UPDATE ... SET next = next + 1 ... RETURNING`), and is bound to the document by a unique constraint, so a concurrent or repeated issue returns the existing reference. Internal downloads of unissued previews carry a "Preview / not issued" mark and no reference. Corrected revisions keep the document reference plus revision identity; duplicates become new documents/references. A reference is never reused after revoke, cancel or delete; gaps are accepted.

Sole-approver exception (Restricted): by default a Restricted revision needs an eligible approver other than its author. An organization owner may enable an exception for the case where exactly one eligible approver exists; that person may then self-approve with a mandatory reason. The exception is off by default, only the org owner can turn it on or off, and each change emits `document_engine.org.sole_approver_exception_changed`.

Preview retention: a sealed revision that was never submitted, approved, issued, shared or referenced by a job may be compacted after 30 days, keeping the 10 most recent per document. A revision referenced by an approval, artifact, grant, delivery or signing request is never compacted.

### Delivery (Rook sends an artifact to named recipients)

| From | Action | To | Guard |
|---|---|---|---|
| none | prepare | prepared | Human owner/admin; issued revision/artifact; named recipients |
| prepared | edit recipients | prepared | Same actor class; a confirm after any edit is required |
| prepared | confirm send | queued | Human confirmation; processor enabled; exact artifact frozen |
| queued | provider accepts | sent | System executes recorded intent; no new recipients/content |
| queued | recoverable failure | failed_retryable | Backoff, bounded retries, metering |
| failed_retryable | automatic retry | queued | Same intent; access and policy rechecked |
| failed_retryable | retries exhausted | failed | Terminal; a human may start a new delivery, which never silently reuses the old one |
| queued / failed_retryable | dispatch-time recheck fails (capability revoked, membership removed, module off, organization suspended, classification raised) | blocked_review | System; no external send; safe event only |
| blocked_review | human re-confirms | queued | An owner/admin who currently holds access reconfirms; otherwise stays blocked |
| prepared / queued / failed_retryable / blocked_review | cancel | canceled | Human owner/admin; queued work suppressed atomically |

Opened/viewed is activity, never a state change and never proof of delivery or reading.

### Signing (provider-hosted)

| From | Action/event | To | Guard |
|---|---|---|---|
| none | request | requested | Human owner/admin; issued artifact; signature anchors validated; organization processor consent recorded |
| requested | provider accepts | in_progress | Verified provider response |
| in_progress | partial signature | in_progress | Verified provider state; no edit authority |
| requested / in_progress | verified completion | completed | Starts signed-artifact retrieval (separate archive state below) |
| requested / in_progress | decline / expiry | declined / expired | Verified provider state |
| requested / in_progress | cancel | cancel_pending | Human owner/admin |
| cancel_pending | provider confirms | canceled | History preserved |
| cancel_pending | provider already completed | completed | Provider terminal result wins; race recorded |

Recipient grants (read-only external access to one issued artifact): `active -> expired` (time), `active -> revoked` (owner/admin, archive, issue revoked or explicit replacement); both are terminal, and a revoked or expired grant is never reactivated, a new grant is created instead.

Archive of the signed result: `pending -> available | failed_retryable`. Signing `completed` does not imply local archival is done; download is shown only when `available` and hash-verified. Unknown or out-of-order provider events are quarantined for reconciliation and never reopen a terminal state. Replacement is always a new request. Ordinary read-only sharing uses active/expired/revoked grants, not signing status. A new revision does not replace a recipient's signed/sent artifact; explicit replacement revokes old Rook links and separately cancels signing where possible.

### Template/content publication

| From | Action | To | Actor and guard |
|---|---|---|---|
| none | create company draft / customize catalog entry | draft | Owner/admin; a catalog update never mutates the copy |
| draft | save | draft | Owner/admin; optimistic token |
| draft | publish | published (new immutable version) | Owner/admin; validation passes; human content review recorded by reviewer identity; effective sensitivity computed from fields and conditions |
| published | edit | draft (new working copy) | The previous version stays live and pinned |
| published | retire | retired | Owner/admin. Hidden from new creation; existing revisions, content pins and in-flight work unaffected |
| retired | restore availability | published | Owner/admin, explicit; dependencies and classification rechecked |
| published / retired | delete | denied while any revision, approval, grant or signing request references the version | Soft-archive only |

Content items (reusable clauses) use the same table. A template that pins a content version keeps it until an explicit update creates a new template version. Members use readable published templates; no template publishing or declassification.

## 4. Permission matrix

All Yes/Conditional cells also require same organization, authenticated principal, active membership, strict module and classification checks. No implicit org-owner override of Restricted separation-of-duties.

| Operation | Owner/admin | Member | Viewer | Agent/API key | System worker | External |
|---|---|---|---|---|---|---|
| Read Standard published templates/documents | Yes | Yes | Yes | No new scope | Scoped job only | Explicit artifact grant only |
| Read Confidential | Management access | Explicit read grant | Explicit read grant | No | Scoped job only | Verified named grant |
| Read Restricted, PII-driven | Explicit document access + source capability | No (never holds the source capability in v1) | No | No | Scoped processing only | Verified named grant |
| Read Restricted, declared or import-driven | Explicit document access | Explicit grant | Explicit read grant | No | Scoped processing only | Verified named grant |
| Create/edit Standard draft | Yes | Own or explicit edit grant | No | No scope added | No autonomous authorship | No |
| Create/edit Confidential draft | Management or edit grant | Explicit edit grant/own created authorized draft | No | No | No | No |
| Create/edit Restricted, PII-driven | Explicit access + capability | No | No | No | Scoped processing only | No |
| Create/edit Restricted, declared or import-driven | Explicit access | Explicit edit grant | No | No | Scoped processing only | No |
| Submit approval | Authorized editor | Authorized editor | No | No | No | No |
| Approve/return/reassign | Authorized assigned reviewer/reassign admin | No | No | No | No | No |
| Issue (allocates reference) | Authorized owner/admin human, with current source capabilities | No | No | No | No | No |
| Revoke issue | Authorized human with a reason | No | No | No | No | No |
| Share / delivery / signing request (needs an issued artifact) | Authorized owner/admin human | No | No | No | Execute existing intent only | No |
| Grant/declassify/archive/delete | Authorized owner/admin human | No | No | No | Retention cleanup only | No |
| Publish template/content | Authorized owner/admin + review | No | No | No | No | No |
| Apply AI suggestion to draft | Authorized editor human | Authorized editor | No | No public scope | Return suggestion only | No |
| Approve Restricted | Different eligible approver; sole-approver exception when enabled | No | No | No | No | No |
| Restore from archive/delete | Authorized human | No | No | No | No | No |
| Retire/restore template or content | Authorized human | No | No | No | No | No |
| Enable the sole-approver exception | Organization owner only | No | No | No | No | No |
| See approval comments and activity | Anyone with read access to that revision | Same | Same | No | No | No |

Standard creators have draft edit rights; members cannot edit every org document merely because they can read it. Confidential creators gain explicit grants only after authorized template/source access. Restricted needs an explicit user grant (creation may record it for authorized owner/admin); PII-driven Restricted additionally needs the dynamic source capability, which members never hold in v1. Each revision records `restricted_reason` (`pii_source`, `declared` or `import`); a revision with more than one cause uses the strictest. Grants for removed members are inert.

Grant administration does not itself expose restricted bodies: an administrator lacking required source capability cannot read/render/share them. Source permissions do not become general-purpose delegation through an artifact grant.

## 5. Sensitivity, provenance and revocation

Classification ordering Standard < Confidential < Restricted. Effective label is max(template, source, fields, sections, author increase, source import). Imported files default Confidential; author declares Restricted if sensitive; unknown raw text remains untrusted and cannot auto-downgrade. Arbitrary prose cannot be automatically proven free of secrets. Future detection can warn; human classification remains mandatory.

Restricted employee fields: salary, national_id, passport_number, date_of_birth. Unknown custom business metadata defaults Confidential until field catalog explicitly classifies it. Classification of combined text overrides cannot be lower than the replaced source field.

Capture immutable `required_access` capabilities with each revision/artifact. Evaluate those capabilities against current membership and policy on every internal content request, including cached bytes. Store org/source type/IDs/fields but never sensitive values in event payloads. Revocation removes internal access even if linked source later deleted; deletion cannot erase sensitivity/provenance obligations or cause automatic access widening.

A classification decrease requires new revision, admin review of all content/dependencies, no remaining higher-sensitivity fields, and reason event. Existing artifacts retain label. No downgrade just because a conditional section is hidden.

Condition dependencies contribute classification/capabilities even when branch hides output. Authorization happens before condition evaluation. Unauthorized templates/conditions cannot expose option counts/branch presence, sample data, previews or resolved errors. Fail without disclosing protected values. A truly removed protected field/condition can produce a lower-classified newly reviewed revision; old output remains protected.

Sensitive snapshots require backend-managed protection/storage access before real data use; the new domain must not duplicate decrypted employee PII into broadly readable metadata/logs/AI. Encryption details belong to D02/D05/D07; source encryption mode must not relax this contract.

External grant represents separately confirmed disclosure; sender's later loss of membership prevents management/internal reads but does not silently withdraw the recipient's already-authorized evidence. Owner/admin can revoke Rook grants; account suspension/org deletion disables Rook access. Signing cancellation/provider copies/downloaded bytes are best effort and must not be called remotely revoked. Sending Restricted requires current access at confirmation and worker dispatch, plus the current source capability when the content is PII-driven. Existing recipients get no new revision automatically.

### 5.1 Classification and processor policy

| Destination | Standard | Confidential | Restricted |
|---|---|---|---|
| Self-hosted import/OCR | Allowed | Allowed | Allowed (never leaves the deployment) |
| Rook AI gateway (external model) | Allowed when org AI is enabled and consent recorded | Only user-selected content, and only when the org has enabled the Confidential-AI consent flag | Denied in v1 |
| Signing provider | Allowed with processor consent | Allowed with processor consent | Only with an organization processor agreement recorded and current capability at request and dispatch |
| Anonymous link | Allowed | Denied; named recipient + email OTP | Denied; named recipient + email OTP |
| Public verification page | Separate random identifier; minimal approved metadata (reference, document type, issue date, organization name, status) | Same | Disabled in v1 (validity only if the issuer opts in) |

AI/processor payloads never include a PII-driven Restricted value. Failures preserve the manual path.

## 6. Reserved storage names and events

Reserve `doceng_` prefix for new typed relational tables; do not change `documents`, `letters`, `attachments`, existing invoice counters or migration IDs. Existing database IDs remain their native type; D02 defines public opaque IDs.

| Reserved table | Purpose |
|---|---|
| doceng_documents | Identity, org, owner, working revision, archive/delete state |
| doceng_revisions | Immutable checkpoints/content, sensitivity, capability/provenance snapshot |
| doceng_working_copies | Optimistic editable state, not sealed artifact source |
| doceng_templates / doceng_template_versions | Company draft identity and immutable publication |
| doceng_content_items / doceng_content_versions | Reusable sections and pinned versions |
| doceng_record_links | Related business IDs, not access bypass |
| doceng_artifacts | Revision, hash, rendering manifest, storage/classification state |
| doceng_jobs | Claims/leases/idempotency/output |
| doceng_access_grants | Internal user rights, explicit and revocable |
| doceng_approval_requests / doceng_approval_decisions | Revision-specific review and immutable decisions |
| doceng_recipient_grants | Hashed token, recipient, exact artifact/purpose/expiry |
| doceng_deliveries / doceng_signing_requests | Explicit user intent and provider lifecycle |
| doceng_ai_suggestions / doceng_usage | Revision-bound patches and measured usage |
| doceng_reference_sequences | Tenant/category sequential allocation |

D05 owns final column/index/foreign-key design after D02. No DDL applied in D01. All tenant tables scoped by org_id, tenant-first indexes, relationships cannot reference foreign org records. Catalog lives in repository manifests and company copies in tenant tables; no nullable org global catalog row bypass.

Event namespace `document_engine.*` avoids collisions with financial document/legacy letter events. Minimum families: document.created/checkpointed/archived/restored/deleted; approval.submitted/approved/returned/withdrawn/reassigned; template.published/retired; grant.created/revoked; delivery.queued/sent/failed; signing.requested/completed/canceled; artifact.available; ai.suggestion_applied. Record actor, IDs/revision, correlation and safe status facts; no bodies/tokens/PII. Same unit-of-work reliability convention as existing event infrastructure; no claim of atomicity while transactional batches disabled.

Events added by amendment A1 (all `document_engine.*`): `document.content_read`, `document.issued`, `document.issue_revoked`, `approval.self_approved_restricted`, `delivery.blocked_review`, `signing.cancel_pending`, `template.retired`, `org.sole_approver_exception_changed`. Payloads: IDs, revision, actor, safe status; no bodies, tokens or PII. All names must be registered in `events.EVENT_TYPES` and ARCHITECTURE.md §10.2 by the task that first emits them.

### 6.1 Organization lifecycle and platform obligations

- **Tables.** Every `doceng_` table carries `org_id`. D05's migration adds each to `tenant.ORG_TABLES` (export and purge), the tenancy test matrix and the restore-drill hash check. Backups already enumerate tables dynamically.
- **Export.** The owner export includes `doceng_` rows. Restricted revision bodies and Restricted artifact bytes are excluded and listed by ID, hash and `excluded_reason`. With `include_files`, Standard and Confidential artifact bytes are included.
- **Purge.** Purge deletes every `doceng_` row and every object listed in `doceng_artifacts.storage_key` (added to the object-key sources in `purge_org`), including signed results and evidence. A legal hold on any document blocks purge and is reported to a super admin; there is no silent partial purge. Retention rules for signed evidence yield to organization deletion only after the grace period and an export offer.
- **Encryption.** Revision snapshots holding PII-driven Restricted values use the existing PII vault mechanism (`app/pii.py`, `PII_ENCRYPTION_KEY`). Key rotation and the encrypt-existing script must cover them, and no decrypted value is written to events, logs, search indexes or AI payloads.
- **Organization identity in keys.** The storage-key template uses an opaque organization identifier. Organizations have no UUID today; D02 defines it and D05 adds it in an additive migration before D07 relies on it.
- **Architecture record.** ARCHITECTURE.md records the domain, the `doceng_` prefix, the event namespace and an implementation-status row. It is a reserved shared file.

## 7. Acceptance scenario matrix for downstream tests

| ID | Scenario | Required result |
|---|---|---|
| P01 | Foreign org ID through any content/artifact/link API | Deny without data |
| P02 | Salary certificate author later demoted to member | JSON/PDF/thumbnail/export denied; bytes preserved |
| P03 | Plaintext PII mode enabled | Same Restricted policy; no permission widening |
| P04 | Hidden condition depends on salary | Unauthorized render fails before evaluating branch |
| P05 | Member reads Standard then edits unrelated author's draft | Read allowed; edit denied absent grant |
| P06 | Restricted admin author self-approves (sole-approver exception off) | Denied, different authorized reviewer required |
| P07 | Standard admin explicitly self-approves | Allowed, explicit user event |
| P08 | Edit after approval | New draft/revision needs review; old approval/artifact unchanged |
| P09 | Template/clause publication update | Existing revisions pin old content |
| P10 | Agent API key tries approve/send/read letters via new feature | Denied; no new key scopes |
| P11 | Worker source capability revoked between queue and dispatch | Delivery moves to `blocked_review`; no external send |
| P12 | Signature callback duplicated/out of order | Idempotent reconcile; no reopening terminal workflow |
| P13 | Signing canceled concurrently with completion | Verified terminal outcome recorded; user sees actual result |
| P14 | Completed signing PDF retrieval fails | Completion distinct from archive availability; retry |
| P15 | Archive/restore | Links revoked and remain revoked after restore |
| P16 | Source employee deleted | Snapshot unchanged; required capabilities retained |
| P17 | Malicious template links foreign records | Validation/authorization reject |
| P18 | Retained signed document requested delete | Block/tombstone as policy permits; never silent purge |
| P19 | Current render build changed | New artifact ID; old bytes/hash stable |
| P20 | Reference allocated then delivery canceled | Never reuse reference; gap accepted |
| P21 | Legacy letter editable copy | Provenance/import, not current data pretending historical |
| P22 | Two reviewers race same pending request | One immutable decision; conflict/idempotent response |
| P23 | Document revision declassified | Prior artifacts remain classified; future requires review |
| P24 | Restricted external grant after sender demotion | Internal access revoked; existing confirmed grant separately managed |
| P25 | Member without a grant reads a Confidential document | Denied; no title in list or search |
| P26 | Viewer reads Standard, then Confidential | Standard allowed; Confidential denied |
| P27 | `letters` module turned off | New reads/work rejected; records, grants and artifact bytes preserved |
| P28 | Restricted title, thumbnail or search snippet for an unauthorized member | Absent from list, search and cache responses |
| P29 | Hidden condition depends on salary; unauthorized preview | Error text, timing and field/option counts reveal nothing about the branch |
| P30a | Sole owner self-approves Restricted, exception off | Denied |
| P30b | Same, exception on, reason given | Allowed with the distinct event |
| P31 | Member granted a declared-Restricted document | Allowed; the same member is denied a PII-driven one |
| P32 | Two simultaneous `issue` calls on one revision | One reference; both calls return the same value; no gap beyond the single allocation |
| P33 | Issue, then revoke issue | Reference retained and never reused; grants revoked; deliveries canceled |
| P34 | Capability revoked between confirm and dispatch | `blocked_review`, no external send; reconfirm by a holder succeeds |
| P35 | Delivery retries exhausted | `failed` terminal; a new delivery is required |
| P36 | Document with a pending approval is archived | Approval `withdrawn`; restore needs a new submission |
| P37 | Retire a template with live revisions | Hidden from creation; existing revisions render unchanged |
| P38 | Organization export | `doceng_` data present; Restricted bodies excluded and listed |
| P39 | Organization purge | All `doceng_` rows and objects removed; a held document blocks purge |
| P40 | PII key rotation | Snapshots re-encrypted and still decryptable by an authorized owner/admin |
| P41 | AI request containing Restricted content | Rejected before any provider call |
| P42 | Agent API key on every `document_engine` route | Denied; the route-scope test fails if any is added to the agent table |
| P43 | Preview compaction | Referenced revisions retained; unreferenced previews older than 30 days beyond the latest 10 removed |
| P44 | Organization without the `employees` module | Employee-source fields hidden; no error |

## 8. D02 handoff and review boundary

Artifact storage states (pending, uploaded, committed, with reconciliation, never overwritten) and job states (claim, lease, heartbeat, retry, cancel) are specified by D02/D07/D09. They must not contradict the transitions here: an artifact is never mutated after commit, a job never changes which sealed revision it renders, and a job result for a revision whose access was revoked is discarded rather than published.

D02 freezes exact JSON/APIs/ID/time/error/field formats and processor/bridge contracts. It must preserve these state/capability rules and reserve schema edits. D05/D06 implement; D07 enforces artifacts; D18/D19/D26 approval/share/signing; D30 retention/recovery.

D02 freezes wire formats against: the issue and revoke-issue transitions, the delivery and signing machines, the template table, the `restricted_reason` field on revisions and the processor policy in section 5.1. This specification passes static consistency checks only; enforcement, browser behavior, rendering and production processing are unimplemented. Independent integration review is required before D01 is marked done and D02 unlocked.
