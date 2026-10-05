## 2024-10-04 - Invoice Summary Database Load
**Learning:** `get_invoice_summary` loads all invoices into memory to calculate stats, causing a performance issue (N+1-like issue but with in-memory calculation instead of db calculations).
**Action:** Move aggregate logic into a SQL query to offload processing to the database.

## 2026-10-05 - Testing Improvements
**Learning:** Added test coverage for session role authorization checking the Session static properties.
**Action:** Remember to mock or set static properties directly when testing singleton/static classes in Dart.

## 2024-05-18 - Optimized Turso Queries to prevent N+1 Queries
**Learning:** Found N+1 sequential SQL query patterns on export and purge operations, causing multiple network roundtrips.
**Action:** Utilized `UNION ALL` for identical structural queries across tables and `await db.query_all` method on Turso pipeline for batching multiple separate statements in a single roundtrip to heavily improve performance.
