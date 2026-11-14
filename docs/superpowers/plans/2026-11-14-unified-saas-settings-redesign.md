# Unified SaaS Settings Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Overhaul the Settings workspace into a unified, high-density, modular B2B SaaS settings architecture (like Stripe, Linear, and Vercel) featuring dedicated card containers, breadcrumb navigation, streamlined sidebar groupings, and polished visual hierarchy.

**Architecture:** 
1. **Header & Context**: Preserve the organization switcher in `AppShell` with an integrated breadcrumb (`Workspace Switcher > Settings > [Section]`), removing the lonely isolated `Settings` label.
2. **Modular SaaS Cards (`SettingsCard`)**: Replace the monolithic single-card page wrapper with modular, self-contained card surfaces. Each card features a crisp header (title + subtitle), an 8pt-grid aligned field body, and a dedicated footer action bar (live status indicator + save/reset buttons).
3. **Refined Sidebar Navigation**: Reorganize 12 settings destinations into 4 clear groups (*General*, *Business & Operations*, *Platform & System*, *Developer & Data*) with smooth active pills and integrated quick search.
4. **Scoped Design Tokens**: Modernize `settings.css` adhering to `design-taste-frontend` (subtle 1px borders, 0 1px 2px shadow, no bloated cards, WCAG 2.1 AA contrast).

**Tech Stack:** React 19, TypeScript, React Hook Form (RHF), Zod, Lucide React, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-10-26-settings-redesign-design.md` and user-uploaded screenshots (`uploaded_media_0_1794678607952.jpg`, `uploaded_media_1_1794678607952.png`).

---

## Global Constraints

- Preserve all existing form fields, Zod schemas, validation rules, default values, and API mutation contracts (`organizationPayload`, `profilePatch`, `settingsApi.updateOrg`).
- Preserve all tenant isolation, role authorization (`canManage`, `canEditRecords`, `owner`), and permission gates.
- Preserve dirty form guards (`UnsavedChangesGuard`) preventing accidental navigation loss.
- Strict adherence to semantic CSS variables and design tokens (`var(--surface)`, `var(--border)`, `var(--text-primary)`, `var(--space-*)`).
- Zero ad-hoc style utilities; all styling scoped in `settings.css` and shared layouts.

## Review Focus

1. **Header Context**: Navigating to any `/org/:id/settings/*` route must keep the organization switcher and top utilities visible, never displaying an isolated blank bar.
2. **Modular Card Boundaries**: Each card must render its own header and body cleanly; cards with forms must provide accessible footers with clear status and save buttons.
3. **Inline Banners**: Critical setup recommendations (e.g. UTC timezone notice) must render inside their relevant card (Regional Preferences) without breaking section layout or appearing as raw detached boxes.
4. **Responsive 2-Column Grid**: Field grids must maintain 2 columns on wide displays and stack gracefully to 1 column on mobile (`max-width: 768px`) with zero horizontal overflow.
5. **Keyboard & Accessibility**: All sidebar navigation links, search inputs, and form controls must maintain visible focus rings and WCAG 2.1 AA 48px touch targets.

---

### Task 1: App Header & Global Settings Breadcrumb Integration

**Files:**
- Modify: `frontend/src/layouts/app-shell.tsx:210-235`
- Modify: `frontend/src/layouts/page-templates.tsx:192-201`
- Test: `frontend/src/app/workspace-header.test.tsx`
- Test: `frontend/src/features/settings/settings-surfaces.test.tsx`

**Interfaces:**
- Consumes: `AppShellProps` (`settingsMode`, `workspace`, `navigation`, `search`)
- Produces: Integrated top-bar breadcrumb rendering `<WorkspaceSwitcher /> <ChevronRight /> <span>Settings</span>` when `settingsMode` is true.

- [ ] **Step 1: Write the failing test for settings header breadcrumb**

In `frontend/src/features/settings/settings-surfaces.test.tsx`:
```tsx
test("settings header preserves workspace context and displays breadcrumb", () => {
  renderWithProviders(<SettingsPage />, { route: "/org/21/settings/profile" });
  // The header must not wipe out the workspace switcher
  expect(screen.getByRole("combobox", { name: /organization/i })).toBeInTheDocument();
  expect(screen.getByText("Settings")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test run src/features/settings/settings-surfaces.test.tsx`
Expected: FAIL (workspace combobox is replaced by `header-page-label` in `settingsMode`).

- [ ] **Step 3: Update `AppShell` in `frontend/src/layouts/app-shell.tsx`**

In `frontend/src/layouts/app-shell.tsx` around lines 210-222, replace the exclusive conditional:
When `settingsMode` is true, render the `workspace` switcher followed by a chevron and a breadcrumb pill for `Settings`:
```tsx
<div className="header-workspace-breadcrumb">
  {workspace && <div className="header-workspace">{workspace}</div>}
  {settingsMode && (
    <div className="header-breadcrumb-item">
      <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
      <span className="header-breadcrumb-current">Settings</span>
    </div>
  )}
</div>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test run src/features/settings/settings-surfaces.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/layouts/app-shell.tsx frontend/src/features/settings/settings-surfaces.test.tsx
git commit -m "feat(settings): integrate workspace context and breadcrumbs into settings app shell"
```

---

### Task 2: Modular SaaS `SettingsCard` Component & Visual Tokens

**Files:**
- Create/Update: `frontend/src/layouts/settings-card.tsx`
- Modify: `frontend/src/layouts/index.ts`
- Modify: `frontend/src/design-system/settings.css`
- Test: `frontend/src/layouts/settings-section.test.tsx`

**Interfaces:**
- Produces:
  ```tsx
  export interface SettingsCardProps {
    id?: string;
    title: string;
    description?: ReactNode;
    badge?: ReactNode;
    actions?: ReactNode;
    footer?: ReactNode;
    className?: string;
    children: ReactNode;
  }
  export function SettingsCard(props: SettingsCardProps): JSX.Element;
  ```

- [ ] **Step 1: Write unit tests for `SettingsCard`**

In `frontend/src/layouts/settings-section.test.tsx`, add tests for `SettingsCard`:
```tsx
test("renders SettingsCard with title, description, badge, and footer actions", () => {
  render(
    <SettingsCard
      title="Identity & Tax Registration"
      description="Official legal credentials printed on tax invoices."
      badge={<Badge tone="neutral">Required</Badge>}
      footer={<button type="submit">Save changes</button>}
    >
      <input aria-label="Company name" defaultValue="Nova Tech" />
    </SettingsCard>
  );

  expect(screen.getByRole("heading", { level: 2, name: "Identity & Tax Registration" })).toBeInTheDocument();
  expect(screen.getByText("Official legal credentials printed on tax invoices.")).toBeInTheDocument();
  expect(screen.getByText("Required")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Company name" })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test run src/layouts/settings-section.test.tsx`
Expected: FAIL (`SettingsCard` not exported or defined).

- [ ] **Step 3: Implement `SettingsCard` and `settings.css` styles**

Create `frontend/src/layouts/settings-card.tsx`:
```tsx
import { useId, type ReactNode } from "react";
import { cn } from "../design-system/utils";

export interface SettingsCardProps {
  id?: string;
  title: string;
  description?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function SettingsCard({
  id,
  title,
  description,
  badge,
  actions,
  footer,
  className,
  children,
}: SettingsCardProps) {
  const generatedId = useId();
  const headingId = id ?? generatedId;

  return (
    <section className={cn("settings-card", className)} aria-labelledby={headingId}>
      <header className="settings-card-header">
        <div className="settings-card-header-content">
          <div className="settings-card-title-row">
            <h2 id={headingId} className="settings-card-title">{title}</h2>
            {badge && <span className="settings-card-badge">{badge}</span>}
          </div>
          {description && <p className="settings-card-description">{description}</p>}
        </div>
        {actions && <div className="settings-card-actions">{actions}</div>}
      </header>

      <div className="settings-card-body">{children}</div>

      {footer && <footer className="settings-card-footer">{footer}</footer>}
    </section>
  );
}
```

In `frontend/src/design-system/settings.css`:
- Remove the monolithic enclosing border from `.settings-content` (`border: 0; background: transparent; padding: 0; box-shadow: none;`).
- Style `.settings-card`:
  ```css
  .settings-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg, 10px);
    box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.03);
    margin-bottom: var(--space-24);
    overflow: hidden;
  }
  .settings-card-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding: var(--space-20) var(--space-24);
    border-bottom: 1px solid var(--border-subtle, var(--border));
    background: var(--surface);
  }
  .settings-card-title {
    margin: 0;
    font-size: var(--font-h3);
    font-weight: 600;
    color: var(--text-primary);
    line-height: var(--line-h3);
  }
  .settings-card-description {
    margin: var(--space-4) 0 0;
    font-size: var(--font-small);
    color: var(--text-secondary);
    line-height: var(--line-small);
  }
  .settings-card-body {
    padding: var(--space-24);
  }
  .settings-card-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: var(--space-14) var(--space-24);
    background: var(--surface-subtle);
    border-top: 1px solid var(--border);
  }
  ```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test run src/layouts/settings-section.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/layouts/settings-card.tsx frontend/src/layouts/index.ts frontend/src/design-system/settings.css frontend/src/layouts/settings-section.test.tsx
git commit -m "feat(settings): create modular SettingsCard component and styling"
```

---

### Task 3: Sidebar Reorganization & Navigation Hierarchy Polish

**Files:**
- Modify: `frontend/src/features/settings/settings-page.tsx:58-165`
- Modify: `frontend/src/design-system/settings.css:39-175`
- Test: `frontend/src/features/settings/settings-nav.test.tsx`

**Interfaces:**
- Consumes: `navigationGroups`, `useWorkspace()`, Lucide icons.
- Produces: Polished 4-group categorized sidebar navigation with search filter.

- [ ] **Step 1: Write tests for updated navigation structure**

In `frontend/src/features/settings/settings-nav.test.tsx`:
```tsx
test("sidebar groups navigation items logically into 4 core SaaS categories", () => {
  renderWithProviders(<SettingsPage />, { route: "/org/21/settings/profile" });
  
  expect(screen.getByText("General")).toBeInTheDocument();
  expect(screen.getByText("Business & Operations")).toBeInTheDocument();
  expect(screen.getByText("Platform & System")).toBeInTheDocument();
  expect(screen.getByText("Developer & Data")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test run src/features/settings/settings-nav.test.tsx`
Expected: FAIL (missing "General", "Business & Operations", etc.).

- [ ] **Step 3: Update `navigationGroups` in `settings-page.tsx`**

Group navigation logically:
1. **General**:
   - `profile` (Organization Profile)
   - `branding` (Branding & Assets)
   - `general` (Preferences & Regional)
2. **Business & Operations**:
   - `outlets` (Outlets & Staff)
   - `payments` (Payment Channels)
   - `taxes` (Taxes & VAT)
3. **Platform & System**:
   - `modules` (Modules & Presets)
   - `accounting` (Accounting & Tally)
   - `security` (Security & Audit Trail)
   - `notifications` (Notifications & Outbox)
4. **Developer & Data**:
   - `api` (API Tokens & Integrations)
   - `data` (Workspace Data & Export)

Refine sidebar `.settings-sidebar-header` to show a clean back button:
```tsx
<Link to={`/org/${context.orgId}`} className="settings-back-button">
  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
  <span>Back to workspace</span>
</Link>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && pnpm test run src/features/settings/settings-nav.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/settings/settings-page.tsx frontend/src/design-system/settings.css frontend/src/features/settings/settings-nav.test.tsx
git commit -m "feat(settings): reorganize navigation into 4 logical SaaS groups with refined sidebar styling"
```

---

### Task 4: Redesign Organization Profile into Modular SaaS Cards

**Files:**
- Modify: `frontend/src/features/settings/organization-sections.tsx:300-560`
- Test: `frontend/src/features/settings/profile-flow.test.tsx`
- Test: `frontend/src/features/settings/tax-registration.test.tsx`
- Test: `frontend/src/features/settings/timezone.test.tsx`

**Interfaces:**
- Consumes: `useForm<ProfileForm>()`, `SettingsCard`, `SettingsFormActions`.
- Produces: 4 modular cards:
  1. *Workspace & Identity* (Workspace display name, legal entity structure, industry)
  2. *Legal Identity & Tax Registration* (Legal company name, country, TRN, trade license / CRN)
  3. *Headquarters & Contact Details* (Address lines, city, state/emirate, postal code, billing email, phone, website)
  4. *Regional & Timezone Preferences* (Integrated UTC recommendation helper, timezone dropdown, date format)

- [ ] **Step 1: Write tests for modular Profile cards rendering**

In `frontend/src/features/settings/profile-flow.test.tsx`:
```tsx
test("Profile renders modular cards for Identity, Tax, Address, and Regional preferences", async () => {
  renderWithProviders(<ProfileSection />, { route: "/org/21/settings/profile" });

  expect(screen.getByRole("heading", { level: 2, name: /Workspace & Identity/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Legal & Tax Registration/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Headquarters & Contact/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Regional Preferences/i })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test run src/features/settings/profile-flow.test.tsx`
Expected: FAIL (card titles not found).

- [ ] **Step 3: Refactor `ProfileSection` in `organization-sections.tsx`**

Replace the monolithic `SettingsSection` wrapper with 4 `SettingsCard` components:
- Card 1: **Workspace & Identity**: `display_name`, `industry`, `legal_entity_type`.
- Card 2: **Legal & Tax Registration**: `name` (required), `country`, `tax_id` (TRN), `registration_number` (Trade License).
- Card 3: **Headquarters & Contact**: `address_line1`, `address_line2`, `city`, `emirate`, `postal_code`, `email`, `billing_email`, `phone`, `website`.
- Card 4: **Regional Preferences**: `timezone`, `date_format`.
  - Include an inline notice: When timezone is UTC, display a clean inline advisory tip right inside the card:
    ```tsx
    {isUtc && (
      <div className="settings-card-tip">
        <Clock className="h-4 w-4 text-warning" aria-hidden="true" />
        <span>Your shop timezone is UTC. Set it to match your physical operations so daily reports align with your day.</span>
      </div>
    )}
    ```
- Card Footers: Provide `SettingsFormActions` with status text and primary "Save changes" button.

- [ ] **Step 4: Run profile tests to verify they pass**

Run: `cd frontend && pnpm test run src/features/settings/profile-flow.test.tsx src/features/settings/tax-registration.test.tsx src/features/settings/timezone.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/settings/organization-sections.tsx frontend/src/features/settings/profile-flow.test.tsx
git commit -m "feat(settings): restructure organization profile into modular cards"
```

---

### Task 5: Redesign Branding & Assets and Preferences into Polished SaaS Cards

**Files:**
- Modify: `frontend/src/features/settings/organization-sections.tsx:710-1200`
- Test: `frontend/src/features/settings/branding-color.test.tsx`
- Test: `frontend/src/features/settings/settings-standard.test.tsx`

**Interfaces:**
- Consumes: `BrandingSection`, `PreferencesSection`, `SettingsCard`.
- Produces:
  - `BrandingSection`:
    1. *Brand Appearance* Card: Accent color swatches + hex input + live WCAG contrast pill, Arabic legal name, default document template.
    2. *Company Logo* Card: File upload with preview and dimension guidance.
    3. *Official Seals & Signatures* Card: Official stamp upload, signature upload, and signatory title.
  - `PreferencesSection`:
    1. *Document Numbering & Sequences* Card: Prefix & next numbering for quotes and invoices, currency round-off policy.
    2. *Commercial & Payment Terms* Card: Default payment terms, due days, terms & conditions.
    3. *Settlement Account* Card: Bank details, IBAN, Swift code.

- [ ] **Step 1: Write tests for Branding and Preferences modular card structure**

In `frontend/src/features/settings/branding-color.test.tsx`:
```tsx
test("Branding section renders Brand Appearance, Logo, and Official Seals cards", () => {
  renderWithProviders(<BrandingSection />, { route: "/org/21/settings/branding" });

  expect(screen.getByRole("heading", { level: 2, name: /Brand Appearance/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Company Logo/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Official Stamp & Signatures/i })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && pnpm test run src/features/settings/branding-color.test.tsx`
Expected: FAIL (card titles not found).

- [ ] **Step 3: Refactor `BrandingSection` and `PreferencesSection`**

In `frontend/src/features/settings/organization-sections.tsx`:
- Wrap sections in `SettingsCard` with explicit card headers, input grid bodies, and action footers.
- Replace unstructured logo/stamp boxes with polished upload tiles with hover preview and remove actions.
- Ensure all color pickers, template selectors, and number inputs fit the 8pt grid with clean alignment.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && pnpm test run src/features/settings/branding-color.test.tsx src/features/settings/settings-standard.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/features/settings/organization-sections.tsx frontend/src/features/settings/branding-color.test.tsx
git commit -m "feat(settings): restructure branding and preferences sections into modular SaaS cards"
```

---

### Task 6: Comprehensive Verification & Regression Suite

**Files:**
- Modify: Any files with lint or type warnings.
- Run: Full test suite, linter, and typechecker.

- [ ] **Step 1: Run complete settings vitest suite**

Run: `cd frontend && pnpm test run src/features/settings/`
Expected: 20/20 test files pass (134+ tests).

- [ ] **Step 2: Run full TypeScript check**

Run: `cd frontend && pnpm exec tsc --noEmit`
Expected: 0 errors.

- [ ] **Step 3: Run ESLint**

Run: `cd frontend && pnpm lint`
Expected: 0 warnings, 0 errors.

- [ ] **Step 4: Push branch and create pull request**

Run:
```bash
git checkout -b feature/unified-saas-settings-redesign
git push origin feature/unified-saas-settings-redesign
gh pr create --title "feat(settings): unified modular SaaS settings architecture and visual overhaul" --body "..."
gh pr checks --watch
gh pr merge --squash --delete-branch
```
