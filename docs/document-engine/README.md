# Rook Documents — shared development hub

Planning baseline: 2026-10-06. **Planning package only: no feature implementation has started.**

Every developer/agent starts here. All tracked tasks initially have `todo` status and no owner. Current readiness is derived from dependency completion, not manually maintained prose.

1. Read root AGENTS.md, ARCHITECTURE.md and your agent guidance.
2. Read [SPEC](SPEC.md), [CONTRACTS](CONTRACTS.md), [COORDINATION](COORDINATION.md).
3. Run `python3 docs/document-engine/board.py` from the repository root.
4. Choose a READY task from [BACKLOG](BACKLOG.md); follow the claim protocol.
5. Read its task packet and completed dependency evidence before coding.

## Source of truth

| Information | Authority |
|---|---|
| Existing product invariants | Root ARCHITECTURE.md |
| Agreed document feature | SPEC.md |
| Interface boundaries and proposed namespaces | CONTRACTS.md; actual frozen contracts delivered by D01/D02 |
| Work and acceptance | tasks/Dxx.md |
| Owner/status/branch/PR/blocker | status/Dxx.json |
| What can start | board.py (derived) |
| Shared-file edits | reservations in active status records |

No automated agent dispatch, polling, Slack/email messages, deployment or application changes are part of this package. The board is a local read-only view. It updates when agents commit/pull task status; it is not a live chat monitor.

## Milestones

- Contracts: D01–D02.
- Feasible editor and rendering: D03–D10.
- First real document: D13.
- Pilot: D13, D14, D15, D16, D18, D19, D20 complete, plus all transitive dependencies. At least experience and undertaking content reviewed. Full catalog may continue alongside pilot; unavailable import/signing actions hidden.
- Complete target release: D01–D31 done; 24 bilingual templates, import, overlays, signing, optional AI, recovery and release evidence.

Read [agent prompts](AGENT_PROMPTS.md) to launch individual development agents. A suggested track is a specialty, not assignment to a particular vendor.
