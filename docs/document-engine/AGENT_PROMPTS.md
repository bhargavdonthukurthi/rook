# Copyable agent handoffs

## Coordinator prompt

Read docs/document-engine/README.md, SPEC.md, CONTRACTS.md and COORDINATION.md plus root agent/architecture guidance. Run the read-only board. Act as the single claim and integration coordinator for assigned work. Check dependencies and file reservations, integrate claim-only checkpoints before coding starts, and never mark review work done before accepted integration. Keep status evidence current. Do not dispatch other chats or external messages without human authorization. Do not deploy or send real customer documents.

## Individual developer prompt

Implement task **Dxx** from docs/document-engine/tasks/Dxx.md. Read root AGENTS.md, ARCHITECTURE.md, applicable agent guidance, the document-engine shared spec/contracts/protocol, dependency deliverables and current board. Confirm the coordinator has integrated your claim; use an isolated worktree/branch and respect reservations. Implement only this packet. Keep status/Dxx.json updated and record tests/limitations/handoff. Produce a reviewable PR or local commit as authorized; do not mark done yourself before integration. Do not rewrite financial behavior or remove legacy generation. Do not deploy/send to real recipients. If a contract is missing or contradictory, propose a concrete decision instead of inventing a private API.

## Backend track

Use the individual prompt with a READY task among D05/D06/D07/D09/D14/D18/D19/D26/D28/D30. Match existing Turso client/request context/event/idempotency behavior. Inspect database/security skills. Do not introduce SQLAlchemy merely because a generic skill mentions it. Reserve root migrations/routes/domain/tenant files.

## Frontend/editor track

Use the individual prompt with D03/D04/D11/D12/D15/D20/D23/D25/D27/D29 as ready. Preserve Flutter shell. Use shared document-core, isolated origin and frozen bridge; no duplicate HTML renderer. Existing UI tokens/components evolve coherently. Mobile field forms only initially.

## Processing track

Use the individual prompt with D08/D10/D21/D22/D24 as ready. License-check before dependency/model use. Test Arabic and vectors, source provenance, isolated process failures and shared-core rendering. No arbitrary asset fetch or unreviewed AGPL dependency.

## Content/QA track

Use D17 or D31 when ready. Draft content earlier offline if assigned, but publication/completion needs dependency integration and rendering evidence. Templates must be original, bilingual reviewed, classified and free of assumed facts/company identifiers. Content reviewers must be named by the human/coordinator.

## Review prompt

Review Dxx against its packet and SPEC, actual integrated dependencies and evidence. Verify tenant/permission/artifact boundaries, contract compatibility, legacy preservation and meaningful tests. Record concrete unmet acceptance conditions; do not accept claims of screenshots/tests without outputs. Move task to done only through coordinator integration.
