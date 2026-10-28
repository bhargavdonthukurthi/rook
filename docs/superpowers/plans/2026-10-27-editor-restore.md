# Restore the simpler document editor

User approved the proposed restoration with template selection. Restore client and document details together at top, full-width table and financial fields below. Remove sender/paper preview and large template ribbon; retain compact PDF-layout/preset dropdowns and one customization button. Preserve rates-only mode, approval guards, all current fields, templates, validation, draft recovery/save/permission logic. No rollback of business logic or whole-file Git restore.

- [x] Snapshot owned files and reproduce missing compact-selector/layout assertions (2 red tests).
- [x] Change editor presentation and normal-flow template controls; remove duplicate customization entry points while retaining bank details.
- [x] Verify invoice/quote template-save and rates-only regression tests, native desktop/mobile layout and strict TypeScript/build.

Existing dirty migration checkout reused, no commits/push/deploy/backend changes.
