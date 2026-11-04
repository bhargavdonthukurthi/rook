# Compact minimal shell and dashboard styling

This supersedes the earlier navy visual treatment. Only the assigned shell/token sources and shell test were edited in this pass.

## Files

- frontend/src/design-system/tokens.css
- frontend/src/layouts/app-shell.tsx
- frontend/src/layouts/app-shell.test.tsx

Foundation.stories.tsx was inspected/linted but unchanged. Existing state stories inherit the compact styles.

## Changes

- Sidebar uses neutral theme surfaces and a subtle semantic blue active state. Brand is an 18px wordmark with a 32px colored mark; the uppercase tagline and navigation caption were removed.
- Navigation still has 48px targets, names, current-page semantics and collapsed/mobile access. Account footer and destination links remain available.
- Header uses 48px controls with 4px block padding, approximately 56px total. Organization label is inline on desktop and visually hidden at narrow widths while retaining its accessible name.
- Dashboard title uses the existing 28px heading token. Cards have a 120px minimum height, 24px semantic icons, 2px semantic top accents, tighter gaps and fluid unbroken currency type. Root-owned StatCard tone classes drive accent colors.
- Quick actions form a flat wrapping strip with 48px link targets and hover backgrounds; no per-link panel borders or large icon tiles.
- Dashboard sections, activity rows, panel padding and goal spacing are tighter so activity/goal appear higher. Existing progress pseudo-elements, money grouping and responsive behavior remain.
- Revised the existing visual refresh block in place; removed obsolete tile/brand styles and redundant mobile overrides. No anonymous auth styling or global palette values changed.

## Verification

Installed direct Node runtime used throughout; no package-manager invocations or dependency changes.

- Vitest shell/theme/policy: 3 files, 10 tests passed.
- Scoped ESLint for app-shell.tsx, app-shell.test.tsx and Foundation.stories.tsx: exit 0, no warnings.
- Prettier applied to changed files.
- Font geometry checked with installed Inter 600 and tabular digits. At 985px grid width, 4 columns leave 203.3px content; KWD 123.456 measures 144.5px and AED 2,22,138.00 measures 173.2px. Tight 208px cards leave 174px, and the AED example measures 170.4px. Both examples also fit mobile/zoom-equivalent widths checked.

Root owns actual browser review and final integration checks. No browser, build, Git/index/HEAD, backend, schema, env, package or lockfile changes were performed here.
