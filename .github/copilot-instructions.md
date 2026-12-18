# GitHub Copilot Repository Instructions

Guidelines and operational boundaries for GitHub Copilot in the SoloHQ (`rook`) repository.

<!-- BEGIN MANAGED VERIFICATION POLICY -->
### Universal AI Agent Verification & Governance Policy
1. **Division of Responsibility**: AI agents implement code, reason, review, write tests, and diagnose defects. Developers and GitHub Actions execute application verification.
2. **Execution Prohibitions (without explicit developer authorization)**:
   - Do NOT run application tests (`cargo test`, `pnpm test`), builds (`pnpm build`, `cargo check`), lint (`pnpm lint`, `cargo clippy`).
   - Do NOT run browser acceptance or Playwright suites (`pnpm test:e2e*`).
   - Do NOT trigger or rerun CI workflows or jobs.
   - Do NOT reinstall dependencies (`pnpm install`) or clear build caches (`cargo clean`).
   - Do NOT push, merge, or deploy (`git push`, PR merges, releases).
3. **Mandatory Agent Obligations**:
   - Provide exact developer verification commands after implementation (`scripts/verify.sh <profile>`).
   - Inspect existing verification reports under `.verification/runs/latest/` instead of repeating successful checks.
   - Investigate failure reports without executing unapproved suites or unrelated changes.
   - Never fabricate passing results, weaken tests, or bypass security controls.
   - Explicitly report verification as pending (`Verification: PENDING`) when verification has not been executed.
* **Canonical Policy**: See `docs/engineering/verification-policy.md`. Synchronize with `python3 scripts/sync_agent_rules.py`.
<!-- END MANAGED VERIFICATION POLICY -->
