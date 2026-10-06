# Multi-agent development protocol

## States

- todo: unclaimed. READY is derived when all dependencies are done.
- in_progress: accepted claim, named owner, branch/worktree, UTC update timestamp.
- blocked: claimed work waiting on a concrete external condition; record blocker and next action.
- review: implementation has commit/PR and acceptance evidence, not yet integrated.
- done: integrated into coordination branch, reviewed acceptance satisfied; recorded integrated commit/evidence.

Review is not done. Mock-only work is not integration evidence. The status JSON is authoritative; packets describe scope. Do not edit a central table to invent readiness.

## Safe claiming across agents

Git JSON is not a distributed atomic lock. A local edit alone does not establish ownership across independent clones.

1. Human or a designated coordinator is the single claim/merge authority. Read the latest coordination branch and board.
2. Agent proposes one READY ID, owner identity, branch/worktree and file reservations.
3. Coordinator checks current status and reservations, integrates the claim-only change before authorizing code work. With no coordinator, the human assigns tasks serially using the same rule.
4. Agent starts from that integrated claim in its own worktree/branch (`codex/doc-Dxx-short-name` by default for Codex). Never have independent agents mutate one checkout concurrently.
5. Maintain that task's status and packet handoff. Publish changes when authorized. Coordinator integrates status checkpoints so other clones can see progress; communicate urgent blockers directly to coordinator/human, not unsolicited external messages.
6. Completion moves to review. Coordinator checks evidence, integrates implementation, then marks done with integrated commit. Dependents unlock only then.

A branch/status conflict must be resolved before coding. Do not steal stale-looking claims. A coordinator reassigns explicitly with a handoff. Agents do not rename/delete other agents' branches or reset unrelated files.

## Shared files

Use `reservations` array in status JSON for exact shared files. Board flags duplicates but this is advisory, not an OS lock. Root integration files and migration/lockfiles require reservation even if packet owns an additive module.

Reserve a minimal change window. Release reservations at checkpoint/review when edits integrated. Do not reserve every directory indefinitely. Separate file paths do not make different contracts compatible; D02 freeze is mandatory.

## Every update

Update owner/status/branch/worktree/PR/blocker/timestamp and evidence. Include commit IDs, commands/outcomes, screenshots/benchmarks where relevant. Never include credentials, document bodies or real employee PII. Use UTC ISO timestamps.

Task handoff must state: implemented behavior; changed interfaces; evidence; limitations; downstream guarantees. Contract changes go through D01/D02 owner/coordinator and versioning. Never silently relax acceptance.

## Parallel waves (advisory; live board wins)

- Start D01 alone; then D02.
- After D02: D03 core, D05 persistence, D11 component/model work may run separately.
- After D05: D06 API and D07 storage may run in parallel with editor spike D04.
- D08 isolation; D09 jobs; D12 workspace progressively unlock; D10 renderer needs all its prerequisites.
- D13 joins the first vertical slice. Do not expand all modules before it works.
- After D13: D14 templates and D18 approval may run in parallel. D21 import safety can also begin once worker/sandbox prerequisites done.
- D15 authoring; D17 catalog; D19 shares; D20 workflow UI; D22 extraction unlock independently by dependencies.
- D23 import UX, D24 overlays, D28 AI backend can progress on distinct files when ready.
- D25 placement + D26 signing backend; D29 AI UX on their ready dependencies.
- D27 signing UI; D30 recovery; D31 release joins all implementation evidence.

Only assign as many tasks as there are available developers. Tasks not ready remain blocked by dependencies, not by speculation. Subtasks inside a packet can be delegated only with explicit assignment and owned paths.

## Deployment/processor/content prerequisites

Actual reviewer names, production signing/AI accounts, email OTP configuration, object storage, dedicated origins, licensed dependencies/model weights, resource budgets and processor agreements must be provisioned and recorded in relevant task evidence. Fixtures/sandbox can support development; unavailable production prerequisites do not imply a verified production pass.

## Scope changes

SPEC is stable product baseline. Amend it with rationale and impacted IDs; update dependencies/contracts before downstream work proceeds. Agent vendor choice does not alter scope. ROOT architecture remains authoritative.
