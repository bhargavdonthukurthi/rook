# Task 3 report — DONE_WITH_CONCERNS

Implemented money, validated document/table/draft contracts, bounded spreadsheet worker and lazy PDF engine. No business feature screens, backend/schema/Flutter changes, production mock, deployment or provider writes. Commit:bd46fda; Base:79b756d9d26d7c507086af02b60522e5c162a915; branch codex/solohq-react-migration. Controller documentation and visual artifacts are intentionally excluded from the frontend commit.

## Source fidelity and scope

Read relevant Dart/Python money implementations, the unchanged shared fixtures/maps, CustomTable/Document/Quote/Invoice serialization and draft handling, spreadsheet parser/import/clipboard sources and tests, table layout and PdfService generation paths, root/frontend instructions and approved design. All144 source fixture cases pass; source/copy SHA256 ee33d9694096e1c85b8df5be401a2a267c17de4c2ff083638ccbddda53c39684. Fixtures/maps live only under src/test/fixtures. Epsilon1e-9, half-away rounding, percentage order and BigInt arithmetic are retained, with safe-integer guards. Explicit0/2/3 currency exponents (unknown ISO default2) also drive shared MoneyText, avoiding Intl exponent disagreements. Backend loan installment calculation differs: Python floor for zero-rate/ties-even amortization versus Dart informational preview; do not replace saved loan math with document money helpers.

CustomTable retains serialization/defaults, widths/heights/typography/orientation, explicit merge markers, headers, clipboard grammar, qty/rate-derived amounts and exact subtotals. Imports keep amount cells authoritative and reject unsafe auto-amount append; append checks label/order/count and preserves sizing where valid. DateOnly accepts actual Gregorian YYYY-MM-DD only. Document drafts preserve editable fields, preferences, metaJson and quote/invoice defaults; saved server totals remain authoritative. Source enum fallback behavior is retained. PDF money display uses domain exponents, intentionally improving Flutter's hardcoded two-decimal PDF presentation.

## Consumer contracts

- domain/money.ts: normalizeCurrency/currencyExponent/exponentForCurrency/toMinor/fromMinor/pctMilli/percentOf/lineTotalMinor/computeBreakdown/sumMinor/safeMinor/formatMoney/decimalMoney. domain/document.ts: documentDraft, draftToJson/draftFromJson, itemsJson, documentBreakdown and SavedDocumentMoney. dates.ts: branded DateOnly/dateOnly/dateOnlySchema.
- domain/draft-store.ts: new DraftStore(storage,{userId,orgId,kind,documentId},isCurrent). Identity guard required. save(draft,baseUpdatedAt,now?) and clear() return booleans nonfatally. load(serverUpdatedAt) returns ready/stale with entry or missing/corrupt/unavailable/inactive. Key and envelope both include the full scope. Stale requires review; no legacy Flutter keys are read or deleted. A storage failure never blocks server save; no global stored draft disclosure.
- import-engine/index.ts: parseSpreadsheetWorker(name,bytes,{signal}) => Promise<SpreadsheetSheets>; output sheet-name map to rectangular string rows. Owns one worker/job, copied transferable bytes, termination on completion/error/abort. buildCustomTable({rawRows,firstRowIsHeader,label?,existingTable?,appendOnly?}) and detectColumns are lightweight exports. Do not statically import parser.ts in route/bootstrap.
- document-engine/index.ts: renderPdf(PdfDocumentSpec) and mergePdfs(Uint8Array[]) => Promise<Blob>, MIME application/pdf, lazy dynamic renderer import. Spec owns orgId/title/reference/branding/ordered PdfBlock primitives/fonts/page/overlays/shaper. Branding is same-org authenticated bytes, never a remote URL or cross-tenant fallback. Text/table/money/page-break primitives preserve ordered content. Templates Tasks5/9 decide summaries and source visibility flags; renderer does not invent financial rows. PNG/JPEG/PDF-selected-page letterhead repeats across pages; mergePdfs copies every page in order. Normalized overlays use page index/all/last. README/types document production contracts; consumers need no test-harness import.
- PdfTextShaper.measure(text,size,bold):number and async rasterize(text,size,bold,color) => {image,width,height,baselineFromTop,offsetX}. createBrowserTextShaper(notoBytes) is a production browser adapter with dispose(), caller-owned identity lifecycle. Styling is explicit even when regular/bold font references alias.

## Dependencies, bounds and lazy compatibility

Pinned exact registry versions after primary docs/license checks: ExcelJS4.4.0 MIT, fflate0.8.3 MIT, saxes6.0.0 ISC, pdf-lib1.17.1 MIT, @pdf-lib/fontkit1.1.1 MIT. Primary sources: https://github.com/exceljs/exceljs ; https://github.com/101arrowz/fflate ; https://github.com/lddubeau/saxes ; https://pdf-lib.js.org/docs/api/classes/pdfdocument ; https://github.com/Hopding/fontkit . No arbitrary unsupported xlsx package, no new install hooks/allowBuilds. Existing esbuild allowance is unchanged.

XLSX preflight bounds actual streaming inflate output to40MiB (metadata is not trusted), input10MiB,10000rows,100columns,100000cells across sheets; validates coordinates, merge bounds, formula saved values and error cells before ExcelJS sparse allocation. Formula evaluator intentionally absent; saved values preserved including empty strings. Dates/rich text/booleans/numeric exponent expansion and rectangular merges are tested. CSV keeps quoted newlines/escaping/BOM/delimiter behavior, semicolon decimal commas and rejects reserved literal << or ^^. Streaming fflate failures are captured outside its callbacks because direct throws are swallowed by the library.

Actual built Chromium worker loads ExcelJS successfully with no page errors, imports XLSX merged/cached cells, aborts requests and rejects reserved marker input. Unit fixtures also exercise oversized dimensions and actual inflated ZIP limits. Production initial JS contains no PDFDocument/ExcelJS/SaxesParser/customFontSubset markers. Dedicated engine build emits worker973.12kB and lazy renderer1144.75kB (gzip510.99); test harness90.88kB. Initial application543.32kB (gzip170.44) has inherited >500kB warning; isolated engine chunks also warn. No performance acceptance claim.

ExcelJS transitive deprecation debt: fstream1.0.12, glob7.2.3, inflight1.0.6, lodash.isequal4.5.0, rimraf2.7.1, uuid8.3.2. Existing ESLint10/jsx-a11y peer mismatch is inherited. No unrelated dependency replacement attempted.

## PDF evidence and limitations

Real PDFs are parsed by Poppler pdftotext (-layout and -bbox-layout), loaded by pdf-lib and rasterized by pdftoppm. Fixtures cover tenant branding, JPY0/KWD3/USDnegative money, horizontal/vertical/rectangular merged cells with unequal heights,70rows/multipage/repeated headers/last row/footer, selectable vector PDF letterhead and all-pages PDF concatenation, table heading/orientation, explicit recoverable errors. Normal cells are centered vertically; noncentered vertical merges are top aligned; centered merged groups center both axes. Qty center is independently derived324.404pt from page width/column proportions. Unequal30/90pt rows imply60pt normal baseline delta and45pt centered-anchor delta: early test assumptions were corrected against measured source alignment, then rendering fixed to match it.

Inter variable-font subsetting produced invisible first-I glyph outlines while text extraction still reported INVOICE. A PGM pixel regression measured0 dark pixels in the glyph region RED; full font embedding produces >5 dark pixels GREEN. Custom fonts therefore embed fully (larger PDF files). Source Inter/Noto files are copied unchanged with OFL notices; https://github.com/rsms/inter/blob/master/LICENSE.txt and https://github.com/notofonts/arabic/blob/main/OFL.txt . Default Helvetica fallback sanitizes unsupported currency symbols; supplied supported fonts preserve glyphs.

Direct fontkit/Noto Arabic characterization reports RTL glyph layout/offsets but the rendered vector fixture has disconnected/misplaced Arabic glyphs. Native browser canvas3pixels/point produces connected Arabic/diacritics and Latin invoice text in the actual fixture, visually inspected by implementer and controller. Shaped Arabic is embedded as raster images: Poppler extracts Latin INVOICE/INV-Arabic and does not extract Arabic. This is fixture rendering evidence, not exhaustive Arabic/mixed-script/vector/search parity. A searchable/vector Arabic path remains an explicit later migration gate. The contained native adapter is viable for appearance; unsupported RTL without an adapter returns unsupported-text rather than silent corruption.

Vertical merge groups paginate intact with repeated headers. A group exceeding printable body returns recoverable oversized-group, prompting row-height/text/merge/page-size changes while draft/save stays available. Source Flutter pagination cannot guarantee arbitrary oversized groups either; this engine makes the failure explicit instead of flattening or losing rows. Unbreakable text that cannot fit at the source font floor similarly fails. Full business templates, all stamp/page-compositing workflows and exhaustive vector export acceptance remain Tasks5/9, not asserted here. Raster overlays are contracted but have no dedicated visual acceptance fixture yet.

## RED/GREEN and final verification

Valid stub RED first: money115failed/32passed =>147GREEN; CustomTable4RED=>4GREEN; document/date/draft4RED=>4GREEN, supplemental enum fallback1RED=>5GREEN; importer6RED=>6GREEN; real PDF5RED=>initial5GREEN plus font-outline/table-label/orientation/alignment regressions=>8GREEN; browser harness2RED=>2GREEN. EPERM from sandboxed Poppler subprocess was resolved by authorized local-tool escalation, not by weakening assertions.

Final commands (PATH bundled Node24.19.0/pnpm11.25.0; pnpm store /tmp/solohq-pnpm-store):
- pnpm --dir frontend test:237/237 passed,15files,13.31s, no failed/skipped/unhandled tests.
- pnpm --dir frontend build:strict TypeScript and production Vite build passed; only chunk-size advisory.
- pnpm --dir frontend lint:passed, zero warnings.
- pnpm --dir frontend exec vite build --config vite.engines.config.ts:passed, isolated worker/lazy renderer chunks built.
- SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome pnpm --dir frontend exec playwright test --config playwright.engines.config.ts:2/2passed4.2s on final rebuilt harness.
- Final tiny Arabic style-alias correction: focused renderer suite8/8 passed3.24s, production build/lint and engine build/browser reverified. Broad full suite was not repeated unnecessarily.
- git -c core.whitespace=cr-at-eol diff --cached --check:passed; unchanged source fixture retains CRLF bytes and exact SHA. One trailing space in the redistributed Noto license notice was normalized without changing license text. No backend/Flutter test or whole-template parity claim; existing Storybook/foundation browser suite was not rerun for these engine changes.

Files: src/domain/{money,dates,custom-table,document,draft-store}.ts/tests/README; src/import-engine/{limits,csv,workbook-preflight,parser,table-import,index,spreadsheet.worker}.ts/tests/README; src/document-engine/{types,index,table-layout,renderer,browser-text-shaper}.ts/tests/README; test-only shared fixtures and e2e engine harness/configs; public/fonts/documents with notices; MoneyText delegates domain formatting; package/lock/ignore config. No controller docs are committed.

Durable local artifacts (ignored): /home/bhargav/Documents/GitHub/rook/.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task3/{arabic-native.pdf,arabic-native.png,task3-fontkit-arabic.pdf,task3-fontkit-arabic.png,merged-currency.pdf,merged-currency.png}. Browser originals: /home/bhargav/Documents/GitHub/rook/frontend/test-results/engines/arabic-native.pdf and arabic-native.png. Font characterization originals: /tmp/task3-fontkit-arabic.pdf and .png. These are fixture evidence, not production assets.


## Fix round 1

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
