---
name: database-architect
description: Database architecture and data modeling skill. Enforces hybrid relational-JSON schemas (SQLite/Turso generated columns), multi-tenant indexing strategies, zero-downtime expand-contract migrations, and optimistic concurrency control.
---

# Database Architect Skill

Specialized architectural guidance for modern relational and hybrid SQL+JSON data platforms (Turso libSQL, SQLite, PostgreSQL).

---

## 1. Hybrid Relational-JSON Data Modeling

### The Strict Core vs. Flexible Envelope Rule
* **Core Relational Attributes**: Keys, foreign relations, universal lifecycle states, and financial amounts that participate in SQL aggregate calculations (`SUM`, `AVG`, `MIN`, `MAX`) must be stored in typed, native columns (`INTEGER`, `REAL`, `TEXT`).
* **Open Metadata Envelope (`meta_json`)**: Industry-specific fields, third-party webhook payloads, and AI extraction tags belong in an extensible `TEXT` / `JSONB` column named `meta_json`.

### Indexing JSON Attributes via Generated Columns
When a field inside `meta_json` becomes a frequent filter or join target, promote it to a **Virtual Generated Column** with an index:

```sql
-- 1. Add virtual column extracting JSON path without duplicating on-disk storage
ALTER TABLE documents 
ADD COLUMN po_number TEXT GENERATED ALWAYS AS (json_extract(meta_json, '$.po_number')) VIRTUAL;

-- 2. Create multi-tenant composite index
CREATE INDEX idx_documents_po_number ON documents(org_id, po_number);
```

---

## 2. Multi-Tenant Indexing Hierarchy

In a shared-database multi-tenant system, **every index must be tenant-aware**:

1. **The Golden Rule**: The tenant key (`org_id`) must almost always be the **leading column** in compound indexes:
   * Good: `CREATE INDEX idx_invoices_lookup ON documents(org_id, status, created_at);`
   * Bad: `CREATE INDEX idx_invoices_status ON documents(status);`
2. **Equality Before Range**:
   * Order composite index columns: `(Tenant Key, Equality Filter, Range Filter / Sort Column)`.
   * Example query: `WHERE org_id = 4 AND status = 'unpaid' ORDER BY created_at DESC;`
   * Optimal index: `CREATE INDEX idx_docs_filter_sort ON documents(org_id, status, created_at DESC);`
3. **Covering Indexes**:
   * For ultra-high-frequency dashboard KPIs, construct covering indexes so queries never touch disk table rows:
     ```sql
     CREATE INDEX idx_invoice_kpis ON documents(org_id, status, total, balance_due);
     ```

---

## 3. Zero-Downtime Migration Pattern (Expand-Contract)

Never execute destructive DDL (e.g. dropping columns or renaming columns) in a single deployment:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        EXPAND-CONTRACT PATTERN                         │
├────────────────────┬────────────────────┬──────────────────────────────┤
│ 1. EXPAND (Deploy) │ 2. MIGRATE (Async) │ 3. CONTRACT (Final Deploy)   │
├────────────────────┼────────────────────┼──────────────────────────────┤
│ • Add new column   │ • Backfill data    │ • Remove deprecated column   │
│ • App writes both  │   from old column  │   from app code              │
│   old & new        │   to new column    │ • Drop deprecated column     │
│ • App reads old    │ • Verify parity    │   via safe migration         │
└────────────────────┴────────────────────┴──────────────────────────────┘
```

* Always use `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN` in transactional migration scripts.
* Test all migration scripts against both empty databases and existing populated production databases.

---

## 4. Concurrency Control & Optimistic Locking

To prevent "lost updates" when two users (or an AI agent and a human user) edit an invoice or project simultaneously:
1. Every primary record maintains `updated_at` (or integer `version`).
2. Updates must include the previous timestamp in the `WHERE` clause:
   ```sql
   UPDATE documents 
   SET status = 'paid', balance_due = 0, updated_at = datetime('now')
   WHERE id = :id AND org_id = :org_id AND updated_at = :expected_updated_at;
   ```
3. If `rows_affected == 0`, throw `409 Conflict: The document was modified by another session. Please refresh and review before saving.`

---

## 5. Event Store Architecture

The `events` table serves as the immutable audit log and domain event bus:

```sql
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_by_user_id INTEGER,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_lookup 
ON events(org_id, event_type, created_at DESC);
```

* **Append-Only**: No updates or deletes are ever permitted on `events`.
* **Idempotent Consumers**: Webhooks and AI event processors track the last processed `id` to ensure exactly-once semantics.
