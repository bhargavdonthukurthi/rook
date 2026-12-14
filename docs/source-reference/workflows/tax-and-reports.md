# Tax rates and reports

## Tax-rate settings

The tax-rate API permits owner, admin, member, viewer, and cashier to list;
owner, admin, and member to create or update; and owner or admin to delete.
The inspected handlers do not explicitly require a module. The UI tax-rate form
requires a name of at most 100 characters and a percentage from 0 to 100. The
server payload contains a string name, floating percentage, and default flag;
the inspected save function does not implement the same explicit name and
percentage bounds.

When a saved rate is marked default, the server first clears the default flag
from all rates in the organization. For updates it then checks that the target
rate exists and writes it. The inspected function does not wrap these steps in
an explicit transaction, so an error after clearing can leave no default.
Creates, updates, and deletes emit tax-rate events. Customer-account sales
tax settings and document tax calculations are separate flows and need their
own full audit.

## Report access

The inspected aging and sales-by reports require sales and customer accounts,
and allow owner, admin, member, and viewer. Profit margin uses those modules
but excludes viewer. Stock valuation additionally requires inventory and
passes a cost-visibility flag. Tax summary permits the same read roles and
checks for either sales plus customer accounts or invoices, with a fallback
module error when neither combination is enabled.

Several reports support `format=csv`; their handlers produce CSV responses,
and some emit export events. Detailed report calculations, row limits and
every CSV branch remain to be reviewed. Daily close has its own
[workflow](day-close.md).

## Tax summary calculation

The report defaults to organization-currency month-to-date, using
organization-local today. `date_from` and `date_to` are passed through as
strings and compared in the database; the inspected tax route does not validate
calendar format or that the start is no later than the end. Tax regime is UAE
when the country/currency helper identifies the UAE, India when country is
India or currency is INR, otherwise standard. The response includes the
organization's sales-tax settings and counts entries in other currencies
separately instead of converting them.

Retail input includes active `SALE` and `RETURN` account entries in the report
currency and date range that have nonzero `tax_minor` or stored tax metadata.
It reads a stored tax breakdown when present, otherwise reconstructs groups
from tax-bearing line fields or falls back to amount minus tax. Returns add to
the return columns and subtract from output-tax regime buckets. Entries with
no tax value and no tax metadata do not contribute to the retail sales/return
counts in this report.

B2B input includes invoice and credit-note documents in the report currency,
dated by `issue_date` (falling back to `created_at`), excluding `draft`, `open`,
`pending_approval`, and `void`. Stored `tax_summary_json.categories` is used
when available; otherwise the report derives one standard category from
subtotal minus discount and stored tax. Credit notes subtract from sales/rate
and regime totals. Supplier input VAT includes purchase `BILL` rows in the
same currency/date range; input base is `max(amount_minor - tax_minor, 0)` and
input tax is the saved tax amount. The inspected query has no purchase-status
predicate.

Rate buckets are keyed by a two-decimal formatted rate; monthly buckets use
the entry/document date's `YYYY-MM`. Totals separately report sales and
returns taxable/tax amounts and their net. For UAE, `vat_201` adds standard,
zero-rated, exempt and reverse-charge supplies, output VAT, recoverable input
base/tax, and net VAT payable (`output VAT - input VAT`). Other regimes return
`vat_201: null`.

With `format=csv`, the route returns a no-store CSV with by-rate, by-month and
total rows and columns for sales, tax charged, returns, credited tax and net
amounts. It emits `data.exported` with date filters and the number of rate rows;
the filename includes the effective date range. The CSV does not include the
UAE VAT 201-specific output/input buckets.

## Evidence

- [Tax-rate handlers](../../../rust_api/src/routes/tax_rates.rs),
  [tax-rate persistence](../../../rust_api/src/db/tax_rates.rs),
  [report handlers](../../../rust_api/src/routes/reports.rs), and
  [report calculations](../../../rust_api/src/db/reports.rs).
- [Tax form schema](../../../frontend/src/features/settings/schemas.ts),
  [tax settings UI](../../../frontend/src/features/settings/taxes-modules.tsx),
  and [settings action tests](../../../frontend/src/features/settings/settings-actions.test.tsx).