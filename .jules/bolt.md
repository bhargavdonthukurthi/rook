## 2024-10-04 - Invoice Summary Database Load
**Learning:** `get_invoice_summary` loads all invoices into memory to calculate stats, causing a performance issue (N+1-like issue but with in-memory calculation instead of db calculations).
**Action:** Move aggregate logic into a SQL query to offload processing to the database.

## 2024-06-05 - N+1 Object Deletion Optimization
**Learning:** Sequential async operations inside loops like `await object_storage.delete(key)` can introduce serious N+1 delays.
**Action:** Use `await asyncio.gather(*(coro(key) for key in keys), return_exceptions=True)` to execute asynchronous tasks concurrently, preserving error tolerance with `return_exceptions`.

## 2024-05-18 - Optimized Turso Queries to prevent N+1 Queries
**Learning:** Found N+1 sequential SQL query patterns on export and purge operations, causing multiple network roundtrips.
**Action:** Utilized `UNION ALL` for identical structural queries across tables and `await db.query_all` method on Turso pipeline for batching multiple separate statements in a single roundtrip to heavily improve performance.
## 2024-10-05 - Avoid N+1 database queries using bulk fetching
**Learning:** Found N+1 database queries happening inside a large business logic function (`calculate_payroll_run`), querying compensations, timesheets, and various financial records per employee in a loop.
**Action:** Always fetch data for all entities involved in a bulk operation beforehand and index it in memory in a dictionary to avoid iterative roundtrips.

## 2024-10-07 - Bulk Fetching Employee Compensations Components
**Learning:** Listing multiple compensations via `list_compensations` executed an N+1 query loop for compensation components since it individually invoked `_shape_compensation`, which sequentially queried for components using `await db.query(...)` if they weren't provided.
**Action:** Always fetch nested or related entities for a collection using an `IN` clause (e.g., `await db.query(f"SELECT ... IN ({placeholders})")`), map them into a dictionary grouped by the parent ID, and pass the data down to shaping functions to prevent iterative roundtrips.

## 2024-10-08 - N+1 Sequential Async Execution in Summary Functions
**Learning:** Found N+1 sequential async execution happening inside `portfolio_profitability_summary` where `await project_profitability(db, org_id, int(p["id"]))` was called iteratively in a `for` loop, causing a sequential network roundtrip per project.
**Action:** Always fetch derived/calculated data across an array concurrently using `asyncio.gather(*(func(args) for x in list))` to execute async I/O concurrently and map results using `zip()`.

## 2024-10-25 - Bulk Fetching Timesheets in Bulk Operations
**Learning:** Found N+1 database queries happening inside timesheet lifecycle functions (`submit_timesheets`, `approve_timesheets`, `reject_timesheets`, `lock_timesheets`) iterating through `timesheet_ids` and calling `await verify_child` for each. This causes sequential network roundtrips per timesheet.
**Action:** Replace sequential `await verify_child` calls with a single bulk fetch query (`SELECT * FROM timesheets WHERE org_id = ? AND id IN (...)`) mapped to a memory dictionary. Also, include an early return if the list of ids is empty to avoid crashing the SQL syntax.
