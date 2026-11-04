# Workforce completion evidence — 2026-10-26

Scope: employee form canonical-name synchronization, unsaved-navigation protection, employee action-menu/dialog transitions, and workforce regression selectors after the redesign. Backend contracts and financial calculations are unchanged.

The workforce tests now use the visible redesigned tab labels, menu items, file input label, row-scoped download actions, directory control, and reveal wording. All original sensitive-field omission, reveal/cache/storage isolation, stale-response rejection, upload-reconciliation recovery, single-create, lifecycle payload, compensation precision/metadata, and cross-currency assertions remain.

The existing structured-name regression exposed a stale canonical `name`: changing first/middle/last names now recomputes it only when the user has not explicitly edited full name. The existing dirty-navigation regression exposed the removed unsaved-change guard; the shared guard is restored and the existing synchronous reset still clears dirty state after a successful save. Employee action menus use nonmodal dropdowns to avoid overlapping Radix menu/dialog locks; lifecycle dialogs retain their modal behavior. Lifecycle tests also await completed dialog cleanup before the next action.

Validation:

- `npx vitest run src/features/employees/workforce.test.tsx --maxWorkers=1`: initial baseline 5 passed / 16 failed (`/tmp/completion-workforce-tests.log`). First complete corrected run: 21 passed (`/tmp/completion-workforce-recovery-green.log`). Final repeat: 21 passed, exit 0, 31.57s (`/tmp/completion-workforce-final.log`).
- `npx eslint src/features/employees/employee-dialog.tsx src/features/employees/workforce.test.tsx`: exit 0 (`/tmp/completion-workforce-final-lint.log`).
- `npx tsc --noEmit`: exit 0 (`/tmp/completion-workforce-recovery-tsc.log`).
- Current entire employees-directory lint: 19 semantic-token errors in compensation-panel (1), employee-page (6), employees-page (10), files-panel (2); `/tmp/completion-workforce-recovery-lint-final.log`. These pre-existing/restored styling findings are outside this recovery scope and reported to the coordinating agent. The predecessor's 35-to-0 result must not be presented as the current directory state.

Limitations: component tests use the existing MSW fixture server and jsdom. This evidence does not establish staging/browser/device acceptance or migration/cutover completion. No commit, deployment, backend, or Flutter changes were made by this recovery task.
