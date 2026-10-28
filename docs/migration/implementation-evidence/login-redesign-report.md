# SoloHQ login redesign

Working directory: `/home/bhargav/Documents/GitHub/rook`; branch: `codex/solohq-react-migration`.

## Changes

- `frontend/src/layouts/auth-page.tsx` — small shared anonymous-auth template using shared PageHeader. Bounded desktop split layout with navy SoloHQ monogram/wordmark and factual product copy; compact single column branding on mobile.
- `frontend/src/layouts/index.tsx` — exports AuthPage.
- `frontend/src/design-system/tokens.css` — central auth size/brand aliases and responsive template classes; existing palette/spacing/type tokens, 48px controls, theme-aware surfaces and scoped autofill treatment.
- `frontend/src/auth/login-page.tsx` — composes AuthPage with existing RHF fields/Button/InlineAlert; submit stays inside the compact form, secondary Google follows a neutral divider. Existing h1, schema, session handlers, destination checks, pending and server-error behavior retained. `noValidate` lets the existing Zod messages render inline instead of browser required-field popovers.
- `frontend/src/auth/login-page.test.tsx` — keyboard/autocomplete, inline validation, pending disabling, safe 401/422 denial, Google popup cancellation.
- `frontend/stories/AuthPage.stories.tsx` — default, pending, validation, server error, and genuinely disabled Google-unavailable presentation states.

## Verification

- `pnpm exec vitest run src/auth/login-page.test.tsx src/auth/session.test.ts src/auth/provider.test.tsx src/app/identity-flows.test.tsx src/app/workspace-landing.test.tsx src/design-system/core-fields.test.tsx src/design-system/foundation.test.tsx src/layouts/form-page.test.tsx` — **8 files / 67 tests passed**, 21.01s.
- `pnpm build` — **passed**, strict TypeScript then Vite production build (2467 modules). Vite retains the large-chunk advisory for existing PDF/stamper/app bundles; no bundle configuration changed.
- `pnpm lint` — **passed**, including final story accuracy and test-typing adjustments (ESLint with zero warnings).
- `git diff --check` — **passed**.
- Root reported direct live browser QA at desktop 1066×612, mobile 390×844, and narrow 320×740: clean layout, no horizontal overflow at 320px, 48px action heights, email → password → Sign in keyboard sequence. This worker performed no browser interaction.

The initial `pnpm test -- <files>` wrapper ignored filters and started an unintended wider run; it was interrupted after unrelated billing tests reported two failures. No billing code was changed or investigated. The corrected direct Vitest command above ran only the intended eight files and passed. Initial strict build caught unsupported `exact` options in new Testing Library queries; removed those options and the final strict build passed.

## Boundaries

User-owned `frontend/.env.development`, `frontend/package.json`, and `frontend/pnpm-lock.yaml` remain untouched and unstaged. No backend, dependencies, authorization, endpoint, account actions, session ownership, reset/signup routes, or show-password behavior changed. No Git commit, staging or push performed. Storybook was not built and real backend/Google authentication was not attempted; fixture tests do not certify deployed auth availability. Browser service503/CORS is separate from this presentation change.

## Controller source review and visual verification

Reviewed the six scoped files and state stories, confirmed existing login/session/provider/returnTo handlers remain unchanged, and verified the new Google-unavailable story actually disables its action. Direct CUA inspection of the running app confirms desktop split presentation and single-column390px layout. At320px viewport, scrollWidth equals320px, both actions measure48px high, and keyboard focus proceeds email→password→Sign in. Temporary viewport overrides were reset. Screenshots are manual previews, not automated golden comparisons: artifacts/login-redesign/desktop.jpg and mobile.jpg. No real login or provider action was submitted.

The two billing cases reported in the interrupted accidental wider run were rechecked explicitly with the installed Vitest executable (one worker, original timeout): both PASS,20other cases skipped,4.69s. The initial failure cause is not inferred. A prior pnpm wrapper attempt failed in package-manager store initialization before tests and was bypassed without installing/changing dependencies. The targeted passing command was `node node_modules/vitest/vitest.mjs run src/features/billing/billing.test.tsx -t 'contract SOV editor preserves fields and approved status transaction updates totals|contract claim uses preselected sources and server invoice identity' --maxWorkers=1`.

Only the six UI/test/story files and this report/preview artifacts are committed. Existing user environment/package/lockfile changes remain uncommitted. Backend/CORS configuration and actual authentication acceptance are outside this visual change and are not claimed fixed.
