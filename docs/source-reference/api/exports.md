# Exports and accounting formats

Export routes return attachment responses rather than list envelopes. The
shared `deliver_export` helper emits `data.exported` with export kind, row
count, and the `applied_filters` supplied by the serializer, sets CSV or XML
content type, sets an attachment filename, and disables caching. Individual
export implementations and route handlers determine exact columns and filters;
some serializers leave `applied_filters` empty even when a query was filtered.

All routes below are GET under `/api/v1/organizations/{org_id}` and, in the
inspected handlers, require owner, admin, member, or viewer. A cashier is not
accepted by these export handlers. The client UI applies the same role helper
to show export actions.

| Path | Module requirements | Output and filters |
| --- | --- | --- |
| `/customer-accounts/export` | `customer_accounts`, `clients` | CSV; `q`, `only_owing`, `overdue`, `include_walk_in` |
| `/customer-accounts/payments/export` | `customer_accounts`, `clients` | CSV; `date_from`, `date_to`, `method`, `q` |
| `/customer-accounts/{client_id}/statement/export` | `customer_accounts`, `clients` | CSV statement; `date_from`/`from`, `date_to`/`to` |
| `/sales/export` | `sales`, `customer_accounts` | CSV; date, customer, status, payment method, overdue, void, search and sort filters |
| `/sales/export/daybook` | `sales`, `customer_accounts` | CSV daybook; same sales filters |
| `/sales/export/tally` | `sales`, `customer_accounts` | XML/Tally; same sales filters |
| `/items/export` | `price_book` | CSV; item search, SKU, barcode, category, archived, tracking and stock filters; cost visibility is role-dependent |
| `/stock/export` | `inventory`, `price_book` | CSV; search, category and stock filters; cost visibility is role-dependent |
| `/price-lists/{price_list_id}/export` | `price_book` | CSV list prices; search, category, override-only and archived filters |
| `/goods-ledger/export` | `goods_ledger`, `clients` | CSV; customer, status and search |
| `/invoices/export` | `invoices` | CSV; status and date range |
| `/quotes/export` | `quotes` | CSV; status and date range |
| `/credit-notes/export` | `invoices` | CSV; status and date range |
| `/payments/export` | `invoices`, `payments` | CSV; date range |
| `/purchases/export` | `suppliers` | CSV; supplier ID and date range |
| `/exports/accounting/xero` | `invoices` | Xero-compatible output; date range |
| `/exports/accounting/quickbooks` | `invoices` | QuickBooks-compatible output; date range |
| `/exports/accounting/tally` | `invoices` | Tally B2B XML; date range |
| `/suppliers/export` | `suppliers` | CSV; `search` or `q` |
| `/clients/export` | `clients` | CSV; `q` or `search` |
| `/employees/export` | `employees` | CSV; no query filters; sensitive fields unmasked only for owner/admin |
| `/projects/export` | `projects` | CSV; no query filters |
| `/timesheets/export` | `employees`, `timesheets` | CSV; employee, project, date range (`date_from`/`start_date`, `date_to`/`end_date`), status |
| `/payroll-runs/{run_id}/export` | `employees`, `payroll` | CSV by default; `format=wps` is owner/admin-only and may include bank fields |
| `/events/export` | none | CSV; owner/admin only; event type and date range |

For all but audit events and the WPS payroll variant, the inspected route floor
is owner/admin/member/viewer; cashiers are rejected. Item and stock cost columns
are omitted for viewers. Employee export calls the PII vault with reveal
enabled only for owner/admin. Payroll CSV exposes payslip totals to the listed
read roles, while WPS is owner/admin-only. Audit-event export includes event
payload and IP address and is owner/admin-only without a module gate.

Shared delivery emits the audit event before returning the attachment; an
event-write failure therefore prevents a successful response. CSV fields pass
through spreadsheet-cell sanitization. Pay run CSV uses one format for any
`format` other than case-insensitive `wps`; WPS emits CSV with EDR rows and an
SCR summary row. The UI's `ExportButton` is hidden for roles without the export
capability and can disable export when its active filters are not represented
by a route.

The inspected export SQL includes a 100,000-row cap on document,
invoice-payment, purchase, and relevant accounting invoice queries; the
timesheet and event queries also cap at 100,000. Client, employee and project
queries cap at 50,000; customer-account/item/stock/price-list exporters request
up to 100,001 rows from their listing helpers. Do not infer an uncapped
complete export for a listing-backed route without checking its helper.
Date filters are passed through as strings and generally compared
lexicographically against date prefixes; the route does not consistently
validate date format or ordering.

## Additional output schemas

- Suppliers CSV contains identity/vendor code, contact/remittance details,
    jurisdiction-selected tax ID/TRN, licensing/payment terms and billed/paid/
    payable/overdue totals.
- Clients CSV contains ID, name/display/contact names, contact details,
    industry/site, jurisdiction-selected tax ID/TRN, status, address and notes.
- Employees CSV contains identity/employment fields, salary/currency, national
    ID/passport fields, and bank account/routing fields. Sensitive shaping is
    enabled only for owner/admin.
- Projects CSV contains ID/name/code/client/status/currency/contract value,
    dates and tagline; it uses organization currency for all project values.
- Timesheets CSV contains date, worker/project, total/regular/overtime hours,
    billable flag/category, cost amount, billable amount, status, location and
    notes. The serializer always selects cost amount; see the access discrepancy
    below.
- Payroll run CSV contains payslip identity, period, pay components/deductions,
    reimbursements, net pay, hours and status. WPS CSV contains EDR worker/payment
    rows plus an SCR summary; bank fields are revealed only to owner/admin and
    only owner/admin may request the WPS variant.
- Audit-event CSV contains event ID/time/type/entity, actor user ID, IP address
    and payload JSON; it is restricted to owner/admin and capped at 100,000 rows.

The shared event records filter names only when the export serializer fills
`applied_filters`. For example, the sales exporter applies filters to the SQL
but returns an empty `applied_filters`, so the audit event records no filter
names for that download. This is tracked in the
[discrepancy register](../conflicts-and-gaps.md).

## Evidence

- [Export handlers](../../../rust_api/src/routes/exports.rs),
  [export queries and serializers](../../../rust_api/src/db/exports.rs),
  [router registration](../../../rust_api/src/routes/mod.rs), and
  [shared export UI](../../../frontend/src/features/exports/export-button.tsx).