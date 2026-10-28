# SoloHQ Backend Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Use superpowers:subagent-driven-development only if the user chooses delegation. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix current backend correctness and Turso query gaps while preserving all existing clients and financial behavior.

**Architecture:** Retain FastAPI, the async Hrana/Turso adapter and OCI storage. Apply small guarded atomic mutations and additive schema migrations; optimize query shapes before caching or introducing optional Cloudflare transport. Keep financial domain execution in Python.

**Tech Stack:** Existing Python/FastAPI/Pydantic/httpx, Turso/libSQL, SQLite EXPLAIN, existing React/Flutter clients; optional Cloudflare Workers/Queues later.

**Spec:** [backend-hardening-design.md](../specs/2026-10-28-backend-hardening-design.md). Read alongside ARCHITECTURE.md, CHATGPT.md, CLAUDE.md, frontend/AGENTS.md and the linked audit.

## Global constraints

- Planning only until reviewed. Production schema changes, new infrastructure and deployments need approval for their concrete artifacts.
- Never modify the unrelated dirty frontend/backend work during setup. Snapshot the current authorized base; an isolated worktree does not automatically contain uncommitted changes. No broad git add/reset/clean.
- Use existing backend contracts, tenant dependencies, module checks and financial math. Do not change calculation order, status transitions, rounding or retention semantics.
- Keep Flutter, OCI, existing record IDs, unknown metadata and saved documents intact.
- No production mock data, arbitrary SQL endpoints, direct Worker financial writes or secrets in client configuration/logs.
- JSON metadata maximum: 16,384 UTF-8 bytes of exact stored JSON. New paged lists default 50, maximum 200.
- Do not write new tests under the standing user instruction. Reuse existing suites and record manual verification gaps. No silent substitution of manual checks for absent automated race coverage.
- Read migration tip at execution time (currently 28); assign subsequent numbers then, never edit an already-applied migration.
- Independent commits/reviews per deliverable; no automatic merge, production configuration changes or destructive rollback.

## Review focus

1. Two concurrent payments each valid against the original balance: exactly the permitted total commits; loser receives a documented conflict, no phantom event.
2. Process dies after financial commit but before HTTP response/idempotency finalization: retry does not create a second effect.
3. Duplicate timestamps/null timestamps and changing permissions during pagination: no cross-tenant visibility; stable order for unchanged data; no implied snapshot across concurrent mutations.
4. Legacy invalid/oversized metadata and unknown extension keys: no silent truncation/deletion; rollout can stop without breaking the old client.
5. Partial migration/Worker redelivery/old-image rollback: additive schema remains readable, job effects remain deduplicated, no old backup overwrites new financial records.

## Work map

| Unit | Existing files | New focused files/artifacts | Depends on |
| --- | --- | --- | --- |
| Baseline/telemetry | app/turso.py, observability.py, settings.py | scripts/audit_backend_queries.py; docs evidence | none |
| Atomic units of work | app/turso.py, events.py, domain.py | mutation guard support in events.py; docs | baseline |
| Versions/payment guards/idempotency | app/domain.py, schemas.py, idempotency.py, migrations.py, main.py | explicit mutation context in events.py | atomic |
| Query indexes | app/migrations.py | candidate plans/rollback SQL in evidence | baseline |
| Dashboard | app/domain.py | no new service needed | indexes/read batches |
| Page APIs | app/main.py, schemas.py, domain.py, scopes.py, agent_tools.py | app/pagination.py | indexes |
| Client adapters | frontend/src/api and resource/document/timesheet consumers; lib/services | inventory exact consumers before edits | page APIs |
| Metadata | app/schemas.py, domain.py, migrations.py, tenant.py, backup.py | app/metadata.py | baseline/versioning |
| Operational migrations | app/main.py, migrations.py; deploy workflows; docs/OPERATIONS.md | scripts/migrate_backend.py | each migration |
| Optional jobs | app/automation.py, worker.py, events.py, migrations.py | app/job_outbox.py; cloudflare/jobs transport project | core acceptance |

All paths in this table are relative to backend/ unless frontend/, lib/, cloudflare/ or docs/ is shown. Do not split all of domain.py as a prerequisite; extract only a cohesive helper needed by a task.

## Task 1 — Reproducible baseline and query telemetry

**Interfaces:** Keep `query`, `one`, `execute`, `batch`, `atomic_batch`, `query_all` signatures unchanged. New telemetry records SQL fingerprint/operation, duration, statement count, returned/affected rows, request trace and bounded outcome; never args or SQL literals.

- [ ] Capture deployed libSQL version, schema migration versions, sqlite_master indexes, non-secret transaction flag, API/DB regions and process counts using authorized read-only access. Do not dump tokens, records or complete env files.
- [ ] Add `scripts/audit_backend_queries.py` with `--explain` (read only) and `--seed-disposable` modes. Default refuses seeding; require an explicitly named disposable target and confirmation. Support before/after artifacts with the same queries/parameters.
- [ ] Benchmark synthetic profiles: 10 tenants × 100 documents; 100 tenants × 1,000 documents; one tenant × 50,000 documents; 10,000 payments; 100 employees × 31 days and 12 monthly periods. Include ties, several currencies, sparse metadata, large BOQs and mixed statuses. Dataset generation is not a production fixture.
- [ ] Capture warm/cold p50/p95, remote request count, rows returned, payload bytes and available Turso rows-read metrics. Use 5 warmups and 100 measured requests/profile; retain errors. Capture client location, app/DB region, concurrency and cache state; do not compare unlike environments.
- [ ] Instrument transport without logging credentials, PII or metadata. Timeout/network failures get bounded outcome labels. Avoid retrying non-idempotent writes on ambiguous results.
- [ ] Reuse `tests/test_observability.py`, `test_turso_batch.py`; run and record exact command, failures and skips. No new tests. Review telemetry redaction manually with disposable PII-like values.

**Gate:** Repeatable baseline exists and telemetry has no sensitive SQL parameters.

## Task 2 — Atomic writes and protocol error handling

**Files:** backend/app/turso.py, events.py, settings.py; existing tests/test_turso_batch.py, test_events.py, test_libsql_integration.py; scripts/verify_turso_transactions.py.

**Interfaces:** `UnitOfWork.commit(*, atomic: bool = False)` remains available; explicitly use `atomic=True` for required audited multi-statement mutations so integrity does not depend solely on an env default. Add a documented guarded-step facility to UnitOfWork: `add_guarded(sql, args, *, expected_rows: int = 1) -> int`, with failures aborting the entire transaction and mapping to a domain conflict.

- [ ] Inventory every UnitOfWork and direct multi-write path: payments, invoice status/retention, document/project creation, payroll, member/module changes and deletion. Classify intentional independent writes vs atomic business operations.
- [ ] Verify actual Hrana rollback/commit behavior on a disposable Turso database with the existing `verify_turso_transactions.py --yes`. Never run its scratch DDL against the real account by default.
- [ ] Implement conditional SQL guards within the same transaction. A zero-row expected mutation must abort subsequent effects and events, not just suppress one event. Use a known guard failure signal; do not match unrelated constraint errors as conflicts.
- [ ] Harden decoder: malformed/missing batch results, skipped required steps, BEGIN/COMMIT failures and rollback failures cannot be interpreted as success. Preserve structured error category without exposing backend response bodies to clients.
- [ ] Ensure empty batches are defined no-ops; all required statements/events commit together. Keep standalone auth logging semantics explicit.
- [ ] Convert classified mutations to explicit atomic commits; verify `Latest`/`LAST_INSERT` resolves the intended insert when events and secondary inserts are present. Do not add automatic ambiguous-write retries.
- [ ] Exercise injected statement failure, failed guard, successful batch, malformed response and connection loss before/after commit using existing harnesses/manual disposable runs. Existing events/integration suites must report real skips as skips.

**Gate:** No partial business/event writes; zero-row guards abort all dependent effects. Changing the global flag is optional after this gate, not the mechanism for correctness.

## Task 3 — SQL concurrency and financial idempotency

**Files:** backend/app/migrations.py, schemas.py, domain.py, events.py, idempotency.py; relevant API response/consumer adapters.

**Interfaces:** Add integer `version INTEGER NOT NULL DEFAULT 1` to documents first. Responses expose `version`; mutation payload optionally accepts `expected_version: int >= 1`. Preserve `expected_updated_at` temporarily. Versions increment for every document write, including payments, retention, status and storage changes.

- [ ] Create an additive migration for version and financial-operation dedupe constraints. Inventory existing duplicate operation keys before enforcing uniqueness; never rewrite financial records silently.
- [ ] Implement document updates as compare-and-set `WHERE org_id=? AND id=? AND version=?`, then increment version in SQL. Legacy clients without an expected version still guard the server-read version; simultaneous modifications conflict rather than silently overwrite. Legacy timestamp validation remains best-effort until upgraded; do not claim second-resolution timestamps detect every stale edit.
- [ ] Stage payment INSERT, balance/status update, version guard and audit facts in one transaction. On guard failure return 409 and refresh guidance; insufficient balance returns 422 after authoritative reevaluation. Apply equivalent handling to payment deletion, retention release, issue/void, and payroll financial effects.
- [ ] Replace read-then-idempotency-response-only safety for financial POSTs with a durable operation identity committed with the mutation. Bind operation to principal/org/route/body hash. A replay after response-finalization failure retrieves the original result; it never releases the dedupe key and re-executes a committed mutation. Use stored resource/result facts, not reconstruction from mutable current records when that changes replay semantics.
- [ ] Define lease expiry/recovery for abandoned in-progress operations: reconcile durable commit receipt before retry. Same key/different fingerprint remains 422; truly running operation remains 409 with Retry-After. Do not indiscriminately replay a response after the actor loses org access: reauthorize before disclosure.
- [ ] Manually exercise two simultaneous payments against the same balance, save-vs-void, payment-vs-retention release, two same-second edits, identical-key concurrent calls, process stop after commit before HTTP finalization, and currency exponents 0/2/3. Assert final ledger/minor-unit balances and event counts, not just HTTP codes.
- [ ] Run existing document/payment/lifecycle/money/agent/payroll atomic suites on local fixtures, then protocol-sensitive cases against isolated libSQL. Record absent automated concurrency coverage under the no-new-tests instruction.

**Gate:** No overpayments, lost writes, duplicate financial effects or phantom events in recorded scenarios; React recovery preserves an unsaved draft on 409.

## Task 4 — Targeted index migration

**Files:** backend/app/migrations.py; before/after plan artifacts.

- [ ] Review live index inventory for equivalent indexes and duplicate data before selecting names. Proposed first migration indexes:
  - documents `(org_id,kind,created_at DESC,id DESC)` for kind lists;
  - documents `(org_id,created_at DESC,id DESC)` only if recent/all-kind list plans justify it;
  - clients `(org_id,created_at DESC,id DESC)`;
  - projects `(org_id,created_at DESC,id DESC)` and `(org_id,client_id,created_at DESC,id DESC)` only if measured filter frequency justifies both;
  - invoice_payments `(org_id,invoice_id,payment_date DESC,id DESC)` for history; evaluate a separate covering `(org_id,invoice_id,amount_minor)` for SUM against write/storage overhead;
  - project_expenses `(project_id,date_logged DESC,id DESC)`;
  - project_milestones `(project_id,id)`.
- [ ] Do not invent org_id indexes on child tables lacking org_id. Verify parent ownership before child reads and scope joins to owned parents. If composite tenant FKs are later added, revisit index shapes then.
- [ ] Use `CREATE INDEX IF NOT EXISTS` under new migration versions. Build on a populated disposable clone; observe lock duration and write latency. Avoid expensive DDL in all API process startups.
- [ ] Re-run original EXPLAINs and realistic benchmarks. Require indexed payment/project lookups and no avoidable sort on document/client lists; do not ban every SCAN (small tables/whole-tenant aggregates can legitimately scan).
- [ ] Retain old indexes during rollout. Evaluate redundancy only after measuring both reads and writes; drop only named new indexes to roll back a regression. Never drop implicit UNIQUE indexes.

**Gate:** Before/after plans and timings published; no financial/API behavior change.

## Task 5 — Tenant-bounded dashboard and payroll reads

**Files:** backend/app/domain.py, turso.py; existing dashboard/domain/payroll suites.

- [ ] Restrict expense aggregation by joining current-org projects before GROUP BY. Add explicit parent tenant predicates to subqueries currently relying only on globally unique IDs where practical.
- [ ] Resolve currency once; combine independent dashboard SELECTs into `query_all()` after required inputs are known. Target at most two dashboard data round trips, excluding auth/membership/module dependencies. Return the same response shape initially.
- [ ] Preserve per-currency totals, minor-unit values, status exclusions, UTC billing month and draft/void semantics. Do not silently replace legacy mixed-currency fields with a different meaning; introduce clarified fields and migrate consumers separately.
- [ ] Use explicit columns for recent-document/retention summaries after confirming consumers. Bound upcoming retention records through a new paged/detail path rather than silently truncating an existing documented complete list.
- [ ] Keep existing bulk payroll/compensation fetches; add org_id to component queries and restrict data to selected eligible employees where it preserves results. Chunk bound IN lists based on measured server limits, not user-supplied SQL. Avoid fresh per-employee remote reads.
- [ ] Compare dashboard values and payroll totals on identical frozen datasets before/after, including no projects, missing optional relationships, large selected/all-employee runs and two isolated tenants. Measure query count and payload, and record any consistency differences.

**Gate:** Identical business results; cross-tenant expense aggregate work removed; measured round-trip reduction.

## Task 6 — Compatible paginated APIs and client adoption

**Files:** backend/app/pagination.py (new), main.py, schemas.py, domain.py, scopes.py, agent_tools.py; frontend typed API/hooks/list consumers and Flutter service consumers discovered by reference search.

**Interfaces:** Add static routes `/api/v1/organizations/{org_id}/{resource}/page` for documents, clients, projects, timesheets, registered before `/{id}` routes. Response `PageResult[T] = {items: list[T], next_cursor: str | null, has_more: bool}`. Existing list routes keep their array response. No mandatory COUNT query.

- [ ] Define `limit=50` (`1..200`), `cursor`, resource-specific allowlisted filters, canonical sort and summary schemas. Documents require kind and support client/status/date filters; timesheets support employee/project/status/date range. No arbitrary filter SQL/sort interpolation.
- [ ] Use keyset `(created_at,id)` descending for document/client/project pages and `(work_date,id)` descending for timesheets; null legacy dates use one documented normalized representation and a matching expression/index or safe backfill. Reject malformed dates rather than inconsistent lexical ordering.
- [ ] Version cursor payload and bind it to org/resource/filter/sort fingerprint. Use authenticated opaque cursors; verify size/signature before parsing. Include last ordering values. Do not trust cursor tenant or permission claims; reauthorize each request. Limits are not snapshot guarantees when rows are concurrently edited.
- [ ] Query `limit+1` with explicit summary projections; full record/detail/export routes remain available. Add allowlisted parameter handling and stable operation IDs; update agent-scope route mapping intentionally.
- [ ] Migrate React tables to server mode without client-only page sorting; reset cursor history on filters/session/org switch and cancel stale requests. Pickers need bounded searchable lookup APIs; never feed page one into workflows expecting a complete directory. Keep full-collection payroll calculations on dedicated backend APIs.
- [ ] Migrate Flutter consumers independently; keep legacy lists until adoption is verified. Exports stream/chunk complete datasets through their own authorized path. Document legacy routes as unbounded debt until retired, not fixed by the existence of new endpoints.
- [ ] Verify same-date ties, null dates, empty/last pages, filter changes, cursor replay across tenants, revoked permissions and page-one mutations with existing contracts/manual scenarios. Run frontend strict typing/build and existing affected suites only; do not write tests.

**Gate:** New routes are bounded and tenant-safe; both clients retain complete workflows; no response shape silently changed.

## Task 7 — Versioned metadata and storage guarantees

**Files:** backend/app/metadata.py (new), schemas.py, domain.py, migrations.py; frontend metadata adapters as needed; export/backup readers.

**Interfaces:** `validate_metadata(entity: Literal['org','client','project','document','payment'], value: dict[str, JsonValue]) -> dict[str, JsonValue]`; `serialize_metadata(...) -> str` uses one canonical serializer with compact separators, UTF-8, `ensure_ascii=False`, `allow_nan=False`. Bound exact encoded bytes to 16,384; never truncate. Retain API `meta_json` name.

- [ ] Inventory known keys from backend, React, Flutter and existing stored samples using field-name/count/type summaries (no PII dumps). Identify keys affecting pricing, module flags, payroll scope and templates; domain-specific validation already present remains authoritative.
- [ ] Start with document `quote_pricing_mode` and organization feature/settings keys actually consumed. Define explicit enum/boolean/value submodels and an additive metadata schema version; missing version means legacy version 0. Unknown extension keys deliberately round-trip; `extra='forbid'` on root request models must not erase those keys.
- [ ] Shadow-audit legacy recognized key types first. Do not enforce a new shape on all old metadata without a compatibility transform and a reviewed report. Feature flag enforcement by entity/version with no silent coercion of incorrect financial modes.
- [ ] Replace scattered metadata json.dumps calls with validated serialization at mutation boundaries; cap aggregate nested strings/values, reject non-finite values and invalid object roots. Recheck size on exact stored bytes, including Unicode.
- [ ] Audit direct Flutter/maintenance/import writers. DB constraints apply to every writer; deploy compatible serializers before enabling enforcement.
- [ ] Add INSERT/UPDATE triggers for existing-table JSON syntax/object/byte constraints after bad-row remediation; CASE-guard json_type behind json_valid. New or deliberately rebuilt tables use equivalent CHECK constraints. Trigger installation gets a new reversible migration; clean existing rows through explicit approved transforms, never automatic deletion.
- [ ] Add generated/expression indexes only for demonstrated WHERE/JOIN metadata paths. Explain the exact JSON expression and org-leading index, verify version support and query expression matching. No generic index on the whole JSON string.
- [ ] Exercise unknown nested keys, v0 data, bad known types, NaN/Infinity from Python/script writers, multibyte limits at boundary, malformed JSON via direct SQL, backup/export/restore and issued-invoice financial field immutability. Run existing schema/preset/contract/money suites; report missing cases.

**Gate:** New writes follow exact storage guarantees; old clients remain usable; unknown extensions preserved; no unsupported metadata indexed speculatively.

## Task 8 — Migration execution and relationship integrity

**Files:** backend/app/main.py, migrations.py; backend/scripts/migrate_backend.py (new), deployment workflows and docs/OPERATIONS.md.

- [ ] Inventory startup migration invocations across API/worker replicas. Introduce a single deployment migration command with a database-coordinated lease/guard and clear failure exit codes. Bootstrap migration bookkeeping safely on empty DBs; do not use a lease whose table itself assumes migrations already ran.
- [ ] Make each migration rerunnable after an interruption and record its version only after verified completion. Narrow duplicate-column handling remains; never swallow all DDL errors. Use atomic DDL where supported and bounded batches for backfills.
- [ ] API startup verifies required schema version rather than every replica rebuilding indexes/backfilling. Retain an explicit development bootstrap option. Old/new image compatibility is checked before deployment sequencing changes.
- [ ] Produce an orphan/cross-tenant relationship report, including documents/client/project, payments/invoice, compensation components, timesheet employees and parents without org_id. Assess composite `(org_id,parent_id)` foreign keys only after parent uniqueness and existing data are correct.
- [ ] Document per-stream FK enforcement requirements for the custom HTTP adapter before adding FKs. Adding PRAGMA to one closed pipeline does not configure future streams. Do not rebuild all tables solely for architectural consistency; use a separately reviewed expand/backfill/verify/contract migration where evidence justifies it.
- [ ] Exercise empty install, tip-28 upgrade, interrupted backfill/index creation, two migration processes and old API image against expanded schema. Take and restore an encrypted backup on a disposable target; reconcile counts and minor-unit sums.

**Gate:** One migration owner, reproducible recovery and verified restore; no destructive schema contraction in this release.

## Task 9 — Optional Cloudflare job transport (separate approval/release)

**Files:** new backend/app/job_outbox.py; events.py, worker.py, automation.py, migrations.py; optional cloudflare/jobs/wrangler.jsonc and src/index.ts.

**Interfaces:** Durable jobs `{version:1, job_id, org_id, kind, entity_id, correlation_id}` contain no financial/PII payload. Job kind allowlist initially includes only an existing notification-draft/detector task; no email sending or account purge. `job_outbox` has unique job_id, status, attempts, available_at, lease owner/expiry and completion marker.

- [ ] Use baseline CPU/network/job-backlog measurements to decide whether queues solve an actual problem. Recheck current Cloudflare limits/account entitlements; set quota/error alerts before routing work. No promise of indefinite zero cost.
- [ ] Insert job intent atomically with its business event; dispatcher publishes committed intents. Handle crash after publish/before marking dispatched by stable job_id dedupe, not claims of exactly-once transport.
- [ ] Cloudflare routes/queues only; Python pull consumer performs the allowlisted existing domain task. Cloudflare secrets grant queue access only; no Turso write token, OCI PAR or user JWT passed in messages. No public generic job endpoint.
- [ ] Acknowledge only after idempotent domain completion. Use bounded retry/backoff, dead-letter handling and expired-lease recovery; do not retry permanent permission/validation failures indefinitely.
- [ ] Preserve current notification approval semantics and worker database lease. One scheduler owns each task class; never run old polling detectors and a new queue scheduler concurrently without dedupe. Backups, purge and payroll stay on Python in this release.
- [ ] Verify duplicates, out-of-order jobs, malformed version, removed organization, stale actor access, quota exhaustion, consumer crash and poison messages. Stop publishing and drain/reconcile before reverting to polling; preserve pending jobs.

**Gate:** Measured benefit, no duplicate effects, clear fallback. Core release does not depend on this task. Private API/dashboard caching and storage-provider replacement are excluded; propose them separately after authorization/invalidation design.

## Task 10 — Acceptance and controlled rollout

- [ ] Run existing relevant backend suites from backend/ with `.venv/bin/python -m pytest` and keep full output. Protocol-sensitive integration uses only a throwaway `ROOK_TEST_LIBSQL_URL`; the existing harness can erase its target. Real Turso verification is an additional separate gate.
- [ ] Compare same-data financial totals, ledger rows, versions, events, metadata round-trips and cross-tenant denial outcomes before/after. No unresolved critical correctness/auth defects; missing new tests is an explicitly recorded acceptance limitation.
- [ ] Repeat Task 1 benchmarks with identical hardware/regions/data/concurrency. Suggested acceptance targets: no >10% median/p95 regression across three comparable runs; dashboard data round trips <=2; bounded page payloads; no index regressions on payment/project lookups. Treat noisy runs as inconclusive, not success. Set absolute latency budgets from baseline rather than inventing an SLA.
- [ ] Prepare reviewed migration SQL, old/new image hashes, schema compatibility matrix, backup/restore evidence, per-feature flags and rollback command/runbook. Obtain explicit production rollout approval for these artifacts.
- [ ] Apply expansion under one migration owner, deploy compatible backend, canary new reads and then clients, monitor conflicts/5xx/query count/p95/rows-read for a full representative work cycle. Stop rollout on integrity errors, cross-tenant results, unexplained balance mismatch or sustained regression. Operational conflict counts may increase as lost writes become visible; distinguish expected 409s from failures.
- [ ] Roll back application/read flags and pause queue consumers if needed. Leave compatible additive schema/indexes; drop only demonstrated problematic new indexes. Repair financial records through reviewed reconciliations, never a blind backup restore over subsequent valid work.
- [ ] Update ARCHITECTURE.md and docs/OPERATIONS.md with actual shipped behavior, measured results, remaining unbounded legacy endpoints and outstanding regression coverage. No claim that all best practices or all production performance issues are solved.

## Execution sequence and ownership

Order: 1 → 2 → 3; 4 can follow 1 independently; 5 and 6 follow 4; 7 follows the mutation/compatibility foundation; 8 accompanies each migration; 10 gates each core release. Task 9 is a separately approved optional release after core acceptance.

If the user selects multi-agent execution: one owner exclusively changes migrations/schema, one handles transport/UoW, and one handles read optimization/pagination, with the main agent integrating client adapters and evidence. Domain.py is shared: partition named functions or integrate patches serially. No two agents edit migration numbering or deploy at once. Do not dispatch agents just to write this plan.

## Rollout checklist / status

- [x] Source audit and disposable local EXPLAIN evidence recorded.
- [x] Proposed design and implementation plan written.
- [ ] User reviews scope and execution approach.
- [ ] Deployed state and disposable Turso target verified.
- [ ] Core correctness and index release accepted.
- [ ] Dashboard/page/metadata release accepted.
- [ ] Optional Cloudflare release justified and approved.
- [ ] Production release explicitly approved and measured.

No backend implementation or deployment has been performed by creation of this plan.
