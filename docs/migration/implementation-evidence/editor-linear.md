# Full-width quote and invoice editor

2026-10-27. Replaced the two-column document editor and sticky inspector with one linear workspace. The document action bar now uses normal page flow. Template selection/customization has a separate compact row below it; duplication uses the named shared icon button. Document details and client information precede the full-width table; financial adjustments, rates-only explanation, notes and terms follow it.

Reused existing form sections and handlers. No backend, schema, calculation, approval or persistence changes. Storage feedback now says “Saved PDF available” rather than exposing storage-provider internals.

## Verification

- Strict TypeScript: `node node_modules/typescript/bin/tsc --noEmit`, exit 0.
- Scoped ESLint on document-editor.tsx and invoice-summary-panel.tsx, exit 0.
- Production Vite build, exit 0. Large minified chunk warning remains (main chunk 760.53 kB); this is not a performance improvement claim.
- Manual browser review using the existing disposable documents fixture at ports 4183/4176. No real account mutations or saves.
- Quote: table and workspace both measured 984.82 CSS px wide. Action bar computed position `static`; after scrolling to the table its top was -639.84px, confirming it scrolls away instead of floating over content. Rates-only mode still hides amounts and totals and puts its explanation below the table.
- Invoice: five compact metadata fields in a row; table/workspace both 984.82px. Draft save/issue controls and template selector remain visible.
- Mobile at 390×844: metadata and client fields stack; action controls wrap; document scroll width 375px with a 390px viewport, without page-wide horizontal overflow. Viewport override reset afterward.
- No tests written, modified or executed for this task, as requested. This does not validate every financial or save workflow.

Screenshots: [desktop top](artifacts/editor-linear/desktop-top.jpg), [full-width table](artifacts/editor-linear/desktop-table.jpg), [mobile](artifacts/editor-linear/mobile.jpg).

Changes remain local and uncommitted. Existing unrelated workspace changes were preserved.
