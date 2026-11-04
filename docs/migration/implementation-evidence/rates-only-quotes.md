# Rates-only quotes — 2026-10-27

Implemented explicit rates-only quote presentation using `meta_json.quote_pricing_mode = "rates_only"` (or `"priced"`). Existing records default to priced. A zero total never implies rates-only. To enable an existing quote: Edit quote → Quote pricing → Rates only — no total → Save.

## Result

- Quote detail, quote list, editor command summary and dashboard recent activity show Rates only instead of a monetary total. Rates-only quotes are excluded from quote monetary summary cards and have no numeric total-sort value.
- The editor hides its monetary summary/adjustment panel and simple-item amount column. It retains rates, reference quantities, tax percentage, all raw custom cells and hidden adjustment values. Switching back to priced restores the underlying data. No financial arithmetic was changed.
- PDFs and detail tables use a nonmutating projection hiding the mapped amount column and all table/document totals. Quantity/rate indexes, widths and horizontal merged headings remain coherent. Unmapped custom columns are never guessed or deleted. PDFs explain final measured value, currency and tax treatment, even if template blocks are hidden.
- Rates-only saved PDFs are freshly rendered when opened so a stale stored priced PDF cannot display the wrong intent. Rendering remains authenticated and scoped to the current workspace.
- Existing approval gate remains. Rates-only quick conversion is blocked; approved rates-only quotes can use Review & Edit to review billable quantities/amounts in the existing invoice editor. The invoice drops quote-only mode and retains `source_rates_quote_id`. Backend validates the source tenant/status and a positive reviewed total before allocating a number or staging writes. The source quote remains unchanged.
- Automatic project creation from rates-only quotes is blocked rather than treating reference quantities as a fixed zero budget. Use a priced quote with an agreed contract value for that shortcut. No new schema/dependency/Flutter changes.

## Verification

- Final focused frontend run: 8 files / 61 tests passed (domain projection, mode persistence, list/detail/editor, rates PDFs, existing PDF spec, billing/recovery and dashboard).
- Backend document/lifecycle/rates-only run: 215 passed. Includes failed quick conversion/project creation without events, positive/zero reviewed invoice validation, source tenant isolation and persistence without rewriting rates/quantities.
- Native browser: 1 complete fixture flow passed, covering editing an existing quote, selecting/saving the mode, list/detail and real PDF preview/download. Final screenshots and the generated PDF are under [artifacts/rates-only](artifacts/rates-only/). PDF text extracted with pdftotext and page rendered with Poppler; rates-only label, quantities and rates verified, no amount column or grand total.
- Strict TypeScript and production Vite build: passed (existing large-chunk warnings retained).
- Focused ESLint passed for new helpers/tests and modified model/detail/list/PDF/billing/dashboard/table fields/browser files. Including existing document-editor/invoice-summary files reports five pre-existing feature-policy errors; each flagged construct exists in the exact pre-task snapshots. They were not suppressed or rewritten.
- Broader document/billing run: 150 passed, 2 existing PDF-title expectations failed (expected INVOICE reference, current template produces TAX INVOICE Ref: reference). Both failures were reproduced using the exact pre-task PDF source in temporary sibling modules, then those temporary files were removed. Tests were not weakened.
- Full frontend attempt was interrupted (exit 143) before a final report; no full-suite pass claimed. The final 61-test focused run passed afterward.
- Independent bounded review: approved with no blocking findings. No live backend writes or deployment/push.

## Limits

An optional indicative-estimate toggle and a new dedicated measured-item selection screen are deferred. Review uses the existing invoice editor and copies reference quantities for explicit editing; it does not automatically know measured quantities. Backend guards require the updated backend to be deployed; this task changed local source only. API numeric totals remain stored for compatibility and existing calculation parity; quote pricing intent is explicit metadata, and consumers must honor it.

Execution logs, before snapshots and baseline-failure proof are in `.superpowers/sdd/2026-10-27-rates-only/`.
