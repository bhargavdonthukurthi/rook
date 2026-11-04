# Turso queries and JSON metadata audit

Read-only application/schema review, 28 October 2026. No backend changes, production queries, deployments or database migrations performed. Earlier unfinished table-editor work remains separate in the working tree.

## Scope and evidence

Inspected backend transport, lifespan, migrations, Pydantic models, UnitOfWork, document/payment/list/dashboard queries, compensation and payroll fetches. Applied the existing migrations only to disposable in-memory SQLite 3.45.1 using the repository adapter, then ran EXPLAIN QUERY PLAN before and after candidate indexes. This establishes query-plan gaps in the migration-defined schema, not production latency or the deployed Turso version/index inventory. No test files or suites were written/run.

## Findings in priority order

1. **Ordinary write atomicity defaults off.** `settings.py:19` defaults `turso_transactional_batches=False`. `events.py:184` executes each UnitOfWork step and event separately on the default path, adding remote round trips and permitting partial writes. Some payroll flows force atomic batches already. Payment recording (`domain.py:2423`) checks balance in separate reads then writes payment and invoice balance; transactions alone do not solve every concurrent read/modify/write race. Verify the deployed flag, exercise the existing transaction-verification script in a disposable Turso database, then enforce atomic guarded financial writes. Do not just flip a production flag during this audit.

2. **Missing indexes cause scans/sorts.** The migrated schema has no indexes on invoice_payments, project_expenses or project_milestones. Documents have `(org_id,kind)` and `(org_id,currency)`, clients only `(org_id)`; these do not satisfy their created_at/id ordering. Local observations:

| Query | Current plan | Candidate plan |
| --- | --- | --- |
| Payment SUM by org/invoice | SCAN invoice_payments | SEARCH USING COVERING INDEX `(org_id,invoice_id,amount_minor)` |
| Documents by org/kind ordered newest | org/kind index + TEMP B-TREE | SEARCH `(org_id,kind,created_at DESC,id DESC)`; no temporary sort |
| Expenses by project ordered newest | SCAN + TEMP B-TREE | SEARCH `(project_id,date_logged DESC,id DESC)` |
| Milestones by project | SCAN | SEARCH `(project_id,id)` |
| Clients by org ordered newest | org index + TEMP B-TREE | SEARCH `(org_id,created_at DESC,id DESC)`; no temporary sort |

These are candidate designs, not approved migrations. Child expense/milestone tables have project_id rather than org_id; their tenant boundary is the verified parent. Do not invent an org_id index on a nonexistent column. Consider an additive tenant-column migration separately if required. Also evaluate `(org_id,created_at DESC,id DESC)` for recent documents, and project client filters using representative data. Avoid adding every possible index: writes and storage have costs.

3. **Unbounded lists and wide payloads.** `list_documents:2398`, `list_clients:1729`, `list_projects:1758`, `list_timesheets:3426` return unbounded results and generally SELECT *. Document lists therefore transfer items_json/meta_json and other detail fields. Add backward-compatible server filtering, bounded keyset pagination using stable date/id ordering, and explicit summary projections; retain a separate export path. Coordinate React and Flutter consumers rather than silently changing array contracts.

4. **Dashboard unnecessary global work and round trips.** `domain.py:2870` performs multiple sequential calls (eight including currency lookup) although `query_all()` exists for grouped consistent reads. Its expense aggregate subquery groups all project_expenses before joining the organization's projects. Restrict the aggregate to the organization's project IDs before grouping and validate its plan. Restrict projections and upcoming-retention bounds. Preserve currency separation: legacy REAL aggregates also coexist with newer per-currency minor-unit aggregates, so any consolidation needs financial parity validation.

5. **JSON is text, not a schema-enforced native JSON column.** Migration 9 adds `meta_json TEXT NOT NULL DEFAULT '{}'`. In the final migrated schema there are no json_valid/json_type table constraints and no generated columns. `schemas.py:18` declares `dict[str, Any]` and a 16 KiB compact-serialization cap. Actual Pydantic JSON Schema for this property is `{"additionalProperties":true,"title":"Meta Json","type":"object"}`. Top-level API extra fields are forbidden, but metadata keys/values intentionally remain open; some recognized fields have domain validation. This is an extensibility envelope, not comprehensive typed metadata validation. TEXT JSON is appropriate for the current libSQL/SQLite model; renaming its declared type JSON does not create PostgreSQL-style JSON semantics.

   Recommended: keep the extensible envelope, validate recognized namespaced metadata with versioned Pydantic submodels, permit unknown extension keys deliberately, use JSON-safe values/finite numbers, and enforce the byte cap on the exact serialized bytes stored. For new/rebuilt tables add syntax/object/byte constraints after auditing existing rows, e.g. a CASE-guarded json_valid/json_type check and `length(CAST(meta_json AS BLOB)) <= 16384`. Existing stored values and direct writers need an explicit compatibility/backfill plan. Database syntax checks do not replace semantic schema validation.

6. **Concurrency check is not atomic compare-and-set.** `domain.py:2199` compares expected_updated_at after reading, but the document UPDATE at 2257 predicates only org/id. Another update can land between those operations. Use an update predicate including an expected version and check affected_rows; prefer a monotonically incrementing integer version over second-resolution timestamps. Return 409 and keep audit events conditional on the write succeeding.

7. **Database relationship enforcement is application-only in the reviewed schema.** No migrated table DDL contains REFERENCES. Tenant checks/verify_child exist, but this is not equivalent to database FK enforcement. Evaluate composite tenant/parent constraints through additive migrations after orphan-data checks; do not assume `PRAGMA foreign_keys=ON` alone adds missing constraints, or that state survives separate HTTP pipeline streams.

## Already useful foundations

- Parameterized SQL and async pooled httpx client reused for app lifespan; database credentials remain on the backend.
- Tenant-leading indexes on many workforce/contract tables; domain parent verification.
- Native integer minor-unit columns for core financial state and explicit currency handling in newer paths.
- Conditional Hrana atomic batches and consistent read batches already implemented.
- Bulk compensation/component and payroll data fetches avoid several N+1 patterns. Not all code is naive per-row querying.
- Pydantic request models, known enums, custom-table models and a metadata size bound.

## Recommended implementation order

1. Capture deployed index/schema/version/transaction flag and per-endpoint query counts without exposing credentials; establish realistic dataset and p50/p95/rows-read baselines.
2. Correct transaction/concurrent-write guards for money and audited mutations.
3. Add measured lookup/order indexes using a new reversible migration; repeat plans against populated disposable Turso data.
4. Scope/batch dashboard reads; add query duration/rows-returned/request-count telemetry to the database adapter (HTTP timing alone cannot explain query costs).
5. Introduce compatible list pagination/projections and bounded filters.
6. Add versioned recognized metadata schemas and storage validation; add expression/generated-column indexes only for demonstrated JSON filter paths. No unconditional JSONB, embedded-replica or ORM migration is justified by this audit.

## Primary references

- [SQLite JSON functions and storage](https://www.sqlite.org/json1.html): JSON TEXT/JSONB behavior, validation and compatibility.
- [SQLite generated columns](https://www.sqlite.org/gencol.html): capabilities and ALTER limitations.
- [Turso query-plan/index guidance](https://turso.tech/blog/tips-for-maximizing-your-turso-billing-allowances-48a0fca163e9): scanned rows can exceed returned rows; index costs and EXPLAIN.
- [Turso batching guidance](https://turso.tech/blog/batches-in-sqlite-838e0961): network round trips and batches. Distinguish pipeline batching from explicit transactional guarantees in our custom adapter.

No claim of production performance improvement or complete security/tenant-isolation validation is made.
