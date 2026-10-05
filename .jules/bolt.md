## 2024-10-04 - Invoice Summary Database Load
**Learning:** `get_invoice_summary` loads all invoices into memory to calculate stats, causing a performance issue (N+1-like issue but with in-memory calculation instead of db calculations).
**Action:** Move aggregate logic into a SQL query to offload processing to the database.
## 2026-10-05 - Testing Improvements
**Learning:** Added test coverage for session role authorization checking the Session static properties.
**Action:** Remember to mock or set static properties directly when testing singleton/static classes in Dart.
