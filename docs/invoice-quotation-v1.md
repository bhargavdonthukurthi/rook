# Invoice and quotation excellence V1

Last updated: 2026-12-27. Working branch began at `9270754e`. Verification is pending; no tests have been run or added for this work.

The feature branch incorporates `origin/main` at `53ea356b`. Main now owns migrations 95–98. Migration 109 additively reconciles databases that previously recorded those version numbers for earlier development work; the invoice/quotation changes use migrations 110–119. Existing version records and data are preserved. This reconciliation and the combined branch remain unverified and need developer review before merge or deployment.

## Direction

Make everyday invoices and quotations simple while keeping contractor billing available in the same engine. Prioritize creation, customer selection, data preservation, editor clarity and routine operations before broader competitive features. Do not reset databases or delete data.

## Current audit

These are code observations, not end-to-end validation:

| Capability | Current assessment | Evidence / next step |
| --- | --- | --- |
| Shared editor and drafts | Implemented; usability and recovery unverified | `documents/document-editor.tsx`, `domain/draft-store.ts` |
| Existing and one-time customers | Implemented in code; unverified | Search, a compact one-time summary, and contextual customer creation now exist. Billing edits affect only document fields. |
| Standard and multi-table items | Implemented in code; unverified | Inactive items/tables are stored as typed editor-only metadata; only the active `items_json` affects calculations and PDF. Review conversion, revisions, size limits and API behavior. |
| Financials and custom tables | Implemented in frontend and Rust; parity unverified | Trace totals, validation, persistence and PDF before changing calculations. |
| Retention release | Implemented in code; unverified | Drafts reserve their source in migration 114; issuance and cancellation update the reservation and source status. The linked editor no longer edits the issued source. |
| Invoice payment and credit notes | Implemented in code; workflow unverified | Document detail and communications actions exist; backend derives balances and validates credits. |
| Quote revisions, acceptance and conversion | Implemented in code; workflow unverified | Issuing now uses the dedicated endpoint, customer decisions use the portal/manual decision workflow, and invoice detail links ordinary and rates-only source quotes. |
| Recurring invoices and reminders | Implemented in code; workflow unverified | Recurring page, API and worker exist; verify configuration and delivery. |
| Templates, branding and PDF | Implemented in code; unverified | Issuance requires a stored PDF and retains its object key. The PDF captures branding, and issued copies are protected against replacement; legacy recovery and object storage behavior need review. |
| Proforma, debit notes, reusable customer credits | Partially implemented | Numbered proforma snapshots can be issued with a retained PDF; sending, conversion and debit notes are not implemented. Multi-invoice payments recorded unapplied amounts, but a reusable customer-credit workflow was not found; new allocations now require the full amount to be applied. Existing amounts are untouched. |
| Refrens / Zoho comparison | Blocked | Public competitor websites returned proxy HTTP 403. Do not claim parity without sources. |

### Capability checklist

| Area | Assessment and evidence |
| --- | --- |
| Customer search and editable document billing details | Implemented in code; unverified. The document keeps `recipient`, `client_email`, `client_address` and `meta_json.client_tax_id`; saved customer records remain separate. |
| Customer and item quick creation | Implemented in code; unverified. Both use existing authenticated client/item APIs and organization-scoped cache invalidation. |
| Product/service search and customer pricing | Implemented in code; unverified. The document picker uses price-book search and now passes the selected customer for price-list resolution. |
| Numbering, dates, payment terms, notes | Implemented in code; unverified. Backend claims references; editor provides dates and presets. Custom terms are preserved when changing presets. |
| Tax, document discounts and totals | Implemented in code; end-to-end parity unverified. React `domain/document.ts` and Rust `db/documents.rs` both compute financials; server values are authoritative. The editor offers a custom tax rate as well as saved rates. Invalid financial cells in custom tables are now rejected; client-provided totals no longer replace calculated totals. |
| Item-level tax overrides | Implemented in code for ordinary items; custom-table parity unverified. |
| Item-level discounts | Implemented in code; unverified. Standard invoice and quotation lines support an optional percentage discount, applied to the rounded line amount before document-wide discount and tax. The editor, stored items, PDF, portal and accounting export paths carry it. Custom BOQ tables retain their own existing calculations. |
| Multiple tables, custom columns and section subtotals | Implemented in code; calculation and PDF parity unverified. The BOQ option is gated by existing project/milestone capabilities. |
| Retention, project/contract references, rates-only quotes | Implemented in code; unverified. Retention drafts reserve their source and issuance rechecks its balance. Preserve capability and entitlement checks. |
| Draft save, local recovery, duplicate, issue and PDF | Implemented in code; recovery, concurrency and failure handling unverified. Issue/PDF immutability remains an open risk below. |
| Customer portal, email, WhatsApp and communication timeline | Code exists; full delivery, permissions and failure behavior unverified. |
| Invoice payments, outstanding balances and credits | Code exists; allocation, reversal, currency and lifecycle behavior unverified. |
| Quote acceptance, rejection, requests for changes, revisions and conversion | Code exists; server transitions and full UX unverified. |
| Lists, search, filters, sort, export and archive | Code exists; mobile, pagination, bulk operations and performance unverified. Summary responses now include quote revision/issue fields, and issued quotes no longer advertise direct editing. |
| Recurring invoice drafts and reminder worker | Code exists; settings, scheduling, duplicates, delivery and consent unverified. |
| Templates, tax defaults, branding, bank details | Code exists; defaults, snapshots and lifecycle behavior unverified. |
| Proforma invoices and debit notes | Separate numbered drafts, PDF issuance and retention are implemented; delivery, conversion and debit notes remain missing. |
| Customer advances and reusable credits | Incomplete. The allocation API stored an unapplied amount but no reuse workflow was found. New allocations require full application; existing amounts remain intact. Credit notes against invoices are separate. |

## Progress and next steps

- [x] Implement inactive format preservation; distinguish the active format used for billing.
- [x] Add contextual customer creation and compact one-time customer editing without modifying customer masters implicitly. New documents now lead with customer selection and offer one-time entry on demand; unlinking keeps the document snapshot as a one-time customer. Customer and project search failures offer retry. Recovery and validation behavior remain unverified.
- [x] Add contextual price-book item creation, prefilling the current description and price when the currencies match. Quick customer and item creation now record idempotency keys atomically, allowing unchanged retries after an uncertain result; item creation enforces cost visibility.
- [x] Hide the payment application heading for non-contractor documents unless already present; expose existing financial adjustments on entry and after draft recovery.
- [x] Use selected customer pricing in the item picker, and preserve custom payment terms when changing date or retention presets.
- [x] Reject changes to issued invoices' stored client tax number, display name and salutation; other issued-document and PDF snapshot guarantees remain incomplete.
- [x] Avoid presenting a fabricated zero total when required numeric input is incomplete.
- [x] Require a customer name before issuing and reject priced or modified-quantity lines without descriptions at the API boundary, matching the editor. Unverified.
- [x] Validate document issue, due and retention dates in the API and require a valid issue date before issuing invoices, quotations or credit notes. Legacy non-date-only values need review. Unverified.
- [x] Validate document tax, retention, discount and adjustment bounds before financial arithmetic; the editor also rejects tax or percentage discounts over 100% and negative discounts.
- [x] Validate newly linked price-book item IDs against the organization in bounded batches. Archived items already on the document or inherited from its source quotation or credited invoice remain available as snapshots; newly selecting an archived item is rejected. Unverified.
- [x] Reject malformed or overflowing financial cells in custom tables, reject invalid standard-line numeric values and tax overrides, and derive stored totals from document items rather than client-provided total fallbacks. A nonzero supplied total that disagrees with the calculated total is rejected; total-only payloads must supply actual line items.
- [x] Include revision information in list summaries, hide direct edit for issued quotations, and use the normal back-office edit role guard for list actions.
- [x] Prevent duplicating from the editor while unsaved changes or an unfinished save step could be abandoned, and reset the workflow before starting the duplicate.
- [x] Separate issuing a quote from recording customer acceptance: use the issue endpoint, prevent generic status changes from recording customer decisions, and hide unissued quotes from portal responses. Pending internal approval no longer sets the issued timestamp, the quote board has a separate approval column, and recording a customer decision is visible on issued quote details. The editor becomes read-only after issue and links to the quotation.
- [x] Use the document's saved customer tax number in the portal and omit inactive editor-only item data from the customer-facing response. Block emailing a quotation before it is issued.
- [x] Convert an accepted quote into a reviewable draft invoice instead of changing a quote status or issuing an invoice without a PDF. Save the source quote and revision on reviewed conversions, validate new links in the organization, retain existing links when a source quote is archived, and record one conversion event for either conversion path.
- [x] Validate and normalize payment dates and reject empty payment methods on both direct and split payment APIs; the split form surfaces invalid dates. Unverified.
- [x] Add transactionally recorded request replay for invoice payments and multi-invoice allocations, retaining the request key in the open dialog for unchanged retries. Do not report a successful write as failed merely because its UI refresh failed. Reject payments on archived or non-payable invoices and amounts that round to zero; allocation detail failures now roll back the payment. Group allocation choices by currency.
- [x] Keep an existing invoice-to-quote link valid when its source is later superseded; new links still require an approved, active source.
- [x] A duplicated invoice starts as an independent draft, with a notice that it is no longer linked to the original quotation. The original invoice retains its link; copying an old invoice no longer records a new quote conversion.
- [x] Export active or archived documents according to the list view, using the document's own customer tax snapshot and the list's search, customer, grouped-status and date filters. Refuse oversized document exports instead of silently truncating them. Accounting formats remain available from the unfiltered active view.
- [x] Make PDF upload report storage unavailability instead of claiming success while saving no PDF.
- [x] Correct the customer portal's PDF lookup to use `storage_key` when the saved PDF reference matches, hide storage identifiers, and prevent a direct PDF link from bypassing the unissued-quotation restriction.
- [x] Generate and store a quotation PDF before issuing from the editor, detail page or pipeline. The issue endpoint now requires a matching stored PDF; issuing again after a lost response returns the existing open revision. Later uploads cannot replace an issued quote's captured PDF, while an identical upload is replayable. Editing an unissued quotation invalidates its previously rendered PDF. Upload requires the document version for an unissued quotation and checks it before and after storage upload.
- [x] Prefer the issued quotation PDF snapshot for authenticated downloads, customer portal downloads and outgoing email.
- [x] Omit inactive editor-only items/tables from document list summaries to avoid downloading potentially large recovery data for every list row. Full document fetches retain it. No performance measurement has been made.
- [x] Record automatic internal approval and the quotation issue transition in the same transaction as issuance. Internal approval and rejection routes also use transactions; rejecting an unissued quote returns it to an editable draft. Migration 110 preserves approval history by marking approvals invalidated after an edit instead of deleting them, and issue checks the latest valid decision.
- [x] Expose “Return for changes” on quotations awaiting internal approval, with a required explanation and an explicit note that the customer is not notified.
- [x] Generate and store the PDF before issuing an invoice from the editor or detail status controls. Retrying the editor issue step recognizes an invoice that was already issued.
- [x] Require an invoice draft with a matching saved PDF before backend issuance, check storage availability, retain the issued PDF key and reject its replacement. Issued invoices are locked against direct document edits; use a credit note or new invoice for corrections. Snapshot bank details when preparing the draft for PDF generation. Authenticated downloads, email and portal downloads prefer the issued PDF.
- [x] Stop customer portal invoice and credit-note views from regenerating missing issued PDFs or substituting current organization bank details. Private links omit bank details before OTP verification. Unverified.
- [x] Avoid silently re-rendering an issued document using today's organization details when its saved PDF is unavailable or mismatched; preview and email rely on the retained copy and report a failure instead.
- [x] Keep successful email and share-link writes distinct from refresh failures; prevent rapid duplicate sends or link creation. After an uncertain link response, owners are prompted to check existing links before creating another. Unverified.
- [x] Block customer email and new portal links for draft invoices and unissued quotations; existing portal links and direct downloads also reject unissued invoices. Send and Share stay hidden on invoice drafts. Emailing an invoice or quotation requires a saved PDF, and archived documents must be restored before sending or sharing.
- [x] Restrict reopening to active, latest, issued quotations that remain within their validity period. Expired quotations need a new revision; revision-history query failures now surface rather than appearing as empty history.
- [x] Keep quotation portal links on the most recent issued revision while a later revision is awaiting internal approval, rather than sending customers to an unissued revision.
- [x] Load archived invoices, quotations and credit notes in Cleanup using the archived server filter, searchable pages and navigation. Previously the Cleanup request did not select archived documents. Unverified.
- [x] Page invoice, quotation and credit-note list tables in SQL, with server-side search, sorting and advanced filters. Customer choices use a bounded, searchable server query. List tabs show counts across all pages after the other active filters; the quotation pipeline loads filtered pages on demand.
- [x] Exclude draft, void and zero-balance invoices from overdue/unpaid views, and exclude drafts and void invoices from the paid view. The server, client and export use corresponding rules.
- [x] Require one saved customer for a split payment at the API boundary, matching the picker and preventing cross-customer allocations. Split-payment group reversal is now available from Cleanup after all entries are archived. Unverified.
- [x] Prevent new multi-invoice payments from creating unusable unapplied balances; the dialog explains that the entire payment must be allocated until reusable customer advances exist. Existing balances were not changed.
- [x] Use the quotation's saved “valid until” date for its portal expiry and reject an issue request that attempts to change that date after PDF generation. Date-only expiry currently uses the UTC calendar date.
- [x] Recheck the previously accessed PDF storage key inside the issuance transaction for invoices, quotations and credit notes; a concurrent replacement now requires a retry. This is unverified.
- [x] Make status confirmations describe invoice issuance and credit-note application or voiding, including the correct document type.
- [x] Use a credit-note reference label in canvas PDF layouts as well as the standard layout. Unverified.
- [x] Generate and freeze a credit-note PDF before approval, preserve the saved draft if issuance fails, prevent draft/void sharing, and parse credit-note status responses correctly. Credit notes use their own PDF heading and reference label.
- [x] Link source and retention invoices in document details, so owners can navigate between them. Unverified.
- [x] Reserve retention-release drafts atomically, validate the source customer, currency and remaining balance, and recheck at issuance. Issuing marks the source released; voiding or deleting a draft closes the claim. The linked editor no longer attempts to edit the locked source. The dedicated API also uses this path. Unverified.
- [x] Treat issued credits as settlement when calculating available invoice status transitions, and block voiding an invoice with active credit notes. This prevents manually resetting a credited invoice to approved and then voiding it. Unverified.
- [x] Keep credit notes in the original invoice currency and customer, reject credits above the unpaid gross amount while refunds/reusable credits are unavailable, and recheck this when applying a draft. Full credits copy shipping and adjustments; custom credits use a before-tax amount without the original global discount. Credit-note creation now supports unchanged idempotent retries and document-specific customer snapshots.
- [x] Add an explicit split-payment group reversal action in Cleanup. It requires all entries to be archived and reverses the entire group in one transaction, keeping payment and allocation snapshots for audit. No refund is performed. The code is unverified.
- [x] Record a request key and response atomically with direct quote-to-invoice conversion; unchanged retries use the same browser-session key, and a different request cannot reuse it. A refresh failure after conversion does not report the committed write as failed.
- [x] Record a request key and response atomically with new document creation. Document and invoice-payment keys are retained in browser session storage for unchanged retries across a reload; a new attempt after an uncertain result requires an explicit “I checked” action.
- [x] Add contextual percentage discounts to standard items, with 0–100% validation and up to three decimal places. Calculations use the discounted line subtotal before document-wide discount and tax; the printed line and customer portal show the discount. Accounting exports preserve the net line value and describe the original quantity/rate.
- [x] Search customer names across document pages on the server and limit suggestions to 50. The selection remains visible when it is outside the current result set.
- [x] Allow CSV export with advanced list filters and require list view for export because the pipeline has additional local filtering. Accounting-specific formats remain available on the unfiltered active view.
- [x] Preserve an unchanged quotation's internal approval during send/share, use the latest valid decision in the editor, reject bypassing issuance through an update, and preview issued PDFs from the stored snapshot. Unissued changes-requested drafts remain editable and invalidate prior approvals when saved. A successful email is no longer reported as a failure when only cache refresh fails.
- [x] Require schedule edits and manual generation to carry the viewed revision and next-run date so concurrent changes or generation cannot be overwritten. Migration 116 maintains the revision. Recurring schedules reject projects belonging to another customer and recheck that relationship before generating. Unverified.
- [x] Sort and deduplicate configured reminder thresholds before selecting the applicable overdue stage. Unverified.
- [x] Claim reminder delivery before contacting the provider, keep uncertain outcomes locked for manual provider review, and use atomic decisions. Notification recipient lookup uses the document snapshot instead of the current customer master. Unverified.
- [x] Expose the existing overdue-reminder draft setting in organization preferences, with a link to Notifications and clear wording that drafts require review and are not sent automatically. Unverified.
- [x] Make recurring schedule creation replayable after an uncertain response using an atomic, organization-scoped request key. The dialog explains safe retry; schedule list amounts are labelled before tax. Unverified.
- [x] Prevent concurrent recurring workers from generating the same run twice; guard manual generation with its expected run date. Recurring drafts snapshot customer billing details, currency and date anchor; validation rejects incomplete lines rather than discarding them. Migration 112 adds schedule currency and monthly anchor day.
- [x] Calculate document reports on the server without downloading every document, grouped by normalized currency. Credit-note reports now show issued and draft credits instead of irrelevant invoice receivables.
- [x] Count only active, latest quote revisions in document reports; exclude draft/unissued invoices from receivables. Quote analytics omit rates-only values and distinguish issued quotations awaiting response from internal approval.
- [x] Use the organization calendar date for new and duplicated documents, linked invoices and payment defaults; server-side paged overdue buckets no longer trust the browser date. Export requests use the same organization date. Unverified.
- [x] Use the organization calendar date for overdue and upcoming invoice summary buckets, matching the document list instead of UTC. Unverified.
- [x] Return internal invoice summary balances grouped by currency in minor units, excluding drafts, voids and archived invoices rather than adding currencies together. This changes the internal summary response to a `groups` array.
- [x] Keep the saved customer snapshot compact even when the customer lookup has not loaded. Pipeline column counts explicitly describe loaded cards; a failed refresh no longer presents a completed action as a failure.
- [x] Propagate failures loading related customers and credit notes on document details rather than showing incomplete relationships as empty. Unverified; related credit-note history remains unpaged.
- [x] Make quotation analytics fail on query or decoding errors, count converted quotation families including rates-only sources without void invoices, aggregate responses across active families, and handle date-only expiry consistently. Revision comparisons now suppress deltas when saved amounts are missing or unsafe. Unverified.
- [x] Show revision loading and error states, compare custom-table sections, label rates-only quotes, and suppress financial deltas across currencies or rates-only revisions.
- [x] Load the quotation pipeline in filtered server pages with an explicit load-more action; search includes reference, customer, project, status and purchase-order number.
- [x] Search payment-allocation invoices by number in customer-scoped pages while preserving chosen invoices, with retry and an explicit load-more action; automatic allocation only covers the invoices already loaded.
- [x] Preserve unfinished date, currency and numeric text alongside the typed local recovery draft, restoring the raw text without treating it as a committed financial value. Storage failures are shown; priced or modified-quantity lines without descriptions surface an error instead of being dropped.
- [x] Default contractor tables to readable, horizontally scrollable cells on narrow screens; an explicit width/content choice persists while the editor is open. Unverified.
- [x] Present standard line items as compact, labelled cards on narrow screens using the same form controls; desktop retains the table. Use jurisdiction-neutral tax labels in the editor. This is unverified and contractor tables still need mobile review.
- [ ] Review and improve editor hierarchy, defaults and mobile layout further.
- [ ] Audit and improve invoice and quote lists, details, lifecycle, sharing and relevant P1 features.
- [ ] Complete capability-by-capability contract, security, calculation and PDF audit; document findings here.
- [ ] Complete competitor research when access is available; document sources and limitations here.

- [x] Keep item suggestions matched to the current search text while the server search is debounced; show a search error rather than presenting an old result. Unverified.

- [x] Evaluate recurring invoice due dates in each organization’s timezone and page past candidates that are not yet due locally. Invalid timezones fall back to UTC. Unverified.

- [x] Save the invoice balance, reference, currency and due date with reminder drafts and recheck them atomically before sending; older reminders without a snapshot require review in the email composer. The notifications list flags these drafts and disables direct sending. Unverified.
- [x] Log quotation expiry and follow-up processing errors so failures are visible and retried by the worker. Unverified.
- [x] Reject issuing a quotation whose validity date precedes its issue date or has already passed; the owner can update the draft and regenerate its PDF. Uses the existing UTC-day rule. Unverified.
- [x] Restrict quote expiry and expiring-soon automation to issued quotations, so internal approval drafts are not expired as customer-facing offers. Unverified.
- [x] Keep date-only quotations valid for their whole expiry date in the worker, matching the portal’s current UTC-day rule, and include today in expiring-soon events. Unverified.
- [x] Propagate reminder draft storage failures instead of advancing the event cursor and silently losing the notification. Unverified.
- [x] Format reminder and retention amounts using the document currency exponent and integer arithmetic; correct the accounting export description so it does not imply reusable credits exist. Unverified.

- [x] Scope project suggestions to the selected customer plus unassigned projects, preserve the currently linked project, and reject changed customer/project pairs that conflict, including a customer conflicting with the linked contract’s project. Existing unchanged links and one-time customers remain intact. Unverified.

- [x] Keep typed line-item descriptions when Enter is pressed on an unhighlighted partial suggestion; only a unique exact match or a chosen suggestion is applied. Code mode no longer picks a partial result automatically and reports incomplete code checks when either lookup fails. Unverified.

- [x] Add quick customer creation within recurring schedule setup. Unverified.
- [x] Search recurring schedule projects within the chosen customer and unassigned projects. Unverified.
- [x] Show an estimated first-invoice subtotal and due date while configuring a recurring schedule. Unverified.
- [x] Link to the latest active invoice generated by each recurring schedule. Unverified; the list uses generation events, and its performance has not been measured. Older invoices without generation events will not appear.
- [x] Require the viewed schedule revision to pause or resume, preventing stale changes from overwriting newer edits or generation. The internal PATCH contract now requires `expected_revision`. Unverified.

- [x] Allow quotation activity to complete the current follow-up or schedule another while recording its note and channel in one transaction, with a stale-date check. Unverified.
- [x] Offer tomorrow and seven-day follow-up dates in the activity form, using the organization calendar. Unverified.
- [x] Make activity logging replayable with an organization- and user-scoped request key, and explain uncertain results. Unverified.
- [x] Add today, tomorrow, seven-day and clear shortcuts to quotation commercial follow-ups, with organization-local overdue indicators in details and pipeline. Unverified.
- [x] Reject invalid follow-up dates, keep commercial updates and stage history transactional, submit only fields changed in the editor, and show unavailable quotation totals rather than a fabricated zero in the pipeline. Unverified.

- [x] Evaluate quotation follow-up dates in the organization timezone, paginate past not-yet-due candidates, and recheck the saved date before emitting an event. Pipeline overdue counts use the same local-day rule. Unverified.

- [x] Create internal owner notification drafts when quotation follow-ups become due or issued quotations approach expiry; check that the organization and Quotes module are active and that the quotation and date still match before creating each draft, and link the notification to that quotation. Unverified. Events already passed by the consumer cursor are not backfilled.

- [x] Track quotation follow-up cycles with additive migration 117, allowing a reminder to recur on the same date after completion or rescheduling. Old reminder drafts expire when the follow-up is changed; old event records remain intact. New follow-up events respect inactive organizations and disabled Quotes modules. Unverified.

- [x] Offer a clearly marked, temporary proforma PDF preview from a valid unissued invoice draft, both in the editor and on the saved draft detail page. The detail page reloads the saved draft and uses stored financial values. It uses the standard layout, does not save a separate proforma or issue an invoice, and cannot replace the stored invoice PDF. Unverified; a full proforma lifecycle remains missing.

- [x] Save numbered, tenant-scoped proforma draft snapshots from an unchanged unissued invoice draft (migration 118), view them from the invoice or its saved editor, and archive, restore or delete archived drafts from the record or Cleanup. Snapshots do not create receivables; conversion is not implemented. Unverified.

- [x] Issue a saved proforma with a separately stored PDF, verify the stored bytes on issue and download, prevent permanent deletion after issue, and track attempted uploads. This does not issue an invoice or create a receivable. Unverified; proforma sending and conversion remain missing.

## Important remaining risks

- Migrations 118–119, proforma numbering, snapshot creation, issuance/retries, tenant isolation, legal holds, archive/delete and Cleanup are unverified. Draft previews use current organization branding; issuance stores a separate PDF, verifies its hash and protects the issued record from permanent deletion. The backend checks that the upload is a PDF but does not independently prove that the client-generated contents match the saved snapshot. Issuance depends on object storage supporting conditional upload and retaining the object. Failed or concurrent upload attempts remain tracked in `proforma_pdf_uploads` for manual review and organization purge; they are not automatically cleaned up. Organization purge defers while an upload created within five minutes is pending; review long-running or interrupted upload races and avoid assuming temporary uploads have been removed. Customer erasure requests with linked proforma snapshots are marked partially completed for review. Existing developer-owned tenancy and migration tests do not cover the new endpoints.
- Invoice and quotation issuance now require a saved PDF and retain its object key; issued PDFs are protected against replacement in the normal upload route. Migration 111 adds a monotonic content revision that changes on document content edits and invalidates a stale draft PDF; uploads must match that revision before and after storage upload. This is unverified and relies on object storage retaining the file. Existing issued documents without a snapshot may need recovery. Review issuance, upload, download, concurrent edits and retry behavior before relying on the guarantee.
- Migration 110 adds approval invalidation fields and must be applied by the normal migration process. These changes are unverified: review approval history, approval/rejection, edits, issue retries and concurrent changes, including behavior for development data with previously deleted approval history.
- The paged list contract, search, sort order, exports and mobile behavior are unverified. SQLite's built-in case folding is limited for non-ASCII search. The quotation Kanban view and payment allocation now load pages on demand; some other consumers still fetch full summaries. Customer suggestions are limited and searched on the server. Payment allocation loads eligible customer invoices in pages and preserves entered amounts while loading more. List tab counts are computed across all matching pages; pipeline tabs do not show counts. No production performance measurement has been made.
- A new item uses the organization's price-book currency; when the document currency differs, the existing document rate is retained instead of silently converting it.
- Payment, recurring-schedule creation, quick customer/item creation, direct quote-conversion and document-create replay are implemented but unverified. Keys survive reload in the same browser tab when session storage is available; closing the tab or blocked storage can still lose them. Check history before starting another attempt. Requests without a key are not replay protected. Verify concurrent requests, changed payloads, organization isolation, transaction failure, and a successful write followed by a lost response.
- Document exports now use stored tax snapshots; older development documents without one will export a blank customer tax number. Verify exported dates, archived filters, status filters and accounting formats against the list. Financial export data is unverified.
- Financial parsing and total computation have changed in both client and server and need careful owner/developer validation for ordinary lines, multiple tables, negative values, merge markers, tax and currency rounding before use.
- Item-level discounts are newly implemented and unverified. Review positive and negative lines, three-decimal percentages, flat fees, tax-inclusive and mixed-tax invoices, document discounts, PDF/portal output, quote conversion and accounting exports. The Xero and QuickBooks paths use one net-valued line with the original quantity and rate in its description for discounted items.
- Migration 112 backfills each existing recurring schedule's currency from its organization's current currency and its anchor day from the next run date; historical original values cannot be recovered automatically if those defaults had already changed. Review old schedules before use. The manual generate and update APIs now require `expected_run_date` and `expected_revision` from the viewed schedule. Migration 116 adds the revision trigger. Validate concurrent worker/manual generation and pause/resume, quick customer creation, preview amounts and dates, generated-invoice links, organization timezones around midnight and daylight saving changes, monthly end-of-month schedules, retries, and customer/currency snapshots.
- Reminder sending now uses a durable claim (migration 115) before contacting the provider and requires an explicit review of uncertain results. Crashed sends become recoverable after five minutes; an owner must check provider activity before marking sent or allowing another attempt. This is unverified, and an operator can still cause a duplicate by incorrectly declaring a message unsent. Check concurrent approval/dismissal, snapshot comparison, legacy drafts, provider timeouts, crashes and payment changes during delivery. Payments after a delivery is claimed can still change the balance before the provider accepts the message.
- Migration 114 and the retention claim lifecycle are unverified. The organization purge table list does not currently include retention release claims; assess the existing purge policy and migration implications before changing deletion behavior. Review draft reservation, simultaneous claims, edits, PDF issuance, void/delete, credit or payment changes, organization isolation and module entitlement. Existing metadata-only retention drafts are not automatically backfilled: open and save an eligible draft to claim it; duplicate or already released legacy records require manual review. The dedicated API now creates a reserved draft and marks the source released only when that draft is issued.
- Split-payment reversal is newly implemented and unverified. It requires every entry to be archived, rejects protected links, unapplied balances and unexpected allocations, then records reversal history and recalculates all affected invoices in one transaction. Verify partial failure, concurrent writes, organization isolation, multiple invoices and audit history before relying on it.
- Credit-note amounts, copied adjustments, tax treatment, concurrent payment/approval and retry behavior require developer verification. Credit-note issuance now saves and freezes a PDF before applying the credit; migration 113 invalidates stale draft PDFs. Credits that would require a refund are deliberately rejected until a refund or reusable-credit workflow exists.
- Quote status, email and portal rules have changed. Validate draft → internal approval → issue → customer decision, approval policy, revision and legacy links before use. Migration 117, follow-up cycles, pending reminder expiry, activity scheduling, stale-date checks, idempotent retry, date shortcuts and commercial-stage transaction need developer review. Commercial updates still use last-writer-wins when the same field is edited concurrently. Date-only follow-up scheduling now uses organization-local dates; review worker paging, daylight saving changes, date-time values and concurrent edits. Generic status updates can no longer issue a quote or record customer approval/rejection; use the dedicated APIs. Portal responses no longer fall back to a customer's current master tax number.
- Validate that each reviewed or direct quote conversion creates one linked draft and one conversion event, including failure and retry cases.
- Local draft recovery now stores an optional raw-input overlay in the existing scoped envelope. Validate incomplete dates, currencies, quantities, rates, tax and discounts, old drafts, invalid stored data and organization switching before relying on it.
- Pre-existing automated tests have not been updated for these changes, per the owner's instruction. All new behavior and financial invariants require owner/developer validation.

Verification: PENDING (to be executed by developer). No `.verification/runs/latest` artifacts were available when this work started.

## Next handoff

1. Review the unverified retention claims (migration 114), split-payment reversal, immutable PDFs, payment retries, recurring scheduling and approval/portal lifecycle.
2. Review the editor and financial changes in the current working tree, especially alternate-format recovery, custom table validation and the removal of client-total fallbacks. Run developer-owned verification when the owner chooses.
3. Review payment replay and currency selection, especially ambiguous failures across dialog close/reload and concurrent requests. Proforma drafts and issued PDFs exist but sharing and conversion remain unimplemented. Debit notes and reusable customer advances remain unimplemented; do not present them as available.
4. Review invoice and quote issue, PDF replacement, content-revision invalidation, retries, migrations 110–111 and unavailable storage together.
5. Finish the remaining P0 editor/mobile work, review paged-list parity and other unpaged consumers, then address the remaining P1 lifecycle gaps identified by the audit.
6. Complete the verified Refrens/Zoho comparison when the environment can reach their documentation. Update this document, rather than opening a separate handoff file. Another request on 2026-12-27 returned proxy HTTP 403.

Do not create or run tests per the owner's instruction. Repository verification policy also requires developer-run verification; see `scripts/verify.sh` and `docs/engineering/verification-policy.md`.
