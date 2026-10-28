### Spec Compliance

- ❌ Issues found: the promised pre-allocation XLSX bounds are incomplete (`frontend/src/import-engine/workbook-preflight.ts:34`), and boxed PDF money summaries can overlap their label and amount (`frontend/src/document-engine/renderer.ts:517`). Both need correction before this engine task is approved.
- ✅ The diff covers the requested domain, draft, worker-import and lazy-PDF interfaces without changing Flutter, backend contracts, schema, deployment or external services. Currency exponents/rounding/order have shared-fixture coverage (`frontend/src/domain/money.test.ts:15`); date-only validation is explicit (`frontend/src/domain/dates.ts:4`); draft access is identity guarded and scoped in both key and envelope (`frontend/src/domain/draft-store.ts:44`).
- ⚠️ Cannot verify from diff: the chronology/full source-reading and RED runs recorded in `task-3-report.md`; controller should retain its original TDD/ledger evidence. The report gives final test/build/lint/browser results; I did not rerun those suites. Runtime/provider/storage/performance acceptance remains pending, as required.
- ⚠️ Cannot verify from diff: the claimed manual Arabic appearance inspection. The browser test produces a real PDF and verifies that shaped Arabic is raster-only (`frontend/e2e/engines.spec.ts:41`), but does not assert connected glyphs visually. The disclosed vector/search/mixed-script and oversized-group limitations remain explicit migration gates (`frontend/src/document-engine/README.md:11`), rather than unsupported parity claims.

### Strengths

- Exact percentage/sum arithmetic uses BigInt, finite/safe-integer guards and source half-away epsilon; formatting uses the domain exponent rather than Intl's alternate scale (`frontend/src/domain/money.ts:73`, `:90`, `:130`, `:161`). The copied fixture's SHA256 exactly matches the unchanged source fixture.
- Recovery checks user/org/kind/document identity and server base version, returns stale/corrupt/unavailable states, and tolerates storage failures (`frontend/src/domain/draft-store.ts:59`, `:83`, `:110`).
- Worker ownership, byte copying, abort listener removal and termination are localized (`frontend/src/import-engine/index.ts:28`, `:55`). Imports preserve cached formulas and explicit rectangular merge markers, while append rejects automatic-amount tables (`frontend/src/import-engine/parser.test.ts:83`, `frontend/src/import-engine/table-import.ts:91`).
- PDF rendering is lazy (`frontend/src/document-engine/index.ts:13`); merge rectangles and chained vertical groups are explicit (`frontend/src/document-engine/table-layout.ts:176`, `:219`). Real-PDF tests cover extraction, unequal-height merge geometry, repeated headers/pages, vector letterhead and actual font outlines (`frontend/src/document-engine/renderer.test.ts:68`, `:95`, `:198`). Business summary visibility stays a template responsibility instead of inventing financial rows.

### Issues

#### Critical (Must Fix)

- None found.

#### Important (Should Fix)

1. **Validate allocation-driving row/column metadata before ExcelJS load.** `frontend/src/import-engine/workbook-preflight.ts:34` checks only `c/@r` and merge endpoints; `row/@r` and `col/@min,max` are ignored. A tiny workbook containing `<cols><col min="1" max="1000000000" width="10"/></cols>` passes this preflight. ExcelJS constructs one `Column` per index in `frontend/node_modules/exceljs/lib/doc/column.js:309` and `:312` while setting the worksheet model (`frontend/node_modules/exceljs/lib/doc/worksheet.js:905`), before the post-load `checkSize` at `frontend/src/import-engine/parser.ts:72` can run. This can exhaust browser memory despite the 10/40MiB archive bounds. Similarly, `<row r="10001">` containing `c r="A1"` passes preflight even though ExcelJS indexes rows using the row number (`frontend/node_modules/exceljs/lib/xlsx/xform/sheet/row-xform.js:75`, `frontend/node_modules/exceljs/lib/doc/worksheet.js:890`). Bound and validate these integer attributes/ranges and row-cell consistency before allocation; add regression cases that reject both paths without invoking the large allocation.

   Focused check run: generated a one-cell ExcelJS workbook, unzipped it with fflate, independently patched its sheet XML with (a) row `r=10001`, and (b) the above billion-column range, then called `preflightWorkbook(zipSync(files))` in memory. Actual output: `row-index-before-allocation: ACCEPTED`; `column-range-before-allocation: ACCEPTED`. The billion-column workbook was deliberately not loaded by ExcelJS. The source allocation loops establish the impact.

2. **Measure money summaries against the actual box and drawn font.** `frontend/src/document-engine/renderer.ts:517` checks label-plus-amount against the entire printable page width, even when `boxed` constrains the row to `min(280, available)` at `:506`. It also measures regular text while drawing both values bold at `:523` and `:529`. A valid long label therefore overlaps a valid amount rather than returning the documented recoverable layout error. Allocate a label/amount region within the box, include padding/gap and bold widths, and wrap or reject content that cannot fit. Use the same drawn-font measurement for unboxed summaries.

   Focused real-render check run: default A4/Helvetica spec, branding `{orgId:1,name:'Tenant'}`, one boxed USD money block with label `Retention withholding payable on completion` and `minor=Number.MAX_SAFE_INTEGER`. Captured `PDFPage.drawText` geometry during successful in-memory rendering: label x=291.28, right=506.82; amount x=456.86, right=565.28; both baseline y=743.89. The label and amount overlap by **49.96pt**. Existing currency tests verify extraction but do not cover this layout.

#### Minor (Nice to Have)

- `frontend/src/document-engine/renderer.ts:97`: custom-font and branding-image/PDF decoding errors propagate directly from pdf-lib/fontkit, whereas the README advertises recoverable `DocumentEngineError` codes. Normalize malformed font/asset failures at these boundaries so consumers can consistently present retry/edit guidance; this is distinct from the explicit layout errors already handled.
- `frontend/package.json:36`, `frontend/src/import-engine/README.md:5`: ExcelJS introduces disclosed deprecated transitive dependencies. The report also records worker/renderer chunk-size advisories. Keep these as explicit dependency/performance debt and preserve the pending performance gate; their disclosure is good, but the validation output is not warning-free.

### Assessment

**Task quality:** Needs fixes.

**Reasoning:** The domain separation, fixture fidelity, scoped drafts and real-PDF evidence are substantial strengths. The two demonstrated defects undermine the promised bounded importer and readable money export, so Task 3 should be reviewed again after a focused fix round.

### Checks and review boundaries

- Reviewed the supplied immutable diff in manageable sections; no git commands, subagents, broad repository crawl, suite reruns or source mutations. Only this report was written. Focused probes loaded the actual TypeScript modules through in-memory transpilation and emitted no artifacts.
- Named unchanged-source check — monetary fidelity: read `lib/utils/money.dart:1` and `lib/models/models.dart:208` to confirm epsilon/half-away order, per-row rounding and exact table summation. The source-specific loan distinction remains documented and is not replaced by this task.
- Named unchanged-source check — item serialization contract: inspected `lib/models/models.dart:2170` and `:2330`; `itemsJson` intentionally uses camelCase `unitPrice`, while draft serialization uses `unit_price`. The implementation follows that distinction (`frontend/src/domain/document.ts:111`, `:159`); no serialization finding.
- Named unchanged-source check — unsafe allocation: inspected only the ExcelJS row/column xforms and worksheet/column model allocation paths cited in Important issue 1. Both focused preflight probes completed successfully with the acceptance outputs above.
- Named unchanged-source check — merge placement: inspected `lib/services/pdf_service.dart:1745` for source vertical-span/centering behavior; the task's geometry tests and explicit oversized-group limitation support its engine-level feasibility evidence, without establishing whole-template parity.
- Fixture-integrity command: `sha256sum test/fixtures/money_cases.json frontend/src/test/fixtures/money_cases.json` returned `ee33d9694096e1c85b8df5be401a2a267c17de4c2ff083638ccbddda53c39684` for both.
- Focused PDF probe completed with a real 1182-byte PDF and the overlap geometry in Important issue 2. No package-wide verification was repeated.
