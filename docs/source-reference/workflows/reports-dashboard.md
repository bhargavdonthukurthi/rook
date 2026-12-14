# Dashboard and report calculations

## Dashboard

The dashboard route requires the dashboard module and permits owner, admin,
member, viewer, and cashier. The UI chooses a retail dashboard for retail mode;
when customer accounts are enabled with another business type, it can embed
retail sections in the command center. Dashboard data includes counts,
invoice totals, outstanding balances, held retention, recent documents,
profitability, currency summaries and action-center sections. Several
calculations use the organization's default currency, while other fields are
grouped by currency. Do not treat all dashboard totals as one-currency sums.

The API count fields count rows without status filtering. Its scalar invoiced
and outstanding values sum invoice minor units across currencies for every
status except `draft` and `void`; `total_retention_locked` only sums held
retention on `paid_retention` invoices. The scalar `month_billing` instead
filters by SQLite UTC `created_at` month and excludes `draft`, `open`,
`pending_approval`, and `void`. The response also supplies invoice totals by
currency, five newest documents, all non-void invoice summaries, and up to 20
held-retention invoices ordered by release date (not filtered by due date).

The dashboard's project profitability is a compact estimate: invoice totals
for the organization currency (excluding draft/void) minus all project
expenses. It does not include timesheet cost, reimbursements, supplier bills,
contracts, or revised change-order value. This differs from both project
detail profitability and the report portfolio aggregate. Several returned
headline scalar amounts mix currencies; the command center renders per-currency
invoice cards from `by_currency` and the organization's currency for the
expenses total instead.

The command-center period cards and chart are computed in the browser from the
invoice summary list, with currency groups kept separate. Period cards use
issue-date calendar ranges in the browser's local day; the chart uses issue
date by month, while the unused server `month_billing` scalar uses creation
time in UTC. The recent-document list is the five newest server rows, filtered
by selected period/client module afterward, so it may show fewer than five
matching documents even if older matching rows exist.

The server action center groups overdue and due-soon amounts by currency;
expected receipts sum those two groups. It also reports pending-approval
invoices, quotes expiring within seven days, upcoming milestones and submitted
timesheets. Its due windows use SQLite `date('now')` (UTC); milestone due date
falls back from milestone metadata to project end date. The mixed upcoming
list contains up to eight documents and four milestones, sorted by due date.
Active-project summary returns five non-completed/non-cancelled/non-archived
projects ordered by end date, with the first open milestone by ID, not earliest
milestone due date. Recent activity is the ten newest organization events.

## Report views

The UI shows cashiers only day close; other report views vary with role and
enabled modules. Profit is hidden from roles without cost visibility, and
stock valuation requires inventory. Server guards are route-specific and may
be stricter than the view list.

- **Aging:** validates the bucket against `not_due`, `days_1_30`,
  `days_31_60`, `days_61_90`, and `over_90`; computes a customer-account
  statement, then includes active debit entries with positive remaining
  balance. Age uses `due_date`, falling back to entry date. `not_due` is zero
  or fewer days past due; the remaining buckets are 1-30, 31-60, 61-90, and
  over 90. Other-currency open debits are excluded from amounts and counted.
  Search matches customer name, phone, or contact; minimum balance and bucket
  filters apply before sort and totals. Rows sort by balance descending then
  name. The default `as_of` is UTC today; when explicitly supplied, entries
  after that date are filtered out. See the as-of discrepancy register below.
- **Sales by:** `group_by` is `item`, `customer`, `category`, `day`, or
  `method`; dates default to UTC month start through UTC today. It includes
  active `SALE` entries in organization currency and reports other-currency
  sale count separately. Revenue is amount minus tax. Item/category grouping
  distributes each line's pre-tax amount and tax; item quantity sums line
  quantity and count is distinct sales per group. Item cost uses the item's
  current `cost_price_minor` times sold quantity, not historical cost; lines
  without a linked item/current cost have unknown cost. Customer/day/method
  groups use sale totals. Method uses the first linked payment's method, or
  labels the sale cash if a linked payment exists with no method; otherwise it
  is on credit. Day groups fill zero-sale dates for valid ranges. Groups sort
  by revenue except days (date order) and methods (cash, UPI, card, bank,
  credit). Item/customer/category results page; day/method do not.
- **Profit margin:** wraps sales-by item aggregation with cost visibility
  enabled; its route excludes viewer. It exposes known-cost item margin as
  profit, so missing/currently unknown item costs are excluded rather than
  imputed.
- **Stock valuation:** `group_by` is `item` or `category`. It sums tracked
  stock movements per tracked item. Positive on-hand value is current
  `cost_price_minor * on_hand_milli / 1000`, rounded to minor units; zero or
  negative on-hand values contribute zero. Negative-stock count and items
  without cost are reported. Archived items with positive stock remain in the
  valuation; archived items with zero/negative stock are excluded. Item mode
  sorts by value descending then name; category mode aggregates item counts,
  archived counts and value, using `Uncategorised` for a blank category.
  Cost and value outputs are null for roles without cost visibility. Paging
  applies to both groupings; CSV removes the limit and includes unit cost/value
  columns only when the caller can see cost.
- **Tax summary:** date filters default to UTC month-to-date in the inspected
  calculation entry. The route allows sales-plus-customer-accounts or invoices
  availability and returns regime-specific tax information. Retail, invoice,
  credit-note and supplier input rules are detailed in the
  [tax/report reference](tax-and-reports.md).

CSV variants on report routes are separate response branches, with export
events and filenames in several handlers. See the [export API reference](../api/exports.md).
For aging and sales-by, CSV requests remove row limits and export all filtered
rows plus a total row. Their values are sanitized for spreadsheet formula
injection. The profit-margin route uses the sales-by CSV shape with cost
columns, but its inspected handler does not emit the same `data.exported`
event as aging and sales-by.

## Evidence

- [Dashboard route and calculations](../../../rust_api/src/routes/analytics.rs),
  [analytics SQL](../../../rust_api/src/db/analytics.rs),
  [report handlers](../../../rust_api/src/routes/reports.rs),
  [report calculations](../../../rust_api/src/db/reports.rs),
  [report view/role selection](../../../frontend/src/features/reports/model.ts),
  and [dashboard page](../../../frontend/src/features/dashboard/dashboard-page.tsx).
- Existing [report tests](../../../frontend/src/features/reports/reports.test.tsx)
  and [dashboard tests](../../../frontend/src/features/dashboard/dashboard.test.tsx).