# Task 8 fix round 2

Base: `a54e377b39840d5c962fb0049be5e69c5fd1b6c4`. Read complete `task-8-review-2.md`, including the retained actual React/module probe. Scope is its one new Important lifecycle finding. No backend/schema/Flutter/provider/idempotency/storage changes, no subagents, no full-suite repeat and no deferred delete cleanup. Original three findings remain covered by the affected suites.

## Root cause and fix

A resolved owner's final subscription cleanup immediately pruned its registry entry. React development StrictMode then re-subscribed the same still-mounted hook to the detached object. A later write updated that object, while the hook's next render obtained a fresh clean owner from the registry. Required state and receipts were consequently lost.

`Recovery.subscribe` now reconnects the owner before subscribing. It re-registers that same owner if the scoped registry entry was pruned; when another owner already occupies the same scope, the stale hook reference delegates its subscriptions, snapshots and writes to that current owner. `begin` and `settled` also reconnect before changing state, preserving in-flight callback references without overwriting another registered owner.

Read acknowledgement intentionally does **not** delegate: `accept(version)` requires that the exact issuing owner is still registered, in addition to existing current-context, version and non-pending checks. An old read on a detached owner therefore cannot clear a newer replacement just because both happen to have version1. The registry never substitutes stale receipt/state data into a replacement.

Immediate pruning of resolved inactive owners remains; no timer or retained clean-owner cache was added. Unresolved outcomes remain registered across close/reopen. Context-scoped identities, session/org retirement cleanup, safe receipt stripping, weak ownership, read-only lookup behavior and no-persistence boundaries are unchanged. Public consumer signatures/exports and resource query keys are unchanged; only internal ownership/reconnection semantics changed.

## Genuine lifecycle coverage

The new tests mount the **actual `useWriteRecovery` hook** beneath actual AuthProvider/WorkspaceContext and installed React StrictMode, using an authenticated SessionStore. Separate finance and week keys are exercised. An effect counter confirms two setups and one cleanup before beginning a write, so the test proves development effect replay happened rather than relying only on a StrictMode label.

After replay each case begins a write, verifies pending/required survive rendering, rejects an attempted read acknowledgement while pending, settles an exact saved-ID receipt, renders again, closes and reopens the owner, verifies the same required receipt, acknowledges a valid current read, and finally closes and verifies the resolved owner is pruned. A direct public-boundary test also verifies cleanup/reconnect registration and canonical replacement behavior with coincident version numbers; an old read cannot acknowledge the replacement, while writes through the older live reference update the registered owner. Existing safe-summary/logout cleanup and old-GET/uncertain finance/week cases continue to pass.

## Exact commands and observed evidence

Working directory: `/home/bhargav/.codex/worktrees/solohq-react-migration/rook`. Verified real runtime prefix (correct directory spelling):
`PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH`.

Historical command provenance correction: the saved tool calls actually mistyped the second override entry as `/home/bhargav/.cache/codex-primary-runtime/dependencies/bin/fallback` (a nonexistent directory). Their first Node entry was correct, and the inherited PATH already supplied the correctly spelled fallback directory. Read-only resolution under that exact recorded override confirms Node at `/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node` and pnpm at `/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm`. The table's PATH placeholder refers to that recorded historical override, not a claim that commands were rerun with the corrected spelling. Checked against actual saved function-call provenance in `rollout-2026-10-15T22-05-37-01a1406b-50bf-7043-baf4-c116652343a4.jsonl`. No test, build or lint check was rerun for this report-only correction.

All exact stdout/stderr is preserved in `.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task8/fix2/`.

| Command | Actual result / log |
| --- | --- |
| `pnpm --dir frontend test src/features/employee-finance/recovery.test.ts --maxWorkers=1` before implementation | `recovery-red.log`:3failed/1passed,1.89s. Both actual StrictMode resource cases lost required/pending state after replay; the direct reconnect case found no registered owner. Existing privacy/logout test passed. These are behavioral assertions, not missing-module/import failures. |
| Same command after implementation | `recovery-green.log`:4/4 passed,2.33s. Added an explicit observed effect-replay counter before the final covering run. |
| `pnpm --dir frontend test src/features/employee-finance src/features/timesheets --maxWorkers=1` | `covering.log`:66/66 passed,7files24.54s. Ran the affected suites once after final code/tests; no retries/skips or timeout changes. Vitest retained its environment/isolation performance advice; this is no runtime performance result. |
| `env -u NO_COLOR -u FORCE_COLOR PATH=<recorded historical override described above> VITE_API_BASE_URL=http://127.0.0.1:4185 pnpm --dir frontend build` | `build.log`:exit0 strict TypeScript + configured full Vite application,1.19s. Existing >500kB chunk advisory retained; no performance acceptance claimed. |

Native production-browser tests were not rerun: the changed defect is subscription reconnection, specifically demonstrated by the actual development StrictMode lifecycle tests. A production-built browser does not execute development effect replay, so the prior fix1 six native cases cannot certify this regression. No new native, a11y or performance claim is inferred from those historical results.

## Scope and concerns

Only `frontend/src/features/employee-finance/recovery.ts` and its named test file change. No financial formula/payload/role/module/source behavior or UI workflow was added. The deferred same-ID weekly delete404 replay observation remains outside scope and documented in fix1; original backend/currency/source compatibility and live authorization/storage/security/performance gates remain pending. Memory-only recovery is not an exactly-once backend guarantee. Controller-owned docs/evidence remain unstaged. Final lint result and code-only commit follow below.

Final `PATH=<recorded historical override described above> pnpm --dir frontend lint` →exit0, no warnings/errors, exact `lint.log`. Verification was sequential: focused RED/GREEN, one covering66 run, configured build, lint. No source/test changes followed these checks. Status: **DONE_WITH_CONCERNS**, limited to inherited/deferred acceptance notes above; the new Important lifecycle issue is submitted as fixed for independent scoped re-review.

## Scoped commit

`19ec3344` — `fix(frontend): reconnect recovery owners after subscription replay` (2 frontend files,207 insertions,11 deletions). Staged whitespace check passed. Controller docs/evidence and plan-workspace reports/logs are excluded from the code commit.
