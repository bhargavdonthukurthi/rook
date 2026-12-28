# UI route inventory

This inventory records routes in the [React router](../../frontend/src/app/router.tsx),
not every action available on a page. Paths below use React Router parameter
syntax. A route's presence does not imply the current user can access every
action on its page. The full workflow and API mapping remains pending except
where linked in the [coverage ledger](coverage.md).

## Outside the workspace

| Path | Page or behavior | Boundary |
| --- | --- | --- |
| `/login` | [Sign in](workflows/sign-in.md) | Session boundary |
| `/invite/:token` | Invitation | Session boundary |
| `/portal/:token` | Public portal | Session boundary |
| `/` | Landing | Requires session |
| `/organizations` | Organization picker | Requires session |
| `/organizations/new` | Create organization | Requires session |
| `/org/:orgId` | Workspace landing | Requires session and organization boundary |
| `*` | Not-found page outside a workspace | Session boundary |

## Workspace paths

Every row below is relative to `/org/:orgId` and inherits session and
organization boundaries. `Module` identifies the module boundary in the
router; it does not describe every server-side permission. The wildcard within
the workspace renders `PendingFeature`.

For a non-super-admin member whose role is `employee`, the organization
boundary renders [EmployeeWorkspace](../../frontend/src/features/my-timesheet/employee-workspace.tsx)
instead of the normal workspace shell and its nested outlet. This shell loads
the employee portal identity and renders the personal timesheet screen.

| Relative path | Page or behavior | Additional router boundary |
| --- | --- | --- |
| `dashboard` | Dashboard | `dashboard` module |
| `reports` | Module-aware report directory | Back office |
| `reports/commercial` | Quotation financial and negotiation KPIs | `quotes` module |
| `reports/financial/invoices`, `reports/financial/credit-notes` | Document financial reports | `invoices` module |
| `team`, `settings/team` | Team | Back office |
| `settings/notifications` | Redirect to `../notifications` | Back office |
| `settings`, `settings/:section` | Settings | Back office |
| `notifications` | Notifications | None at this route |
| `clients` | Client list | `clients` module |
| `clients/:clientId` | Client detail | `clients` module, back office |
| `price_book` | Items | `price_book` module |
| `price_book/price-lists` | Price lists | `price_book` module |
| `price_book/price-lists/:listId` | Price list detail | `price_book` module |
| `customer_accounts` | Accounts | `customer_accounts` module |
| `customer_accounts/:clientId` | Account statement | `customer_accounts` module |
| `sales/new` | Sale entry | Sale-entry boundary |
| `sales` | Sales list | `sales` module |
| `sales/reports`, `sales/reports/:view` | Reports | `sales` module |
| `sales/:entryId` | Sale detail | `sales` module |
| `inventory`, `inventory/:itemId` | Stock list and item stock | `inventory` module |
| `goods_ledger` | Goods ledger | `goods_ledger` module |
| `suppliers`, `suppliers/:supplierId` | Supplier list and detail | `suppliers` module |
| `projects`, `projects/:projectId` | Project list and detail | `projects` module |
| `documents/templates`, `documents/templates/:templateId` | Template gallery and editor | Document-templates boundary |
| `quotes`, `quotes/new`, `quotes/:documentId`, `quotes/:documentId/edit` | Quote list, form, detail | `quotes` module |
| `invoices`, `invoices/new`, `invoices/recurring`, `invoices/:documentId`, `invoices/:documentId/edit` | Invoice list, form, recurring, detail | `invoices` module |
| `invoices/linked/quote/:sourceId` | Linked invoice | `invoices` and `quotes` modules |
| `invoices/linked/milestone/:sourceId` | Linked invoice | `invoices` and `projects` modules |
| `invoices/linked/retention/:sourceId` | Linked invoice | `invoices` module; capability requiring projects, invoices, and `milestone_billing` |
| `credit-notes`, `credit-notes/:documentId` | Credit-note list and detail | `invoices` module |
| `quotes/:documentId/compose-email`, `invoices/:documentId/compose-email`, `credit-notes/:documentId/compose-email` | Dedicated composer | Corresponding document module; edit role checked by page and server |
| `payments` | Payments | `payments` module |
| `employees`, `employees/:employeeId` | Employee list and detail | `employees` module |
| `timesheets` | Timesheets | `timesheets` module |
| `payroll`, `payroll/:runId`, `payroll/:runId/payslips/:payslipId` | Payroll list, run, payslip | `payroll` module |
| `letters`, `letters/compose` | Letters and composition | `letters` module |
| `payment-applications`, `payment-applications/new`, `payment-applications/:appId`, `payment-applications/:appId/edit` | Payment application list, create, detail, edit | `payment_applications` module |
| `doc_stamper` | Stamper | `doc_stamper` module |

The document-templates boundary checks several module IDs and rejects the
cashier role; inspect the router for its exact selection order. The sale-entry
and capability boundary implementations are in [workspace.tsx](../../frontend/src/app/workspace.tsx).
The dynamic `:section` and `:view` paths do not guarantee that every value
represents a supported settings section or report; those page-level cases
remain to be audited.
## UI redesign coverage

The [UI/UX implementation handover](../engineering/ui-ux-implementation-handover.md) records source-level changes and the current report destinations. All operational summary routes use `?section=report`; timesheets additionally use `view=weekly` or `view=monthly`. The route inventory is source evidence only. No runtime or visual acceptance is implied.
