# Task 1 review fixes, round 2

Addressed the lifecycle finding in `task-1-review-2.md`. Only two frontend files changed; no subagents, controller-document, backend, Flutter, deployment, or dependency changes.

## Fix and interfaces

`frontend/src/design-system/data-table.tsx` normalizes client pagination and publishes corrected state only when `mode === "client" && !loading && !error`. Empty arrays while loading or showing an error therefore retain restored pagination and never publish a premature page-zero correction. Once success data arrives, an existing valid page is preserved; a genuinely invalid page is clamped and reported. Server pagination remains owned by its caller.

Public interfaces are unchanged: `DataTable<T>` uses existing `loading?: boolean`, `error?: string`, controlled `state?: DataTableState` in client mode, and `onStateChange?: (state: DataTableState) => void`. Server state/callback remain required.

`frontend/src/design-system/foundation.test.tsx` adds four targeted cases: loading/error with saved page 1 (valid) and page 99 (invalid), page size 2. Each starts with an empty array, asserts no callback, then receives three success rows. Page 1 renders Beta / `3–3 of 3` without a callback; page 99 renders that valid final page and publishes exactly one correction to `{ pageIndex: 1, pageSize: 2 }`.

## Verification

All pnpm commands used:

```sh
export PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH
```

RED: `pnpm --dir frontend exec vitest run src/design-system/foundation.test.tsx` exited 1: four new cases failed, 18 existing cases passed. Every failure observed one callback while loading/error, expecting zero. No production change preceded this reproduction.

After gating both normalization and callback:

| Command | Outcome |
| --- | --- |
| `pnpm --dir frontend exec prettier --write src/design-system/data-table.tsx src/design-system/foundation.test.tsx` | Exit 0 |
| `pnpm --dir frontend exec vitest run src/design-system/foundation.test.tsx` | Exit 0, 22/22 passed in 2.04s; includes existing server ownership and round-1 pagination coverage |
| `pnpm --dir frontend build` | Exit 0, strict TypeScript check and Vite production build passed |
| `pnpm --dir frontend lint` | Exit 0, ESLint `--max-warnings 0` |
| `git diff --check` | Exit 0 |

No browser/Storybook or unrelated suites were repeated for this logic-only fix, as instructed. No new known limitation; prior documented tooling advisories remain unchanged.

Commit: `d23c55bc1cd49027527786c5bfeee7dbea003e0c` (`fix(frontend): preserve pagination while client data is unsettled`). Two scoped frontend files; working tree clean. Report retained locally in the ignored SDD directory.
