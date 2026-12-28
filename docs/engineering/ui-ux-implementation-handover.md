# UI/UX implementation handover — 19 December 2026

Status: implemented source changes, awaiting owner review. This is not app-wide visual acceptance or a release certification.

## Scope and existing work

The supplied UI/UX master context was used as a requirements reference. Its historical reports were reconciled with source. The checkout already contained shared table sizing, column preferences, compact tokens, record badges and several consumer changes, plus a local `frontend/.env.development` edit. Those edits were preserved. No environment, dependency, database-schema, financial calculation, authorization, CI or deployment changes were made.

Existing operational/report separation was found in documents, employees, payroll, timesheets, projects, accounts, suppliers, inventory, goods ledger, price-book items/lists, payment applications, sales and dashboard sources. No KPI was removed by this implementation. These observations establish source coverage, not rendered layout acceptance. Other routes, including specialized studios and editors, were not comprehensively reviewed visually.

## Changes in this implementation

| Files | Result |
| --- | --- |
| `frontend/src/design-system/email-preview.tsx`, `communications.css`, `index.ts`, `tokens.css` | Shared server-rendered email display, desktop/mobile/plain-text formats, inert links, sandboxed frames, loading/error states and responsive composer layout. Removed the previous cosmetic dark-mode simulation from consumers. |
| `frontend/src/api/communications.ts` | Preview request accepts cancellation through the existing API client. No backend API change. |
| `frontend/src/features/documents/email-composer-page.tsx` | Side-by-side desktop compose/preview; mobile switch retains edits; automatic debounced preview with query identity and cancellation; compatible templates only; confirmation before replacing edited message; compact real document context; message options disclosed separately; send confirmation, duplicate-submit guard and preserved edits on error. A draft quote is issued through the existing guarded endpoint only after Send confirmation, followed by PDF generation/upload and sending. Cancel/preview does not issue. |
| `frontend/src/features/documents/document-editor.tsx` | Quote creation saves and continues to the composer when policy permits. Policy-required quotations submit for internal approval. Loading a policy fails closed for the Send action while retaining Save draft. Legacy quotation issuance uses the existing quote issue endpoint instead of the generic `approved` status transition. Invoice workflow is retained. |
| `frontend/src/features/documents/document-page.tsx`, `document-status.tsx` | Shared record action grouping, PDF in overflow, Send for ready/unsent quotations and Record decision for sent quotations where permitted. Internal approval remains distinct. Customer decisions use the existing evidence/source dialog rather than bare status shortcuts. Compact quote path includes Awaiting customer and conditionally includes internal approval. Existing status badge remains beside the reference. |
| `frontend/src/design-system/display.tsx`, `frontend/src/features/documents/quote-kanban-board.tsx`, `quote-revisions-panel.tsx`, `frontend/src/features/reports/document-report-page.tsx` | Customer-facing Accepted terminology; backend enum `approved` retained. Internal approvals retain approval terminology. Report formulas unchanged. |
| `frontend/src/features/settings/email-templates-section.tsx` | Shared authentic HTML/plain-text preview, searchable organization template list, active/archived filter, explicit default/system/version indicators, row action overflow, delete confirmation, action error feedback and optimistic-version guard for editing. Version history and restore remain available. |
| `frontend/src/features/documents/document-communications.tsx` | Public/private access selector and required recipient for newly created private links. Existing unrestricted OTP links are accurately labeled. Failed-delivery retry opens the dedicated composer with the actual document kind, recipient and subject instead of the old invoice-only modal. |
| `frontend/src/features/portal/portal-document-view.tsx` | Accepted wording in customer decisions and receipts; organization bank details no longer automatically appear on quotations. Explicit document bank content is retained. |
| `rust_api/src/db/portal.rs` | Owner decision notification CTA uses the configured canonical app URL and authenticated `/org/{org_id}/quotes/{document_id}` route. Customer link tokens are no longer included in that owner CTA. |

## Existing quotation KPI mapping

All nine metrics already have the destination `/org/:orgId/reports/commercial`, guarded by the quotes module rather than sales. No metrics or definitions were relocated or recalculated in this change.

| Metric | Existing source / scope |
| --- | --- |
| Total quoted | `financialSummary` in documents/model.ts: priced document totals grouped by effective currency, including archived records and revisions returned by the list API. Rates-only excluded. |
| Accepted value | Same function, `approved`/`paid` statuses. Only the displayed label changed. |
| Other value | Same function, all remaining statuses. |
| Win rate | `get_quote_analytics` in Rust documents.rs: latest active accepted / (accepted + declined). |
| Conversions | Same analytics function: distinct source quote IDs on non-archived invoices. |
| Average revisions | Same function: mean revision number for latest non-archived quote rows. |
| Average approval rounds | Same function: count of quote responses / distinct responded documents. |
| Under negotiation | Same function: non-archived latest quotes with the existing commercial stage. |
| Overdue follow-ups | Same function: eligible active statuses with past next-follow-up timestamp. |

Monetary and negotiation scopes intentionally differ as in the existing implementation; neither is a current-page subtotal. Column persistence and export behavior were not changed by this implementation.

## Historical backend limitations after the UI-only passes

- The current send endpoint creates a new public link and revokes an existing active link. It cannot email the existing persistent bearer link. The composer defaults to no new link and blocks new-link sending when its current/fresh source lookup finds an active link. This is a UI guard, not an atomic server guarantee against concurrent link changes. Use Share to manage access. Full persistent-link reuse needs separately scoped backend work; no auth model was added.
- Preview renders subject, preheader and message with the current server renderer, but cannot reproduce the final delivery URL, attachment, sender envelope, custom CTA/closing content, or exact immutable template version. The UI explains relevant limits. No live links are created by preview. The renderer has no genuine dark preview mode, so the misleading control was removed.
- Sender configuration and preview endpoints remain manager-only. Member sending does not gain access to settings or privileged preview APIs.
- Existing different-currency-precision delivery formatting limitation remains visible. No financial arithmetic was changed.
- Owner notification URLs now use `validated_public_app_url()`. Its existing configuration chooses `PUBLIC_APP_URL`, or an eligible production CORS origin, with localhost fallback allowed in development. Live configuration and delivery were not inspected or changed.
- No missing email triggers, CC/BCC, scheduling, draft persistence, modules, providers, APIs or migrations were added. Broad route-by-route visual acceptance remains outstanding.

## Owner review and verification

Review draft quotes with policy disabled/enabled, authorized internal review, Send cancellation, issued-unsent/sent quotes, manual decisions, accepted conversion, historical revisions, quotation/invoice/credit-note composers, failed delivery retry, template library/history, public/private sharing, and customer portal receipts. Use desktop and mobile, both themes and sidebar states. Existing table preference changes also need owner review; they predate this implementation.

Verification: **PENDING**. No tests were created or changed. No tests, builds, lint, formatting, type checks, browser automation, verification scripts, dev servers or CI were executed. Read-only Git/source inspection was performed. There is no `.verification/runs/latest/` directory; `.verification/latest_run_id` points to `20261219_003222_fcc23801`, whose report contains only two synthetic framework checks on an older dirty revision. It provides no application verification evidence for these changes.

Optional developer-run commands from the repository root, when ready:

```sh
./scripts/verify.sh frontend
./scripts/verify.sh backend
```

No commit, push, merge or deployment was performed. Owner visual acceptance is pending.


## Remaining UI implementation — second pass

Status: remaining source-level UI changes implemented, awaiting owner visual review. No application execution or verification was performed in this pass. The backend limitations listed above remained outside that UI pass; the subsequent backend implementation below supersedes them.

### Shared framework changes

- `data-table.tsx` now guards the non-operational layout path, reattaches width observation after loading/error states, measures an inert intrinsic copy of all currently displayed rows and headers, and removes that copy immediately. The previous live-width measurement fed allocated widths back into sizing and indexed cells as though only one row existed. Monetary/reference/date/status floors can exceed their preferred maximum when needed to retain complete values. No manual widths or measurement results are persisted.
- `table-columns.ts` assigns semantic kinds from supported stable field IDs, honors explicit variants/metadata and treats required text identities as flexible identity columns. `operational-table-preferences.ts` keeps both actions variants structural and outside the chooser. `operational-columns.tsx` uses the concise Columns trigger while retaining the existing searchable editor, keyboard reorder and Apply/Reset behavior.
- `row-actions.tsx` and `data-table.tsx` move inline row actions into the terminal menu in compact operational action cells. Existing handlers, links, role conditions and explicit inline-action variants are retained. Monthly review uses the same menu. Ordinary record lists use page scrolling vertically; genuinely wide tables retain contained horizontal scrolling.
- `tabs.tsx` supports at most two desktop rows for both status and record tabs before contained scrolling. It uses local horizontal scrolling to reveal the selected tab rather than scrolling the entire document.
- `highlights-panel.tsx`, `display.tsx` and `components-record.css` keep the status directly beside the record title, apply record badge presentation even inside status fragments, omit explicitly optional blank metadata, retain legitimate zeros, and keep annotated financial values visible on mobile and beyond the optional-field cap. Record secondary actions wrap with consistent gaps.

### Consumer changes

- Client/project/supplier lists: active domain/archive filter chips participate in the record workspace with the shared search/reset behavior. Payment listings now use the operational page shell, removing the duplicate list heading. Monthly timesheets expose removable month/project/status chips and an atomic clear action.
- Client, employee, project, supplier, customer-account, sale, inventory, payslip and payroll-run highlights: annotate actual financial values and optional fields. Payroll runs and payment applications always show status beside the reference, including states represented by a lifecycle path. Payment applications display their real reference as the title, preserve the application number in object context and avoid repeating the reference as a summary field.
- Documents listing: optional Revision, Next follow-up and invoice Retention columns use existing authorized row data and default to hidden. Quotation validity uses its actual expiry before legacy due-date fallback. There are no new per-row data requests; export payloads are unchanged. Owner display names are not invented where listing data provides only a numeric owner ID.
- Quotation creation: Share saves the draft and opens the record's share dialog. Opening/canceling that dialog does not issue. Link creation performs the existing guarded issuance only after the explicit create action. Send and Share both re-read the existing internal policy/history before issuing through `quote-dispatch.ts`; required internal approval is explicit. Already-approved revisions can continue to Send from the editor. Internal rejection can return an unissued quotation to correction without presenting it as a customer decision or forcing a new issued revision.
- Commercial quotation controls are disclosed separately, preserve unsaved edits when navigating away or changing record sections, retain the current owner when owner choices cannot be loaded, and no longer promise an unavailable email reminder trigger.
- Template settings separate organization templates from built-in messages. Custom editing and preview share the desktop layout and stack on mobile. Editing has route-leave protection, discard confirmation before replacing/restoring drafts, current-version feedback, explicit save guards and purpose-specific variable help. Switching library tabs retains editor state; protected system templates remain protected.
- Customer portal: one main status display, appropriate date urgency in the action rail, Accepted terminology in the urgency helper, Prepared for on quotations, and no decision controls for drafts. Document tables, calculations, receipts, OTP and permission enforcement are unchanged.
- Reports directory: searchable authorized destinations, accessible links, truthful empty states and separate existing weekly/monthly timesheet report links. No KPI formulas or aggregation scopes were changed.

### Source coverage and report destinations

All workspace paths below are relative to `/org/:orgId`. Existing module, role and capability guards remain in the router, page and API; column visibility does not grant access. This is a source inventory, not a claim of runtime or visual acceptance.

| Family | Existing source under `frontend/src/features/` | Page/interaction coverage | Existing report destination |
| --- | --- | --- | --- |
| Dashboard | `dashboard/dashboard-page.tsx`, `retail-dashboard.tsx` | Action workspace; analytics remain in report branch | `dashboard?section=report` |
| Quotations | `documents/documents-page.tsx`, `document-page.tsx`, `document-editor.tsx` | Operational list/Kanban, configurable columns, record status/actions, conditional review, create/send/share, revisions and decisions | `reports/commercial`, all nine metrics mapped above |
| Invoices/credit notes | Same document list/detail sources | Existing document engine; balances/payments/retention retained; dedicated composer | `reports/financial/invoices`, `reports/financial/credit-notes` |
| Payments | `documents/payments-page.tsx`, `payments-table.tsx`, `received-table.tsx` | Operational payment records, source/method controls and existing allocation | `payments?section=report` |
| Clients | `clients/clients-page.tsx`, `client-page.tsx` | Shared configurable listing and record highlights; existing edit/statement actions | Record statements; no removed organization KPI |
| Customer accounts | `customer-accounts/accounts-page.tsx`, `statement-page.tsx` | Configurable list; account detail balances and existing payment/sale actions | `customer_accounts?section=report` |
| Projects | `projects/projects-page.tsx`, `project-page.tsx` | Operational listing, compact record highlights; specialized contracts/billing retain their existing grids | `projects?section=report` |
| Employees | `employees/employees-page.tsx`, `employee-page.tsx` | Table/cards, existing fields and permissions, compact employee metadata | `employees?section=report` |
| Timesheets | `timesheets/timesheets-page.tsx`, `monthly-page.tsx`, `monthly-review.tsx`, `day-view.tsx` | Weekly/day/monthly operational views and existing review controls | `timesheets?section=report&view=weekly` / `view=monthly` |
| Payroll | `payroll/payroll-page.tsx`, `run-page.tsx`, `payslip-page.tsx` | Run listing, status beside record title, visible financial highlights; existing calculate/approve/pay recovery | `payroll?section=report` |
| Payment applications | `payment-applications/payment-applications-list-page.tsx`, `payment-application-detail-page.tsx`, form | Configurable list, reference/status, existing submit/certify/invoice actions and detailed document grid | `payment-applications?section=report` |
| Inventory | `inventory/stock-page.tsx`, `item-stock-page.tsx` | Stock records, semantic sizing and visible item price/context | `inventory?section=report` |
| Suppliers | `suppliers/suppliers-page.tsx`, `supplier-detail-page.tsx` | Configurable list and supplier/payables record, existing purchase/payment actions | `suppliers?section=report` |
| Goods held | `goods-ledger/goods-page.tsx` | Existing operational ledger and shared table behavior | `goods_ledger?section=report` |
| Price book | `price-book/items-page.tsx`, `price-lists-page.tsx`, `price-list-page.tsx` | Configurable item/list records; specialized price-edit grid retained | `price_book?section=report`, `price_book/price-lists?section=report` |
| Sales | `sales/sales-page.tsx`, `sales-register.tsx`, `sale-page.tsx` | Operational register and sale context; all financial highlights retained | `sales?section=report`, `sales/reports` |
| Letters | `letters/letters-page.tsx`, `letters/compose/compose-page.tsx` | Existing operational history uses shared tables; composition remains specialized | No removed aggregate KPI |
| Team/notifications/recurring invoices | `team/team-page.tsx`, `notifications/notifications-page.tsx`, `documents/recurring-page.tsx` | Existing shared operational lists retain their guards, filters and actions | No removed aggregate KPI |
| Settings | `settings/settings-page.tsx` and sections | Existing common shell/width retained; email library completed above; unrelated forms not rewritten | N/A |
| Document design/stamper/POS | `documents/templates/`, `stamper/`, `customer-accounts/sale-pos-page.tsx` | Existing specialized editors intentionally retained; operational sizing is not applied to commercial line items/canvas tools | N/A |
| Public portal/personal worker workspace | `portal/`, `my-timesheet/` | Portal refinements above; employee-only workspace retained | Existing route guards retained |

The full registered paths are recorded in `docs/source-reference/ui-routes.md`, now including the composer and report routes and correcting the historical quotation-recurring entry (only invoices have that route).

### KPI preservation beyond quotations

No further metrics were removed in this pass. Existing financial summaries remain in document reports and payment reports; headcount/fixed-pay summaries remain in the workforce report; weekly/monthly hours and overtime remain in their timesheet report branches; run counts/review/ready/net-paid metrics remain in `PayrollSummary`; project financials remain in its report branch; account balances, payable totals, stock counts/value, goods holdings and price-book summaries remain in their respective report branches above. Existing source filters, currencies, roles and partial-dataset descriptions were retained. This work does not reinterpret them as new organization-wide aggregates.

### Review status

All changes in this pass are source edits. No tests were written or changed, and no tests, builds, lint, formatters, type checks, browser automation, dev servers, dependency installs or verification scripts were run. No live email/link action or database mutation was executed. No commits, pushes or deployments were performed. Visual acceptance and formal verification are **PENDING**. The developer commands remain `./scripts/verify.sh frontend` and `./scripts/verify.sh backend` when the owner chooses to run them.


## Backend email completion — 20 December 2026

Status: implemented in source; **Verification: PENDING**. This section supersedes the historical backend limitations above. No tests were written or changed, and no checks, application execution, live email actions or database migrations were run.

### Share-link reuse

- Migration **90** adds nullable `document_share_links.token_enc`. Production link creation stores an encrypted token with the existing email secret helpers and retains the existing hash-based public verification. No applied migration was edited. API startup applies the new migration; this task did not start the API or apply it.
- Document and client-statement sends select an existing active link, including a quotation-family link only for quotations, and retain its token, recipient restriction, OTP requirement, permissions, payment flag and expiry. Lookup/create and expected-settings comparisons occur inside one immediate transaction. Multiple active links or changed/revoked previewed links fail rather than silently replacing access.
- Historical hash-only links cannot supply their original token. An authorized composer can paste the original canonical application URL; the backend verifies it against the active link and persists an encrypted copy on Send. A mismatch fails. Explicit link replacement remains in Share.
- Read-only contextual previews generate an encrypted, user/org/entity-bound plan when a new link is needed. The exact preview URL is activated only on Send; the plan expires after 15 minutes. Preview does not create a database row, revoke a link, issue a quote, allocate a reference or send email. New email-created links remain public, 30-day links; use Share first for private access.
- Encryption uses the existing `PII_ENCRYPTION_KEY` configuration/key ring and existing development fallback. Preserve old decryption keys during rotation. Ciphertext and raw tokens are excluded from ordinary link listings and audit payloads; do not log preview bodies or send payloads. Backups contain encrypted token storage. Loss of keys requires the original URL or explicit replacement, rather than token reconstruction.

### Shared preview and send rendering

- `rust_api/src/email/document.rs` resolves tenant-scoped compatible templates, immutable current-version IDs, native system fallback and legacy overrides once for both previews and sends. Seeded library example text is not used as document content. Quotation revisions, client statements, rates-only quotes and currency exponents use authoritative record context; monetary display uses integer arithmetic.
- Subject, preheader, message, custom CTA and closing use the same renderer, escaping and variable validation. Editable templates retain variables until rendering, including future draft references and portal URLs. Library previews remain sample-context previews; document/statement previews use actual tenant context.
- Existing preview requests now accept `document_id` or `statement_client_id`, recipient/link options and expected template version. They return rendered HTML/plain text, sanitized resolved sender/Reply-To, exact template version, attachment metadata, link state/settings, optional link plan and document version. Contextual previews permit existing edit roles with module/tenant guards; generic template-library preview and provider settings retain manager authorization.
- Sends accept the optional original URL, link plan, expected template/sender/link settings and document version. Configuration changes or stale context reject sending. Existing provider idempotency keys are retained across retries of the same composer content. A PDF load failure now aborts the send instead of silently delivering without the promised attachment.
- Document composer and client-statement dialog consume these server previews. Preview URLs are inert in the shared display. Older links request their original URL explicitly. No provider credentials are returned to member composers. The library editor previews saved CTA/closing content, includes both fields in historical comparisons and guards its actual immutable version ID. Invoice reminder templates remain eligible for invoice composition.

### Practical boundaries and owner review

Draft references and draft PDF preparation still occur only after the explicit send action, so the preview labels unassigned references and may show no PDF before Send prepares one. Preview reports attachment metadata, not a downloaded PDF preview. Sender resolution does not prove external provider acceptance or recipient delivery. Public link state can change later through normal authorized sharing actions. No scheduling, CC/BCC, new mail triggers or providers were added.

Changed backend sources: `rust_api/src/db/portal.rs`, `routes/portal.rs`, `routes/communications.rs`, `email/mod.rs`, `email/document.rs`, `email/renderer.rs`, `migrations/mod.rs`. Typed adapters and composers are in `frontend/src/api/communications.ts`, `features/documents/email-composer-page.tsx`, `features/clients/client-page.tsx`, `features/settings/email-templates-section.tsx` and `design-system/email-preview.tsx`.

Owner review should cover encrypted and legacy links, private recipient match/mismatch, quotation-family reuse, revoked/expired links, concurrent link changes, expired preview plans, sender/template edits during composition, custom CTA/closing and variables, zero/three-decimal currencies, draft issuing/PDF preparation, attachment failures, member access and statement sending. Existing synthetic verification artifacts provide no application evidence for these changes.

Developer-run commands from the repository root, when authorized:

```sh
./scripts/verify.sh backend
./scripts/verify.sh frontend
./scripts/verify.sh migration
```

Migration execution, real delivery, owner visual acceptance and formal verification remain pending. No commits, pushes or deployments were performed.


## Owner UI correction — 20 December 2026

The latest owner direction supersedes the composer-preview and legacy-URL UI described above. Document and client-statement emails now use a single email form. Removed the preview pane, desktop/mobile/plain-text controls, compose/preview switching, live debounced rendering requests, preview refresh controls, obsolete split-layout CSS and original-URL compatibility fields. Template management retains its separate template-editing previews.

Record context initializes the actual sender, subject and message, and selecting a template loads resolved document values. Existing references appear as real values rather than template placeholders. Server template/sender/document guards, share-link reuse, recipient restrictions, attachments, send confirmation and duplicate-submit protection remain. Link lookup/create happens on Send; composers no longer reserve URLs while editing. Unavailable links direct users to Share rather than displaying old-link recovery instructions. Backend compatibility payload support remains outside the UI pending the separately requested cleanup.

Hosted database cleanup remains explicitly on hold while the owner reviews the UI. No database records were read, changed or deleted in this correction. No tests were written and no checks, builds, lint, formatters, browser runs or verification commands were executed. **Verification: PENDING.** Developer commands when authorized: `./scripts/verify.sh frontend` and `./scripts/verify.sh backend`.


## Cc/Bcc and shared action bars — 20 December 2026

Owner requested optional Cc/Bcc and a common correction for action bars floating above the bottom of the workspace. Both document and client-statement composers now use the shared `EmailCopyFields` component. Add Cc/Add Bcc reveals optional comma/semicolon-separated fields; edits participate in dirty-state and retry-key handling. Client parsing validates before document preparation, and server validation repeats before link/delivery side effects. Up to 50 total recipients are accepted, duplicates are removed case-insensitively and explicit Bcc takes precedence over Cc duplicates. The main To recipient remains visible as expected.

Existing document/statement send payloads add optional `cc` and `bcc` arrays. SMTP uses Lettre's recipient envelope and default Bcc-header stripping; Resend and Postmark receive their native copy-recipient fields. Bcc is excluded from rendered bodies, delivery responses and audit address fields; audit events record copy counts only. Existing recipient-bound portal access is unchanged. Copy lists remain in the open composer on failure; the existing delivery-history schema does not persist or restore copy-address lists when opening a new composer from a historical failed delivery. No schema migration or new route was introduced for Cc/Bcc.

The footer defect originated in the shared `.form-page-body` bottom spacer (`space-64 + space-48`), which left a gap after the sticky bar. Shared shell/main layout now passes available vertical space to `FormPage`; form bodies use a flex column, the common `.form-actions` fills remaining space with an automatic top margin, and the trailing spacer is removed. Footer height stays content-driven, wraps actions, uses an opaque surface and respects safe-area padding. Settings dirty-action bars use the same bottom edge instead of a floating inset. This applies through the existing common layout/styles, rather than per-route positioning patches. Specialized editor docks, column-picker footers and modal scrolling were retained.

Email footer actions show Send followed by Cancel. The document attachment is a named PDF row above the common action bar; it is not a nonfunctional attachment checkbox. Unavailable attachments still fail sending rather than silently disappearing.

Implementation is source-only. Hosted database cleanup remains on hold. No real mail, database changes, tests, builds, formatters, lint, type checks, browser automation or verification scripts were executed. **Verification: PENDING.** Owner review is pending across long/short forms, settings, mobile/desktop and both themes. Developer commands when authorized: `./scripts/verify.sh frontend` and `./scripts/verify.sh backend`.


## Optional PDF and composer refinement — 20 December 2026

Owner requested an actual PDF attachment checkbox and a less sprawling email form. Document emails now default to `Attach PDF` checked. The typed send adapter passes `attach_pdf`; unchecked skips PDF generation/upload, the backend PDF-reference guard, storage download and attachment metadata. Checked generates a missing/stale PDF through the existing document engine for quotes, invoices and credit notes, and explicitly requested attachments fail if no PDF is available. The optional API field retains existing behavior for callers that omit it. No financial calculations, stored document data, recipient restrictions or share permissions were changed.

The shared recipient block now places Cc/Bcc disclosure beside To. Expanded fields use a responsive two-column desktop grid and stack on mobile; Remove clears the selected optional field. One concise helper replaces duplicate instructions. Duplicate Reply-to text is omitted when it matches From. The message box is seven rows and remains resizable; built-in document messages use readable sentences instead of repeating the pipe-separated financial/date summary. Custom template content remains intact. PDF selection and portal access are grouped, with the filename alongside the attachment checkbox. The inherited common footer remains in place.

These are source changes only. The running backend must be restarted with the updated code for attachment selection and updated message defaults to take effect. No app restart/build, test, formatter, lint, type check, browser run or verification command was executed. **Verification: PENDING.** Owner visual review is pending. Developer commands when authorized: `./scripts/verify.sh frontend` and `./scripts/verify.sh backend`. Hosted cleanup remains on hold.


## Projects maintenance UI removal — 20 December 2026

The Projects listing displayed `Repair converted quotes` to managers without checking whether any records needed repair. Its companion `Affected contract invoices` action opened a historical VAT/retention diagnostic. These were maintenance UI, not current project workflow or evidence that records are broken. Removed both listing actions, their dialogs, client-side state and request handlers from `frontend/src/features/projects/projects-page.tsx`, following the owner's instruction to remove UI for old logic. Backend maintenance endpoints were retained and were not invoked. Current project creation/edit/archive/delete, normal Reports and Export remain unchanged.

No hosted records were inspected, repaired or deleted. No tests were written or checks run. **Verification: PENDING.** Developer command when authorized: `./scripts/verify.sh frontend`.
