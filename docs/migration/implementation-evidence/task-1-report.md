# Task 1 — frontend foundation report

Scope: approved Task 1 on `codex/solohq-react-migration`, starting from specification commit `5811620`. Implementation is confined to `frontend/`; this ignored local report is outside the committed source tree. Backend, Flutter, deployment and controller-owned migration evidence are unchanged by this task. No subagents or reviewers were spawned.

## Delivered files and behavior

- `frontend/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json`, `vite.config.ts`, `components.json`, `.gitignore`, installed `AGENTS.md`, and runtime/consumer instructions in `README.md`.
- `src/design-system/{controls,dialogs,display,data-table,theme,table-url,utils}` and semantic `tokens.css`, exported from a small `index.ts`. Native controls plus actual Radix Label/Dialog/AlertDialog/Tooltip primitives use the shadcn wrapper/variant pattern, CVA, clsx and tailwind-merge.
- `src/layouts/{app-shell,page-templates,unsaved-changes}`, exported from a small index. Shell navigation uses React Router links; compact navigation focuses its first link and restores focus. Page templates centralize header/gutters/sections/max-widths/sticky form actions. Dirty forms block SPA navigation and browser unload; dirty state stays with the feature form.
- `src/app/main.tsx`, `index.html`, `public/theme-init.js`: React Router data-router and QueryClient bootstrap; pre-paint system/light/dark initialization; production entry honestly reports API/authentication connection pending. It contains no fictional records, request interception, business transport or mutation workflows.
- `stories/Foundation.stories.tsx` and `.storybook/{main,preview}`: buttons, persistent labels/errors/date fields, labelled dialogs/failing confirmation, all installed status namespaces/unknown fallback, 0/2/3-exponent money, empty/filter-empty/error/loading, client/server tables, form/detail layouts, light/dark and multiple organization seeds.
- `src/**/*test*`, `src/test/setup.ts`, lint policy implementation/integration tests, `eslint.config.mjs`, `playwright.config.ts`, `e2e/foundation.spec.ts`. Production and built Storybook fixtures are tested at 320/390/768/1440 px, light/dark; screenshots are generated as ignored local review artifacts.

Read repository AGENTS/CHATGPT/ARCHITECTURE, the approved migration design/plan/proposed frontend policy, and existing Flutter token/color files. The approved CSS palette/dimensions supersede the Flutter differences (40px largest desktop visual control, 48px compact/coarse hit targets, 12px panel, 16px dialog, 232/64px sidebar, 56px header, 600/840/1100px responsive lines). Inter is self-hosted in 400/500/600/700 weights. Source status values were checked read-only in `backend/app/schemas.py`; no lifecycle actions or permission decisions are inferred from badge tone.

## Shared interfaces for later tasks

All controls below are exported from `frontend/src/design-system/index.ts`; all layouts from `frontend/src/layouts/index.tsx`. Return types are JSX elements unless stated otherwise. Native `ComponentProps` include React 19 refs; input/register refs pass through to DOM controls.

```ts
type ButtonProps = ComponentProps<'button'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive' | null;
  size?: 'sm' | 'md' | 'lg' | null;
  pending?: boolean;
};
Button(props: ButtonProps); // type defaults to button; pending disables and preserves label width
IconButton(props: Omit<ButtonProps,'children'|'aria-label'> & {
  label: string; children: ReactNode;
}); // label is both accessible name and visible Radix tooltip
Input(props: ComponentProps<'input'>);
Textarea(props: ComponentProps<'textarea'>);
Select(props: ComponentProps<'select'>); // intentional native select for simple choices
FormField(props: {
  id?: string; label: string; hint?: string; error?: string; required?: boolean;
  children: ReactElement<ComponentProps<'input'>>;
}); // clones the one shared control with id/required/invalid/describedby
RHFField<T extends FieldValues>(props: {
  control: Control<T>; name: FieldPath<T>; label: string; hint?: string; required?: boolean;
  inputProps?: Omit<ComponentProps<'input'>,'value'|'name'|'onChange'|'onBlur'>;
}); // Controller adapter; feature supplies RHF/Zod schema
DateField(props: Omit<ComponentProps<'input'>,'type'|'value'|'onChange'> & {
  value: string; onValueChange: (value: string) => void;
}); // YYYY-MM-DD or empty; no timestamp/timezone conversion
SearchBar(props: { label:string; value:string; onValueChange:(value:string)=>void; disabled?:boolean });
FilterBar(props: { children?:ReactNode; onReset?:()=>void; disabled?:boolean });

Dialog(props: {
  trigger?:ReactElement; title:string; description:string; children:ReactNode;
  open?:boolean; onOpenChange?:(open:boolean)=>void; footer?:ReactNode;
  initialFocusRef?:RefObject<HTMLElement|null>;
}); // focus trap/restore, mobile scrolling, optional explicit initial focus
ConfirmDialog(props: {
  trigger?:ReactElement; title:string; description:string; confirmLabel:string;
  onConfirm:()=>void|Promise<void>; destructive?:boolean;
  open?:boolean; onOpenChange?:(open:boolean)=>void;
}); // destructive defaults true; pending disables actions; rejection retains modal with safe error
StatusBadge(props: { domain:string; value:string });
// statusRegistry: Readonly<Record<string,Readonly<Record<string,StatusDefinition>>>>
// StatusDefinition = { label:string; tone:'neutral'|'success'|'warning'|'danger'|'info'; icon:LucideIcon }
// namespaces: invoice, quote, payroll, timesheet, reimbursement, advance, loan, employee, contract
MoneyText(props: { minor:number; currency:string; locale?:string; className?:string });
// throws RangeError for unsafe/non-integer minor units, uses Intl currency exponent and exact BigInt parts
LoadingState(props: { label?:string; rows?:number });
EmptyState(props: { title:string; description:string; action?:ReactNode; filtered?:boolean });
ErrorState(props: { title?:string; description?:string; onRetry?:()=>void; action?:ReactNode });
StatCard(props: { label:string; value?:ReactNode; scope:string; pending?:boolean });
DetailPanel(props: { title:string; children:ReactNode; actions?:ReactNode });

type DataTableState = {
  sorting: SortingState; globalFilter:string; pagination:PaginationState;
  columnVisibility?:VisibilityState;
};
type SharedTableProps<T> = {
  data:T[]; columns:ColumnDef<T>[]; getRowId:(row:T)=>string; label:string;
  loading?:boolean; error?:string; onRetry?:()=>void; emptyAction?:ReactNode;
  filters?:ReactNode; onResetFilters?:()=>void; showColumnVisibility?:boolean;
};
type DataTableProps<T> = SharedTableProps<T> & (
  {mode:'client';pageSize?:number;state?:DataTableState;onStateChange?:(state:DataTableState)=>void}
  | {mode:'server';rowCount:number;state:DataTableState;onStateChange:(state:DataTableState)=>void}
);
DataTable<T>(props:DataTableProps<T>);
// ColumnMeta supports align:'left'|'right'|'center' and mobileLabel.
// client data must be the complete array; server data is one real backend page, untouched by local sort/filter
// search/sorting/page-size changes reset pageIndex; filters are composed/owned by the feature
readTableState(params:URLSearchParams,prefix?:string):DataTableState; // prefix defaults 'table'
writeTableState(params:URLSearchParams,state:DataTableState,prefix?:string):URLSearchParams;
// .q/.sort/.page/.size namespaced keys; immutable params copy, preserves unrelated keys
// route owner connects these to router search params and debounces only actual server reads

ThemeProvider(props:{children:ReactNode;brandSeed?:string});
useTheme():{preference:'system'|'light'|'dark';setPreference:(value:ThemePreference)=>void};
brandTokens(seed?:string):{brand:string;onBrand:string;hover:string;subtle:string;focus:string};
contrastRatio(a:string,b:string):number; // helper expects six-digit hex pairs
```

```ts
type NavigationItem = { label:string; href:string; icon:LucideIcon; current?:boolean };
Sidebar(props:{items:NavigationItem[];brand?:string;footer?:ReactNode});
AppHeader(props:{workspace:ReactNode;actions?:ReactNode;navigation?:NavigationItem[]});
AppShell(props:{children:ReactNode;navigation:NavigationItem[];workspace:ReactNode;headerActions?:ReactNode;sidebarFooter?:ReactNode});
type PageHeaderProps = {title:string;description?:string;breadcrumbs?:ReactNode;actions?:ReactNode};
PageHeader(props:PageHeaderProps);
type PageProps = PageHeaderProps & {children:ReactNode};
ListPage(props:PageProps & {metrics?:ReactNode;filters?:ReactNode});
DetailPage(props:PageProps & {summary?:ReactNode;tabs?:ReactNode;aside?:ReactNode});
DashboardPage(props:PageProps & {metrics?:ReactNode});
FormPage(props:PageProps & {summary?:ReactNode;saveActions:ReactNode;unsaved?:boolean;onSubmit:ComponentProps<'form'>['onSubmit']});
FormSection(props:{title:string;description?:string;children:ReactNode});
SettingsLayout(props:PageProps);
UnsavedChangesGuard(props:{unsaved:boolean});
// AppShell requires React Router context; FormPage/guard require a data router, not plain BrowserRouter.
// Feature forms set unsaved false after a confirmed successful save; backend remains authoritative.
```

## Exact runtime commands and red/green evidence

Commands ran using:

```bash
export PATH=/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback:$PATH
cd /home/bhargav/Documents/GitHub/rook/frontend
```

Node `v24.19.0`, pnpm `11.25.0`. Registry metadata was queried under approved escalation before exact pinning. React/DOM 19.3.0, Vite 8.3.4, Tailwind/plugin 4.3.3, strict TypeScript 5.9.3, Table 8.21.3 (established v8 controller API), Query 5.104.1, RHF 7.89.0, Zod 4.6.5, Router 7.18.4, Vitest 5.0.3, Storybook 10.6.1 and Playwright 1.64.0 are locked; full version set is in package.json/lockfile.

1. `pnpm install --store-dir /tmp/solohq-pnpm-store`: first completed package resolution but exit 1 on pnpm's esbuild build approval gate. Set only `allowBuilds.esbuild: true`, then repeated install: exit 0. Initial sandbox DNS and pnpm default-home/store restrictions were resolved through approved escalation and explicit temporary store, not installation into bundled runtimes. Early incorrect-root command invocation and a mismatched temporary store configuration were corrected; neither changed root production files.
2. `pnpm test` RED (11:22:56): 10/10 foundation behaviors failed against valid empty RED-stage exports (missing roles/output/money guard); no unresolved import or syntax errors. Replaced temporary exports with implementations.
3. Intermediate GREEN: 7/10 passed; jsdom lacked ResizeObserver (Radix Tooltip arrow layout), and two queries incorrectly matched normalized NBSP / the column header's child button name. Added test-only no-layout ResizeObserver and corrected those queries. A focused close-button tooltip consumes first Escape; generic keyboard test explicitly dismisses tooltip then modal.
4. `pnpm test` RED (11:27:15): URL state restoration failed with default/empty stub; two AST lint tests failed because the stub rule reported nothing. Implemented real URL decoder/serializer and AST checks. GREEN 14/14.
5. `pnpm test` RED (11:30:19): safe boundary `9007199254740991` USD minor units displayed `$90,071,992,547,409.90`, independently expected `$90,071,992,547,409.91`. Fixed floating division with BigInt whole/fraction plus locale-aware Intl parts. Negative `-1` USD stays `-$0.01`. GREEN 15/15.
6. `pnpm test` RED (11:34:07): dirty form navigation reached the destination instead of showing confirmation. Implemented data-router guard; GREEN 17/17 including explicit installed jsx-a11y-under-ESLint10 execution.
7. `pnpm test` RED (11:35:53 / 11:36:37): organization hover was identical to rest; controlled dirty-form Cancel restored focus to body. Added contrast-safe darker hover and capture/restore of the active focus origin for controlled dialogs. GREEN 21/21.
8. Initial `pnpm test:e2e`: 16/16 passed against development setup and built Storybook, with screenshot/axe checks. After switching to production preview and SPA links, final rerun exposed 6 narrow navigation Escape failures, 10 passes: Radix FocusScope's `removeLinks` skips anchors for initial focus, selecting the tooltip-equipped close button instead. Existing browser assertions caught it. Added Dialog `initialFocusRef` and AppHeader first-link focus; strengthened browser assertions for initial focus, single-Escape dismissal and return to trigger.

Final verification results will be appended below after the final browser rerun. Full frontend suite is the test scope; legacy baseline is separately owned/reported by the controller.

## Limitations and tooling concerns

- Supported ESLint 10.12.0 is retained per controller decision. Latest `eslint-plugin-jsx-a11y@6.10.2` declares a peer range only through ESLint 9, whose initially installed version was registry-deprecated/unsupported. `pnpm peers check` exits 1 with exactly this mismatch; full lint and an isolated real `alt-text` rule-execution test pass. No claim of a fully clean peer graph.
- Storybook build succeeds but this sandbox prevents a global settings file write to `/home/bhargav/.storybook/settings.json`. Its development-only manager/preview/axe chunks exceed the 500KB advisory; the production build has no such chunk warning. Storybook telemetry is disabled in its config. Browser process wrappers also print nonfatal FORCE_COLOR/NO_COLOR warnings.
- Screenshot artifacts are ignored local review evidence, not approved snapshot comparison baselines. Two representative surfaces have automated axe/keyboard checks; this is not exhaustive WCAG/manual UX certification of every future feature.
- Features, auth/API transport/session/module wiring, persistent business data, financial computation parity, PDF/import tooling, real organization branding integration and staging acceptance are later tasks. URL serialization exists here; routes must attach the shared state to their actual URL/query contract. Searchable entity pickers are deferred until a concrete consumer exists.
- Browser beforeunload wiring is present; a browser-owned unsaved prompt is not automated as a destructive-navigation acceptance journey. SPA stay/leave/focus behavior is tested.
- All build/node_modules/Storybook/browser/test/coverage artifacts are ignored. Controller-owned files under docs/migration remain uncommitted for the controller.

## Final verification and self-review

After the initialFocusRef fix, fresh `pnpm --dir frontend test` passed **21 tests in 5 files** (11:39:45); `pnpm --dir frontend lint` exited **0 with 0 warnings**; `pnpm --dir frontend build` exited **0** (strict/noUncheckedIndexedAccess TS plus Vite production build); `pnpm --dir frontend build-storybook` exited **0** (4.22s build, documented advisory warnings only).

Final browser command (from frontend):

```bash
export SOLOHQ_CHROMIUM_PATH=/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome
pnpm test:e2e
```

Browser result is recorded immediately after completion below. Test servers now use **production preview** and **built Storybook preview**, not dev entry mocks. The six narrow Escape failures are resolved by focusing the real first navigation link before a single Escape and checking dialog dismissal/trigger focus.

Self-review: only `frontend/` is staged; `git diff --cached --check` exits 0. Production app/layout/design code has no mock/fixture/fetch implementation. All requested Task 1 shared exports and page templates exist. Client/server table mode is a discriminated TypeScript contract. FormPage uses a real data-router guard; controlled dialog cancellation has focus restoration coverage. Strict build covers stories/config/e2e in addition to production source. Locally inspected 390px dark list and 1440px light setup screenshots show readable typography, borders, wrapping and honest setup content. No staging, financial-feature parity, performance uplift or production cutover claim is made.

Final production-preview browser rerun: **16/16 passed, 24.5 seconds**, including all 6 previously failing compact-menu checks, 0 axe violations on the two representative surfaces at 320/390/768/1440px in both themes. No tests skipped. Screenshot outputs and HTML report are under ignored `frontend/test-results/` and `frontend/playwright-report/`.

Scoped implementation commit: `32b3249b2ad2e6d53772023f3ad6006c8b46b67c` — `feat(frontend): add SoloHQ shared React foundation`. Post-commit status shows only controller-owned docs/migration files outstanding; no frontend modifications. Report remains an ignored local orchestration artifact by repository policy.
