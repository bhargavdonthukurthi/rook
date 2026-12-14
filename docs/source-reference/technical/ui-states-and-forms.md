# Shared UI states and forms

## Page composition

The shared layouts export `ListPage`, `DetailPage`, `RecordPage`,
`DashboardPage`, and `FormPage`. They compose a page header or record
highlights with content, optional metrics, filters, tabs, or actions. `FormPage`
wraps a form, renders error and status summaries, hosts save actions, and
integrates the unsaved-changes guard. These are shared primitives; individual
routes may still contain custom page composition and must be audited in place.

## Data-table states

`DataTable` shows a loading state while loading, an error state with optional
retry after failure, and rows otherwise. When there are no rows it distinguishes
first-use empty from filtered-empty. The filtered state includes a clear-filters
action; first-use can include a creation action. Client mode filters, sorts,
and paginates locally; server mode delegates these operations and row count to
the caller. Search and sorting reset the page index. Table accessibility
includes a caption, row and column semantics, sort announcements, and a
keyboard-focusable scroll region.

With `mobileCards` enabled, CSS changes table cells to labeled card-like rows
below 600px; this is a shared default, not proof every table passes every
viewport. Density can be compact or comfortable. Page size options include
10, 20, and 50 plus the current size.

## Form errors and validation

`FormErrorSummary` flattens nested React Hook Form errors, presents field labels
and messages in an alert, and focuses the corresponding field when a summary
link is selected. Shared controls expose their errors with `aria-invalid` and
descriptions where implemented. Feature schemas provide client-side
validation; server validation and error mapping remain authoritative and vary
by route.

`LoadingState`, `EmptyState`, and `ErrorState` provide shared live/status
semantics, first-use and filtered empty variants, optional retry/action, and
collapsed sanitized technical details. Their existence does not establish that
every route or asynchronous subflow uses all states.

## Tokens and responsive values

The current token file defines Tailwind breakpoints at 600px, 840px, and
1100px. It declares color, spacing, radius, control size, touch target,
typography, and layout tokens, plus light and dark themes. Several layout
dimensions are design tokens; this reference does not claim that every feature
uses only tokens. Verify the feature implementation and policy ratchets for
the constraint relevant to a given page.

## Evidence

- [Page templates](../../../frontend/src/layouts/page-templates.tsx),
  [data table](../../../frontend/src/design-system/data-table.tsx),
  [display states](../../../frontend/src/design-system/display.tsx),
  [form error summary](../../../frontend/src/design-system/form-error-summary.tsx),
  [form validation helpers](../../../frontend/src/features/settings/schemas.ts),
  and [design tokens](../../../frontend/src/design-system/tokens.css).