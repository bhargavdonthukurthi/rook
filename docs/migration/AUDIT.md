# Existing application audit

## Architecture and navigation

`lib/main.dart` initializes supported Firebase platforms, native-only Crashlytics, `AuthService.init()` and `MaterialApp(title: 'SoloHQ')`. Light/dark and organization seed colors rebuild through ChangeNotifier listeners. Web has no Crashlytics hooks through this native integration.

`AuthGate` chooses login, organization creation, organization picker or HomeShell according to global Session. There is no named route table or router dependency in pubspec. HomeShell selects a module by index or module ID and builds screens in an IndexedStack. Details/editors/settings use Navigator pushes, dialogs and selected-detail state. Current route cells in the inventory describe these entry points; they are not invented URLs.

The 12 top-level entries are dashboard, projects, clients, quotes, invoices, payments, employees, timesheets, payroll, letters, doc_stamper and team. Settings has ten sections: organization, branding, modules, preferences, taxes, team, security, notifications, integrations/API and data export. Settings reuses TeamScreen. Line-item, custom-row and table-config screens are document editor helpers; contract billing and employee financials are embedded workflows. PlaceholderSection exists but is not wired through the active settings registry.

Desktop shell uses a 900px threshold; sidebar auto-collapse is below 1100px with a user override. Shared constants also define 600/840 mobile classes. Other screens have separate breakpoints. Mobile navigation promotes dashboard/invoices/clients/projects and puts other modules in More. IndexedStack retains all visible screens: audit network traces to determine which offscreen screens fetch data at startup before making performance claims.

Visibility has dependency rules: timesheets appears if timesheets, employees or projects is enabled; payroll appears if payroll or employees is enabled. Initial module list optimistically enables everything; failed module loading keeps it. Backend base modules include team. Creation/settings preset registries contain older ten-module assumptions. Resolve current registry behavior against backend source instead of copying stale counts in ARCHITECTURE.md.

Global search is a 'coming soon' snackbar. The header bell reports 'No new notifications'; real worker draft review lives in Settings. These are placeholders, not a working search index or live notifications feed. The master specification's AI/offline/credit-note proposals are not existing frontend features to claim as migrated.

## State, models and data access

Current state management is predominantly StatefulWidget/setState, ChangeNotifier (authentication/theme), ValueNotifier (module updates, spreadsheet active cell and totals) and InheritedWidget (HomeShellController). There is no active Riverpod/Bloc repository architecture in pubspec. Large widgets own controllers, fetching, validation, calculations and presentation together.

`Session` is process-global: user, orgId, role, org refs/current organization, cached currency, token pair/session ID. `Database` is a static screen-facing API repository, despite its legacy name; it does not directly connect the client to Turso. It reads Session.orgId at request time and exposes typed deserialization around dynamic JSON. Payload adapters are consequential business code: snake_case keys, metadata merging, date serialization, omitted masked PII, document tables, additional tables and currency precedence.

The 4,000+ line `models.dart` contains mutable UI models and persisted DTOs, JSON/string fallbacks and derived behavior. Domain families include:

- Documents: LineItemType/LineItem/CustomTable, draft Quote/Invoice, persisted Document, DocumentStatus/Transitions, InvoiceSummary/Payment.
- Workforce: CompensationComponent/Compensation, PayGroup/PayRateRule/EmployeeLeave, Employee, EmployeeDocument/Assignment/Department, TimesheetEntry/Summary.
- Contract/job costing: Contract/ContractItem/ChangeOrder/UnbilledWork, Project/Milestone/Expense, CostBreakdown/LaborHoursSummary and project/portfolio profitability DTOs.
- Organizations: Organization/OrgRef/AuthUser/OrgMember, TaxRate, AuditEvent, DashboardStats, Attachment, DeletedOrganization, NotificationDraft, ApiKeyScope/Info.
- Employee finance: Advance/Loan/Reimbursement/LedgerEntry/FinancialSummary, PayslipLineItem/Payslip/PayrollRun.
- Document production: OfferLetter, UndertakingLetter, LetterType/LetterRecord and StampPlacement.

The evidence JSON enumerates exact class names, declarations and calls for every file. Keep transport DTOs distinct from form drafts: Quote/Invoice and Document already have different roles. Preserve metadata and backwards-compatible defaults when converting persisted records.

## Backend, database and integrations

FastAPI in `backend/app/main.py` exposes `/api/v1`. Domain functions in `domain.py` own authorization-sensitive operations, money, lifecycles, numbering, project profitability, compensation/rate resolution, payroll, financial ledgers and atomic workflow APIs. Pydantic request schemas in `schemas.py` provide bounded fields and cross-field validation. `context.py` resolves principals, organization membership, role floors, plan entitlement and module checks. `turso.py` is the existing HTTP libSQL pipeline client; migrations retain relational core fields plus meta_json extensibility. Keep FastAPI/Turso and existing schema.

177 decorated routes are indexed with methods, payload annotations and role/module dependency signatures. This exceeds the older architecture status table's 66-route reference. Families include account/organization lifecycle, members, modules/preset preview, tax/branding, events, API keys/tools, worker drafts, employees/PII/documents/assignments/compensation, pay groups/rate rules/leaves, timesheets, contracts/SOV/change orders, advances/loans/reimbursements/ledger, payroll/payslips, clients/projects/profitability/milestones/expenses, quotes/invoices/status/payment/PDF, attachments and letters/dashboard. Not every backend capability has a standalone Flutter screen. Preserve existing API compatibility; do not invent UI features simply because an endpoint exists.

Most entity list endpoints return complete arrays, with some filters but no general cursor/page envelope. Events and notification drafts have bounded limits. TanStack Table alone cannot provide server pagination. Additive pagination/filter contracts are a potential requirement that needs separate backend approval and mobile/Flutter compatibility testing; bounded existing arrays are the honest interim mode.

OCI ObjectStorage runs on the backend. Authenticated multipart routes store branding, generated PDFs, letters and attachments; downloads proxy through organization checks, with storage behavior dependent on configuration. Inspect `main.py` upload/download handlers and `storage.py` for each fallback rather than assuming every file exists in OCI. Never move server PAR URLs/secrets into Vite configuration.

Backend dependencies: FastAPI/Uvicorn, httpx, pydantic-settings, PyJWT, bcrypt, cryptography, google-auth, python-multipart, pytest/pytest-asyncio and axiom-py. Existing worker handles reminders/retention/budget drafts and backups; no Redis/Celery or new database is required for this migration. Stripe/Shopify are extensibility analogies in the specification, not evidence of a live payment integration.

Frontend dependencies and disposition:

| Existing dependency family | Current purpose | React disposition |
|---|---|---|
| http | JSON, multipart, binary API | Browser fetch with typed transport and AbortSignal |
| Firebase core/auth + Google sign-in | Google popup → backend token exchange | Firebase browser SDK, lazy-load provider workflow |
| shared_preferences | Tokens/org preference/theme/local drafts | Explicit compatibility adapter; versioned draft storage; auth policy decision |
| intl | Currency/number/date | Central Intl-based display plus preserved currency exponent table |
| pdf/printing | Document layout, preview, rasterization/export | Dedicated lazy document engine; renderer selection requires fidelity spike |
| excel/archive/xml | XLSX cached values/merges and CSV parsing | Lazy parser/worker with equivalent limits; library selected after fixture/license review |
| file_picker/open_filex/path_provider/url_launcher | Files, save/open, external links | File input, Blob URLs, download/print, safe external links/mailto |
| flutter_svg and cached_network_image | SVG marks and image caching | SVG/browser image rendering; authenticated asset policy |
| lucide_icons_flutter | Icons | Central icon interface using tree-shaken Lucide React |
| shimmer/flutter_animate/fl_chart | Loading/motion/charts | Shared CSS states; lazy chart implementation chosen by real chart needs |
| firebase_crashlytics | Native crash reporting | Retain native integration; browser error telemetry remains a rollout requirement |
| cupertino_icons/bcrypt | Declared packages | Usage/license audit before choosing any browser substitute; never hash passwords in browser |

Deployment uses Cloudflare Pages plus static files on an Oracle VM through nginx/Docker Compose; backend/worker stay in those services. Production and staging workflows currently build Flutter only. SPA fallback exists. Existing cache rules treat `/assets/*` as immutable although Flutter assets are not all content-addressed; React should hash build assets and keep the HTML entry revalidated. Service-worker/cache lifecycle must be tested during side-by-side deployment, not assumed safe.

## Authentication, authorization and tenant boundaries

Password login uses backend `/auth/login`; Google web sign-in uses Firebase signInWithPopup then `/auth/firebase/exchange`. `/auth/me` loads account and accessible org refs. SharedPreferences stores backend access/refresh/session IDs; remembered org ID is revalidated against returned memberships. A single org is automatically selected; multiple orgs require selection.

ApiClient sends Bearer JWT, coordinates concurrent refresh with a shared future, retries a non-auth JSON request once on 401 and signs out after failed refresh. Upload/binary operations have their own paths and must be explicitly parity-tested rather than assumed to share JSON retry behavior. Logout tries to revoke the session and still clears local state when unreachable. Defaults are 15-minute access and 30-day refresh in backend settings; actual deployed settings were not inspected. Access claims identify the user; organization membership/role is checked per request, not accepted from a browser claim.

Roles are owner/admin/member/viewer with a platform-super-admin bypass. UI edit/manage convenience flags do not replace org_context checks. Keys are a separate principal with scopes and tenant-bound identity; human-only account/decision routes reject them. Member rules include role hierarchy, last-owner protection and password reset restrictions.

React needs organization ID in every server query key and API path; abort outstanding requests and clear tenant cache, form state, previews, revealed PII and drafts from memory on switching/logout. Late responses must never populate another tenant's view. Multi-tab refresh rotation needs coordination; parallel tabs with a revoked token can otherwise interfere. Never persist query caches containing employee PII by default.

Existing backend defaults are module enforcement `log`, transactional batches off, PII masking off and encryption/backup keys unset. These are defaults, not claims about production. `ARCHITECTURE.md` describes operational checks still pending. Read-only source inspection cannot certify production tenant isolation or atomicity. Tests under `test_tenancy_matrix.py`, member/auth/agent tests and live staging probes are essential gates.

## Dart business logic migration analysis

Dart is not just rendering. Classify client-only behavior separately from server-authoritative mirrored logic:

| Logic and evidence | Ownership today | Required migration treatment |
|---|---|---|
| `money.dart`, LineItem/CustomTable/documentSubtotalMinor, Quote/Invoice/Document breakdown | Python money counterpart plus Dart preview | Port exact order/exponents/sign/rounding; run shared fixtures. Server persisted totals remain authoritative. |
| InvoiceDefaults, suggested terms, issueTargetStatus, pre-issue predicates | Client workflow/default wording; backend enforces transitions | Preserve org due days/terms/bank/retention; member submits vs manager issues; snapshot phrase/default cases. |
| DraftStore and invoice/quote snapshot/autosave/restore/leave/keyboard guards | Client-only | Port storage failure tolerance, base updated time, restore/discard prompts, modified-field state and save-before-PDF semantics. |
| Weekly timesheet threshold resolution, working-day inference, ordered daily/weekly regular-hour allocation | Client computes submitted regular/overtime across project rows; backend resolves rates/validates entries | Port day/project allocation and blank/delete semantics; compare whole-week output. Do not replace with naive per-row overtime. |
| CustomTable header rows/merge spans/numeric cells/sizing; sheet clipboard parser/controller | Client-only authoring; server consumes table structure/totals | Preserve `<<`/`^^`, protected computed/covered cells, paste/Enter/Tab/arrow traversal and row resizing. |
| SpreadsheetParser and ExcelImportService | Client-only import workflow | Keep limits, cached formulas (no formula evaluator), sheet/header selection, amount authority, append compatibility and rectangular normalization. |
| PdfService and table_layout modules | Client-only document generation; backend stores bytes | Rewrite document layout engine explicitly; preserve letters, glyphs, branding, totals, headers, merges and page breaks. Storage endpoints do not generate these PDFs. |
| Doc Stamper + StampPlacement | Client-only | Preserve input/page selection, relative coordinates/clamps, drag/resize/visibility, export every page. Current export rasterizes PDFs at 150 DPI; vector preservation would be a documented improvement requiring validation. |
| computeInvoiceSummary and QuoteSummary, client statement aggregates and date filters | Client aggregations, backend analytics also available | Capture current inclusion/date/avg-pay rules; surface mixed currencies separately. Resolve frontend/server semantic differences explicitly. |
| Loan EMI preview | Dart unrounded preview; backend installment uses integer rounding/truncation | Server is authoritative; port preview then compare rounding/zero-interest/residual cases. Do not silently standardize all financial math to one rounding rule. |
| PII hidden flags/employee payload omission, document ID choice, display-name metadata, expiry warning predicates | Client interpretation plus server masking/permission | Omit hidden values from saves; explicit reveal lifecycle; fetch IDs only with permission for generated letters. |
| Preset/module choices, local status labels, payroll capability predicates | Client workflow state; backend checks actual eligibility | Reconcile registry drift; central policy adapters. Capability controls must still accept server denial. |
| Project milestone/retention draft construction and separate linkage saves | Client orchestration plus unused dedicated atomic API methods | Record observed behavior; test dedicated server workflows; seek approval for behavior changes where defaults or authorization differ. |
| Compensation labels/rates, finance DTO amounts, profit DTO rendering | Server-computed values with Dart display helpers | Preserve currency exponents; some rate/item models hardcode divide-by-100 despite broader currency support. Test 0/3 decimal records explicitly. |

Money order is: rounded line/table rows → subtotal → discount (fixed or percent) → net → tax → shipping/adjustment/round-off → gross total → retention → balance less payments. Half-away rounding, percent thousandths and BigInt percentage products exist in Dart. Exponents are 0, 2 or 3. Legacy REAL mirrors and nullable minor breakdown fields remain by design. Never sum multiple currencies or recompute saved PDF total from formatted pieces. JSON integers beyond JavaScript's safe range need explicit rejection/lossless transport review; converting already-rounded JS numbers to BigInt does not recover precision.

Validation is spread across Flutter field validators, workflow preflight and Pydantic/domain rules. `source-evidence.json` contains validator excerpts for every Dart file. Important constraints include required names/client selections, numeric dates/rates/percentages, invoice lifecycle locks, positive payments that round nonzero and do not exceed balance, member role restrictions, masked PII omission, repayment caps, payroll states/exceptions, timesheet locked rows, and import bounds. Zod mirrors user feedback; server remains authority. Before each module is implemented, extract each actual field and boundary into its parity fixtures; static excerpts alone do not prove those edge cases pass.

Import bounds: 10 MiB source, 40 MiB expanded workbook, 10,000 rows, 100 columns, 100,000 cells. XLSX uses cached formula results and rejects unavailable ones; literal merge sentinels are reserved. Header detection must not consume merged body anchors. Append requires matching columns/order and disabled auto-amount; imported amounts are preserved. CSV includes quoted cells, delimiter and decimal handling. These are substantive data transformation contracts.

## Files and documents

Document forms generate PDF locally, save business document via the API and upload PDF bytes separately. A saved document and failed PDF upload are distinct states; retry must not create a second invoice. Downloads use authenticated byte APIs and browser save/open behavior. Client statement generation is local. Letter generation selects among all LetterType values, changes required fields by type, optionally reveals employee identification, uploads metadata+PDF, then lists/downloads/deletes history.

Employee generic attachments and compliance documents have distinct models and UI paths. The prior audit plan records visibility inconsistencies; current endpoints include employee document and attachment workflows. Validate shared file identity/metadata and deletion effects against current source/runtime before claiming they are unified. Brand assets support logo, letterhead, stamp and signature with Arabic name/font and selectable document templates. Doc Stamper is a local tool, not a persisted server stamping workflow.

## Shared UI and technical debt

Reuse-worthy foundations already exist: AppTheme/tokens/org seed, ModulePage/SectionCard/TField/DateField/AppDropdownField, ResponsiveDialogShell, BankDetailsField, totals/action/status components, PageHeader/WorkspacePanel/MetricStrip/ToneBadge/SegmentedFilter/StateMessage/SkeletonRows, mobile cards/entity tiles, quick-add dialog, deleted-org restore panel, spreadsheet preview/editor. React should preserve the product vocabulary while improving implementation, not translate widgets verbatim.

Evidence-backed debt and open questions:

1. Monoliths: common.dart exceeds 5,000 lines; employees exceeds 4,000; projects/models/PDF/employee finance are similarly large. Repeated quote/invoice editors, status badges, table headers and form shells encourage drift.
2. Hardcoded colors/breakpoints/currency fallbacks remain despite central tokens. Existing token naming differs from the skills' spacing names; choose a numeric/token contract once and document it.
3. Global mutable session and request-time org lookup require careful async boundaries. Tenant switch UI resets by KeyedSubtree, but query cancellation must be explicit in React.
4. Project milestone invoice and retention-release code perform separate saves despite dedicated backend workflow methods. Treat duplicate/partial failure and default retention policy as high-risk cases.
5. Backend supports optional document `expected_updated_at`; Database._documentPayload does not send it. Draft base-time warnings alone do not prevent lost updates. React should use it after contract tests confirm the current endpoint semantics.
6. Timesheet weekly save submits several operations concurrently; partial failures can persist some rows. Preserve visibility of what saved; propose transaction API only if needed and separately approved.
7. Mixed-currency list summaries and hardcoded two-decimal compensation/timesheet/contract-item helpers need explicit parity decisions. Correctness changes need documented acceptance, not silent redesign.
8. Browser token persistence and cross-tab refresh need an explicit policy. HttpOnly cookies would require backend/CORS/CSRF changes; do not introduce them under a frontend-only approval.
9. Global search/bell are placeholders, not scope to quietly invent. Offline sync and credit notes are deferred. No React/Storybook/browser visual-test infrastructure currently exists.
10. `.orig`/`.rej` artifacts exist; they are not active Dart screens. Prior audit plan and master status tables contain stale counts/claims. Keep them as context and validate current behavior.
11. Operational defaults and real-Turso/OCI/provider deployment are not runtime-verified here. Frontend modernization cannot certify those dependencies by itself.

## Existing test evidence and present limits

26 Flutter files cover money/formatters/default invoice flows/drafts/status, employee quick-add/PII/model behavior, timesheet workweek/ops models/screens, spreadsheet import/dialog/preview/clipboard/grid/merges, PDF headers/letterhead/layout/page grouping, error sanitization and line-item performance. The widget smoke test is not a substitute for a real browser journey. Native Crashlytics test coverage does not cover browser crash reporting.

29 backend files cover auth/member security/tenant matrix/agents, documents/lifecycle/numbering/payments/money/storage/projects, operations/employees/compensation/timesheets/contracts, employee finance/payroll/profitability, migrations/presets/domain/events/automation/observability and libSQL integration. Tests use fake DB/API worlds; configured libSQL tests differ from real Turso Cloud certification. Historical passing counts in docs are not current execution results.

Attempted baseline commands: system `python3 -m pytest tests/ -q` in backend failed because pytest is absent; `flutter --version` failed because the launcher cannot update `/Applications/flutter/bin/cache`. No tests ran successfully in this audit. Runtime/manual/a11y/performance evidence is pending and all migration inventory validation states say so.
