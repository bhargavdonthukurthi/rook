# Document editor modernization — 22 October 2026

## Approved scope and research

The user approved a full-width document editor after clarifying that column headings must use the whole cell, and column menus must support both automatic equal-value merging and manual selected-row merging. Client/project/document details precede the grid; financial adjustments, totals, payment terms and PDF settings follow it. Long documents keep natural vertical scrolling. Desktop BOQs fit the available width; mobile and unusually wide content retain readable, contained horizontal overflow.

The implementation keeps the existing grid and persisted document format. It introduces no grid vendor, backend, schema, financial formula or PDF print-width change. Explicit commands produce the existing `^^` vertical continuation markers; imported `<<` horizontal continuations remain compatible. Amount, quantity and rate roles cannot merge because financial computation treats continuation markers as nonnumeric.

Research informed the interaction model:

- [AG Grid column sizing](https://www.ag-grid.com/javascript-data-grid/column-sizing/) distinguishes fitting available width from content sizing. Editor viewport sizing must not change saved PDF dimensions.
- [AG Grid row spanning](https://www.ag-grid.com/javascript-data-grid/row-spanning/) treats spanning as column-specific behavior.
- [Handsontable merging](https://handsontable.com/docs/react-data-grid/merge-cells/) and [column menus](https://handsontable.com/docs/react-data-grid/column-menu/) informed explicit selection and menu commands. A replacement dependency was unnecessary.
- [WAI grid guidance](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) informed named controls, navigation, selection and focus handling.

## Implementation and safeguards

1. Move reference, currency, dates and term presets above the full-width line items area; move tax/extras/totals below it. One React Hook Form instance remains authoritative. Preserve issued invoice scheduling, payment-term and PDF-option editing while financial fields remain locked. Pending/viewer/unfinished operations disable the complete form.
2. Use multiline full-cell heading editors and one accessible column menu. Provide viewport fit/content sizing, expansion, undo/redo, keyboard/range selection, paste and row/column actions through the existing domain grid.
3. Validate merge commands before mutation. Reject distinct values, partial/malformed merges and financial-role merging. Automatic merging stops at empty cells, headings and incompatible spans. Destructive structural changes reject unsafe spans rather than corrupting the saved document.
4. Keep saved dimensions, imported values, document payloads, backend authorization and renderer semantics intact. Table history must reset on external table replacement.

## Validation record

New domain and metadata behavior tests were observed failing before implementation, then passing. Focused checks cover financial roles, loss prevention, merge boundaries, dates/retention coupling and locked metadata. Native browser coverage uses synthetic local API fixtures, a built release frontend, a 12-column CSV, save/reopen, generated PDF bytes, keyboard/focus checks, layout measurements and an accessibility scan of the edited table.

Verification commands use the installed Node runtime directly (no dependency or package-manager changes):

- `node node_modules/vitest/vitest.mjs run` with 14 explicit document/domain/import/PDF suites and `--maxWorkers=2`: **99/99 tests passed**, 14/14 files.
- `node node_modules/typescript/bin/tsc --noEmit`: strict type check passed.
- `node node_modules/eslint/bin/eslint.js` scoped to changed source/tests/config with `--max-warnings 0`: lint passed.
- `VITE_API_BASE_URL=http://127.0.0.1:4183 node node_modules/vite/bin/vite.js build --outDir /tmp/solohq-table-build`: release build passed; existing large-chunk warning remains.
- `node node_modules/@playwright/test/cli.js test --config playwright.table-modernization.config.ts`: desktop 1440 and mobile 390/dark browser regression. The fixture servers and browser require local-process permissions unavailable in the restricted sandbox; the approved local invocation uses synthetic accounts only.

The final frozen-build native run passed 2/2 projects in 42.3 seconds, including zero violations in the scoped table WCAG accessibility scan. Screenshots, generated PDFs and HTML report are in `frontend/test-results/table-modernization/` and `frontend/playwright-report/table-modernization/` (generated local artifacts, not committed assets).
 This document does not claim a passing repository-wide suite, live backend acceptance, measured performance improvement or production cutover readiness. Broader existing suites contain stale selectors from earlier UI work and sandbox-restricted PDF text extraction; those are distinct from this bounded editor verification.

## Visual refinement after user feedback

The user rejected the first presentation as too rigid. The refinement joins the document sections into one continuous surface, places reference/currency side by side, groups quiet table controls by purpose, and moves column menus into the heading corners. Keyboard help and secondary PDF/bank settings use native disclosures. Save/issue actions remain prominent and available through the desktop sticky command bar.

Cell auto-height reads and writes are batched to avoid repeatedly interleaving layout measurement with style changes across the grid. No runtime performance improvement is claimed without a benchmark. Motion uses the shared durations and respects reduced motion.

Browser review exposed tall touch-screen headings and poor dark-theme totals contrast. Wider mobile columns preserve legibility and 48px controls; editor tints derive from the active surface. The regression now checks compact desktop metadata, mobile header height, desktop command-bar positioning, coarse-pointer expand targets, disclosure keyboard interaction, reduced motion, and accessibility of selected cells and financial totals.

Final refinement validation: 99/99 focused tests across 14 files, strict TypeScript and scoped ESLint passed; release build passed with the existing chunk-size warning. Two native browser projects passed, including real coarse-pointer mobile targets and accessibility checks covering selected table cells and financial totals. The desktop preview is `frontend/test-results/table-modernization/table-modernization-wide-B-a4c85-and-restores-expanded-focus-table-desktop/wide-boq-editor-viewport.png`.
