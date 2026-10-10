# Task 2 review fix 1

Scope: address both findings in `task-2-review-1.md` after controller commit `b01ac97`. Only frontend auth/session behavior and regression tests changed; no backend, Flutter, contract, dependency, deployment or provider changes.

## Corrected behavior and interfaces

- `SessionStore.bootstrap(): Promise<void>` keeps its signature. The internal flight now captures `{ epoch, promise }`, matching the existing refresh flight boundary. A call only joins a flight from the current epoch. `doBootstrap()` establishes its epoch synchronously before the flight is recorded, so a storage-event cancellation permits the replacement bootstrap immediately. Cleanup checks promise identity, preventing a stale finalizer from clearing a newer flight.
- `browserPersistence()` adds optional `storageWarning?: string`; `SessionOptions` accepts that optional field. The existing production `...browserPersistence()` composition supplies it to `SessionStore`, whose initial snapshot carries the warning through subsequent state updates. A blocked storage getter still uses the existing tab-lifetime Map, but explicitly announces unavailable browser persistence. A throwing `setItem` continues to announce through the existing write-error path. Shared `STORAGE_WARNING` reuses the existing safe wording. No token/provider exception details are displayed.
- Existing Web Locks, storage formats, immutable request contexts, cache/tenant boundaries and one-auth-retry limit are unchanged. Session replacement cancels the old auth request and preserves the new stored lineage; no discarded old response can restore the previous identity.

## Tests-first evidence

1. Added two tests to the real `SessionStore` + QueryClient + fetch/MSW fixture tests before editing production code. First refresh is gated; persisted credentials switch from lineage `first` to `second`; `syncStorage()` is called and the old response is released. RED: state remained **anonymous**, and replacement refresh count remained **1 rather than 2**. Both tests failed for the reviewed missing replacement behavior.
2. Epoch-aware bootstrap flight implementation: focused `pnpm --dir frontend test src/auth/session.test.ts` GREEN **17/17**. Replacement test asserts exact user **91**, organization **31**, lineage **second**, request sessions `session-first` then `replacement-session`, and persisted new rotating session `replacement-rotated`. Second test holds the replacement refresh while the old flight settles, joins the replacement promise repeatedly, and asserts exactly two refresh requests after completion; it protects against a stale finalizer discarding the replacement flight.
3. Added `provider.test.tsx`, exercising actual `browserPersistence`, `SessionStore`, AuthProvider and application route UI. Tests separately simulate a throwing `localStorage` getter and a throwing native Storage `setItem`. Initial locator mistakenly matched the router's transient `Opening page` status; changed the test to wait for the warning itself. Added the real deleted-organizations fixture used by the picker after an initially unhandled test request. Clean RED then showed only the getter case missing the warning; the existing `setItem` case passed. No production changes preceded the verified RED.
4. Added optional warning handoff and reused the existing warning wording. Focused auth tests GREEN **19/19**, without unhandled fixture requests. The tests assert a visible `role=status` warning, authenticated state and usable context for user **7**. Getter fallback retains credentials in its in-memory adapter, demonstrating the tab stays usable while persistence is accurately disclosed.
5. Added one browser regression to the existing identity spec, tested only the relevant desktop/light project. It uses a browser-native throwing getter installed before app load, real production application fetches through the loopback fixture HTTP server, and checks warning before/after password login plus successful logout. No interception or fixture bootstrap enters application code.

## Final verification

After formatting all five changed frontend files with the pinned Prettier, ran full unit/component suite, build and lint once:

- `pnpm --dir frontend test`: **67/67 passed**, **10 files**, **18.35s**. No failures or skipped tests. Vitest emitted a nonfatal jsdom environment performance suggestion.
- `pnpm --dir frontend build`: **exit 0**, strict TypeScript and production Vite build; Vite phase **863ms**. Vite emitted a nonfatal chunk-size warning for the unconfigured build's 543.32kB main chunk. No performance improvement is claimed or unrelated bundle changes made.
- `pnpm --dir frontend lint`: **exit 0**, **0 warnings**.
- `VITE_API_BASE_URL=http://127.0.0.1:4181 pnpm --dir frontend exec vite build --outDir dist-identity`: **exit 0**, Vite **2.29s**.
- `SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome pnpm --dir frontend test:e2e:identity --project=identity-1440-light -g 'blocked storage getter'`: **1/1 passed**, **6.0s**, scenario **1.4s**. Nonfatal FORCE_COLOR/NO_COLOR wrapper warnings only. Servers bound loopback ports 4181/4174. Other browser projects and previous browser workflows were not unnecessarily repeated.
- `git diff --check`: **exit 0**. Self-review inspected both epoch/cleanup guards, the optional warning handoff, UI semantics and fixture-only boundaries. Scope is `frontend/src/auth/{session.ts,session.test.ts,provider.tsx,provider.test.tsx}` and `frontend/e2e/identity.spec.ts`.

## Limits and commit

This proves deterministic local session/storage regressions and fixture browser behavior. Live rotating-backend cross-tab authentication, staging credentials and Google provider checks remain pending as in the Task 2 report. Browser-readable credentials retain the already documented XSS exposure; blocked-getter Map persistence ends with the tab. No new migration acceptance or live-provider claim.

Commit SHA and post-commit scope are recorded below after the scoped Git write. Controller docs are excluded; this local SDD report is intentionally outside the frontend commit.

- Commit: `bc9b2e35ae7c985fec884047549f6b7f536af746` — `fix(frontend): replace stale bootstrap and announce storage fallback`.
- Staged diff check passed. Post-commit path inspection confirms exactly the five named frontend files; `git status --short` is clean. No controller docs staged or changed.
