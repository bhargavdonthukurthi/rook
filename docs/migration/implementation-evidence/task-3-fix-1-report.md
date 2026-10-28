# Task 3 fix round 1 — DONE

Fix commit:152260401bdadb6dd0906e7190d695a94cb8c4bf. Base:bd46fda55f6110ecce2fbedceb2da3ae2ea7bee4. Read task-3-review-1.md completely and applied receiving-code-review workflow. Both Important findings reproduced; the authorized minor malformed asset normalization is also fixed. No backend/schema/Flutter/dependency/provider changes or push. Controller docs are excluded from the frontend commit.

## Allocation bounds fix

Confirmed ExcelJS RowXform reads row/@r with parseInt and Worksheet._parseRows indexes by that number; Column.fromModel allocates a Column per col/@min,max range before parser post-load checks. New preflight-only XML/ZIP fixtures never invoke ExcelJS for malicious metadata. Initial RED:18/18 preflight cases accepted invalid metadata, mismatched cells, or excess metadata dimensions. Includes review reproductions row10001 with A1 and column max1000000000. Also probes billion-row/unsafe-integer/zero/negative/fraction/junk/empty row indices, malformed/out-of-order column ranges, row/cell mismatch and cells outside a row. Correct sparse metadata at1000rows/100columns is accepted.

Preflight now validates row/@r and col/@min,max as positive safe integer decimal attributes, within10000rows/100columns, with min<=max. Metadata contributes to per-sheet/cross-sheet extent cell bounds. Each c/@r must match its containing row. Nested rows fail explicitly. SAX validation runs during bounded actual inflation, before ExcelJS load. No changes to exported importer API or limits; valid source fixtures/cached formulas/merges/append remain green.

## Money layout fix

Review's valid boxed label `Retention withholding payable on completion` plus Number.MAX_SAFE_INTEGER USD previously produced a successful overlapping PDF; new test rejects this input with existing recoverable invalid-layout. Unboxed regular-font fitting versus bold-font drawing also reproduced successful overflow; independent Helvetica/HelveticaBold measurements provide a page width between the two metrics and now reject it.

Both boxed and unboxed summaries use the actual drawn bold font. Box width=min280/printable width,6pt padding on both sides,8pt gap; unboxed width=printable width with8pt gap. Fit validation precedes drawing. Excess content returns guidance to shorten the label or use a wider unboxed summary, never overlap. Actual Poppler bbox of a valid boxed Total/max-safe USD verifies label x=291.28, amount right=559.28 (6pt from box edge), and>=8pt separation. Initial RED:2/2 new renderer cases resolved when rejection was expected. Existing currency, merge, pagination and glyph-outline tests remain green.

## Dependency error normalization

Six independent malformed regular/bold font, PNG/JPEG logo, PDF letterhead and PDF merge-source probes reproduced raw decoder errors (including a thrown PNG string). RED6fail/10pass; GREEN16/16 renderer tests. Normalization wraps actual asynchronous embed/load/copy boundaries, preserving intentional DocumentEngineError instances. Existing error union is unchanged: malformed custom fonts/shaped images=>unsupported-text; branding image/PDF=>invalid-branding; merge source/overlay image=>invalid-layout. No global catch hides unrelated renderer programming errors. Renderer and importer READMEs document behavior; no exported interfaces/types added or removed.

## Verification

Runtime bundled Node24.19.0/pnpm11.25.0. Local PDF/Chromium tools ran with authorized sandbox escalation; no system packages installed.

- RED command: pnpm --dir frontend test src/import-engine/workbook-preflight.test.ts src/document-engine/renderer.test.ts =>20failed/8passed,2files,6.82s. Failures independently reproduce both Important findings without large ExcelJS allocation.
- Initial Important fix GREEN: pnpm --dir frontend test src/import-engine/workbook-preflight.test.ts src/import-engine/parser.test.ts src/document-engine/renderer.test.ts =>34/34passed,3files,6.92s.
- Minor RED: pnpm --dir frontend test src/document-engine/renderer.test.ts =>6failed/10passed,5.86s after separating all decoder boundaries (an earlier single loop also failed Unknown font format).
- Final amended covering tests: pnpm --dir frontend test src/import-engine/workbook-preflight.test.ts src/import-engine/parser.test.ts src/document-engine/renderer.test.ts =>40/40passed,3files,5.82s (18preflight/6parser/16renderer).
- pnpm --dir frontend build =>strict TypeScript/Vite passed. Initial JS543.32kB/gzip170.44; inherited chunk-size advisory remains.
- pnpm --dir frontend lint =>passed, zero warnings.
- pnpm --dir frontend exec vite build --config vite.engines.config.ts =>passed; worker973.75kB, lazy renderer1145.40kB/gzip511.19. Disclosed chunk-size advisory remains.
- SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome pnpm --dir frontend exec playwright test --config playwright.engines.config.ts =>2/2passed9.0s. Actual rebuilt worker still loads/imports XLSX/merges/cache and cancels; rebuilt renderer still produces native Arabic fallback PDF (Latin searchable, Arabic raster).
- git diff --check -- frontend =>passed. Scoped self-review checked preflight ordering, positive/safe integer semantics, source allocation paths, money actual font/box geometry and decoder error propagation. Full suite was not rerun unnecessarily; original237/237 baseline evidence remains in task-3-report.md.

Files: frontend/src/import-engine/{workbook-preflight.ts,workbook-preflight.test.ts,README.md}; frontend/src/document-engine/{renderer.ts,renderer.test.ts,README.md}. No fixture/font bytes changed. Existing six ExcelJS transitive deprecations, chunk advisories, raster Arabic/vector-search gate, oversized-group recovery and later template acceptance remain disclosed debt. Original durable PDF/PNG artifacts remain under .superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task3; current browser output refreshed frontend/test-results/engines/arabic-native.pdf/png.
