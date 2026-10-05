## 2024-10-04 - Invoice Summary Database Load
**Learning:** `get_invoice_summary` loads all invoices into memory to calculate stats, causing a performance issue (N+1-like issue but with in-memory calculation instead of db calculations).
**Action:** Move aggregate logic into a SQL query to offload processing to the database.
## 2024-06-05 - N+1 Object Deletion Optimization
**Learning:** Sequential async operations inside loops like `await object_storage.delete(key)` can introduce serious N+1 delays.
**Action:** Use `await asyncio.gather(*(coro(key) for key in keys), return_exceptions=True)` to execute asynchronous tasks concurrently, preserving error tolerance with `return_exceptions`.
