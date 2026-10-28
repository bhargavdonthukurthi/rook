# SoloHQ Flutter Web → React migration proposal

Prepared 10 October 2026 (Asia/Kolkata). Source commit: `860ee25b1cdf1eee5a3b53caf42b30c3f3f41b84`.

**Implementation approved by the user on 10 October 2026. Work is proceeding on `codex/solohq-react-migration` in a separate `frontend/` directory. Flutter remains intact. Backend/schema changes and production cutover are not approved. The audit below records its original static-review baseline; see IMPLEMENTATION_STATUS.md for fresh execution evidence.**

The application title is SoloHQ; repository, API configuration and deployment names still use Rook. Preserve these infrastructure identifiers until a separate rename is approved.

| Deliverable | Artifact |
|---|---|
| Architecture audit, feature/dependency analysis, Dart logic analysis | [AUDIT.md](AUDIT.md) |
| Every screen/section with all nine requested inventory fields | [migration-inventory.csv](migration-inventory.csv) |
| All statically declared backend routes and signatures | [api-contract-index.csv](api-contract-index.csv) |
| Every Dart file, imports, classes, workflow symbols, repository calls, validation excerpts, backend signatures, test symbols | [source-evidence.json](source-evidence.json) |
| Proposed React architecture and shared design specification | [ARCHITECTURE_AND_DESIGN.md](ARCHITECTURE_AND_DESIGN.md) |
| Ordered roadmap, risks, parity strategy, benchmarks, rollout gates | [VALIDATION_AND_ROADMAP.md](VALIDATION_AND_ROADMAP.md) |
| Reviewable future frontend AGENTS.md | [FRONTEND_AGENTS.proposed.md](FRONTEND_AGENTS.proposed.md) |
| Functional parity acceptance checklist | [functional-parity.csv](functional-parity.csv) |

Audit coverage: 76 Dart files, 38 screen/section/helper files, 177 HTTP route declarations in `backend/app/main.py` (161 organization-child routes plus 16 account/platform declarations), 26 Flutter test files and 29 backend test files. Counts describe files/declarations, not passing tests or independently usable screens. Inventory helpers and embedded sections are explicitly distinguished from navigable pages.

Method: static inspection of entry points, screen registries, workflow actions, services, models, validators, money/PDF/spreadsheet engines, backend dependencies/domain/schema/storage modules, architecture documentation, tests and CI/deployment configuration. Generated evidence indexes expand the review to every Dart file and route declaration. They do not prove runtime reachability or behavioral completeness. Historical documentation is context; current code is the implementation evidence.

At proposal delivery, runtime validation was unavailable: system Python had no pytest and the Flutter launcher lacked SDK cache write access. Since approval, isolated test dependencies and SDK access enabled baseline tests, a release build and anonymous local browser measurements. See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) and [baseline-results.json](baseline-results.json) for observed results and remaining live-environment gates. No production-readiness or tenant-isolation certification is made.

Approved decision: incremental implementation in a separate `frontend/` directory on a `codex/solohq-react-migration` branch, with Flutter retained. Approving frontend implementation does **not** approve schema changes, authentication contract changes, production cutover or retirement of Flutter. Those are later evidence-based decisions.

## Parallel collaboration

The migration branch is published for collaboration. Start with [COLLABORATION.md](COLLABORATION.md) for local setup, separate worktrees/branches, current review status and exclusive ownership. [AGENT_TASKS.md](AGENT_TASKS.md) contains copyable briefs for four independent evidence tracks; the existing final scoped reviewer is already assigned. Publishing the branch does not authorize merge, deployment or Flutter retirement.
