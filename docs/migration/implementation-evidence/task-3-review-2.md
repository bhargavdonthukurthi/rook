### Finding Verdicts

- **Important 1 — allocation-driving row/column metadata before ExcelJS load: ADDRESSED.** `frontend/src/import-engine/workbook-preflight.ts:33` now requires positive decimal safe integers within the row/column limits. Row indices update the bounded sheet extent at `:49`; column min/max are bounded and ordered at `:54`; cell addresses must match their containing row at `:76`. These SAX checks occur in the existing pre-load bounded-inflate path. The original `row r=10001` and billion-column reproducers are covered by preflight-only tests that never perform the dangerous ExcelJS allocation (`frontend/src/import-engine/workbook-preflight.test.ts:13`, `:34`). Row/cell mismatch and valid/invalid sparse metadata dimensions also have behavioral coverage (`:52`, `:61`).
- **Important 2 — boxed money actual region and drawn bold widths: ADDRESSED.** `frontend/src/document-engine/renderer.ts:539` computes the actual boxed/unboxed region, padding and gap; `:542` and `:543` measure both values with the same bold style used to draw them. The fit check at `:545` runs before drawing, and amount placement uses the padded right edge and its measured width. The original long-label/max-safe-USD overlap now has a rejection regression (`frontend/src/document-engine/renderer.test.ts:257`). The additional test independently distinguishes Helvetica regular/bold width and verifies real-PDF boxed text boundaries and separation using Poppler (`:276`).
- **Minor — malformed font/branding decoder error normalization: ADDRESSED.** The localized asynchronous boundary helper preserves intentional `DocumentEngineError` instances and normalizes library failures (`frontend/src/document-engine/renderer.ts:74`). It wraps regular/bold font embedding (`:105`, `:112`), image embedding, PDF letterhead load/embed (`:195`) and merge-source load/copy (`:645`), with the existing error union retained. Five independent malformed font/branding cases plus malformed merge input assert the recoverable error name/code (`frontend/src/document-engine/renderer.test.ts:346`, `:383`). Overlay/shaped-image decoding receives the appropriate existing code as well.

### New Breakage in the Fix Diff

- None found. Validation rejects malformed allocation metadata while accepting the explicitly bounded sparse case; the PDF change does not alter monetary arithmetic or table/pagination behavior. Error normalization is confined to asset decode boundaries rather than wrapping the entire renderer.

### Out-of-Scope Observations

- Existing disclosed ExcelJS transitive deprecations and chunk-size advisories remain nonblocking debt for this fix round. Arabic raster/vector-search limitations, oversized-group recovery, business-template parity and runtime/provider/storage/performance acceptance remain the previously recorded migration gates. Controller confirmation of original TDD evidence and manual Arabic fixture inspection resolves the prior evidence-location questions without establishing exhaustive or live acceptance.

### Verification Evidence Inspected

- Read `task-3-fix-1-report.md` and the complete `bd46fda..1522604` fix diff in two manageable sections. No git commands, additional source browsing, subagents, suite reruns or checkout mutations; only this report was written.
- The fix report names the covering command `pnpm --dir frontend test src/import-engine/workbook-preflight.test.ts src/import-engine/parser.test.ts src/document-engine/renderer.test.ts` and records final output **40/40 passed, 3 files, 5.82s**: 18 preflight, 6 existing parser, 16 renderer cases. The new test definitions match those reported counts and cover the concrete findings.
- Recorded RED evidence: Important reproductions **20 failed/8 passed** across preflight/renderer; malformed-decoder reproductions **6 failed/10 passed** in the renderer. Recorded GREEN evidence also names production TypeScript/Vite build, zero-warning lint, engine build, and the rebuilt browser acceptance command with **2/2 passed**. Build chunk advisories remain disclosed. These results were assessed against the amended code and were not redundantly rerun.

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage.

**Spec compliance:** Approved for Task 3's engine scope, with the existing disclosed acceptance gates retained.

**Task quality:** Approved.
