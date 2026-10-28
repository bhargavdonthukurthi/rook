# Organization profile review and fixes — 22 October 2026

## Reported issues addressed

- Replaced the inaccurate global “Real-time persistence” claim with explicit profile saving and live states: no unsaved changes, unsaved changes, saving, saved, and save failed. Save is disabled while pristine/pending and unavailable to non-managers. Failed writes retain edits. A saved write followed by membership-refresh failure offers refresh-only recovery, avoiding duplicate writes.
- Removed the inner Settings breadcrumb and duplicate secondary Team entry. Existing main navigation and route aliases remain available. Settings groups are small, muted labels; links wrap instead of truncating. Mobile uses an accessible section selector.
- Widened profile content by reducing the settings rail. Profile sections stack; fields use two columns only in sufficiently wide containers. Website and tagline are wrapping textareas; legal entity fields use the available width. Registered-country options include ISO 3166-1 entries, with unknown legacy values retained.
- Canonical `organization.name` is the legal name used by existing document renderers. `meta_json.display_name` is a separate workspace alias, displayed only for the currently loaded tenant. Other organization references retain their own labels.
- Optional work and billing emails validate when supplied. Missing contacts produce a clear warning; the UI explains that profile contacts do not configure email delivery.
- Added country-code selection and international phone-format validation. Existing valid international numbers split into code/national fields; unknown legacy values stay editable.
- Added structured address components while retaining legacy addresses. Partial secondary address fields require address line 1. Users can inspect the previous address and canonical document preview before replacing it. Structured data and unknown nested metadata survive round trips.
- Placed legal identity, country and TRN at the top. Country is required for tax-registration validation when VAT/tax context is enabled. UAE VAT registration requires a 15-digit TRN; enabling a positive UAE tax rate also checks registration and offers a profile repair link. Other jurisdictions retain their general identifiers.

## Additional defects found and fixed

1. Strict parsing during default-value construction could crash the entire profile for invalid legacy data. Defaults now load editable values; submission performs validation.
2. Saved TRN and registration numbers were omitted from PDF supplier details. Invoice and quote branding now includes canonical nonempty TRN/CR values and keeps the legal name rather than the workspace alias.
3. A 15-character input limit silently truncated a pasted 16-digit TRN into a different valid-looking identifier. The full pasted value is retained and validated.
4. Validation errors in closed business-detail sections could block save invisibly. Invalid hidden controls now become visible and receive focus.
5. Refresh errors after a successful write were reported as failed saves. Successful persistence and membership refresh are now handled separately.
6. The settings content contained a second main landmark. It now uses the existing application landmark.
7. Sticky controls needed the actual app-header offset. Save/navigation controls stay below it; phone controls align when labels wrap.
8. All new fields use the existing metadata extension contract. Complete replacement PUT payloads retain branding, document numbering, preferences and unknown metadata. No backend/schema/auth changes were made.

## Tax sources and scope

The [FTA tax-invoice guidance](https://tax.gov.ae/Datafolder/Files/Pdf/2023/Knowledge%20Center%20Page/VAT11%20-%20Tax%20invoices%20En.pdf) identifies supplier name, address and TRN as invoice particulars. The [UAE Ministry of Finance mandatory-field specification](https://mof.gov.ae/wp-content/uploads/2026/02/UAE-Electronic-Invoice-mandatory-fields_V-1.0-23Feb2026.pdf) describes the 15-digit TRN (search index verified; direct retrieval timed out).

These frontend checks validate profile completeness and format. They do not verify registration against an FTA service or establish full electronic-invoice compliance. Backend contracts and financial calculations are unchanged.

## Validation

Focused component/domain/API-payload/PDF-adapter tests cover saving/failure/retry, refresh-only recovery, role restrictions, legacy repair, hidden-error visibility, identifier/address preservation, conditional tax validation and tax-rate changes. Native desktop and mobile-dark/touch tests exercise email/TRN rejection before requests, explicit save, canonical payloads, workspace alias scoping, reload persistence, full-page accessibility scans, untruncated legal-entity selection and responsive layouts. Synthetic local fixtures are isolated from production.

Release build and strict TypeScript checks pass. Whole-file ESLint still reports existing errors in untouched Branding/Preferences and tax/module UI code; the changed profile, settings shell, domain validation, PDF, workspace-label and test sections have no reported lint violations. No repository-wide lint or migration acceptance claim is made.

Final results: **48 focused tests passed** (35 across seven settings/PDF suites plus 13 profile-validation cases); **2/2 native browser projects passed** in 36.1 seconds. The browser case verifies a pasted 16-digit TRN remains intact and is rejected before a request, then a valid value saves and survives reload. Full-page accessibility scans passed in desktop light and mobile dark/touch. Final strict TypeScript and release build passed; scoped lint limitations above remain explicit. Preview artifacts are under `frontend/test-results/profile-modernization/` and the HTML report is `frontend/playwright-report/profile-modernization/index.html`.

## Development stylesheet regression

A later screenshot showed the settings markup without its responsive layout: both the mobile selector and desktop navigation were visible and the form was below the navigation. Inspection of the actual localhost:3000 transformed `tokens.css` response confirmed the settings class rules were absent, even though the source entry contained the import. The settings page now imports its own scoped CSS directly and no longer relies on the global Tailwind entry for this dependency. The live transformed route module and directly served stylesheet were verified to include the dependency and responsive rules. A native development-server regression covers profile and branding layouts on desktop and mobile.

The development-mode regression passed **2/2 native projects** in 32.7 seconds using `SOLOHQ_PROFILE_DEV=1`. Assertions verify computed grid layout, mutually exclusive mobile/desktop navigation, content beside the desktop rail, mobile content directly below its selector, and no page overflow. The release build, two settings navigation unit tests and scoped lint also passed after the CSS dependency change.

## Settings navigation focus

The main application sidebar now automatically uses its icon rail on Settings routes. Its saved expanded/collapsed preference is not overwritten. A user may expand it temporarily within Settings; leaving restores the prior workspace preference and returning resets the temporary override. The organization selector remains available in the header. The desktop collapsed-grid rule is now restricted to desktop widths, preserving the single-column mobile shell.

Validation: 11 shell/header tests passed, including both saved preferences and temporary overrides; 2/2 development-server browser projects passed in 43.3 seconds, including navigation out/back, local-storage preservation, mobile content width and the existing profile/branding checks. Scoped lint and the release build passed. The full TypeScript check currently reports separate document-form `hideTableHeaders` input/output typing errors in the shared workspace; no sidebar-related type errors were reported.
