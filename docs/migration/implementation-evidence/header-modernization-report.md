# Functional workspace header — 20 October 2026

User request: improve organization-switcher placement and add functional top-right settings, notifications and account controls.

## Design references and implementation scope

Primary references reviewed: [Atlassian navigation layout](https://atlassian.design/components/navigation-system/layout) places workspace/application context at the start and utilities at the end; [Linear workspaces](https://linear.app/docs/workspaces) documents upper-left workspace switching. These inform the arrangement, not copied product assets or business behavior.

The organization selector lives below the brand on wide screens (>=1100px); on narrower screens the same single control moves into the header. The existing Organization label and navigate callback remain intact so dirty-form blockers decide before the session owner changes. The header displays current navigation context and stays available while scrolling.

Top-right settings links to the existing organization-profile route. The bell opens the existing notification-drafts settings workflow for owner/admin/member accounts; viewer access is disabled with an explanation, matching the backend role contract. No fictitious unread count, notification feed or eager notification API request is introduced. Existing approval/dismissal/email handoff logic is untouched.

An account disclosure contains the actual account name/role, All organizations, existing theme selection and sign out. Escape returns focus; outside interaction and keyboard focus leaving the disclosure close it. Existing generic shell consumers retain their optional actions/theme compatibility.

## Verification

Native integration adds one functional-header scenario across four viewport/theme projects: single organization selector, tenant-specific settings/notifications URLs, real-schema test-only draft data on explicit navigation, no eager draft read, theme change, Escape/focus restoration, logout, and denied viewer notification access. Existing sticky-sidebar/zoom/axe/import/permissions/coarse-target checks remain.

Existing workspace logout browser tests open the account disclosure before signing out. Login/logout from the organization chooser remains unchanged. Test records stay exclusively in the isolated HTTP fixture server.

Final results and raw evidence are recorded in artifacts/header-modernization/. No backend/schema/env/dependency/financial changes. Live account acceptance remains user-owned; browser certification is limited to the recorded runtime. User package/lockfile changes are preserved separately.
