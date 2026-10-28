# Settings workspace redesign — 2026-10-26

Redesigned all nine existing Settings sections: Organization Profile, Branding & Assets, General Preferences, Modules & Features, Taxes & VAT, Security & Access, Notifications, Integrations & API, and Data & Export.

The organization header scrolls with the document inside Settings, and save controls sit after the fields in normal flow. Neither covers content. Outside Settings, the workspace header retains its sticky behavior. A bounded workspace, quiet navigation, shared flat sections, wrapping fields and smaller toolbars replace oversized nested cards. General Preferences uses ordered sections without masonry gaps. Modules use compact presets and native accessible switches. Successful empty queries use the shared EmptyState without an empty pagination shell; denied requests retain retry controls.

## Preserved behavior

Existing fields, bindings, validation, metadata preservation, API payloads, tenant context, role restrictions, unsaved-change protection, VAT/TRN checks and recovery handling remain in place. Upload receipts remain distinct from unsaved branding edits. General and Branding retain their existing ability to submit initial/imported values for validation and repair. API key reveal/revoke, notification decisions, exports and typed-slug deletion retain their existing safeguards. No backend, schema, financial calculation, dependency or Flutter changes are part of this Settings work.

## Verification

- Focused component/workflow suite: **10 files, 52 tests passed** at default timeouts, serial worker; includes shared section/actions, form validation, payloads, permissions, save recovery, keyboard switches, tax registration and compact empty/error states.
- Strict TypeScript: passed. Settings-owned ESLint: passed with zero warnings.
- Production Vite build: passed. Existing large-chunk warnings remain; this work makes no measured bundle/performance improvement claim.
- Storybook build: passed; shared Settings stories cover editing, saving, saved and failed states.
- Local browser fixture coverage: all nine routes in desktop light, desktop dark, compact/high-DPI and mobile dark. Checks include overflow, actual header scrolling, static save actions, footer ordering, navigation back to Clients restoring sticky header, no page errors and no unexpected writes. Profile and Modules have desktop/mobile visual baselines. Modules passes representative axe WCAG checks.
- Independent bounded source/screenshot review: approved with no concrete regressions found. Root additionally inspected the final mobile profile and desktop notifications layouts.

The full frontend lint command reports 235 problems in concurrently edited document/stamper/template code outside this Settings scope. Those changes were preserved. The focused test log retains an existing unmatched `/deleted-organizations` fixture warning; this work does not claim restoration-portal acceptance. Compact coverage uses a 720×600 CSS viewport at deviceScaleFactor 2, not actual 200% browser zoom. Representative axe checks are not a complete accessibility certification. Browser tests use isolated local fixtures; live account acceptance remains with the user. No deployment or push was performed.

## Review artifacts

Screenshots for all nine sections in each layout are under [artifacts/settings-redesign](artifacts/settings-redesign/). Useful previews:

- [Profile](artifacts/settings-redesign/settings-desktop/profile.png)
- [General Preferences](artifacts/settings-redesign/settings-desktop/general.png)
- [Modules](artifacts/settings-redesign/settings-desktop/modules.png)
- [Notifications](artifacts/settings-redesign/settings-desktop/notifications.png)
- [Mobile profile, dark](artifacts/settings-redesign/settings-mobile-dark/profile.png)

Detailed execution logs, before snapshots and bounded review remain in `.superpowers/sdd/2026-10-26-settings-redesign/`. The design and implementation plan are in `docs/superpowers/`.

Design references: [Linear workspace administration](https://linear.app/docs/workspaces) and [Atlassian contextual messages](https://atlassian.design/foundations/content/designing-messages).
