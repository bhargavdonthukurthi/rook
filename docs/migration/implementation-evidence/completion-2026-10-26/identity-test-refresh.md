# Identity and core module test refresh — 2026-10-26

Compared tests against the current Team action menu, module switch semantics, and Payroll & Payslips heading. Updated queries to exercise the actual accessible controls. All existing scenarios remain, including login contract, foreign organization denial, restore/onboarding membership revalidation, member mutations, generated-password disposal, viewer controls, last-owner protection, organization-switch cleanup, stale response isolation, validation/denial behavior, self-demotion, and module soft-toggle preservation.

The recovered targeted baseline (`/tmp/completion-identity-targeted.log`) passed 16 of 17 tests. Its remaining failure exposed a small UI defensive gap: Radix marks protected role/remove menu items disabled and skips them during keyboard navigation, while the forwarded `onClick` could still open a dialog when invoked synthetically. Browser CSS blocks normal pointer interaction. This is not evidence of a backend authorization bypass. With root authorization, added explicit guards to the two handlers and retained assertions that synthetic clicks open neither dialog; also checked keyboard navigation skips protected actions. Snapshot: `/tmp/completion-identity-before/team-page.tsx`.

Validation:

- `pnpm exec vitest run src/app/identity-flows.test.tsx src/app/core-modules.test.tsx --maxWorkers=1`: **2 files, 17 tests passed**, 26.43 seconds. Raw log: `/tmp/completion-identity-targeted-recovery.log`.
- `pnpm exec eslint src/app/identity-flows.test.tsx src/app/core-modules.test.tsx src/features/team/team-page.tsx --max-warnings 0`: passed.

No backend/auth contract changes. No broad suite, commit, deployment, or browser validation performed in this assignment. Earlier test refresh edits and the prior core monetary formatting work were preserved.
