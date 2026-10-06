# D01 — General document domain, lifecycle and authorization

Contract version: 1.0. Planning date: 2026-10-06.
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

## 2. Domain objects and immutable boundaries

| Object | Responsibility | Immutable boundary |
|---|---|---|
| General document | Stable organization-owned identity, owner, current draft pointer, archive/deletion control | Identity never repurposed across orgs |
| Revision | Content, template/section versions, resolved values, source provenance, assets, classification, required access capabilities | Sealed before submission/finalization/rendered external distribution |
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
| pending | approve | approved | Assigned human owner/admin; still has revision access; Restricted approver != author |
| pending | return | returned | Same authorized approver; comment; successor draft may be created |
| pending | withdraw | withdrawn | Requester or owner/admin; no later decision |
| pending | reassign | pending | Owner/admin; new reviewer access checked, old decision privilege removed |
| approved | create correction | new draft + new approval request later | Old approval remains evidence only for its old revision |
| returned/withdrawn | resubmit | new pending request | New request ID; updated sealed revision when content changed |

No reopening/rewriting approval decisions. Standard/Confidential author owner/admin may submit and self-approve explicitly. Members cannot finalize by skipping approval. External finalization requires approved revision, valid artifact and authorized human owner/admin. Pending approval never transfers automatically to newer content. Archiving withdraws pending reviews; restoring requires fresh submission.

Reference assignment occurs once on first authorized external finalization for each document, with org/category sequence and gap allowance. Corrected revisions keep document reference plus revision identity; duplicates become new documents/references. No reuse after canceled/discarded finalized output.

### Delivery and signing

| From | Action/event | To | Guard |
|---|---|---|---|
| none | prepare recipients | prepared | Authorized human owner/admin; approved accessible revision/artifact; named roles |
| prepared | confirm send | queued | Human confirmation; processor enabled; reference allocated; exact artifact frozen |
| queued | provider accepts/delivery accepted | sent | System executes recorded user intent; no new recipients/content |
| queued | recoverable failure | failed_retryable | Preserve intent; backoff, metering and bounded retries |
| failed_retryable | retry | queued | Same intent; policy/access rechecked; terminal failure needs human retry |
| queued/prepared | cancel | canceled | Human owner/admin; atomically suppress queued delivery |
| sent | recipient opens | sent | Activity only, not proof of reading/delivery |
| sent signing | partial signatures | in_progress | Verified provider state; no authority to edit |
| sent/in_progress | verified completion | completed | Signed artifact/evidence retrieval starts |
| sent/in_progress | decline/expire | declined/expired | Verified provider state |
| sent/in_progress | cancel request | cancel_pending | Human owner/admin; provider reconciliation |
| cancel_pending | provider confirms cancel | canceled | Reject further sends; preserve history |
| cancel_pending | provider already completed | completed | Actual provider terminal result wins; record race |

Ordinary read-only sharing uses active/expired/revoked grants, not signing status. Signing `completed` does not imply local archival done: separate archive state pending/available/failed_retryable. Do not show download ready until artifact verified. Unknown provider events are quarantined for reconciliation, never used to reopen terminal state. A new revision does not replace a recipient's signed/sent artifact; explicit replacement revokes old Rook links and separately cancels signing where possible.

### Template/content publication

Working content is draft. Owner/admin publishes an immutable version after validation and required content review. Owner/admin may retire a published version from new creation, not erase historical dependencies. Restore availability is explicit. Members use readable published templates; no template publishing/declassification. Catalog entry customization creates company-owned draft; catalog updates never mutate it. Published content versions remain pinned.

## 4. Permission matrix

All Yes/Conditional cells also require same organization, authenticated principal, active membership, strict module and classification checks. No implicit org-owner override of Restricted separation-of-duties.

| Operation | Owner/admin | Member | Viewer | Agent/API key | System worker | External |
|---|---|---|---|---|---|---|
| Read Standard published templates/documents | Yes | Yes | Yes | No new scope | Scoped job only | Explicit artifact grant only |
| Read Confidential | Management access | Explicit read grant | Explicit read grant | No | Scoped job only | Verified named grant |
| Read Restricted | Explicit document access + source capability | No in v1 PII policy | No | No | Scoped processing only | Verified named grant |
| Create/edit Standard draft | Yes | Own or explicit edit grant | No | No scope added | No autonomous authorship | No |
| Create/edit Confidential draft | Management or edit grant | Explicit edit grant/own created authorized draft | No | No | No | No |
| Create/edit Restricted | Explicit access + capability | No for employee PII | No | No | Scoped processing only | No |
| Submit approval | Authorized editor | Authorized editor | No | No | No | No |
| Approve/return/reassign | Authorized assigned reviewer/reassign admin | No | No | No | No | No |
| Finalize/share/sign request | Authorized owner/admin human | No | No | No | Execute existing intent only | No |
| Grant/declassify/archive/delete | Authorized owner/admin human | No | No | No | Retention cleanup only | No |
| Publish template/content | Authorized owner/admin + review | No | No | No | No | No |
| Apply AI suggestion to draft | Authorized editor human | Authorized editor | No | No public scope | Return suggestion only | No |

Standard creators have draft edit rights; members cannot edit every org document merely because they can read it. Confidential creators gain explicit grants only after authorized template/source access. Restricted needs an explicit user grant (creation may record it for authorized owner/admin) AND dynamic source capability. Grants for removed members are inert.

Grant administration does not itself expose restricted bodies: an administrator lacking required source capability cannot read/render/share them. Source permissions do not become general-purpose delegation through an artifact grant.

## 5. Sensitivity, provenance and revocation

Classification ordering Standard < Confidential < Restricted. Effective label is max(template, source, fields, sections, author increase, source import). Imported files default Confidential; author declares Restricted if sensitive; unknown raw text remains untrusted and cannot auto-downgrade. Arbitrary prose cannot be automatically proven free of secrets. Future detection can warn; human classification remains mandatory.

Restricted employee fields: salary, national_id, passport_number, date_of_birth. Unknown custom business metadata defaults Confidential until field catalog explicitly classifies it. Classification of combined text overrides cannot be lower than the replaced source field.

Capture immutable `required_access` capabilities with each revision/artifact. Evaluate those capabilities against current membership and policy on every internal content request, including cached bytes. Store org/source type/IDs/fields but never sensitive values in event payloads. Revocation removes internal access even if linked source later deleted; deletion cannot erase sensitivity/provenance obligations or cause automatic access widening.

A classification decrease requires new revision, admin review of all content/dependencies, no remaining higher-sensitivity fields, and reason event. Existing artifacts retain label. No downgrade just because a conditional section is hidden.

Condition dependencies contribute classification/capabilities even when branch hides output. Authorization happens before condition evaluation. Unauthorized templates/conditions cannot expose option counts/branch presence, sample data, previews or resolved errors. Fail without disclosing protected values. A truly removed protected field/condition can produce a lower-classified newly reviewed revision; old output remains protected.

Sensitive snapshots require backend-managed protection/storage access before real data use; the new domain must not duplicate decrypted employee PII into broadly readable metadata/logs/AI. Encryption details belong to D02/D05/D07; source encryption mode must not relax this contract.

External grant represents separately confirmed disclosure; sender's later loss of membership prevents management/internal reads but does not silently withdraw the recipient's already-authorized evidence. Owner/admin can revoke Rook grants; account suspension/org deletion disables Rook access. Signing cancellation/provider copies/downloaded bytes are best effort and must not be called remotely revoked. Sending Restricted requires current source capability at confirmation and worker dispatch. Existing recipients get no new revision automatically.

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

## 7. Acceptance scenario matrix for downstream tests

| ID | Scenario | Required result |
|---|---|---|
| P01 | Foreign org ID through any content/artifact/link API | Deny without data |
| P02 | Salary certificate author later demoted to member | JSON/PDF/thumbnail/export denied; bytes preserved |
| P03 | Plaintext PII mode enabled | Same Restricted policy; no permission widening |
| P04 | Hidden condition depends on salary | Unauthorized render fails before evaluating branch |
| P05 | Member reads Standard then edits unrelated author's draft | Read allowed; edit denied absent grant |
| P06 | Restricted admin author self-approves | Denied, different authorized reviewer required |
| P07 | Standard admin explicitly self-approves | Allowed, explicit user event |
| P08 | Edit after approval | New draft/revision needs review; old approval/artifact unchanged |
| P09 | Template/clause publication update | Existing revisions pin old content |
| P10 | Agent API key tries approve/send/read letters via new feature | Denied; no new key scopes |
| P11 | Worker source capability revoked between queue and dispatch | Dispatch denied/review-required, no external send |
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

## 8. D02 handoff and review boundary

D02 freezes exact JSON/APIs/ID/time/error/field formats and processor/bridge contracts. It must preserve these state/capability rules and reserve schema edits. D05/D06 implement; D07 enforces artifacts; D18/D19/D26 approval/share/signing; D30 retention/recovery.

This specification passes static consistency checks only; enforcement, browser behavior, rendering and production processing are unimplemented. Independent integration review is required before D01 is marked done and D02 unlocked.
