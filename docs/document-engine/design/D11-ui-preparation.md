# D11 — Documents UI preparation and implementation handoff

Date: 2026-10-08. Scope: static UI audit and contract-independent design decisions only.
D11 is not implemented or complete. D02 must be accepted/integrated before typed models, repository behavior, lifecycle actions and connected components are implemented. No browser or visual verification claimed.

## 1. Intended experience

Documents is one business workspace, not another generator form. One page title, one primary action, quiet surfaces and predictable layouts. Show only authorized records; client-side hiding is not an authorization boundary. No fetching all records and filtering restricted records in Flutter.

Main tabs: All documents / Templates / Needs attention. Create document offers template / blank / upload only when each capability is implemented/enabled. Unavailable release features are absent rather than decorative controls. Template choice creates/resumes a draft early; ordinary users select existing records and fill missing inputs. Advanced editor desktop web; native/mobile field forms, preview, approval and signing.

## 2. Current component audit

Source inspection of current branch (includes UI-modernization changes; older planning token values are not assumed current).

| Existing element | Actual source behavior | Decision for D11 |
|---|---|---|
| PageHeader, widgets/workspace.dart | Semantic header; description; action Wrap; stacks below 560px; back target 36px | Reuse; add accessible compact-context hit area under a reserved change if necessary; do not create another page-title system |
| WorkspacePanel | Token-driven bordered clipped surface | Reuse for list/table/toolbars; no card per desktop row |
| SectionCard, widgets/common.dart | 14px card radius, subtle shadow, title/subtitle/trailing and child | Reuse for grouped form/detail sections; do not nest sections merely for decoration |
| ModulePage | Outer SingleChildScrollView; row of desktop actions; mobileBody branch returns body without title/header | Do not use blindly for bounded lists/editor; supply explicit one-header compact scaffold; preserve existing usages |
| ToneBadge | 24px height, 12px label, single line, semantic tone | Reuse semantics/tone; expandable layout required before scaled/RTL labels; no fixed clip |
| StatusBadge / mobile AppStatusChip | Separate legacy/domain mappings | Do not map general document states onto invoice enums; thin presentation mapper after D02 |
| StateMessage | Readable title/body/action Wrap; max-width 440 | Reuse for empty/no-results/error with distinct content; not generic raw error dump |
| SkeletonRows | Existing row loader with placeholder structure | Reuse where shape matches; template-grid skeleton variant only if needed |
| SegmentedFilter | Option/count selection component | Use for short status/category filters; top-level tabs remain navigation, not a substitute for lifecycle model |
| EntityListTile | Existing compact record-row primitive | Evaluate for title/status/revision metadata on mobile; no leaked forbidden title/thumbnail |
| AppCard | Border, token radius and subtle shadow, optional InkWell | Reuse on touch-first preview/identity surfaces; doc comment says borderless but implementation has border, so implementation is authoritative |
| ResponsiveDialogShell | <=600px wide, max height 760; supports owned scrolling via scrollableBody | Reuse bounded small dialogs; full-screen long creation rather than stuffing editor into dialog |
| TField / DateField / AppDropdownField | Existing shared inputs | Reuse label/validation styling; D02 field types determine adapters |
| DocumentActionBar | Existing action grouping | Evaluate for action layout only; no reuse of financial transition rules |
| AppTheme / orgThemeController | Inter, semantic tones, org accent, dark/light | Consume current theme; no new DocumentsTheme parallel system |
| tokens.dart | control radius 8, panel 12, card 14, shell gutters 24/16; controls 32/36/44; mobile minTouchTarget 48 | Use current curated tokens; 44px visual control must still have >=48px touch target |

No changes to these shared files in preparation. Any later fix requires reservation, small scoped PR and checks of existing callers.

## 3. Layout decisions

### All documents: expanded

```
Documents                           [Create document]
Create and manage your company documents.
[All documents] [Templates] [Needs attention]
[Search documents........................] [Filters]
Document / reference | Related record | Review or delivery | Updated | Actions
... rows in one bordered surface ...
```

Use an explicit single scrolling owner. Search toolbar can stay visible where bounded viewport permits. Do not put a shrink-wrapped large list inside ModulePage's outer scroll view. No row height fixed so tightly that two-line titles or text scaling clip. A row click opens record; overflow action remains keyboard reachable and never nested into ambiguous row activation.

Reference: draft says "Reference assigned when issued" rather than inventing number. Revision context shown in detail, not every list field. Review/delivery status presentation is separate; no invented universal status enum. D02 supplies allowed states/actions.

### Compact

One visible Documents heading + primary action, tabs below, search full width, Filters opens a bounded sheet. Mobile record row: title, related entity, review/delivery label and modified date. Omit secondary columns, not important values. No FAB required where primary button fits; if later used, reserve existing bottom-nav clearance. Header remains visible even with mobileBody.

### Templates

Search + source filter (Rook / Company) + category selector. Source labels are catalog/company provenance, not authority badges. Cards use a light miniature document preview, title, purpose and language availability. Preview is real template sample data, not employee records. At least one clear Use template action. Customize visible only if capability granted. No default favorites/recent features without persistence contract.

Grid based on available width: minimum approximately 240px card, 16px gap; collapse to one column when two cards would constrain text. Thumbnail reserves a stable ratio and uses fit-to-view; failed thumbnail shows a quiet document icon and still permits authorized selection. Overall panel chrome follows theme; paper remains light. Sensitive previews must be static safe samples or server-authorized, never cached from another user.

### Template details / create

Desktop details preview + purpose/requirements and Use template; compact sequential sections. Guided entry uses one column by default; two columns only for short logically paired fields when both fit. Employee/client/project selection first, then missing inputs. Required errors below persistent labels; changing record does not silently erase manual edits. Do not write a bespoke record picker before checking reusable selection patterns.

Draft-save action survives render errors. Saved/saving/conflict states based on actual acknowledgments; no spinner implying persisted data. Preview unavailable until renderer implemented is absent or explicitly explained, not fake PDF.

### Needs attention

Bounded list of actual requests with record/revision, requester, submitted date and assigned-review action. No counts computed from unauthorized records. Request visibility and action eligibility are separate backend capabilities. Restricted self-approval exception from D01 must come from capabilities; never infer it from an org-owner boolean alone.

### Detail/review

Identity + reference/revision + sensitivity + separate approval/delivery/signing facts. Related record navigation only if authorized. Current revision and previously issued/sent revision must be visibly distinct. Primary next action from capabilities; secondary actions in menu. Preview/read permissions checked server-side; revoked access clears visible content and cached thumbnails. Do not display known title in generic forbidden error.

## 4. Proposed reusable family (names provisional until D02)

These are presentation responsibilities, not wire schemas or implemented classes:

- DocumentsHeader: compose PageHeader, primary action, capabilities.
- DocumentsToolbar: search, filter trigger and selected-filter summary.
- DocumentRecordRow: coherent desktop/compact presentation, callbacks passed by parent.
- TemplatePreviewCard: sample thumbnail, title/purpose/languages and action slots.
- DocumentState: compose StateMessage/skeleton; empty vs no-results vs unavailable.
- DocumentFacts: render independent approval/delivery/archive/sensitivity facts using shared badges.
- DocumentInputGroup: section/title + shared field children; focus to first invalid field.
- DocumentSaveIndicator: actual pending/saved/conflict/error display; live announcement.
- DocumentPreviewSurface: light paper, theme-aware chrome, render/loading/error slots; no HTML/render mapping in Dart.

Prefer composing existing widgets before adding wrappers. Components do not fetch, resolve business fields, decide access, issue references or perform workflow transitions. Inputs are typed display values and callbacks; no Map<String,dynamic> throughout widgets. D11 models map frozen contracts; D12 owns connected repository/workspace behavior, resolving the older D11 packet's broad repository wording.

## 5. States and copy

| State | Copy / action | Behavior |
|---|---|---|
| Initial loading | Matching rows/cards skeleton | Reserve eventual layout; semantic loading label |
| No documents | "Create your first document" / Create document | Show only authorized available path |
| No templates | "No templates available" | Offer create only to allowed users; no promise of missing catalog |
| No attention items | "You're up to date" | No inappropriate creation CTA |
| Search no-results | "No matching documents" / Clear filters | Preserve search; distinct from empty organization |
| Network failure | "We couldn't load documents" / Try again | No raw server exception; preserve filters/draft |
| Module disabled | "Documents is turned off" / Manage modules if allowed | No generic 403; never turn on automatically |
| Source module missing | Explain missing source at selection | D02 capability decides; no forbidden names |
| Access revoked | "You no longer have access" | Clear sensitive content/caches; generic navigation recovery |
| Draft conflict | "This draft changed elsewhere" / Compare versions | Never overwrite silently |
| Preview failed | "We couldn't prepare the preview" / Retry | Keep draft and fields intact |
| Processing | Real job state/progress + cancel if allowed | No invented percentage |
| AI disabled/unavailable | Manual controls unaffected | No banner that dominates normal workflow |

Interactions require rest/hover/press/focus/loading/disabled states. No row-moving hover animations. Disabled destructive/workflow controls explain reason when useful; absent capabilities do not expose restricted content. Color paired with labels/icons. Screen-reader announcements for save/error avoid excessive repeated chatter.

## 6. Responsive, theme and accessibility acceptance

- Available width via LayoutBuilder: <600 compact, 600–839 medium, >=840 expanded, using existing AppMobile tokens.
- Table -> compact row before columns become unreadable. At 768 consider collapsed shell/actual content width, not device width alone.
- No fixed badge height at text scale 2.0; long Arabic labels readable.
- Default body uses current theme; mobile readable size, not 9–11px important metadata.
- Directional paddings/alignment and correct icon/text order under RTL.
- Light/dark chrome, light page; dark theme not inverted PDFs.
- 48px minimum mobile hit area; visual density can stay compact on desktop.
- Tab traversal, labeled icon actions, Enter/Space activation, focus return after dialogs.
- No placeholder-only field labels; inline errors and first-invalid focus.
- Brand contrast tested for light/dark/saturated organization accents.
- Rendering geometry is shared document-core responsibility, never Flutter reimplementation.

## 7. Component gallery after D02

Development-only entry, excluded from production navigation. Fixtures contain invented non-sensitive data only. Show:
- Headers at compact/expanded widths and wrapped actions.
- Toolbar keyboard/filter states.
- Record rows with long English/Arabic titles, references and state facts.
- Templates loading/thumbnail failure/empty/populated samples.
- Input groups valid/required/error and record unavailable.
- Draft saving/saved/conflict/retry.
- Preview loading/failure/light paper in dark chrome.
- Permission/module states without leaked record metadata.

Run at 360/768/1440px, text scale 1/2, LTR/RTL, both themes. Gallery validates components, not server authorization or iframe typing.

## 8. D02 contract requests (handoff, not independent definitions)

Require these from frozen contracts before coding adapters:
1. Independent revision/approval/issue/delivery/signing/archive states and allowed-actions capabilities.
2. Authorized list fields, redaction/absence behavior and sensitivity labels.
3. Template source/category/language/preview metadata and source requirements.
4. Pagination/search/filter capabilities; don't add unsupported sort/filter UI.
5. Draft concurrency, save acknowledgments and conflict/recovery format.
6. Custom-field types/defaults/required/help/validation and record catalogs.
7. Job phases, cancellation and truthful progress; artifact readiness.
8. Module availability/source visibility and review/sole-approver capabilities.
9. Safe errors, locale/time representation and opaque references.
10. Preview URL expiry/auth rules and caching/revocation behavior.

No need to block D02 on cosmetic decisions; these requirements align with SPEC/D01. Changes to actual wire format remain D02-owned.

## 9. Implementation sequence once dependency done

1. Rebase onto integrated D02; inspect frozen examples.
2. Map exact wire types in D11-owned models; no business actions in widgets.
3. Compose headers, state, row and template components with current tokens.
4. Implement development gallery with fixtures.
5. Reserve minimal shared widget fixes for scaled badge/back-button targets if evidence requires them.
6. Verify layouts/themes/RTL/focus/touch hit areas and capture real screenshots.
7. Hand off typed display components to D12; D12 owns repository/page integrations.

Meaningful tests cover overflow, state transitions, focus/action availability and data safety; no tests merely asserting a hardcoded color. Required Flutter analysis/widget checks and rendered QA remain pending, not replaced by static preparation.

## 10. Preparation completion and remaining work

Prepared: source inventory, reuse decisions, responsive layouts, state copy, component responsibilities, gallery coverage and D02 integration checklist. Not prepared/implemented: wire models, repository, Dart widgets, gallery, live app screens, browser rendering or accessibility evidence. No theme/shared source file changed.

D11 remains waiting on D02 for implementation. This packet can be reviewed/merged independently without marking D11 done or unlocking D12. User assignment explicitly permits preparation only while dependency is open.
