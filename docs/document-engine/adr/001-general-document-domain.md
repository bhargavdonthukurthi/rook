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
