# Contract and integration ownership

This file reserves boundaries; D01/D02 deliver reviewed concrete wire formats before dependent implementation starts. No task may substitute its own unversioned contract.

## Proposed modules

- `document-core/`: shared nodes/schema/styles; browser and renderer both consume one build.
- `document-editor/`: isolated editor/render pages, no production Node service.
- `document-recipient/`: recipient viewing/signing pages.
- `templates/documents/`: catalog content/assets/manifest.
- `lib/features/document_engine/`: additive feature UI/models/repository/bridge.
- `backend/app/document_engine/`: additive domain/API/persistence/jobs/artifacts/import/render/approval/share/sign/AI/lifecycle modules.
- `backend/tests/document_engine/`: scoped tests.

These paths are new proposals. Reuse existing app contracts and services after inspection. Root ARCHITECTURE.md takes priority; D01 must document necessary additions.

## Concrete contract checklist for D01/D02

1. Identity/envelope: schemaVersion, document ID, org binding, revision/version, content nodes, input definitions, asset IDs, locale/direction. Organization comes from authenticated context, never trusted body.
2. Field catalog: stable identifiers, type, source, label, sensitivity and permission; custom inputs separate from source data; missing/overridden values explicit.
3. Lifecycle: draft -> immutable submit/approve/send revision; separate approval/delivery state; return/cancel/retry and actor-role matrix.
4. Bridge: ready/init/change/saveAck/error/preview requests; protocol/request ID and structured payload; host validates requested operation and grants document scope, never generic authenticated HTTP proxy.
5. Render: immutable revision/core build + approved values/assets/settings -> artifact ID/hash/manifest/signature anchors; ready/error signals.
6. Jobs: kind, org, revision, idempotency identity, claim token, attempts/lease, cancellation, output artifact; at-least-once execution.
7. API: organization-scoped draft/template/version/job/artifact/approval/share/signing/suggestion resources; pagination; error/conflict semantics; examples for frontend mocks.
8. Signing: stable recipient role -> page index/coordinate convention; page rotation/crop units; webhook verification; reconciled state.
9. AI: suggestion ID/base revision/allowed patch nodes/source references, acceptance/undo, rejected malformed/stale patches.
10. Compatibility: schema migration tests; unsupported version rejection; supported renderer build retention; catalog migration and legacy provenance.

## High-conflict files: reserve before editing

`backend/app/main.py`, `backend/app/domain.py`, `backend/app/migrations.py`, `backend/app/schemas.py`, `backend/app/tenant.py`, `backend/requirements.txt`, `ARCHITECTURE.md`, `pubspec.yaml`, `lib/models/models.dart`, `lib/services/database.dart`, `lib/screens/home_shell.dart`, `lib/theme/*`, `lib/widgets/common.dart`, deployment/CI files, lockfiles and shared document-core schemas.

Prefer additive modules. Route/module registration is a small coordinated integration change. Exactly one owner allocates migrations against current HEAD; no invented migration numbers. Package/lock changes have one owner at a time. If two tasks need the same file, serialize the integration edits or split an agreed minimal integration PR.

No circular dependencies: frontend mocks consume frozen D02 contracts; do not mark dependent integration done using mocks alone. Core nodes required downstream must be delivered before that task enters review.
