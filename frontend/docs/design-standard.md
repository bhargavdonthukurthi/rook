# SoloHQ Design Standard (Lightning-style)

Status: **Implemented through Checkpoint 2 (2026-10-27). Sections 0-10 are the design; section 11 records what was built, deviations and open follow-ups.**
Scope: `frontend/` (React). Frontend-only; backend, schema, auth contracts and Flutter are untouched.
Companion rules: `frontend/AGENTS.md` (still binding; this document refines rules 4-12 and 15).

## 0. How this document was produced, and its limits

- Inputs: three read-only code audits of `frontend/src` (design foundations; dashboard/billing/clients/projects/documents/letters/stamper/organizations/settings/team; employees/finance/payroll/timesheets/auth/shell), greps against `AGENTS.md`, six committed PNG baselines, and web research.
- **Not done yet:** the app has not been run for this spec. Every "current state" statement is from code or the PNGs. Phase 0 (baseline) re-checks them against the running app; wherever Phase 0 disagrees, this document is corrected.
- The Salesforce research returned Help/Trailhead material (highlights panel, related lists), not the SLDS component reference. The Lightning details below come from established Lightning Experience patterns and are a **design target, not a copy**. We adopt patterns only: no Salesforce logos, icon sets, names or fonts. Inter and lucide stay.
- Verified directly while writing this spec: `--color-destructive` is undefined in `tokens.css` (so `text-destructive` etc. compile to nothing); the editor command bar is deliberately `position: static` (`document-editor.css:697`), contradicting the comment at `document-editor.tsx:423`; the dashboard goal is a hard-coded `500000` and its period selector only styles pills; `DetailPage` already has `summary` and `tabs` slots.

## 1. Principles

1. **One anatomy per page type.** Every route is exactly one of: List, Record, Form, Dashboard (plus Auth and the documented specialised regions). Same header, same spacing, same action placement everywhere.
2. **Flat and dense.** White cards on a neutral page, 1px borders, 4px radii, 32px controls, 36px table rows. Shadows only for overlays.
3. **Tokens only.** No raw colour, size, radius, shadow or z-index in features (extends AGENTS.md rules 4-5 to type size, radius, shadow and control height).
4. **State completeness.** Every data surface ships loading, empty, filtered-empty, error and populated states (AGENTS.md rule 10, plus the skeleton rule from the design-taste skill).
5. **Status is never colour alone.** Text + icon + tone from `statusRegistry` (rule 12).
6. **Feedback is visible and consistent.** Toast for transient outcomes, banner for page-level conditions, inline error for fields, error summary for forms.
7. **Accessible by default.** Real `tablist`/`tab`/`menu` semantics, focus return, 48px coarse-pointer targets, keyboard alternatives for drag (rule 15).
8. **Borrowed vs different.** Borrowed from Lightning: highlights panel, Path, related-list cards, list-view header, object-home table, modal anatomy, toast. Different on purpose: left sidebar kept (decision), Inter + lucide kept, per-org brand seed kept, money/PII/tenant rules unchanged.

## 2. Tokens (`src/design-system/tokens.css`)

All values below are *proposals* for Phase 1. Contrast ratios were computed (WCAG formula) for the pairs shown.

### 2.1 Colour (light)

| Token | Current | Proposed | Note |
|---|---|---|---|
| `--background` | `#f8fafc` | `#f3f4f6` | neutral page, Lightning-like |
| `--surface` | `#ffffff` | `#ffffff` | cards, tables, modals |
| `--surface-subtle` | `#f1f5f9` | `#f3f4f6` → table header / section header fill | |
| `--text-primary` | `#172033` | `#172033` | 14.78:1 on `#f3f4f6` |
| `--text-secondary` | `#475569` | `#475569` | |
| `--text-muted` | `#64748b` | **`#566579`** | current is 4.34:1 on subtle (fails AA); proposed 5.40:1 on `#f3f4f6`, 5.94:1 on white |
| `--border` | `#cbd5e1` | `#d0d7e2` | decorative divider only |
| `--control-border` | `#7c899b` | keep | 3.55:1 on white (meets 3:1 non-text) |
| `--brand` (default seed) | `#12467f` | **`#0b5cab`** | 6.70:1 on white. Lightning's own `#0176d3` is 4.63:1 (passes narrowly), rejected for headroom |
| `--brand-hover` | `#0e3866` | `#014486` | 9.67:1 on white |
| `--link` | `#12467f` | `#0b5cab` | |
| `--focus-ring` | `#2563eb` | keep | |
| semantic `-fg/-bg/-border` | success/warning/danger/info sets | keep values; **borders are decorative only** (1.3-1.9:1) so tone must be carried by icon + text + fg/bg | |
| **new** `--color-destructive` | missing | alias of `--danger-fg` in `@theme inline` | fixes 26+ dead `text-destructive` uses |
| **new** `--color-brand-hover` | missing | alias of `--brand-hover` | |

Rules: the org brand seed (`ThemeProvider`) keeps overriding `--brand`, `--on-brand`, `--brand-hover` with its 4.5:1 guard. `--color-primary` and `--color-muted` currently map to **text** colours but are used as backgrounds (`bg-primary/10`, `bg-muted`); Phase 1 introduces proper `--color-brand-subtle` / `--color-surface-muted` and migrates those uses, then removes `primary`/`muted`/`foreground`/`text-primary` triple aliases (keep `text-primary` family only for text). Dark theme gets matching overrides; the dark muted value must keep ≥4.5:1 on `--surface-subtle`.

### 2.2 Type

| Role | Size / line / weight |
|---|---|
| Page title (h1) | 24 / 32 / 600 (was 28/34) |
| Section title (h2, card header) | 16 / 24 / 600 |
| Subsection (h3) | 14 / 20 / 600 |
| Body | 14 / 20 / 400 |
| Small / meta | 12 / 16 / 400 |
| Form input text | 14 on pointer devices, 16 on coarse pointers (prevents iOS zoom) |
| Table numerics | tabular figures, right-aligned |
| Minimum | 12px. No `text-[9px]`-`text-[11px]` (34 current uses) |

Display (36/40) remains only for auth and empty-state hero text. Only these tokens may be used in features; arbitrary `text-[Npx]` is banned by lint.

### 2.3 Spacing, radius, elevation, density

- Spacing: 4px base: 0, 2, 4, 8, 12, 16, 24, 32, 48, 64 (unchanged). Page gutter 24px (16px below 600px). Section gap 16px (was 24px) inside records, 24px between page blocks.
- Radius: control 4px, card/panel 4px, badge 4px (pill only for count chips), dialog 8px (were 8/12/6/16).
- Elevation: card = none (1px border); dropdown/popover `--shadow-overlay`; modal `--shadow-dialog`; sticky bars use a top border, not a shadow.
- Control heights: `xs` 24 (new, for row actions in dense tables), `sm` 28, `md` 32 (default), `lg` 40. Table row 36 (comfortable 44). Coarse pointer: all interactive targets ≥48px (unchanged).
- Icons: 16px everywhere; 20px page-header object icon; no per-use `h-3.5 w-3.5` overrides (250+ today).
- Z-index scale: header 30, sticky table header 10, menu 40, modal 50, toast 60 (add modal and toast tokens).
- Motion: 100/160/200ms and the reduced-motion override stay.

### 2.4 Breakpoints (one system)

`sm` 600, `md` 840, `lg` 1100 (the CSS breakpoints already used by shell/tokens). Tailwind responsive prefixes are re-mapped to these via `@theme` so features cannot introduce a second system (today CSS uses 599/839/1099 and features use 640/768/1024/1280). Sidebar visible ≥1100.

## 3. Component catalogue

Legend: **Keep** = exists and stays; **Change** = exists, modified; **New** = to build. All items require Storybook states (default, hover/focus, disabled, loading, error, dark) and a unit/a11y test (AGENTS.md rules 18-19).

| Component | Status | Spec |
|---|---|---|
| `Button` | Change | variants primary/secondary/ghost/destructive + **outline-brand**; sizes `xs/sm/md/lg`; `pending` keeps `aria-busy`. Replaces every `h-7 text-xs` override. |
| `IconButton` | Keep | `label` required (tooltip + aria-label). Replace all `title`-only icon controls. |
| `ButtonGroup` | New | joined buttons for page-header actions and view toggles (`aria-pressed` or radio semantics). |
| `Input/Textarea/Select` | Keep | native elements; 32px; error state via `aria-invalid`. |
| `Combobox` | New | searchable select (client, project, employee, org switcher); WAI-ARIA combobox. Replaces filter-textbox + native select pairs. |
| `FormField`/`RHF*` | Change | adds required marker text for AT (not only `aria-hidden *`); adds **`FormErrorSummary`** consumed by `FormPage`. |
| `MoneyInput`/`NumberInput` | New | currency-exponent aware input (no `type=number` for money). |
| `FileUpload` | New | dropzone + button, accepts/size limit/progress/error; replaces 9 raw `type=file`. |
| `Tabs` | New | Radix tabs, optional `urlParam` for URL state, overflow scroll; replaces 7 hand-rolled tab/toggle sets. |
| `Breadcrumbs` | New | list with separators and `aria-current`; `PageHeader` accepts structured items. |
| `Badge` | New | generic neutral/brand/count chip (not a status; statuses stay `StatusBadge`). |
| `StatusBadge` + registry | Change | add the missing domains (`employee`, `team role`, `letter type`); resolve inconsistent tones (see 3.1). |
| `DataTable` | Change | sticky header, density (compact/comfortable), mobile card mode (finally using `mobileLabel`), bulk selection + `BulkActionBar`, column chooser on by default for ≥6 columns, **filter-aware empty state** (`isFiltered` prop; "No results · Clear filters"), default `emptyAction`, result count line. No built-in search/pager for ≤10-row embedded tables (`variant="embedded"`). |
| `ListHeader` | New | list-view anatomy: object icon, object label, title with list-view selector (saved filters), primary action + `ButtonGroup`, result-count line, filter chips with clear-all. |
| `RowActions` | New | the single row-action pattern: ≤1 inline primary action + kebab `DropdownMenu` for the rest; destructive last after separator; disabled items show a reason tooltip. |
| `BulkActionBar` | New | appears on selection: "N selected", actions, clear. |
| `RecordHeader`/`HighlightsPanel` | New | icon, record name, status badge, **up to 7 key fields** as label/value pairs, primary actions + overflow. Responsive: collapses to 3 fields + "Show more" on mobile. |
| `Path` | New | status stepper (`ol`, `aria-current="step"`, completed/current/upcoming, optional "Mark status as complete" action). Mapped to invoice/quote lifecycle and payroll stages. Reads allowed transitions from the server (rule 12). |
| `RelatedList` | New | card: title + count + optional "New" button + ≤6 rows (≤3 narrow) + "View all"; has loading/empty/error. Wraps `DataTable variant="embedded"`. |
| `DetailPanel` | Keep | becomes the only card primitive; hand-rolled `rounded-2xl` cards are removed. Gains collapsible header. |
| `DetailGrid` (`dl`) | New | semantic `dl/dt/dd` two-column field list (today `dt/dd` appear outside `dl`). Empty values show "-", masked PII shows mask + Reveal. |
| `Dialog` | Change | anatomy header/body/footer, sizes sm/md/lg/full; Esc/X/overlay close goes through a **dirty prompt** when `dirty` is set. `FormPage` is never nested in it; a new `FormDialog` wraps RHF forms. |
| `ConfirmDialog` | Change | shows the server's error message; optional typed confirmation (delete org, delete employee). |
| `Toast` | New | provider + `useToast`; success/info/warning/error; top-centre; auto-dismiss 5s (errors persist); `role=status`/`alert`; queue limit 3. Fed by `useResourceAction.notice`. |
| `InlineAlert` | Keep | page-level banners only. |
| `Skeleton` | New (standalone) | shapes for header, stat, table row, card; `LoadingState` composes them. |
| `EmptyState/ErrorState/LoadingState` | Change | empty: icon + headline + one sentence + one CTA; filtered-empty variant; error: friendly text + retry + collapsible details. |
| `StatCard` | Keep | with optional delta vs previous period. |
| `GlobalHeader` | New | see 4.7. |
| `CommandPalette` | New | global search; see 4.7. Needs a dependency decision (cmdk or hand-built on Radix Dialog + Combobox). |
| `formatHours`/`formatNumber`/`formatFileSize` | New | `src/domain/number-format.ts`; hours as `7.25 h` or `7h 15m` per org setting; never `toFixed(1)` rounding of quarter hours. |

### 3.1 Status registry fixes

Approved is `success` in quote/timesheet/milestone/change-order but `info` in payroll/reimbursement/loan/advance; invoice `approved` is labelled "Issued"/`info`. Standard: *terminal-positive* (approved quote, paid, disbursed, approved timesheet) = `success`; *in-flight awaiting someone* (submitted, pending approval, calculated) = `warning`; *issued or in-progress, no action* (issued invoice, active project/contract/loan) = `info`; *healthy entity* (active client, employee, compensation) = `success`; *terminal-negative* (rejected, void, cancelled, overdue) = `danger` for overdue/rejected, `neutral` for void/cancelled. Phase 1 lists each domain with its new mapping in the PR notes. Filter dropdowns and tables read labels from the registry (no raw `DRAFT`, `UNAPPROVED_HOURS`, `salaryRevision`).

## 4. Page templates (slots and wireframes)

All templates render inside `AppShell` and inherit the 24px gutter, h1 24/32, and the `PageHeader` actions slot. `max-width`: List and Dashboard fluid, Record 1200, Form 960, Wide editor 100%.

### 4.1 List page (`ListPage` + `ListHeader` + `DataTable`)

```
[icon] OBJECT LABEL
Title ▾ (list view selector)                       [Primary action] [⋯ group]
42 items · Sorted by Date ↓ · Filtered by Status: Open        [Search…] [Filters] [Density] [Columns]
[chip: Status: Open ×] [chip: Client: Acme ×]  Clear all
┌ sticky header ─────────────────────────────────────────────┐
│ ☐  Name ↑   Client   Date   Status   Amount(right)   ⋮     │
```
V3 operational lists have no aggregate metrics. Move each KPI to a role- and module-appropriate report without changing its source, currency or scope. Keep status counts, pagination and record counts. Put filters in URL state where supported; keep a single search, accessible identity links and row actions. The empty state offers the appropriate first action; filtered-empty offers Clear filters. Below 768px use a compact toolbar and contain horizontal scrolling inside the operational table; do not change document tables or remove explicitly chosen alternate views such as Kanban. See the [route register and owner walkthrough](v3-route-register.md).

Operational `ListPage` owns the single page heading; an operational `ListHeader` supplies only active view/filter controls and chips, not a repeated title or subtitle. Shared operational tables use compact content-aware starting widths (references, dates, status, descriptive text, amounts and actions have separate defaults), 40px desktop rows, and contained overflow. Keep currency codes and full formatted values on one line; leave any necessary horizontal overflow inside the table region. Record counts stay in the pager, not a standalone full-width strip. Desktop status and record tabs wrap; narrow screens use reachable horizontal scrolling. Missing optional cell values use a muted dash. Keep touch controls at least 48px.

### 4.2 Record page (new `RecordPage`, built on `DetailPage`)

```
Breadcrumbs: Clients › Acme Ltd
┌ Highlights ───────────────────────────────────────────────┐
│ [icon] Invoice  INV-0042  [Issued]       [Record payment] [Edit] [⋯]
│ Client | Project | Issue date | Due date | Total | Balance | Currency
└───────────────────────────────────────────────────────────┘
Path: Draft ─ Pending approval ─ Issued ─ Part paid ─ Paid         (only where a lifecycle exists)
[ Details | Related | Activity ]            (Tabs, ?tab= in URL)
Details: collapsible sections, two-column DetailGrid          | aside (optional 320px)
Related: RelatedList cards (Line items, Payments, Linked docs)
```
Slots: `highlights`, `path?`, `tabs`, `aside?`. Rules: primary action is state-driven from server transitions; the status control moves from the page bottom to header actions/Path; feedback via toast; a not-found record shows `ErrorState` with a breadcrumb back; no `PageHeader title=""` hack (the title lives in the highlights panel or `RecordHeader`).

The shared record header is flat and compact; mark only genuinely primary business values (such as a document total) for emphasis. Lifecycle steps are presentational progress, not action buttons. Keep workflow transitions and contextual priority in feature logic; availability alone does not determine the primary action.

### 4.3 Form page (`FormPage`) and `FormDialog`

Sectioned cards (`FormSection` → `DetailPanel`), two-column grid ≥840px, required marker, hint under label, `FormErrorSummary` at top with jump links after a failed submit, sticky footer `Cancel` + primary (+ secondary "Save and new" where useful), `UnsavedChangesGuard` on route and on dialog close, pending/disabled via `fieldset`, server errors mapped to fields (`mapFormError`, existing). Long forms (client 11 fields, claim, template builder) are pages or side sheets, not modals.

### 4.4 Dashboard page (`DashboardPage`)

The dashboard prioritizes eligible quick actions, needs-attention items, upcoming work and recent activity. Period controls describe the data they affect. Use a report link for invoicing, collections, trends and project performance instead of duplicating analytics on the landing page. Charts stay lazy-loaded.

### 4.5 Modal anatomy

Header (title, close), body (scroll), footer (Cancel left of primary, right-aligned; destructive primary red with explicit verb). Sizes sm 400 / md 560 / lg 800 / full. Focus moves in, returns to trigger. Dirty close → "Discard changes?" confirm.

### 4.6 Feedback

Toast for: saved, created, deleted, sent, copied, background job done. Banner (`InlineAlert`) for: locked invoice, stale data, module disabled, partial failure. Never at the very bottom of a long page. Errors keep the real server message plus a code when present.

### 4.7 Global header (new, beside sidebar)

Left: breadcrumb/workspace context; centre: global search (opens `CommandPalette`, `Ctrl/Cmd+K`) over clients, projects, invoices, quotes, employees the user can reach (tenant-scoped query keys, rule 14); right: org switcher (`Combobox` with search and "New organization", respects the dirty-form blockers), notifications (links to settings notifications queue), help, user menu (real `menu` role, arrow keys; shows role label not raw string; theme, sign out). Sidebar keeps module navigation; below 1100px it stays the mobile `Dialog`.

## 5. Screen-by-screen mapping

Template: L = List, R = Record, F = Form, D = Dashboard, X = documented specialised region. "Fix" lists provable gaps from the audits.

| Route | Tpl | Highlights / key fields | Tabs & related lists | Row actions (kebab) | Required fixes |
|---|---|---|---|---|---|
| `/login` | Auth | n/a | n/a | n/a | distinguish expired session vs bad credentials; show-password; skip link; (sign-up/reset: scope decision, see §9) |
| `/organizations` | L | name, role label | recently deleted as `RelatedList` | Open, Restore | search + last-opened sort; role label; "Create" as primary `Button` |
| `/organizations/new` | F | n/a | sections: Business type, Modules, Company | n/a | currency list from `domain/money` (all supported), default from preset; `RHFCheckbox`; explain locked modules; restore panel moved off the form |
| `…/dashboard` | D | org name + period | n/a | n/a | real period filter, configurable goal, delta, charts, link retention chips to invoices, skeletons, remove `slice(0,5)` search/pager |
| `…/clients` | L | name, contact, email, phone, status | n/a | Edit, New invoice, Delete | status filter, empty CTA, `RowActions`, URL filters |
| `…/clients/:id` | R | status, contact, email, phone, industry, total billed, outstanding | Details; Related: Projects, Quotes, Invoices/Statement; Activity | n/a | replace 4 hand-rolled cards with `DetailPanel`/`RelatedList`; breadcrumb on not-found; statement PDF as header action |
| `…/projects` | L | name, client, scope, start, status, contract value | n/a | Edit, Delete | add Client column, status filter, one `RowActions` pattern; profitability as a second `RelatedList` or tab |
| `…/projects/:id` | R | client, contract value, status, dates, budget | Details; Related: Milestones, Expenses, Contracts/SOV, Linked invoices, Profitability | milestone: Edit, Approve (confirm), Invoice, Delete | tabs instead of one long stack; `%` formatting; approve feedback + confirm |
| `…/quotes`, `…/invoices` | L | reference, client, project, issue, due, status, total, outstanding | status tabs with counts | View, Edit, Duplicate, Send, Download, Void | status tabs, client/date filters, filtered-empty, CTA, aria-labels on eye/kebab, drop the doubled wrapper border |
| `…/quotes/:id`, `…/invoices/:id` | R | client, project, dates, total, balance, currency, retention | Details; Related: Line items, Payments, Linked docs; Activity timeline | Edit, Duplicate, PDF, Record payment, transitions | Path + header transitions from server; readable status labels; activity; module-disabled message as banner |
| `…/quotes/new`, `…/invoices/new`, `…/:id/edit` | F/X | n/a | editor sections | n/a | **sticky action + total bar** (resolve the static-bar decision, §9); visible row errors; labelled section-title input; Enter/Tab appends row; duplicate/reorder rows; combobox for client; remove invisible "Import Flutter draft" control; fallback total via `formatMoney`; optional side preview ≥1100px. BOQ grid stays X (reviewed `DocumentTableEditor`). |
| `…/invoices/linked/*` | R/F | source name, eligibility | n/a | n/a | keep dead-end panels; same editor fixes |
| `…/payments` | L | invoice, client, date, method, amount | n/a | Remove (confirm) | "Record payment" entry, export, tooltip for truncated notes, aria-label on trash |
| `…/employees` | L | worker, role/dept, contact, joined, salary, status | n/a | Overview, Edit, Profile, Timesheets, Terminate, Archive, Delete | remove duplicate search, shared filter bar for table+cards, empty CTA, URL filters, mobile cards, status dot with text |
| `…/employees/:id` | R | name, code, type, status, role, dept, location, manager | Overview; Employment; Compensation (managers); Documents; Financial hub (role-gated) | n/a | Tabs with `?tab=`; real `PageHeader`/`RecordHeader`; `dl` markup; **mask bank account/IFSC/UPI like other PII; gate Financial Hub (confirm role rules with backend before changing)**; breadcrumb on error |
| employee dialog | F (dialog) | n/a | Personal/Employment/Identity/Banking | n/a | error summary across unmounted sections, dirty prompt on close, currency from list, email validation in quick-add |
| Financial hub | R-tab | per-currency balances | Ledger; Advances; Loans; Reimbursements | role/status actions | isolate query failures, replace developer copy in `<details>`, receipt `FileUpload`, registry labels, sort/search/CSV for ledger |
| `…/timesheets` | L | n/a | Monthly review / Weekly entry via `Tabs` (`?view=&week=&month=`) | Submit/Approve/Reject/Lock/Delete week | URL state; `formatHours`; ISO dates → `DateText`; mobile keeps status column; grand total row; selection copy cleanup |
| week editor | X | n/a | grid | n/a | arrow/Enter/paste navigation, `HH:MM` input, project name in cell labels, visible invalid style, dirty guard, use shared Select/Textarea, merge duplicate quick-fill buttons, drop trade-specific placeholder; legitimate raw `<table>` documented as X |
| `…/payroll` | L | n/a | n/a | View | fix "YTD" (filter to year or rename), currency in empty KPI, real error message, registry labels, `Link`+`Button` nesting → `Button asChild` |
| `…/payroll/:runId` | R | period, pay date, status, workers, gross, net | Path (Draft→Calculated→Approved→Disbursed); Details; Roster; Exceptions | n/a | **review step before Approve** (totals, headcount, blockers vs acknowledgeable warnings, variance vs previous run), readable override rows (employee + date), reject reason, remove `text-white`/`bg-primary` overrides, localised copy |
| payslip | R | employee, status, period, hours | Details; Trace; Notes | n/a | on-screen payslip preview, formatted dates/hours in PDF, prev/next, heading order, download error near action |
| `…/letters` | L/F | n/a | `Tabs` Generator / History | Download, Delete | preview before archive, readable letter type labels, real error text, viewer lands on History |
| `…/doc_stamper` | X | n/a | n/a | n/a | Independent stamp/signature page scopes; linked and per-page placement, tokenised semantic tones, keyboard move/resize and export feedback |
| `…/settings[/:s]` | F | n/a | grouped nav | n/a | hide or annotate denied sections, section search, confirm hiding modules, small tables use `embedded` variant |
| `…/team`, `settings/team` | L | name, username, email, role, joined | n/a | Change role, Reset password, Remove | `aria-label` on kebab, disabled-reason tooltips, role as `StatusBadge`, `DateText`, role filter, toast |
| `PendingFeature`/`UnknownPage`/`RouteError` | Auth-like | n/a | n/a | n/a | distinct 403 / 404 / offline / error pages inside `AppShell` with `id="main-content"` |

## 6. Lint and tooling additions (`eslint/policy.mjs`)

New `local/feature-policy` checks for `src/features/**` (exemptions in §7): ban raw `<button>`, `<table>`, `<select>`, `<input>`, `<textarea>`; ban arbitrary `text-[Npx]`, `rounded-*`, `shadow-*`, `z-*`, `h-7/h-8/h-9` on shared controls; ban `bg-(--x)`/`text-(--x)` variable colours; ban undefined token classes (`text-destructive` etc. until defined, then allowed); ban `toLocaleDateString`/`toFixed` outside `domain/`; ban `role="dialog"` markup. `src/test/policy.test.ts` gets cases for each. `components.json` `ui` alias fixed to the real folder.

## 7. Documented specialised regions (exemptions)

Raw elements allowed only inside: `DocumentTableEditor` and `table-view` (merged-cell grids), the week-entry grid (until a shared `EditableGrid` exists) and the stamper canvas. The old template builder dialog (an HTML imitation of the PDF with its own preview canvas exemption) was removed; see the document template editor below.

The **document template editor** (`src/features/documents/templates/`, `/org/:id/documents/templates/:templateId`) is a documented specialised region of the Form template: a wide two-column page (settings column of about 420px, sticky live preview) with the shared sticky `form-actions` bar. The preview is the real PDF drawn by `createDocumentPdf` over a labelled sample document in an `<iframe>`, never an HTML imitation. Below 1100px the preview opens in a `Dialog`; below 840px the page switches between Settings and Preview. The folder is on the strict lint list (`documents/templates`) and uses no raw elements or colours.

A single document's design is one compact **Document design** row in the document editor (`templates/document-design-row.tsx`): a searchable select of the organization's templates for the document's kind and the starters, **Customise this document** (a large dialog with the same settings panel and the same PDF preview over a local draft, Apply / Cancel with a dirty prompt), **Reset to template** and a link to the library. Choosing a template COPIES its full design into the document (`meta_json.template_customization`, the `pdf_layout`, and the document-level `show_subtotal` / `hide_table_headers` the PDF reads) and remembers the source in `meta_json.template_ref` for display only: later template edits never change an existing document. The page layout is chosen only inside the panel's Page section.

## 8. Test and QA plan

- Every new/changed shared component: Storybook states + component test + axe (`a11y.test: "error"`).
- Page templates: Foundation matrix at 320/390/768/1440 in light and dark (existing Playwright), no horizontal overflow, 2x zoom.
- Each migrated screen: before/after screenshots from the running app; Playwright behaviour specs already present must keep passing; replace stale baselines.
- Keyboard: Tabs, RowActions menu, Combobox, week grid, Path, Toast dismiss.
- Checkpoint gate: `pnpm lint` (max-warnings 0), `pnpm test`, `pnpm build`, Storybook build. Anything not run is reported as not run.

## 9. Decisions (delegated to me by the owner: "choose what's best for an application that will face a lot of customers")

Chosen for a multi-customer product: accessibility headroom, least privilege, few dependencies, safe defaults.

1. **Brand default:** `#0b5cab` (6.70:1 on white). Per-org brand seeds keep working through `ThemeProvider`.
2. **Editor action bar:** keep the static bar (documented decision) and add a compact **sticky total + Save strip** that appears once the bar scrolls out of view.
3. **Radius/density:** 4px radius, 32px controls, 36px rows on pointer devices; 48px targets on coarse pointers.
4. **Dependencies:** add `@radix-ui/react-tabs` (same family as the Radix packages already used). Add `recharts` for the dashboard, **lazy-loaded** so it never enters the main bundle (AGENTS.md rule 16). **No `cmdk`**: the command palette is built on the existing Radix Dialog + the new Combobox. **No toast library**: `Toast` is hand-built. Versions are pinned and must respect the workspace `minimumReleaseAge` policy.
5. **Auth scope:** sign-up, self-serve password reset and email verification matter for a public product but need **backend contract changes**, which this frontend-only effort must not make. Recorded as a separate backend+frontend task; this effort only fixes the login screen (expired vs bad credentials, show-password) and the 403/404/offline pages.
6. **Financial Hub / bank fields:** least privilege. Bank account, IFSC and UPI are masked with the same audited reveal as other PII; Financial Hub is shown only to roles the backend authorises. Phase 5 reads the backend role rules (read-only) before changing anything; backend stays authoritative.
7. **Global search:** phase 1 searches already-loaded, tenant-scoped lists client-side (query keys carry org identity). Server-side search is a later backend task.

## 10. Phase and checkpoint map

S spec (this document) → 0 baseline → 1 tokens + primitives → 2 templates + shell → 3 batch 1 (clients, projects, team, payments, taxes) → 4 batch 2 (invoices/quotes + editor) → 5 batch 3 (employees, finance, payroll, timesheets) → 6 batch 4 (dashboard, settings, letters, stamper, orgs/auth, template builder) → 7 hardening. Each checkpoint: report passes/failures/unverified, changed files, and a "commit now?" prompt (I commit only when asked; you push).

## 11. Implementation status (Checkpoint 2)

**Built.** Tokens (`tokens.css`); primitives `Tabs`, `Breadcrumbs`, `Badge`, `ButtonGroup`, `Toast`, `Skeleton`, `Combobox`, `FileUpload`, `MoneyInput`, `RowActions`, `ListHeader`/`FilterChips`, `BulkActionBar`, `HighlightsPanel`, `Path`, `RelatedList`, `DetailGrid`, `FormErrorSummary`, `FormDialog`; upgraded `DataTable`, `Dialog`, `ConfirmDialog`, `StatCard`, `DetailPanel`, status registry; templates `RecordPage`, `FormPage.errorSummary`; shell (global header, command palette, org switcher Combobox, account menu, offline banner, 403/404/crash pages, toast provider with tenant clearing); screens migrated: clients, projects, billing panels, team, payments, organizations, login, employees, employee profile, employee finance, payroll (+review step, payslip), timesheets (+week grid), quotes/invoices list, record pages and editor, settings, dashboard, letters, stamper, template builder. Lint ratchet (`STRICT_FEATURE_DIRS`) now covers clients, projects, billing, team, organizations, employees, employee-finance, payroll, timesheets, dashboard, letters, stamper, settings.

**Deviations from the draft.**
- `Active` for client, employee and compensation stays `success` (green); project, contract and loan `Active` are `info`.
- Dashboard: the period selector is real; there is no monthly goal card because organisation settings expose no target; charts are a lazy local SVG/CSS bar chart (no recharts added). Recent activity can only narrow the server's 5 newest documents.
- Documents folder is NOT on the strict list (the reviewed merged-cell grid `table-editor.tsx` and the line-item grids are documented §7 exemptions); its other files pass the strict rules.
- Editor: action bar stays static; a compact sticky save strip appears when it scrolls away (decision 2).
- `useResourceAction` toasts non-empty notices and errors, but suppresses the toast for a channel (notice/error) that the page itself reads, to avoid duplicates; a migrated page that stops rendering them gets toasts automatically.
- Country/phone-code stay native selects, branding uploads keep the native file input (e2e and validation parity), and money inputs in project/contract/expense dialogs stay plain decimal text to keep exact payloads.

**Open follow-ups (outside this frontend-only effort).**
1. Backend: bank account / IFSC / UPI are not covered by the PII vault (`backend/app/pii.py` seals salary, national ID, passport, date of birth only); the new masking is cosmetic. Needs a backend change plus an audited reveal.
2. Backend: self-serve sign-up, password reset and email verification (login screen cannot distinguish an expired session from bad credentials because the error types do not).
3. Backend/settings: a monthly billing target field if the dashboard goal should return; a recent-documents limit/date filter; a per-entity search endpoint for global search.
4. Employee Financial Hub stays visible read-only to viewers (backend read roles include viewers); revisit if least-privilege is wanted.
5. Design system: a shared `RadioGroup`, `DropdownMenuRadioItem`, table footer row, status-filter `Tabs` variant; Help control in the global header (no destination yet).
6. CI-only verification: Playwright, axe and visual baselines cannot run on the authoring machine (admin policy blocks Chrome remote debugging); e2e specs were updated blind and the screenshot baselines (settings, dashboard, org form) must be regenerated.
7. Unit tests needing tools absent locally: 11 PDF renderer/pdf-rendering tests need `pdftotext` (poppler).

## 12. UI consistency walkthrough (2026-10-27)

Every screen was audited against the e2e mock APIs (computed-style audit of page titles, button heights/radii, tiny text, labelled controls, overflow at 1280 and 375 px) and fixed in the design system rather than per screen. Fixed: page titles that rendered at 16/18 px (projects, settings, invoice editor) now use the h1 token everywhere; the letter generator no longer adds a second h1 or a second page gutter (`PageHeader headingLevel={2}`, `.page-embedded`); "Reset filters" only appears when something is filtered; one shared `FilterField` replaces three different filter-label patterns; pay-run Cancel/Delete moved from two solid red buttons into the overflow menu; form, detail and settings pages are left-aligned like lists so titles sit in the same place; `<small>` and the editor total label respect the 12 px minimum; the raw bank-details delete button uses `IconButton`; the highlights "Show more" toggle no longer shows on desktop (CSS ordering: component CSS is imported before the `.button` rule in tokens.css, so overrides on `.button` elements need the extra class); links in tables, flush notes, highlights and detail grids get 48 px targets on coarse pointers; projects uses the same list-header pattern as clients.

Not covered by this walkthrough: timesheet/finance and billing contract screens at runtime (their mock servers were not walked), dark mode, and anything needing a real browser pass (Playwright/axe are blocked on this machine).
