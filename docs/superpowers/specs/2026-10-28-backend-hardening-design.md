# SoloHQ backend correctness, Turso efficiency and metadata design

Status: proposed for review, 28 October 2026. This document authorizes no implementation, production writes or deployment.

## Outcome

Preserve existing financial behavior, tenant access, Flutter/React compatibility and storage while making database writes reliable, lists bounded for new clients, dashboard reads efficient, and recognized metadata predictable. Use the existing FastAPI, Turso/libSQL and OCI stack. Cloudflare is an optional supporting layer after the core is correct.

Evidence: [backend audit](../../migration/implementation-evidence/backend-turso-json-audit-2026-10-28.md). Its local SQLite plans prove migration-defined gaps, not deployed Turso performance. Current migration tip is 28; future migration numbers must be rebased against the actual tip.

## Recommended approach and alternatives

1. **Recommended: incremental corrections in the existing architecture.** Small additive migrations, guarded atomic mutations, shared validation, compatible page endpoints and measured indexes. Keep production backend ownership in Python.
2. Worker-first rewrite: deferred. Moving SQL to edge handlers would duplicate authorization and financial rules and leave inefficient queries unchanged.
3. Database/ORM replacement: deferred. No measured requirement justifies changing Turso or introducing an ORM for these fixes.

## Mandatory behavior

- Organization authorization and module checks run before database results or cached data are exposed. Backend checks remain authoritative.
- Core IDs, tenant/parent relationships, statuses, currency codes and minor-unit monetary state remain native relational fields. Do not move them into metadata.
- A logical financial mutation, balance update and corresponding audit event commit together or not at all. Lost-update guards are checked by SQL, not just Python pre-reads.
- Payment operations cannot overpay an invoice under concurrent requests. Idempotent replay cannot recreate an already committed financial mutation after a crash.
- Successful events describe successful mutations exactly once per operation; no external notification sending is introduced.
- Existing API arrays, financial response fields and unknown metadata continue working until clients explicitly adopt replacements.
- Keep JSON TEXT storage. Validate recognized metadata keys while preserving unknown namespaced extension keys. No blanket JSONB conversion.
- Exact stored metadata bytes are valid UTF-8 JSON objects and at most 16,384 bytes. Reject non-finite numbers. Validate before mutation rather than coercing incorrect business values.
- New list APIs return at most 200 rows; default 50. Stable ordering includes a unique tie-breaker. Every page reauthorizes tenant/role/scope.
- Do not add shared caching to the first release. Correct queries and measure first.
- Preserve Flutter and existing backend contracts, object storage paths and encryption. No production database modification/cutover without explicit approval.
- Standing request: do not write new tests. The plan specifies existing-suite runs and reproducible manual/disposable verification instead. Missing regression coverage must be reported, never represented as passing coverage.

## Delivery boundaries

Core release A: observability/baseline, explicit atomic units of work, financial SQL guards and index migration.

Core release B: dashboard read batching, bounded list APIs and adapters, typed recognized metadata plus safe database validation, migration reliability and relationship integrity assessment.

Optional release C: durable job outbox and Cloudflare queue transport for one existing background task class, only if baseline measurements show operational benefit. Python executes domain jobs; Workers do not hold Turso write credentials or contain payroll/payment logic. Existing worker lease remains until deliberate cutover. Asset caching can be evaluated independently.

## Rollout gates

Use a disposable Turso branch/database and a second isolated tenant. Never use integration harnesses against a real account: they can wipe data. Verify transaction protocol, race outcomes, migration reruns and restore before production. Capture counts, balances, event counts and JSON compatibility, not just HTTP success codes. Demonstrate non-regression on representative datasets, then obtain production approval for the exact migration/release artifact. Rollbacks retain additive columns/indexes when safe; disable new read routes/consumers and restore previous application image. Do not restore an old backup over new valid payments as a routine rollback.

## Acceptance

No partial financial writes or overpayments in the documented failure/concurrency exercises; no duplicate financial effects on retry; migrated tables and pages remain tenant isolated; plan-verified lookup queries use appropriate indexes; no unbounded new page APIs; known metadata is validated and unknown extensions round-trip; export and restore preserve values; before/after query counts, response sizes and p50/p95 latency recorded under equivalent conditions. Production speed improvements are claimed only after measurements.

## References

- [SQLite JSON](https://www.sqlite.org/json1.html), [generated columns](https://www.sqlite.org/gencol.html).
- [Turso indexes and query plans](https://turso.tech/blog/tips-for-maximizing-your-turso-billing-allowances-48a0fca163e9), [batching](https://turso.tech/blog/batches-in-sqlite-838e0961).
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Queues limits](https://developers.cloudflare.com/queues/platform/limits/). Recheck account entitlements, pricing and limits before optional rollout.
