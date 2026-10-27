# Explicit rates-only quote mode

Authorized by the user's request to implement the previously proposed rates-only behavior, particularly replacing misleading AED0.00. Existing zero totals cannot identify quote intent. Store explicit quote_pricing_mode: rates_only | priced in existing meta_json, preserve unknown metadata and numeric financial values. Default existing quotes to priced, with an editable Quote pricing selector. No schema or arithmetic changes.

- [x] Test persisted form mode, zero-priced distinction, summary exclusion and invoice draft metadata.
- [x] Add selector; detail/list/editor use Rates only, no quote total; financial adjustment totals hidden in this mode while data retained.
- [x] Test and implement PDF/table projection: no amount/summary/tax totals, retain reference quantities/unit rates and merged cells, explain measured final value. Parallel PDF owner shares pure isRatesOnly and ratesOnlyTable helpers.
- [x] Require review for rates-only invoicing; positive billed amount from selected/mapped quantities before save. Guard backend quick conversion and automatic project budget creation; do not silently use a rate schedule as zero contract value. Approved status requirement remains.
- [x] Run focused model/PDF/editor/detail/billing/backend tests, TypeScript, scoped lint and build. Preserve unrelated dirty work, no deploy/push.

Acceptance: edit existing quote, select Rates only and save. Details/list/PDF show rates-only label, no monetary grand total. Ordinary zero-value priced quotes still show zero. Rate schedule source cells survive mode switches and conversion review. Actual-quantity review uses existing invoice editor; automatic project budget creation requires a separately agreed priced quote. Optional indicative estimate is deferred rather than pretending reference quantities are actual billable quantities.
