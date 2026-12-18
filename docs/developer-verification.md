# Developer Verification Framework Guide

The SoloHQ Developer Verification Framework provides a standardized, provider-independent verification system for developers and AI agents. It eliminates redundant test execution, prevents build cache contention, enforces safety boundaries, and formats failure reports for rapid human and AI diagnosis.

---

## 1. Quick Start

Run verification using the thin runner script `scripts/verify.sh`:

```bash
# Fast quality and compilation checks (~30s)
./scripts/verify.sh quick

# Backend (Rust) regression suite
./scripts/verify.sh backend

# Frontend (React) regression suite
./scripts/verify.sh frontend

# Security, tenancy isolation, and compliance tests
./scripts/verify.sh security

# Schema migration and database initialization tests
./scripts/verify.sh migration

# Comprehensive verification (backend, frontend, security, migration)
./scripts/verify.sh full

# Re-run only checks that failed or were blocked in the last session
./scripts/verify.sh failed

# Display the latest verification summary report
./scripts/verify.sh report

# Fetch recent CI failure report via GitHub CLI
./scripts/verify.sh ci-report
```

---

## 2. Verification Profiles & Recommended Workflows

| Profile | Included Checks | Working Dir | Typical Duration | When to Use |
| :--- | :--- | :--- | :--- | :--- |
| `quick` | Policy sync, deployment selection, semver bump, `cargo fmt`, `cargo check`, ESLint, `tsc --noEmit` typecheck, benchmark tests, CORS fixture tests | Root / `rust_api` / `frontend` | ~30s | Pre-commit, fast sanity check, iterative feature work. |
| `backend` | Deployment selection, `cargo check --all-targets`, `cargo test --all-targets` | `rust_api` | ~1-2m | When modifying Rust backend routes, database logic, or models. |
| `frontend` | ESLint, `tsc --noEmit` typecheck, benchmark tests, CORS fixture tests, Vitest unit tests, Vite build, Storybook build | `frontend` | ~1-2m | When modifying React components, design system, or client state. |
| `security` | `cargo check`, auth tests, tenancy matrix tests, capability gates, P0/P1/P2 compliance | `rust_api` | ~1m | When modifying auth, permissions, roles, tenancy logic, or security policies. |
| `migration` | `cargo check`, database init, migration idempotency, and rollback safety (`db_init_test`, `module_contract_test`) | `rust_api` | ~30s | When authoring or validating schema migrations. |
| `email` | `cargo check`, email experience acceptance | Root | ~1m | When modifying email templates, delivery, or rendering. |
| `browser` | Vite build, Playwright foundation (`test:e2e`), retail screens (`test:e2e:retail`), templates (`test:e2e:templates`), quotation & email acceptance | `frontend` / Root | ~3-5m | Pre-merge acceptance verification. |
| `full` | All standard unit, compile, lint, typecheck, clippy, and regression gates | Workspace | ~3-5m | Mandatory pre-PR submission. |
| `failed` | Dynamically executes only failed or blocked checks from latest run | Workspace | Variable | After fixing code following a failed verification session. |

---

## 3. Targeted Test Execution

Instead of running entire test suites, developers can target individual test cases or patterns:

```bash
# Run a specific Rust integration or unit test
./scripts/verify.sh --rust --test tenancy_matrix_test
./scripts/verify.sh --rust organizations::tests::test_create_org

# Run a specific Vitest file or test pattern
./scripts/verify.sh --frontend src/features/quotes/
./scripts/verify.sh --frontend -t "renders quote lines"

# Run a single check from the central registry
./scripts/verify.sh --check rust-fmt
./scripts/verify.sh --check frontend-lint
```

---

## 4. Deterministic Artifacts & Directory Structure

All verification sessions produce deterministic, structured evidence under `.verification/runs/<run-id>/`:

```
.verification/
├── latest -> runs/20261219_002146_261c9243/  # Symlink to most recent run
├── latest_run_id                             # Text file with latest run ID
└── runs/
    └── 20261219_002146_261c9243/
        ├── summary.md                        # High-level Markdown summary table
        ├── failures.md                       # AI-ready failure excerpts & diagnostics
        ├── results.json                      # Machine-readable structured run data
        └── logs/
            ├── rust-check.log                # Sanitized raw output per check
            ├── rust-test.log
            └── frontend-lint.log
```

Local verification artifacts are automatically git-ignored.

---

## 5. Stale Evidence Detection

The framework records repository state (HEAD commit hash, working tree dirty state, and file modification fingerprint) in each run's `results.json`.

When running `./scripts/verify.sh report` or when an agent inspects previous runs, the framework computes the current working-tree fingerprint:
* If the commit has changed, or if files have been modified since the run, a prominent warning is displayed:
  ```text
  ⚠️ STALE WARNING: Working tree files have been modified since this verification run.
  ```
* Agents must never treat stale verification evidence as valid proof of current code correctness.

---

## 6. AI-Ready Failure Reporting

When checks fail, the framework:
1. Extracts compiler errors (`error[E0...]`), test failure summaries, assertion errors, and relevant stack traces.
2. Sanitizes all credentials, JWT tokens, Bearer tokens, private keys, and passwords.
3. Groups errors by check and attaches exact reproduction commands (`cd rust_api && cargo test ...`).
4. Generates `failures.md` bounded by `--max-lines` (default: 100 lines per check) to prevent context exhaustion. If truncated, an explicit notice links to the complete log file.

### Sharing Failures with AI Agents
Developers can provide failure reports to AI agents directly:
```bash
# View the failure summary
./scripts/verify.sh report

# Or feed failures.md into the agent's context
cat .verification/latest/failures.md
```

AI agents analyze the excerpted failures, locate the source issue, and provide a code fix along with the command for the developer to re-run:
```bash
./scripts/verify.sh failed
```

---

## 7. Execution Efficiency & Safety Controls

1. **No Cache Churn**: The framework reuses existing Cargo target directories and `node_modules` caches. It never executes `cargo clean` or deletes caches automatically.
2. **Lock Contention Prevention**: Cargo commands are managed under an exclusive group to prevent build-directory locking issues.
3. **Graceful Interruption**: Pressing `Ctrl+C` sends `SIGINT`/`SIGTERM` to the process group. Child processes are terminated cleanly, the in-flight check is marked `INTERRUPTED`, remaining checks are marked `BLOCKED`, and partial run artifacts are saved.
4. **Environment Isolation**: Tests run with safe dummy environment variables (`ENVIRONMENT=test`, local SQLite file, dummy `JWT_SECRET`) to ensure tests never connect to staging or production systems.
5. **Exit Code Propagation**: The runner exits with code `0` only if all executed checks pass or are skipped. Any failed or blocked required check causes a non-zero exit code (`1`).

---

## 8. GitHub Actions CI Integration

The framework coordinates directly with `.github/workflows/ci.yml`:
* **Shared Checks**: CI executes the exact same underlying commands as local profiles.
* **Concurrency Cancellation**: Pushing new commits to feature branches or PRs cancels redundant in-flight CI runs. Deployments to `develop` and `main` are never cancelled.
* **Manual Profile Selection**: CI workflows can be triggered manually via `workflow_dispatch` with a specific `profile` (`quick`, `backend`, `frontend`, `security`, `migration`, `full`, `browser`).
* **Policy Sync Check**: CI automatically runs `python3 scripts/sync_agent_rules.py --check` on every PR.
* **Bounded Artifacts**: Failure evidence artifacts are uploaded with bounded retention (`retention-days: 7`).
* **CI Report Retrieval**: Developers can inspect CI failures locally using `./scripts/verify.sh ci-report [run-id]`.

---

## 9. Universal AI Agent Governance & Onboarding

All AI coding assistants (Claude Code, Antigravity, Gemini CLI, ChatGPT, GitHub Copilot, Cursor, Cline, Kilo) operate under the canonical policy in `docs/engineering/verification-policy.md`.

### Core Agent Rule
* **Agents**: Implement code, reason, review, author tests, and diagnose failures.
* **Developers / CI**: Execute expensive verification, builds, and browser tests.

### Keeping Policy Synchronized
Whenever adding or updating agent instruction files, synchronize managed policy blocks across all targets:

```bash
# Check for policy drift
python3 scripts/sync_agent_rules.py --check

# Synchronize all instruction files
python3 scripts/sync_agent_rules.py
```

### Confirmed Discovery vs. Manual Compatibility
* **Confirmed Native Automatic Discovery**: `AGENTS.md` (OpenCode, Codex), `CLAUDE.md` (Claude Code), `.github/copilot-instructions.md` (Copilot), `.cursorrules` / `.cursor/rules/*.mdc` (Cursor), `.clinerules` (Cline), `.kilorules` (Kilo).
* **Manual / Project Context Loading**: `CHATGPT.md` (requires manual loading into Custom GPT or OpenAI Project Knowledge), `GEMINI.md` (manual or prompt-referenced project context), `frontend/AGENTS.md` (referenced from root `AGENTS.md`).

### Enforcement Boundaries & Limitations
Prompt instruction files align agent behavior but do not substitute for OS-level permissions. For maximum protection:
1. Restrict agent execution settings (e.g. require human confirmation for `cargo`, `pnpm`, `playwright`, `git push`).
2. Enforce GitHub repository branch protections and required CI check status gates.
