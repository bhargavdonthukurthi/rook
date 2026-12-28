# Browser UI and workflow review — 20 December 2026

> Latest recheck after the owner restarted the backend: dashboard document routing, quotation variables/revision badges, notification composer/contact handling and payroll worker/week navigation now work in the reviewed paths. See the post-restart verification section below. Earlier findings are a historical baseline, not a claim that those fixes remain absent.

## Remaining recovery work — verification pending

B04 (invoice detail) and B06 (employee profiles and weekly timesheets) remain unresolved intermittent investigations. Loading recovery and request deadlines do not establish or fix the underlying cause. On recurrence, capture the failing request, response status, elapsed time and correlated server diagnostics without retaining credentials or personal data.

Timeout messages for writes now explain that the action may already have completed and ask users to check the latest record or activity before retrying. Email settings describe a successful provider test as “Test email accepted”; provider acceptance does not establish inbox delivery.

Desktop (1280px) and mobile (375px) review of loading, timeout/retry, navigation cancellation and updated status wording remains pending. No tests, builds, lint, type checks or browser checks were run for this follow-up. Developer verification command: `./scripts/verify.sh frontend`.

Read-only review of the running app at `http://localhost:3000`, organization 1, using the signed-in administrator workspace. Findings describe observed runtime behavior, not inferred test results. No fixes were made in this review.

## Fix first

| ID | Priority | Area | Observed problem and reproduction |
| --- | --- | --- | --- |
| B01 | P1 | Overdue invoices | Invoices → Overdue returned 16 records, including unissued drafts and an issued zero-balance invoice. Example drafts: INV-0010, INV-10 and INV-0007. Dashboard and financial report instead showed six genuinely overdue invoices. Status filtering/counts do not describe the same collectible population. |
| B02 | P1 | Paid invoices | Invoices → Paid returned eight records including void invoices INV-0011, INV-0003 and INV-2026-0004, and zero-value drafts INV-10, INV-0001 and INV-2026-0006. Only one displayed row actually had Paid status. A zero balance is not sufficient to classify an unissued/void document as paid. |
| B03 | P1 | Dashboard event navigation | Dashboard → Recent workspace events → Updated document #78 opened `/org/1/invoices/78`, then Invoice not found / Document kind does not match this route. The same dashboard identified #78 as quotation Q-0006 at `/org/1/quotes/78`. Generic creation/update/email/portal events also used invoice URLs for quotation #77. |
| B04 | P1 | Invoice detail | Open actual paid invoice INV-2026-0001 (`/org/1/invoices/47`) → prolonged loading → Invoice unavailable / The request failed. Try again returned the same error. Listing availability therefore did not establish detail availability. Root cause was not diagnosed in this browser review. |
| B05 | P1 | Account sessions/security | Settings → My Sessions & Security (`/org/1/settings/account-security`) showed Could not load active sessions and Could not load security activity; both said The requested record was not found. Session inspection/revocation could not be reviewed. |
| B06 | P1 investigation | Employee profiles and weekly entry | Opening employee profiles #31 and #29 showed prolonged Loading employee profile states; neither completed before leaving. Timesheets → Log week timesheet opened Weekly Timesheet for a selected worker but remained at Loading worker week during observation. Treat these as observed stalls, not proof that they can never load. No browser console error explained the waits. |
| B07 | P2 | Actual email content | Quotation #78 → Send opened the single-form composer but Subject contained `Revised quotation {{document_reference}} - Revision 2`; Message also contained the literal variable and a pipe-separated amount/date summary although the record header showed Q-0006. Investigate running backend/template version alignment. Final delivery content was not tested. |
| B08 | P2 | Notification delivery flow | Notifications → Open email links use `mailto:` rather than the in-app composer/provider workflow. This makes delivery handling dependent on the device's mail client; no managed-send behavior was demonstrated for that path. Links were inspected, not opened or sent. |
| B09 | P2 | Payroll exceptions | Payroll run #9 → Exceptions showed unapproved-hour entries as Date unavailable (entry #…). Those entries had no direct timesheet links. A manager cannot efficiently inspect the specific worker/day from the exception before deciding how to proceed. No approval or override was executed. |
| B10 | P2 | Quotation identity and stage | The default quotation list showed Q-0006 twice and Q-0004 twice without visible revision numbers/current-version markers. The detail/revisions page did identify Rev 2/Rev 1. The list's Pending filter and Awaiting customer row labels were also inconsistent. Historical and current negotiations are easy to confuse. |
| B11 | P2 | Loading presented as unavailability | Client #5 initially showed Statement totals require the projects and invoices modules and successful history reads, with disabled statement actions. Once loading finished, its AED statement and totals became available. The allocation client picker likewise briefly said No matching clients while Searching… and later returned two clients. Loading, empty and unavailable states should be distinct. |
| B12 | P2 | Aging notification drafts | Notification list contained several pending reminders for the same invoice at different age milestones (e.g. INV-0008 at 7 and 14 days overdue). Some drafts showed No email on file although another invoice for the same currently contactable client showed an address. Make recipient resolution and stale/duplicate draft review explicit. No duplicate sends or incorrect recipient transmission were observed. |

## UI improvements by workflow

| Area | Recommended change based on the reviewed screens |
| --- | --- |
| Employees | Reduce default empty Contact/Department columns and keep worker identity/pay/status/actions comfortably usable at 1280px. The observed table required horizontal movement to see right-hand content; names wrapped while empty columns consumed room. Remove duplicate View profile actions when the name already opens the record. Hide the full-width Needs attention row when it only reports zero reimbursements. |
| Employee forms | Keep quick add as the basic path, progressively disclose identity/banking, and make Salary / base rate explicitly say per month/hour/day. The detailed form exposed this generic amount label without a visible pay-unit explanation on the Employment tab. Avoid requiring people to reconcile Full name and separate first/middle/last-name fields unnecessarily. |
| Timesheets | Keep worker/project/period/status controls compact and consistent between week/list/month-grid views. Make total hours versus included overtime explicit in grid cells/tooltips. Keep horizontal movement/date orientation obvious in a 31-day grid; distinguish future/rest days from missing working-day entries. Eligibility and submitted/approved states should be clear before payroll preparation. |
| Payroll | Put actionable exception links and dates before the large payslip table. Keep Calculate, Approve and Recorded paid as distinct stages and summarize what blocks the next action. The stage path is present; improve the exception-to-timesheet path rather than adding another review screen. |
| Quotes | Show revision/current markers wherever references repeat. Use Awaiting customer consistently and distinguish it from internal approval. Replace the new-quote reference hint that still says numbering occurs when approved or shared; current workflow includes Send/issue. Review invoice-style Payable now wording on quotations. |
| Email | Resolve actual document values before editing, retain concise default messages, and keep optional Cc/Bcc collapsed until requested. Send confirmation should summarize attachment and portal-link selections as well as recipients. In the reviewed build it showed recipient/issuance text but not those delivery options. Existing optional PDF checkbox and single-form layout were visible. |
| Notifications | Group pending reminders by invoice, make age/recipient readiness obvious, and offer one consistent in-app compose action. Missing recipient data should offer a clear repair/edit path without falling into a device mail app. |
| Projects | Keep the next-action panel aligned with actual project prerequisites. Rename uploaded-document storage to Project files or Attachments if invoices/quotes are reached elsewhere; Documents currently contains uploaded LPOs/LOAs and similar files, not all commercial documents. Maintenance repair actions were absent from the reviewed listing. |
| Payment applications | Keep the specialist cumulative spreadsheet, but progressively disclose contract/counterparty and settlement details. Explain prerequisites when there are no applications/baselines. Do not apply operational-list width rules to the 11-column commercial spreadsheet. |
| Letters/stamper | Letter generation honestly labels its archive side effect; preserve that distinction from Preview. Keep document upload, stamp selection, page placement and final export in one clear progression. Actual document generation/stamping was not exercised. |
| Reports | Add clear period controls where appropriate while preserving explicit currency and source scopes. The invoice report labels Average days to pay as issue to last update: use actual payment timestamps or rename that proxy so it does not imply measured collection time. This is a semantic review finding; no formula audit was performed. |
| Settings | Reduce repetitive engineering copy and move advanced controls into disclosure. Keep sender/template management together conceptually. The Email & SMTP view reported Needs configuration; the composer displayed a sender. Verify the actual configured provider/live-delivery readiness separately rather than treating a From label as proof of delivery. |
| Shared loading/errors | Keep the page shell stable, show real loading status instead of temporary zeros/unavailable warnings, and give long-running detail loads a useful error/retry path. Avoid duplicate page/error headings on not-found screens. Preserve the common form footer; do not reintroduce per-screen floating bars. |

## Coverage and limits

Opened all 16 available top-level workspace destinations: Dashboard, Projects, Clients, Quotes, Invoices, Payments Received, Employees, Timesheets, Payroll, Letters, Payment Applications, Doc Stamper, Team & Accounts, Reports, Settings and Notifications.

Opened all 15 settings sections exposed in navigation: Organization Profile, Branding & Assets, General Preferences, Email & SMTP, Email Templates, Taxes & VAT, Timesheets & Payroll, Apps & Features, Accounting & VAT, Security & Access, Compliance Centre, Integrations & API, Cleanup, Data & Export and My Sessions & Security. Opening a section is not a pass for every inner tab or asynchronous result.

Representative deeper paths: new project; client creation and client #5 statement; employee quick-add/detailed Personal and Employment forms; two employee profile attempts; monthly list/grid and weekly-entry dialog; payroll creation, run #9 and payslip; quote list/new/detail/revisions/send confirmation; invoice status filters and detail retry; payment allocation client/invoice selection; letter generator/history entry; empty application listing/new application; stamper start; member form; report directory plus commercial, invoice-financial and workforce reports.

Desktop dimensions were observed as 1280×720. A requested viewport override did not change the actual measured viewport; it was reset. Mobile acceptance is therefore **not verified**. Other enabled-module presets, restricted roles, every inner report/settings tab, uploaded-file workflows and existing application/letter detail states were not comprehensively exercised.

No records were edited/deleted, forms saved, emails sent, links created/revoked, claims submitted, payroll calculated/approved/paid, documents generated/uploaded, members added or settings changed. The Send confirmation was opened and canceled. Read-only navigation/view switches and Cc/Bcc disclosure were exercised. No application suites, builds, lint, type checks, formatters or CI were run. Hosted cleanup remains on hold.

This report records issues actually found and targeted recommendations; it is not an exhaustive claim that all possible workflow defects have been discovered.


## Post-restart browser verification — 20 December 2026

The owner restarted the backend before this recheck. Confirmed through read-only browser navigation:

- B03: generic Updated/Created document #78 events now link to `/org/1/quotes/78`, and opening the Updated event displays the correct quotation. Portal/email events for quotation #77 also have quote URLs.
- B07: the quotation #78 composer subject is `Revised quotation Q-0006 - Revision 2`; its message is a readable sentence with Q-0006 resolved. No literal document-reference variable appears in those fields.
- B08: a reminder's in-app Open email action opens `/org/1/invoices/58/compose-email`, preserving its reminder subject and full message. The recipient was visually confirmed against the notification table. The Template selector still shows the underlying invoice template; its displayed reminder content is preserved.
- B09: entry #8 now links with `view=weekly`, `week=2026-10-01` and `employee_id=4`. The destination shows 28 September–4 October and only the intended worker, rather than December's unfiltered monthly view.
- B10: Q-0006 and Q-0004 now show their actual Rev 2 Current and Rev 1 Earlier revision badges. The list agrees with the quotation detail view.
- B12: pending reminders are adjacent by record with Latest/Earlier badges. The previously empty INV-0004 recipient resolves to the current contact and displays Current contact. Its action menu offers Approve & Send and Open email composer. No menu action was executed.

The direct-send backend channel guard and actual recipient delivery were reviewed in source in the preceding pass, but were not exercised by sending email. No suitable internal-alert send was attempted. No real email, record mutation, approval, financial action or document upload was performed. The notification action menu was closed without selecting an action.

No tests, builds, lint, type checks, formatters or CI were run. Formal verification remains PENDING. These checks establish the listed UI/navigation outcomes, not exhaustive release acceptance or proof of real provider delivery. Earlier intermittent loading failures were not root-caused by this recheck.
