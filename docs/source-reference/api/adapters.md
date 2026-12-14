# Frontend adapter index

This index maps the frontend's API adapter files to their primary domain
consumers. It is an ownership aid, not a guarantee that every request in a
file or every route consumer has been audited. Runtime schemas are generally
declared beside the adapter or imported from a feature/domain model. Follow
each endpoint into [the Rust route inventory](routes.md) and the applicable
workflow page before relying on its contract.

## Identity and shared infrastructure

| Adapter | Main responsibility |
| --- | --- |
| [client.ts](../../../frontend/src/api/client.ts) | Request URL, auth transport, cancellation, response parsing and SSE |
| [contracts.ts](../../../frontend/src/api/contracts.ts) | Shared identity, organization and role schemas |
| [organizations.ts](../../../frontend/src/api/organizations.ts) | Organization profile, module and lifecycle requests |
| [settings.ts](../../../frontend/src/api/settings.ts) | Settings, tax rates, team, API keys and notification actions |
| [team.ts](../../../frontend/src/api/team.ts) | Team/member operations |
| [errors.ts](../../../frontend/src/api/errors.ts) | Client API error mapping and safe messages |
| [resource-hooks.ts](../../../frontend/src/api/resource-hooks.ts) | Common queries and scoped write actions |
| [resource-schemas.ts](../../../frontend/src/api/resource-schemas.ts) | Shared client, project and resource response schemas |
| [idempotency.ts](../../../frontend/src/api/idempotency.ts) | Client-generated write keys for selected operations |
| [write-recovery.ts](../../../frontend/src/api/write-recovery.ts) | In-memory uncertain-write recovery state |
| [owned-action.ts](../../../frontend/src/api/owned-action.ts) | Context-owned action lifecycle |
| [placeholder.ts](../../../frontend/src/api/placeholder.ts) | Scoped placeholder data helpers |

## Projects and documents

| Adapter | Main responsibility |
| --- | --- |
| [projects.ts](../../../frontend/src/api/projects.ts) | Projects, milestones and expenses |
| [contracts.ts](../../../frontend/src/api/contracts.ts) | Contracts, items, change orders and unbilled work |
| [billing.ts](../../../frontend/src/api/billing.ts) | Quote/project and linked invoice workflows |
| [documents.ts](../../../frontend/src/api/documents.ts) | Documents, status, PDFs, invoice payments and credit notes |
| [document-templates.ts](../../../frontend/src/api/document-templates.ts) | Template records, defaults and versions |
| [document-imports.ts](../../../frontend/src/api/document-imports.ts) | Upload jobs, status stream and draft commit |
| [letters.ts](../../../frontend/src/api/letters.ts) | Letters and their records |
| [recurring.ts](../../../frontend/src/api/recurring.ts) | Recurring invoice schedules |
| [communications.ts](../../../frontend/src/api/communications.ts) | Email settings, delivery timelines, follow-ups and public portal |
| [branding-assets.ts](../../../frontend/src/api/branding-assets.ts) | Branding asset requests and cache |
| [branding-asset-cache.ts](../../../frontend/src/api/branding-asset-cache.ts) | Branding asset cache |
| [org-pdf-branding.ts](../../../frontend/src/api/org-pdf-branding.ts) | Organization branding used for PDFs |
| [letterhead-asset.ts](../../../frontend/src/api/letterhead-asset.ts) | Letterhead asset retrieval |

## Retail and exports

| Adapter | Main responsibility |
| --- | --- |
| [accounts.ts](../../../frontend/src/api/accounts.ts) | Customer accounts, statements, POS, payments, returns and ledger entries |
| [account-payments.ts](../../../frontend/src/api/account-payments.ts) | Customer account payment operations |
| [sales.ts](../../../frontend/src/api/sales.ts) | Sales register and summary |
| [items.ts](../../../frontend/src/api/items.ts) | Price-book items, import and price resolution |
| [price-lists.ts](../../../frontend/src/api/price-lists.ts) | Price lists, item overrides and client assignments |
| [stock.ts](../../../frontend/src/api/stock.ts) | Inventory stock levels and movements |
| [goods.ts](../../../frontend/src/api/goods.ts) | Goods held, releases and summary |
| [suppliers.ts](../../../frontend/src/api/suppliers.ts) | Suppliers, purchase bills and payments |
| [shifts.ts](../../../frontend/src/api/shifts.ts) | POS cash shifts |
| [reports.ts](../../../frontend/src/api/reports.ts) | Retail reports and daily close |
| [exports.ts](../../../frontend/src/api/exports.ts) | Blob export download and filename handling |
| [customer-import.ts](../../../frontend/src/api/customer-import.ts) | Customer import operations |

## Workforce and remaining domains

| Adapter | Main responsibility |
| --- | --- |
| [employees.ts](../../../frontend/src/api/employees.ts) | Employee records and related resources |
| [employee-portal.ts](../../../frontend/src/api/employee-portal.ts) | Worker invite and self-service endpoints |
| [employee-finance.ts](../../../frontend/src/api/employee-finance.ts) | Advances, loans, reimbursements and employee ledger |
| [leaves.ts](../../../frontend/src/api/leaves.ts) | Employee leave requests |
| [timesheets.ts](../../../frontend/src/api/timesheets.ts) | Manager and self-service timesheets |
| [payroll.ts](../../../frontend/src/api/payroll.ts) | Payroll runs and payslips |
| [payment-applications.ts](../../../frontend/src/api/payment-applications.ts) | Payment applications and invoice conversion |
| [dashboard.ts](../../../frontend/src/api/dashboard.ts) | Dashboard data |
| [settings.ts](../../../frontend/src/api/settings.ts) | Settings and administration operations; shared with the first table |
| [generated.ts](../../../frontend/src/api/generated.ts) | Compile-time generated request types; not runtime validation or proof of the Rust response |
| [render-document-pdf.ts](../../../frontend/src/api/render-document-pdf.ts) | Browser document/PDF render orchestration, not a backend route adapter |
| [render-branded.ts](../../../frontend/src/api/render-branded.ts) | Branded document/PDF rendering and saving |
| [document-fonts.ts](../../../frontend/src/api/document-fonts.ts) | Document font loading |
| [pdf-image.ts](../../../frontend/src/api/pdf-image.ts) | PDF image handling |
| [pipeline-trace.ts](../../../frontend/src/api/pipeline-trace.ts) | PDF pipeline timing/trace helpers |

The file inventory was read from the current `frontend/src/api/` directory.
Exact route coverage is tracked separately in `routes.md`; per-feature
validation, auth guards, cache keys, and write side effects remain subject to
their relevant workflow audits.