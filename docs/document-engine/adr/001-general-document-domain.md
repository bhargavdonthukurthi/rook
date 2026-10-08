# ADR DE-001: Separate general documents with immutable revisions and dynamic access

Date: 2026-10-06
Status: proposed; pending integration review
Owner task: D01

## Context

Existing Rook `documents` are financial invoices/quotes with money/lifecycle invariants. `letters` stores legacy generated PDFs. Flexible templates need editable content, immutable history, approval and recipient workflows without changing those financial contracts. Existing roles are owner/admin/member/viewer, and employee PII reveal requires owner/admin. Snapshots containing PII must not preserve obsolete user permissions.

## Decision

Create an additive general-document domain and `doceng_` tables. Preserve legacy and financial domains. Store mutable working copies separately from sealed immutable revisions. Artifacts, approvals, grants and deliveries reference specific sealed revisions/artifacts, not latest pointers.

Use separate editing/container, approval, delivery/signing and archival states. Actor/transition allowlist is normative in ../contracts/domain.md; other transitions denied. All new requests require OrgContext, tenant scope and strict letters-module access. Do not add agent API-key scope in v1.

Snapshot content and source provenance; dynamically reauthorize stored required capabilities on every internal content request. Restricted source PII retains existing owner/admin boundary and explicit document grants. Hidden-condition dependencies inherit sensitivity. A source deletion does not remove that requirement.

External grants are distinct explicit disclosures; revocable Rook links do not imply remote deletion of downloaded/provider-held copies. External processing requires human intent and processor enablement. Independent review precedes done status.

## Consequences

Positive: protects existing money logic, repeatable historical output, actionable permission revocation, explicit review/signing history, auditable source dependencies.

Trade-offs: more tables and cross-object state checks; duplicate snapshot values need protected storage; recipient disclosure cannot be fully revoked; permission UI must explain why retained snapshots may become unreadable. No arbitrary new HR delegation in first release.

## Compliance

Use the role and transition matrices and P01–P24 scenarios as downstream tests. D02 versions wire contracts, D05 applies additive schema, D07 enforces artifact authorization, D18/D19/D26 enforce workflow. D01 makes no runtime/schema change. Table reservations are design names, not deployed tables.

## Master-spec alignment

Tenant isolation, soft toggles, actor restrictions, capped extensibility, event audit and financial invariants remain unchanged. The dedicated structured document body is separate from meta_json, which remains capped. Catalog manifests are read-only; tenant copies remain strictly scoped. Transactional event behavior must reflect actual existing deployment settings.

## Amendment A1 (2026-10-08)

Review of v1.0 found state and role gaps; contract v1.1 closes them. Decisions recorded:

- **Issue** is the only finalization. It allocates the document reference once, freezes the artifact, and is required before any share, delivery or signing. Issued output can be revoked but its reference is never reused.
- **Delivery and signing are separate machines**, with terminal `failed`, `blocked_review` (access lost before dispatch) and a distinct signed-copy archive state.
- **Restricted has two causes.** PII-driven Restricted stays owner/admin only. Declared or import-driven Restricted can be granted to members explicitly.
- **Sole-approver exception.** Restricted approval needs a different reviewer by default. An owner may enable an audited, reasoned self-approval for organizations with exactly one eligible approver.
- **Processor policy by classification** (AI denied for Restricted in v1), organization export/purge/encryption obligations for the new tables, and an explicit module-availability rule.

Status remains proposed until independent integration review.
