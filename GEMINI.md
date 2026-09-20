# GEMINI.md
## Guidance for Gemini / Antigravity CLI

### Role & Division of Labor
* **Gemini's Primary Role**: **Frontend Engineering (Flutter Client, Material 3, Responsive Architecture, UI/UX Craft, PDF Previews, State Management)**.
* **Backend Companion**: **Claude (Claude Code)** owns the FastAPI backend (`backend/`).
* **Master Architectural Authority**: Always adhere to [`ARCHITECTURE.md`](./ARCHITECTURE.md). Do not alter API assumptions without verifying the backend contract.

---

## 1. Active Specialized Skills

Gemini must actively utilize the specialized UI skills installed in [`.agents/skills/`](./.agents/skills/):
1. **`ui-ux-pro-max`** ([`.agents/skills/ui-ux-pro-max/SKILL.md`](./.agents/skills/ui-ux-pro-max/SKILL.md)):
   * Design system tokens: 8pt grid, 60-30-10 color rule, WCAG 2.1 AA accessibility (48x48dp touch targets), typography hierarchy.
2. **`design-taste-frontend`** ([`.agents/skills/design-taste-frontend/SKILL.md`](./.agents/skills/design-taste-frontend/SKILL.md)):
   * Anti-AI slop: Clean, high-density business UI, subtle 1px border dividers, no generic bloated cards, complete UI states (ideal, empty, loading shimmer, error).
3. **`flutter-ui-expert`** ([`.agents/skills/flutter-ui-expert/SKILL.md`](./.agents/skills/flutter-ui-expert/SKILL.md)):
   * Layout constraint mastery: Zero `RenderFlex` overflow errors, bounded `SizedBox` inside `AlertDialog` to avoid intrinsic flex crashes, split-screen desktop (`LayoutBuilder`) vs mobile segmented views.

---

## 2. Core Frontend Responsibilities & Execution

### A. Interactive Onboarding Wizard (`lib/screens/create_org_screen.dart`)
Implement a polished 3-step setup wizard:
1. **Step 1: Business Type Selector**:
   * Interactive cards for:
     * 🏗️ **Subcontracting & Construction** (milestones, retention, site expenses, doc stamper)
     * 💻 **Digital Agency & IT Consulting** (proposals, 50/50 advance split, team, sprints)
     * ⚖️ **Professional Services** (client intake, engagement letters, official seals)
     * 🛒 **Direct Sales & Retail** (instant invoices, fast payment)
     * ⚙️ **Custom Setup** (open module selection)
2. **Step 2: Module Review Checklist**:
   * Displays the modules pre-configured by the chosen preset.
   * Allows users to toggle individual modules on/off using custom `SwitchListTile` components.
3. **Step 3: Company Details & Currency**:
   * Company Name, Tagline, Currency picker (₹, $, €, £, AED, SAR, etc.), and Tax ID.
4. **Submission**:
   * Call `Database.createOrg()` passing `business_type`, `meta_json`, and initial `enabled_modules`.

### B. In-App Module Manager (`lib/screens/settings/modules_section.dart`)
1. Create `ModulesSection` and register it under `SettingsScreen` replacing the `Billing & Subscription` placeholder.
2. Render all 10 modules with their active status, icons, and descriptions.
3. Allow organization owners/admins to toggle any module on/off dynamically.
4. Include quick preset buttons (`"Apply Subcontractor Preset"`, `"Apply Agency Preset"`).
5. On change, call `Database.updateEnabledModules(modules)` and notify `HomeShell`.

### C. Responsive Navigation Shell (`lib/screens/home_shell.dart`)
1. Filter navigation items dynamically from `Database.getEnabledModules()`.
2. Ensure changing modules in Settings immediately re-renders the navigation rail/bottom bar without app reloads.
3. Handle desktop (`LayoutBuilder` navigation rail) and mobile (bottom navigation bar + "More" bottom sheet).

### D. Typed Repository Pattern (`lib/services/database.dart`)
1. Implement `updateEnabledModules(List<String> moduleIds)` calling `PUT /organizations/{orgId}/modules`.
2. Update `createOrg` to support `businessType`, `metaJson`, and `enabledModules`.
3. Never make raw HTTP calls directly from screen widgets.

### E. PDF Engine & Financial Views (`lib/services/pdf_service.dart`)
1. Ensure PDF generator safely renders multi-currency symbols (e.g. ₹, €, £, AED) without Helvetica font crashes.
2. Honor business preset rules: show Retention line items if `retention_percent > 0`, hide if 0%.

---

## 3. Development Commands

```bash
# Install dependencies
flutter pub get

# Run against local FastAPI backend
flutter run --dart-define=ROOK_API_URL=http://localhost:8000

# Analyze code for lints & type safety
flutter analyze

# Run unit and widget tests
flutter test

# Build targets
flutter build web
flutter build apk
flutter build windows
```
