# Quote approval gate implementation plan

User requested that invoice/project creation happen only after quote acceptance. Existing lifecycle has no separate customer acceptance state; use the current final positive `approved` state, as communicated to the user. Do not rename internal approval to customer acceptance or add statuses/schema. Rates-only pricing remains a separate proposed feature.

Implementation uses the existing dirty migration checkout, with exact owned before snapshots under `.superpowers/sdd/2026-10-27-quote-acceptance/before`; preserve unrelated work. No commit/push/deployment.

- [x] Test each pre-approval/rejected state and approved success on both backend creation functions, with no database/event side effects on rejection.
- [x] Test both disabled quote actions and direct linked editor entry; retain approved workflows and permissions.
- [x] Require approved before staging writes in backend/app/domain.py; disable UI actions with explanation and guard their callbacks in billing/document-actions.tsx; block unapproved source entry in billing/linked-invoice-page.tsx.
- [x] Run lifecycle and billing/detail tests, strict TypeScript and scoped lint. Record limits: ordinary new invoice save has no quote source contract, and existing approved state records no separate customer-acceptance evidence.
