# V3 route register and owner walkthrough

Source inventory, not visual acceptance. Paths below are relative to `/org/:orgId` unless absolute. [Router](../src/app/router.tsx) defines the routes; [workspace](../src/app/workspace.tsx) enforces membership, [module registry](../src/app/module-registry.ts) resolves enabled modules and [capabilities](../src/app/capabilities.ts) resolves compound entitlements. Screens and APIs remain responsible for their existing action permissions. A worker login gets its own [timesheet-only shell](../src/features/my-timesheet/employee-workspace.tsx), not the back-office workspace.

| Route family | Source under `src/features/` unless indicated | Contract and manual sample |
|---|---|---|
| `/login`, `/invite/:token`, `/portal/:token` | `src/auth/login-page`, `my-timesheet/invite-page`, `portal/public-portal-page` | Standalone entry; exercise invalid/expired links, OTP where configured, customer decision and read-only documents. |
| `/`, `/organizations`, `/organizations/new`, org index | `src/app/workspace`, `organizations/{picker,create}-page` | Landing, switcher, creation; change org and verify no previous rows/preferences appear. |
| `dashboard`, `reports`, `notifications` | `dashboard/dashboard-page`, `reports/report-directory`, `notifications/notifications-page` | Task-first home, directory without a Sales prerequisite, review queue. Check retail, mixed and services modes, restricted roles and empty modules. |
| `reports/commercial`, `reports/financial/invoices`, `reports/financial/credit-notes` | `reports/document-report-page` | Quotes entitles Commercial, Invoices entitles the two Financial views. Test direct URLs with each module disabled. |
| `clients`, `clients/:clientId`; `projects`, `projects/:projectId` | `clients/{clients,client}-page`, `projects/{projects,project}-page` | Server-paged lists; client record is back-office only. Check status/search/archive, project scope/dates, document navigation and authorized finance. |
| `quotes`, `invoices`, `credit-notes` and `:documentId` | `documents/{documents,document}-page` | Client/project/reference, status counts, per-document currency, list/Kanban where supported. Draft, pending, approved, changes-requested, void and rates-only samples. Credit notes require Invoices. |
| `quotes` and `invoices`: `new`, `:documentId/edit`, `:documentId/compose-email` | `documents/{document-form,email-composer}-page` | Save/cancel, revision, real recipients, template version, send history, permission errors. Duplicate composer declaration in the original router resolves to the same component. |
| `invoices/recurring`, `invoices/linked/{quote,milestone,retention}/:sourceId` | `documents/recurring-page`, `billing/linked-invoice-page` | Schedule lifecycle; invoice module plus source module or milestone capability. No invented billing transitions. |
| `documents/templates`, `documents/templates/:templateId` | `documents/templates/{template-gallery,template-editor}-page` | Template gallery and editor, not record grids. Template-kind tabs are navigation, not KPIs. Verify issued snapshots remain unchanged. |
| `payments` | `documents/payments-page`, `documents/{payments,received}-table` | Invoice/account/all source, method, allocation, export, progressive loading. Check report scope against the same source. |
| `price_book`, `price_book/price-lists`, `price_book/price-lists/:listId` | `price-book/{items,price-lists,price-list}-page` | Items, customer assignments and prices. Verify active/archive, optional inventory cost and import/export. |
| `customer_accounts`, `customer_accounts/:clientId`, `sales/new` | `customer-accounts/{accounts,statement,sale-pos}-page` | Debtors, statements and counter entry. POS has its own counter-role and Sales-or-Customer-accounts guard. |
| `sales`, `sales/:entryId`, `sales/reports[/:view]` | `sales/{sales,sale}-page`, `reports/reports-page` | Sales period, margin visibility, drill-down, tax, inventory dependence and cashier day-close restrictions. |
| `inventory`, `inventory/:itemId`, `goods_ledger` | `inventory/{stock,item-stock}-page`, `goods-ledger/goods-page` | Tracked/untracked, low/negative stock, movement history, open/released goods. No cost values for restricted roles. |
| `suppliers`, `suppliers/:supplierId` | `suppliers/{suppliers,supplier-detail}-page` | Payables, active/archive, supplier detail and export. |
| `employees`, `employees/:employeeId`, `timesheets` | `employees/{employees,employee}-page`, `timesheets/{timesheets,monthly}-page` | Directory/cards, PII masking, employment and pay details. Weekly/monthly time entry, review and filters. Employee-only shell is separate. |
| `payroll`, `payroll/:runId`, `payroll/:runId/payslips/:payslipId` | `payroll/{payroll,run,payslip}-page` | Draft/review, net pay, earnings/deductions and issued payslips. |
| `payment-applications`, `new`, `:appId`, `:appId/edit` beneath it | `payment-applications/payment-applications-list-page`, `payment-application-form-page`, `payment-application-detail-page` | Requires Projects and Invoices. Review submitted/certified claims, retention, linked invoice and mixed currency. |
| `letters`, `letters/compose`, `doc_stamper` | `letters/letters-page`, `letters/compose/compose-page`, `stamper/stamper-page` | History vs generator, archived letters, downloads; custom worker/editor grids and stamp coordinates are not listing preferences. |
| `team`, `settings/team`, `settings`, `settings/:section`, `settings/notifications` | `team/team-page`, `settings/{settings-page,settings-registry}` | Back-office access; notification alias redirects. Review personal vs organization scope and restricted sections. |
| org wildcard, global wildcard | `src/app/router`, `src/app/workspace` | Preserve disabled, forbidden and missing-route states. |

## Desktop and mobile page contracts

| Page | Desktop content and actions | Mobile and exceptional states |
|---|---|---|
| Operational list | Title and authorized creation action; status and filter controls; single search; Columns; records and pager. Record identity is never optional. Preserve import/export, bulk actions and alternate views where supported. | Controls wrap before the table. Scroll the table, not the page. A disabled feature, failed request, empty collection and zero filter matches have different explanations and recovery actions. |
| Report | Name, period/filter scope, currency and metrics; retain existing detail links. Back to records preserves module-local URL filters. | Stack sections; indicate bounded results and partial source failures. Do not display missing or unauthorized amounts as zero. |
| Record | Identity, status, total and current eligible action first. Details shows actual line items and terms; Related, Activity and Revisions contain linked records and history, not duplicate document content. | Stack sections at full width; keep monetary totals visible, scroll complex line tables inside their container. Forbidden or missing records must not expose stale content. |
| Form/editor/settings | Group related labeled fields; role-sensitive fields and actions retain existing guards. Inline errors explain fixes; preserve Save/Cancel, unsaved navigation protection and destructive confirmations. Separate personal settings from workspace settings. | Stack field groups; dialog actions remain reachable by keyboard. Alter the editor surroundings, not the PDF, grid or stored data. |
| Communications/portal | Show real document, recipient and sender context; preview the current template/version. Preserve attachments, delivery state, sharing, OTP, expiry, revocation and prior decisions. | Preserve focus, allow wrapping and show expired/invalid links distinctly from loading and delivery failures. |
| Dashboard | Show actionable queues, upcoming work and recent activity. Quick actions lead to authorized modules and reports own analytics. | Stack queues without dropping actions. Loading and failed sections identify the missing data and offer retry where supported. |

## KPI reconciliation

Use the original query and scope as the comparison, not a sum of the records currently visible on screen. Module report links retain URL filters; for KPIs that never used those filters, do not introduce filtering. All organization-scoped destinations inherit workspace identity. Commercial and invoice reports are independent of retail Sales.

| Source | Figures and comparison scope | Destination |
|---|---|---|
| `documents/model` financial summary | Total quoted, approved value, other value: same priced document set and currency groups. Invoice buckets: outstanding, overdue, due today, due within 30 days and average days to pay. Do not reinterpret credit notes as collectible invoices. | Commercial; Financial / Invoices or Credit notes |
| Existing `quoteAnalytics` response | Win rate, converted quotes, average revisions, average approval rounds, under negotiation and overdue follow-ups. Keep server definitions and active/latest revision rules; never derive them from visible rows. | Commercial |
| `documents/payments-table` and `received-table` | Invoice source: total collections and this calendar month per currency. Merged/account source: sum of **loaded** rows after source/method filtering, not all-time collections. Retain the load-more and unknown-currency notices. | Payments received |
| `inventory/stock-page`, `goods-ledger/goods-page` | Stock summary: tracked, low, negative, value at cost only when authorized. Goods summary: customers with goods and total open holdings. | Stock summary; Goods held |
| `price-book/{items,price-lists}-page` | Active item/list totals use returned counts, not array length. Low stock uses stock summary; customers on a list uses assigned-customer counts from the bounded list query. Do not present an incomplete subtotal as complete. | Items; Price lists |
| `customer-accounts/accounts-page`, `suppliers/suppliers-page` | Customer snapshot: total owed, customers owing, overdue. Supplier summary: total payable, overdue payable, active supplier count. Preserve org currency and access. | Customer balances; Accounts payable |
| `sales/sales-summary` | Sales, paid/credit split, margin where costs known, tax when applicable and period comparisons. Preserve date range and partial-data semantics. | Sales overview; existing retail reports stay separate |
| `employees/employees-page`, `timesheets/{timesheets,monthly}-page` | Workforce, direct staff, contractors, base obligations and hidden/variable pay. Weekly recorded hours, overtime, billable value and cost or worker count; monthly recorded/regular/overtime hours and pending review use month/project/status scope. | Workforce and timesheet reports |
| `payroll/payroll-page`, `payment-applications/payment-applications-list-page` | Pay run count, in review, ready to record and recorded net pay YTD. Application claims sum contract, cumulative work and retention in the organization currency; pending value sums submitted claims. | Payroll; Payment applications |
| `billing/project-financials` portfolio | Original portfolio and contract queries: revised contract value, revenue and cash collected; costs and profit only with cost visibility. Preserve existing mixed-currency exclusions. | Project financials |
| `dashboard/{dashboard-page,action-center,retail-overview,retail-sections}` | Period invoicing, all-time outstanding/held, project expenses and performance, cash collection and retail overview retain original dashboard queries and date scopes. Dashboard tasks and record-level balances are not aggregate KPI cards. | Business overview |

## Acceptance and release

Start with **Quotes → View reports** in a workspace with Quotes enabled and Sales disabled. Compare the three monetary figures by currency and the six negotiation metrics to the prior source. Return to Quotes, set a filter, hide and move a non-identity column, and refresh. Next review an approved and a changes-requested quote, then an invoice with retention, two line-item tables and payment history. Compare the composer preview and the issued PDF with the saved document, not with a template sample.

On other modules, follow **View reports** from the filtered list and return via **Back to records**. Open **Reports** from the sidebar in a second organization with different modules. Verify navigation does not reveal the first workspace's report links, data, or column preferences. Column layout preferences belong to this browser and are not promised across devices. Pinning and named saved views are not part of this release.

**Known limits for acceptance:** The credit-note report retains the original invoice receivable buckets; it is not a credit balance report. For email, sender settings and rendered previews remain manager-only. When organization and document currencies use different minor-unit precision, compare preview and delivery using an authorized local example before accepting that workflow. No delivery-service or calculation change is included.

At **1280×800** and **1440×900** inspect first visible records (target five full rows at 1280×800 where data/shell allow). At **390×844**, and at the 768px transition, inspect contained table scrolling, keyboard-accessible column controls and touch actions. Also check 375px, both themes, long references, wide amounts, loading, first-use empty, filtered-empty and retry states. Toggle, reorder, resize, refresh, reset, change org/user/profile and recheck required columns. Compare historical multi-table PDFs, totals, revisions and snapshot content using authorized local records.

Record each finding as `route | role + viewport | action | expected | observed | owner decision`. Reopen affected entries after corrections. No visual acceptance, verification, release, or deployment is implied by a source change. No tests added or updated; automated verification remains **PENDING**. If separately authorized later, the developer entry point is `scripts/verify.sh frontend`. Existing [document-list expectations](../src/features/documents/documents-list.test.tsx) still describe inline View buttons and summary cards on the listing. Those assertions no longer describe V3; this is a source observation, not a test result.

### Phase 9 release decision: HOLD

Implementation candidate: `16f82a93` on `feat/solohq-v3-redesign`. The candidate changes the React client and its documentation, not the Rust backend, migrations or document rendering engine.

| Gate | Evidence at handoff | Required to clear |
|---|---|---|
| Phase 8 visual acceptance | Owner accepted candidate `16f82a93` on 2026-12-19. Individual route and viewport observations were not supplied. | Cleared for this candidate. |
| Automated verification | No local latest-run report available; no suite executed for this handoff | Developer runs `scripts/verify.sh frontend` on the candidate and inspects `scripts/verify.sh report`. Use `scripts/verify.sh full` for the mandatory pre-PR gate. Record the verified commit and results; do not waive failures. |
| Release | Not approved or deployed | Reassess after both gates clear; deployment requires a separate release decision. |
