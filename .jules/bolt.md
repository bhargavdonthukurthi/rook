## 2024-10-25 - Bulk Fetching in Timesheet Operations
**Learning:** Found an N+1 query pattern in batch timesheet operations (`submit_timesheets`, `approve_timesheets`, etc.) where `await verify_child` was called sequentially in a loop.
**Action:** Replace `verify_child` loops with a single bulk fetch using an `IN` clause, storing results in an in-memory dictionary for O(1) lookups inside the loop. Raise a 404 error if an item is not found to preserve the original behavior of `verify_child`.
