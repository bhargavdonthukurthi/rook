# Rook SaaS Platform - Functional and Technical Architect Review: Misses and Issues

Based on a thorough review of the Rook codebase, including the frontend (Flutter/Dart), backend (FastAPI/Python), architecture documentation (`ARCHITECTURE.md`), and various configuration files, I have compiled a comprehensive list of misses, pending implementations, architectural gaps, and technical debt.

## 1. Architecture & Core Systems Gaps

### 1.1 Unfinished Offline Sync / Queue-and-Sync
- **Status in ARCHITECTURE.md**: Marked as "Proposal" (`docs/offline-sync-spike.md`).
- **Miss**: Field crews might experience poor connectivity. While the server supports 14-day idempotency keys, the Flutter client currently lacks offline sync functionality (queue-and-sync for append-only entities like expenses and site photos). This is a critical functional requirement for mobile field users that remains unbuilt.

### 1.2 Backups Enforced but Not Exercised
- **Status in ARCHITECTURE.md**: Implemented but not yet enabled.
- **Miss**: The worker is capable of taking an encrypted nightly logical backup (`app/backup.py`), but this is currently OFF until `BACKUP_ENCRYPTION_KEY` is set. Furthermore, **no restore drill has been run yet**. A backup system is only as good as its restore capability, representing a significant operational risk.

### 1.3 Transactional Batches Disabled in Production
- **Status in ARCHITECTURE.md**: Implemented, but disabled.
- **Miss**: Production is running without transactional batches enabled (`TURSO_TRANSACTIONAL_BATCHES=false`). Event atomicity (where the business change and the audit event are committed together) relies entirely on this. Until this is enabled and verified against a real Turso database, there's a risk of split-brain between the state mutation and the event log if the process crashes mid-request.

### 1.4 Deferred Tenant Isolation (Database Per Tenant)
- **Status in ARCHITECTURE.md**: Deferred.
- **Observation**: Currently, all tenants share a single database, relying on application-level filtering (`org_id`). While acceptable for an MVP, scaling to ~100 organizations or handling strict compliance requirements will necessitate revisiting the "Database Per Tenant" strategy.

## 2. Backend (FastAPI / Python) Issues

### 2.1 Unverified Against Production libSQL Server
- **Status in ARCHITECTURE.md**: "Partly" verified.
- **Miss**: The backend has not been fully verified against Turso Cloud itself. It relies on a local testing image (`ghcr.io/tursodatabase/libsql-server`). Differences between the local container and the actual cloud environment could lead to unexpected production outages.

### 2.2 PII Encryption Incomplete Rollout
- **Status in ARCHITECTURE.md**: Implemented, but off until keyed.
- **Miss**: PII encryption (National ID, passport, dob, salary) is currently disabled. `PII_MASKING` and encryption need to be safely rolled out via the steps outlined in `docs/OPERATIONS.md`.

### 2.3 Staging Environment Not Deployed
- **Status in ARCHITECTURE.md**: Implemented, not deployed.
- **Miss**: The staging environment compose files and deploy scripts exist (`docker-compose.staging.yml`, `deploy-staging.yml`), but staging is not actively deployed. This means code is likely going straight to production without a dedicated staging verification phase.

### 2.4 Unimplemented Automated Action Execution
- **Status in ARCHITECTURE.md**: Draft notifications exist, but actual sending is deferred.
- **Miss**: The worker loop and automation create "draft" notifications for overdue invoices or budget alerts, but **the worker never sends anything externally**. A human has to approve them. The actual "sending step" (e.g., emailing the client) is a "later, separate feature".

## 3. Frontend (Flutter / Dart) Issues

### 3.1 Massive Amount of Dart Analyzer Warnings
- **Observation**: Running `dart analyze` inside the `lib` directory results in **21,751 issues found**.
- **Miss**: The vast majority of these are `override_on_non_overriding_member` (e.g., `@override` on a method that no longer overrides a superclass method). This is a massive accumulation of technical debt that clutters CI/CD logs and hides legitimate errors.
- **Location**: Extremely prevalent in `lib/widgets/common.dart`, `lib/widgets/sheet_cells.dart`, `lib/screens/dashboard_screen.dart`, etc.

### 3.2 Dead Code in Frontend
- **Observation**: The Dart analyzer reported dead code.
- **Example**: `lib/widgets/sheet_cells.dart` lines 371. This indicates unmaintained or unreachable logic that should be cleaned up.

### 3.3 Heavy Use of Unsafe Dynamic Type Casting
- **Observation**: Extensive use of `(map['field'] as num?)?.toDouble() ?? 0` scattered throughout `lib/models/models.dart` and UI screens.
- **Miss**: While it provides default values, burying this logic directly in UI files (`lib/screens/dashboard_screen.dart:1548`, `lib/screens/payments_screen.dart:75`) instead of handling it cleanly within the model's `fromJson` factories violates separation of concerns.

## 4. Documentation and Knowledge Base Inconsistencies

### 4.1 Unfulfilled Agent Skill Promises (TODOs)
- **Observation**: Several `.md` files detailing agent skills have `TODO (content not yet supplied)` sections.
- **Locations**:
    - `.claude/skills/flutter-clean-architecture/SKILL.md`
    - `.claude/skills/saas-fastapi-backend/SKILL.md`
    - `.claude/skills/flutter-ui-design-engineer/SKILL.md`
    - `.claude/skills/fullstack-saas-architect/SKILL.md`
    - (Same applies to the `.chatgpt` skill files).
- **Miss**: These documents promise concrete examples and integrations (e.g., Stripe integration) that are not actually written down, leaving gaps in the AI agent's context.

## 5. Security & Operations Gaps

### 5.1 Secret Rotation Runbook Not Practiced
- **Status in ARCHITECTURE.md**: Runbook exists (`docs/OPERATIONS.md`), but is an "operator task".
- **Miss**: Relying entirely on manual operator tasks for secret rotation (JWT secret, Turso token) without automated testing or drills increases the risk of a botched rotation causing downtime.

### 5.2 API Docs Gating Bypass Risk
- **Observation**: `ENABLE_API_DOCS` environment variable can bypass the Nginx block.
- **Issue**: If this is accidentally enabled in production, the OpenAPI schema becomes publicly accessible, potentially exposing API surface details to attackers.

## Summary Recommendations
1. **Frontend Tech Debt**: Immediately dedicate a sprint to resolve the 21,700+ Dart analyzer warnings.
2. **Backend Robustness**: Enable and test `TURSO_TRANSACTIONAL_BATCHES` to guarantee event atomicity.
3. **Operational Readiness**: Conduct a backup restore drill and deploy the staging environment.
4. **Feature Completion**: Prioritize the offline sync spike and the actual "sending" functionality of the automated notifications.
