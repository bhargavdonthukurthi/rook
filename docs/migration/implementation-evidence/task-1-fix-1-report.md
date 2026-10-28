# Task 1 review fixes, round 1

Review source: `task-1-review-1.md`. Scope: shared frontend foundation only, based on controller HEAD `cece075`. No backend, Flutter, deployment, dependency-version, production-data, or controller-document changes. No subagents.

## Changes

- `frontend/src/design-system/tokens.css`: pending labels use `opacity: 0`, retaining their accessible text and layout while the spinner displays. Added semantic `--link` / Tailwind `--color-link`: light `#12467f`, dark `#93c5fd`. Ordinary anchors consume the link token, independently of organization brand seeds.
- `frontend/src/design-system/data-table.tsx`: normalize complete client arrays to the last valid filtered page, render that page immediately, and synchronize local/controlled pagination through the existing TanStack callback after commit. Preserve TanStack's other internal state. Server pagination remains explicitly owned by its caller.
- `frontend/src/layouts/unsaved-changes.tsx`: accepted navigation is tracked by the blocked `Location` identity rather than a permanent boolean. A later blocked transition can be cancelled while the same FormPage remains mounted.
- `frontend/src/design-system/display.tsx`: require own properties at both registry levels; inherited domain/status names fall back to the neutral unknown badge.
- `frontend/src/design-system/foundation.test.tsx`, `frontend/src/layouts/form-page.test.tsx`: targeted behavior regressions for the three important findings and prototype-name status cases.
- `frontend/e2e/foundation.spec.ts`: real CSS/browser accessible-name checks for all four pending button variants, plus actual computed link/background contrast on `--background`, `--surface`, and `--surface-subtle` in each theme.

Public component signatures are unchanged. `DataTable<T>` keeps its existing discriminated client/server mode and `onStateChange: (state: DataTableState) => void`; corrected controlled client pagination is reported through that callback. `Button` still accepts `pending?: boolean`. `StatusBadge({ domain, value }: { domain: string; value: string })` and `UnsavedChangesGuard({ unsaved }: { unsaved: boolean })` retain their signatures. The new CSS semantic interface is `--link` / `--color-link`.

## RED then GREEN evidence

Runtime environment for every pnpm invocation:

```sh
export PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH
```

Initial unit RED command `pnpm --dir frontend test -- src/design-system/foundation.test.tsx src/layouts/form-page.test.tsx` ran the full suite because that separator did not filter Vitest. Result: 5 failed, 24 passed. Failures reproduced the invalid client page after shrink, out-of-range initial controlled page, inherited `toString`/`constructor` status crashes, and second query-navigation Cancel. The pending DOM test passed under jsdom; browser CSS evidence below supplies its actual RED.

Correct focused command: `pnpm --dir frontend exec vitest run src/design-system/foundation.test.tsx src/layouts/form-page.test.tsx`. An intermediate table change initially replaced internal TanStack state and caused four table errors (`getHeaderGroups` reading undefined `left`); preserving `options.state` corrected that implementation mistake. Final focused GREEN: 20/20 tests.

Browser environment:

```sh
export SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome
```

Browser RED on pre-fix built Storybook: `pnpm --dir frontend exec playwright test --project=1440-light --project=1440-dark --grep 'review regression'`. The two pending-button tests found zero named buttons, expecting four. The initial contrast probe misread minified shorthand hex in light mode; corrected the test to read resolved computed RGB colors. Re-ran `pnpm --dir frontend exec playwright test --project=1440-light --project=1440-dark --grep 'ordinary links'`: light passed, dark failed with true measured contrast **1.8772743:1**, below 4.5:1. These CSS defects were then fixed and Storybook rebuilt.

Final commands and outcomes:

| Command | Result |
| --- | --- |
| `pnpm --dir frontend test` | Exit 0; 29 tests across 5 files passed, 5.55s |
| `pnpm --dir frontend lint` | Exit 0; ESLint with `--max-warnings 0` |
| `pnpm --dir frontend build` | Exit 0; TypeScript and Vite production build passed; app JS 452.14 kB / 144.90 kB gzip |
| `pnpm --dir frontend build-storybook` | Exit 0; production Storybook completed |
| `env -u NO_COLOR pnpm --dir frontend exec playwright test --project=1440-light --project=1440-dark --grep 'review regression\|representative shell'` | Exit 0; 6/6 passed in 7.2s: pending names/busy/disabled, link contrast >=4.5 on all three actual theme backgrounds, representative shell/table sorting/filtering/axe |
| `git diff --check` | Exit 0 |

The browser command used elevated sandbox access for the already authorized isolated Chromium and local preview servers. Removing conflicting `NO_COLOR` from that invocation eliminated the avoidable `FORCE_COLOR` warning noise; no application change was needed.

## Limitations and tooling notes

- Storybook's sandboxed CLI still cannot save `/home/bhargav/.storybook/settings.json`; its successful build also advises about the existing large preview/axe bundles (1,417.12 kB / 659.31 kB). These are nonfatal tooling advisories; no premature bundle optimization or unrelated home-directory writes were introduced.
- The previously accepted ESLint 10 / jsx-a11y declared peer-range mismatch remains documented in the original Task 1 report. The full passing suite includes focused rule-execution coverage.
- Focused browser scenarios cover this review's changed CSS and existing table consumer in both themes at 1440px. The unrelated full viewport matrix was not repeated; no new staging, authenticated-business, or migration-parity claim is made.

Commit: `c3dcf45` (`fix(frontend): resolve shared foundation review regressions`), seven scoped frontend files; working tree clean after commit. This local report is retained under the repository's ignored SDD reports directory.
