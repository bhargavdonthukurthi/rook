# Universal AI Agent Governance & Developer Verification Policy

This document defines the canonical policy governing all AI coding agents working in the SoloHQ (`rook`) repository.

---

## 1. Core Principle & Division of Responsibility

* **AI Agents**: Implement code, reason about systems, review architecture, write unit/integration tests, and diagnose failures.
* **Human Developers & CI**: Execute expensive verification commands, build gates, acceptance suites, and deployment workflows.

This boundary eliminates redundant test execution, prevents build cache churn, and minimizes AI token consumption.

---

## 2. Mandatory Rules for AI Agents

Every AI agent operating in this repository must strictly adhere to these rules:

1. **Division of Responsibility**: AI agents implement code, reason, review, write tests, and diagnose defects. Developers and GitHub Actions execute application verification.
2. **No Application Verification**: Without explicit, real-time developer authorization in the current conversation, agents must NOT run application tests (`cargo test`, `pnpm test`), builds (`pnpm build`, `cargo check`), linting suites (`pnpm lint`, `cargo clippy`), or type checks (`tsc`).
3. **No Browser Acceptance**: Agents must NOT run Playwright suites (`pnpm test:e2e*`, quotation acceptance, email acceptance).
4. **No CI Triggering**: Agents must NOT dispatch GitHub Actions workflows or rerun jobs.
5. **No Cache Churn**: Agents must NOT reinstall dependencies (`pnpm install`), run `cargo clean`, or wipe build caches.
6. **No Pushing or Deploying**: Agents must NOT push branches, merge pull requests, or trigger production or staging deployments.
7. **Provide Exact Commands**: Upon completing implementation, agents must provide the exact verification command for the developer (e.g., `scripts/verify.sh quick` or `scripts/verify.sh backend`).
8. **Inspect Existing Artifacts**: Agents must inspect existing verification logs under `.verification/runs/` or CI failure artifacts instead of repeating successful checks.
9. **No Fabricating Results**: Agents must never weaken tests, disable security controls, fabricate passing results, or treat stale verification evidence as current.
10. **Report Pending Status**: When verification has not been executed by the developer, agents must explicitly report: `Verification: PENDING (to be executed by developer)`.

---

## 3. Developer Verification Commands

Developers run verification locally using `scripts/verify.sh`:

| Profile / Command | Purpose | Scope | Typical Duration |
| :--- | :--- | :--- | :--- |
| `scripts/verify.sh quick` | Fast quality gates: fmt, clippy/cargo check, lint, tsc typecheck, policy sync | Root / Backend / Frontend | ~30s |
| `scripts/verify.sh backend` | Rust regression and integration tests | `rust_api` | ~1-2m |
| `scripts/verify.sh frontend` | React lint, Vitest unit suite, TypeScript & Vite build, Storybook build | `frontend` | ~1-2m |
| `scripts/verify.sh security` | Auth, tenancy matrix, capability authorization, compliance suites | `rust_api` | ~1m |
| `scripts/verify.sh migration` | DB init, migration idempotency, and rollback safety (`db_init_test`, `module_contract_test`) | `rust_api` | ~30s |
| `scripts/verify.sh email` | Email experience and template rendering acceptance | Root | ~1m |
| `scripts/verify.sh browser` | Playwright E2E browser acceptance and flow scripts | `frontend` / Root | ~3-5m |
| `scripts/verify.sh full` | Comprehensive test and quality verification (mandatory pre-PR) | Workspace | ~3-5m |
| `scripts/verify.sh failed` | Re-run only checks that failed or were blocked in last session | Workspace | Variable |
| `scripts/verify.sh report` | Show compact summary of the latest verification run | Local | Instant |
| `scripts/verify.sh ci-report` | Download and summarize latest GitHub Actions run via `gh` CLI | Remote | Instant |

---

## 4. Confirmed Agent Discovery Mechanisms

Instruction files are automatically discovered by specific tools according to their native configuration:

| Agent / Tool | Primary Instruction Path | Fallback / Global Discovery | Confirmed Mechanism |
| :--- | :--- | :--- | :--- |
| **OpenCode** | `AGENTS.md` | `CLAUDE.md`, `.opencode/` | Auto-loads `AGENTS.md` in workspace root. |
| **Claude Code** | `CLAUDE.md` | Workspace root instructions | Auto-loads `CLAUDE.md` at session start. |
| **Gemini CLI / Antigravity** | `GEMINI.md` | `AGENTS.md`, `.agents/skills/` | Loads `GEMINI.md` and active `.agents/skills/`. |
| **ChatGPT / OpenAI** | `CHATGPT.md` | `.chatgpt/SKILLS_MANIFEST.md` | Custom GPT Knowledge / Project context. |
| **GitHub Copilot** | `.github/copilot-instructions.md` | Repository root | Native Copilot workspace instructions. |
| **Cursor** | `.cursorrules` | `.cursor/rules/*.mdc` | Project rules and rule directory standards. |
| **Cline** | `.clinerules` | Workspace root instructions | Cline system prompt integration. |
| **Kilo** | `.kilorules` | Workspace root instructions | Kilo agent instruction integration. |
| **Codex** | `AGENTS.md` | Workspace root instructions | Codex workspace context. |

---

## 5. Security & Enforcement Limitations

Prompt instruction files align agent behavior but do not substitute for OS-level permissions. For maximum protection:
* **Tool Permissions**: Restrict agent execution settings (e.g. require human confirmation for `cargo`, `pnpm`, `playwright`, `git push` in Claude Code, Cursor, or Cline).
* **Branch Protection**: Enforce all pull request verification gates and status checks in GitHub repository settings.
* **Secret Redaction**: The verification framework automatically redacts API keys, JWTs, Bearer tokens, private keys, database URLs, and passwords from logs and reports. However, developers must avoid pasting unstructured plaintext secrets into conversational prompts.
