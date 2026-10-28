# Editor clutter cleanup — 2026-10-27

User authorized every issue in the screen review and explicitly requested no tests be written. No test or spec files were created or edited for this cleanup, and no test suite was run.

## Applied changes

- Header keeps Preview, the duplicate icon and save/approve actions. Template customization moved next to template selection. Status text uses the centralized labels (e.g. Pending approval); the pre-issue status menu no longer duplicates the primary approval action.
- Currency is one labeled ISO-code selector. It includes supported codes and preserves the current code, including legacy values. Reference and currency controls align at consistent heights.
- Template selection is the primary dropdown. Style presets and the PDF-header toggle sit under Appearance options, with one customization icon beside the template selector. PDF settings no longer interrupt the table toolbar.
- Client search and selection are at the top of a flatter client section. Filtering retains the selected option, autofill/IDs and manual entry. Populated optional fields remain available; empty recipient extras and subject/project/PO actions use Add details.
- Date term chips are replaced by a selected-preset/custom-date dropdown. Existing date shifting and invoice terms behavior are preserved. Issued invoice due-date edits remain available while locked financial fields remain protected.
- Reduced panel padding and nested borders. Empty retention does not open just because the document is a quote; existing values/release dates remain visible. The storage-provider badge/key is replaced by Saved PDF available.

## Verification

Strict TypeScript and scoped ESLint on all five changed feature files passed. Production Vite build passed, retaining existing large-chunk warnings. Manual in-app browser review used the isolated local document fixture, not the live account. Reviewed currency/rates-only switching, client search/selection, term/date updates, appearance/Add details disclosures and the default/mobile viewport. At a 390px viewport the document width was 375px (no page overflow); the temporary viewport override was reset. No live quote was saved or approved.

[Desktop sample-data preview](artifacts/editor-cleanup/desktop.jpg)

Before snapshots and verification logs are under `.superpowers/sdd/2026-10-27-editor-cleanup/`. No backend, schema, financial math, dependency, deployment or Git integration changes.
