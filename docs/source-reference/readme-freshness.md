# README freshness register

All statements about implemented behavior in the source-reference are derived
from code. Existing README files are navigation aids or historical context;
they are not used as evidence unless a claim has been independently checked in
current implementation. This is a path inventory, not a complete line-by-line
documentation review.

| README | Current audit treatment |
| --- | --- |
| [Repository README](../../README.md) | Read for orientation. Docker Compose confirms `env_file: ./backend/.env`, but the tracked example is `rust_api/.env.example` and no `backend/.env.example` is present. Quick-start and deployment commands have not been comprehensively reconciled. |
| [Frontend README](../../frontend/README.md) | Read. Its opening describes an earlier migration branch and says Flutter remains available; treat those statements as historical. Other setup, browser-baseline, and testing claims are not fully reconciled. Not used for functional claims. |
| [Rust API README](../../rust_api/README.md) | Read. Identifies current Rust layout and migration 71. Its route summary includes legacy shapes such as `/employee-financials` and `/payroll/runs`, unlike current registered `/employees/{employee_id}/...` and `/payroll-runs...` paths. Other commands/settings remain incompletely reconciled. |
| [Migration README](../migration/README.md) | Read. It explicitly documents a historical October 2026 Flutter-to-React proposal and a point-in-time audit. Historical context only. |
| [Domain README](../../frontend/src/domain/README.md) | Read. Money/draft details were checked selectively; its `DraftScope` summary omits the current optional `workflowSource`, which changes the draft key. Remaining sections and historical Dart/Python references are not treated as authoritative. |
| [Import-engine README](../../frontend/src/import-engine/README.md) | Read. Describes bounds and parser behavior; not yet fully reconciled against every parser, worker path and test. |
| [Document-engine README](../../frontend/src/document-engine/README.md) | Read. Rich rendering detail is substantial but not fully reconciled against current renderer, worker protocol, browser behavior and tests. The source-reference only states separately inspected claims. |
| [Integration snapshot README](../../frontend/e2e/integration.spec.ts-snapshots/README.md) | Read. Describes a specific visual test baseline and environment; evidence only for that named test run, not general product behavior. Current baseline provenance has not been rerun in this audit. |
| [Source-reference README](README.md) | Current index for this in-progress code-derived audit; does not assert complete coverage. |

The full API/UI process audit, existing-doc conflict review, deployment guide
reconciliation, and per-README corrective updates have not been completed.
No existing README was edited in this task.