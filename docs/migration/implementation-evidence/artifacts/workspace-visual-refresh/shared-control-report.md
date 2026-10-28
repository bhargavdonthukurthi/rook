# Shared controls and settings polish

Changed only frontend/src/design-system/tokens.css in this pass. Root separately owns the settings navigation classname and feature markup.

## Shared visual changes

- Button labels globally align icons/text with inline flex, shared spacing and centered alignment. Removed the now-redundant dashboard-specific rule.
- Primary/secondary buttons have restrained 1px/2px relief; pressed state removes relief. Background, border, text and shadow transitions use existing motion tokens. Disabled controls no longer receive hover treatment.
- Secondary buttons and inputs use a softer accessible neutral control-border token: #7c899b light, #7e8da3 dark. Measured light contrast is 3.55:1 against white, 3.40:1 against the page background and 3.24:1 against the subtle surface. Dark contrast is 4.82:1 against the main surface, 4.34:1 raised and 3.83:1 subtle.
- Inputs retain explicit invalid red borders; valid hover/focus transitions cannot override invalid-state borders. Disabled and pending behavior remain intact. Existing focus rings and reduced-motion behavior remain.
- Shared entity table headers use compact 12px semibold labels and aligned sort controls. Rows gain a subtle surface on hover or focus within. Document authoring/PDF tables are unaffected.
- Native select controls, options and chevrons remain native. No custom dropdown behavior or hidden options added.
- Destructive palette/semantics unchanged; all colors remain central semantic tokens.

## Settings/layout corrections requested by root

- Both page-form and page-detail now use width:100% while preserving their existing maximum-width tokens and centered margins. This prevents auto-margin grid items shrinking to content width.
- settings-tabs wraps every existing link as a compact 48px accessible pill with a semantic active fill/color and a thin bottom divider. No options are hidden.

## Checks

- Direct installed Vitest: foundation, core-fields, table-url, policy and theme — 5 files / 34 tests passed.
- Scoped ESLint for shared controls, DataTable, display and shell — exit 0.
- Prettier --check passed for tokens.css.
- Scoped diff/whitespace review completed. Sticky-sidebar block is byte-for-byte unchanged.

Root owns the settings/form checks and final browser/rebuild integration. No dependencies, package/lock files, env, backend, schemas or Git/index/HEAD changes were made here.
