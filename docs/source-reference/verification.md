# Verification log

Audit date: 2026-12-14. These checks support the specific slices exercised;
passing frontend tests do not establish that the real backend has the same
behavior, particularly when the test uses mocked responses.

## Executed frontend checks

All commands below ran from the repository root using
`pnpm --dir frontend exec vitest run` with the listed paths.

| Test paths under `frontend/` | Result |
| --- | --- |
| `src/auth/login-page.test.tsx`, `src/auth/session.test.ts` | 23 passed |
| `src/auth/permissions.test.ts`, `src/auth/session.test.ts`, `src/auth/provider.test.tsx` | 60 passed |
| `src/features/clients/clients.test.tsx`, `src/features/clients/schemas.test.ts` | 21 passed |
| `src/domain/money.test.ts` | 148 passed |
| `src/features/my-timesheet/my-timesheet.test.tsx` | 11 passed |
| `src/features/documents/final-lifecycle.test.tsx`, `src/features/documents/payments.test.tsx` | 16 passed |
| `src/features/customer-accounts/sale-pos.test.tsx` | 20 passed |
| `src/features/customer-accounts/sale-tax.test.tsx` | 11 passed |
| `src/features/customer-accounts/roles.test.tsx`, `src/features/customer-accounts/dialogs.test.tsx` | 26 passed |
| `src/features/billing/model.test.ts`, `src/features/billing/billing.test.tsx` | 38 passed |
| `src/features/payroll/payroll.test.tsx`, `src/features/payroll/payroll-scope.test.tsx` | 36 passed |
| `src/features/organizations/create-modules.test.tsx`, `src/features/organizations/module-contract.test.ts` | 11 passed |
| `src/features/payment-applications/payment-applications.test.tsx`, `src/features/payment-applications/payment-application-detail.test.tsx` | 17 passed |
| `src/features/documents/draft-import-dialog.test.tsx` | 6 passed |
| `src/features/price-book/item-import-dialog.test.tsx` | 13 passed |
| `src/api/idempotency.test.tsx` | 17 passed |
| `src/features/portal/public-portal-page.test.tsx` | 5 passed |
| `src/features/team/team.test.tsx`, `src/features/settings/settings.test.tsx` | 14 passed |
| `src/features/suppliers/suppliers-page.test.tsx` | 5 passed |
| `src/features/portal/public-portal-page.test.tsx` | 5 passed |
| `src/features/settings/settings.test.tsx` | 10 passed |
| `src/features/inventory/inventory.test.tsx`, `src/features/inventory/add-stock.test.tsx` | 31 passed |
| `src/features/inventory/inventory.test.tsx`, `src/features/inventory/add-stock.test.tsx`, `src/features/inventory/roles-and-keys.test.tsx` | 40 passed |
| `src/features/goods-ledger/goods.test.tsx`, `src/features/goods-ledger/roles-and-keys.test.tsx` | 30 passed |
| `src/features/projects/projects.test.tsx`, `src/features/projects/projects-actions.test.tsx` | 6 passed |
| `src/features/price-book/price-book.test.tsx`, `src/features/price-book/cost-hidden.test.tsx` | 21 passed |
| `src/features/price-book/price-lists.test.tsx`, `src/features/price-book/price-list-page.test.tsx` | 33 passed |
| `src/features/suppliers/suppliers-page.test.tsx` | 5 passed |
| `src/features/timesheets/workflow.test.ts`, `src/features/timesheets/model.test.ts` | 22 passed |
| `src/features/settings/settings-actions.test.tsx` | 6 passed |
| `src/features/reports/reports.test.tsx` | 55 passed |
| `src/features/dashboard/dashboard.test.tsx`, `src/features/dashboard/model.test.ts` | 15 passed |
| `src/features/employees/workforce.test.tsx`, `src/features/payroll/payroll.test.tsx` | 52 passed |
| `src/features/employees/workforce.test.tsx` | 31 passed |
| `src/features/employee-finance/finance.test.tsx`, `src/features/employee-finance/payslips-section.test.tsx` | 19 passed |
| `src/features/payment-applications/payment-applications.test.tsx`, `src/features/payment-applications/payment-application-detail.test.tsx`, `src/features/payment-applications/payment-application-form.test.tsx` | 29 passed |
| `src/features/documents/recurring-page.test.tsx` | 2 passed |
| `src/features/documents/recurring-page.test.tsx`, `src/features/settings/cleanup-section.test.tsx` | 7 passed |
| `src/features/documents/draft-import-dialog.test.tsx` | 6 passed |
| `src/features/reports/model.test.ts` | 6 passed |
| `src/features/dashboard/model.test.ts` | 6 passed |
| `src/features/employee-finance/model.test.ts`, `src/features/employee-finance/finance.test.tsx` | 30 passed |
| `src/features/documents/templates/template-editor.test.tsx`, `src/document-engine/render-client.test.ts` | 64 passed |
| `src/features/documents/editor-restore.test.tsx` | 2 passed |
| `src/features/documents/recurring-page.test.tsx` | 2 passed |
| `src/features/employees/workforce.test.tsx` | 31 passed |
| `src/features/letters/letters.test.tsx`, `src/features/letters/compose/compose-roles.test.tsx` | 20 passed |
| `src/features/stamper/stamper.test.tsx`, `src/features/stamper/stamper-scope.test.tsx`, `src/features/stamper/export.test.ts` | 14 passed |
| `src/api/retail-errors.test.ts`, `src/api/credit-errors.test.ts`, `src/api/template-errors.test.ts` | 23 passed |
| `src/domain/document.test.ts`, `src/features/documents/editor.test.tsx`, `src/features/documents/final-lifecycle.test.tsx` | 23 passed |
| `src/features/documents/payments.test.tsx`, `src/features/documents/final-lifecycle.test.tsx` | 16 passed |
| `src/features/projects/projects.test.tsx`, `src/features/projects/projects-actions.test.tsx`, `src/features/projects/projects-ux.test.tsx` | 15 passed |
| `src/features/billing/billing.test.tsx`, `src/features/billing/model.test.ts` | 38 passed |
| `src/features/billing/billing.test.tsx` | 26 passed |
| `src/features/documents/final-lifecycle.test.tsx` | 11 passed |
| `src/features/timesheets/workflow.test.ts`, `src/features/timesheets/model.test.ts`, `src/features/timesheets/timesheets.test.tsx` | 50 passed |
| `src/features/customer-accounts/roles.test.tsx`, `src/features/customer-accounts/dialogs.test.tsx`, `src/features/customer-accounts/statement-tax.test.tsx` | 29 passed |
| `src/features/reports/reports.test.tsx` | 55 passed |

Some suites appear in more than one check; the counts must not be added as
unique coverage. Source-level spot checks were also used for selected runtime,
database, storage, email and contract assertions.

## Route inventory and backend limitation

A local source comparison matched all 332 generated API method/path pairs to
the tenancy matrix catalogue, with no differences. This is not equivalent to
executing the Rust test or testing endpoint behavior. The attempted
`cargo test --manifest-path rust_api/Cargo.toml --test tenancy_matrix_test route_table_is_fully_catalogued`
could not start because Cargo was unavailable. No backend tests are claimed as
run. The source reference and coverage ledger remain incomplete.

A local source extractor also generated [332 handler index rows](api/handler-index.md)
from the router references and Rust handler signatures. Direct guard-call
extraction is heuristic and does not represent delegated checks or conditional
branches; it is not a substitute for the pending endpoint-by-endpoint audit.

## Documentation integrity checks

- All 2,030 local Markdown link targets under `docs/source-reference/` existed
	after the latest edits.
- No trailing whitespace was found in the 58 Markdown files in the reference
	directory.
- The handler index was regenerated and spot-checked to ensure request types
	exclude return types and direct guard calls are bounded to the indexed
	handler. The index remains discovery-only, not an authorization audit.
- Worker detector, consumer, purge inventory, backup-format, and restore
	precondition claims were checked against their Rust implementation and
	executable entry point; no worker, purge, or restore operation was executed.