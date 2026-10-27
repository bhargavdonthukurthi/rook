# Single-column document editing plan

User requests planning and implementation to stop the New Quote bar floating and remove side-by-side boxes that reduce room for large tables. Existing source reintroduced a sticky 350px inspector. Target: normal-flow action bar, one full-width compact metadata strip, full-width client section, full-width line-item tables, then financial/rates notes and terms below. Native inputs may share rows, but no two competing page panels/sidebar. Preserve latest template selector/customizer, all validation/values, rates-only mode, status/role/tenant/save recovery behavior. No tests written per standing user request.

- [x] Inspect current layout, snapshot exact source and identify sticky bar/inspector constraints.
- [x] Replace inspector composition with existing Metadata/Financials/Terms sections in one linear workspace; make metadata compact and commandbar static.
- [x] Verify TypeScript, scoped lint/build and manual browser layout/scroll at desktop/mobile. No backend, financial math, tests or live-data changes. See implementation-evidence/editor-linear.md.
