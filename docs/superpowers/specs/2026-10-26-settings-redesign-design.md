# Settings workspace redesign

User directly requested the entire Settings screen be redesigned, citing overlapping banner/header, clumsy density and supplied profile/general/modules/notifications screenshots. Apply the user's standing clean, minimal, colorful preference and existing React design system. Implementation is authorized by that request; routine layout choices are builder decisions, not new user requirements.

## Intent

A quiet, compact settings workspace. One section title, readable navigation, no content-covering banners or stacked sticky bars, no empty masonry columns, no giant nested cards. Preserve every current field, permission, workflow, validation rule, API payload, tenant boundary and recovery safeguard.

## Approach and alternatives

Chosen builder approach: retain the familiar desktop Settings rail and mobile section selector, use a bounded single content surface with flat sections, and make headers/save actions participate in normal document flow. Settings-specific app-header positioning is static so the organization banner scrolls away rather than sitting over fields; other app routes retain their current header behavior. Preserve the user's main-sidebar collapsed/expanded preference. A tab-only navigation cannot fit nine sections; a global shell replacement would unnecessarily affect unrelated screens.

## Foundations

Root owns settings.css and SettingsPage navigation plus shared layouts/settings-section.tsx. Shared exports:
- SettingsSection({title:string, description?:ReactNode, actions?:ReactNode, className?:string, children:ReactNode}): section with named h2, compact heading and body; no business state.
- SettingsFormActions({status?:ReactNode, children:ReactNode}): nonsticky normal-flow save/footer row with live status; callers retain pending/dirty/role logic.

Content width stays bounded (~900px usable fields, overall <=1280px with navigation), forms use appropriate two-column field grids within vertically ordered sections, and labels/helper text remain readable. Use existing semantic tokens; no new dependency or palette. Large tables may use the existing shared table scroll area. Coarse controls remain >=48px; zoom/mobile/reduced motion supported.

## Pages

Profile: identity/tax, contact, address, additional business details and document preview retained; save feedback and one Save changes action stay in normal flow. General: vertically ordered numbering/currency, operational defaults and bank details; no tall right-column masonry gap or duplicated bank title. Branding: quieter colors/assets/template controls, all current upload/preview controls retained. Modules: compact explicit preset actions and flat module switches; safe soft toggles and confirmation unchanged. Taxes: existing shared table and tax validation, compact toolbar. Notifications/security/API/data: restrained toolbars, meaningful compact empty states and shared tables; explicit send/approve/revoke/delete safeguards retained.

## Validation

Focused existing settings/profile/tax/identity tests must preserve payload/permissions/recovery assertions. Add shared component accessibility checks and browser tests for actual scroll geometry, no sticky action overlap, all nine deep links, mobile/zoom/dark, keyboard and representative axe checks. Use isolated local fixture endpoints only. Capture before/after screenshots and record exact evidence. No live backend/database change, no push/deployment, no Flutter changes. Existing dirty unrelated work retained with before snapshots.

## References

https://linear.app/docs/workspaces (workspace/admin settings organization)
https://atlassian.design/foundations/content/designing-messages (reserve banners for system concerns, place field/section feedback near affected content)
