# Tenancy matrix test

`tenancy_matrix_test.rs` (with `tenancy_support/`) is the Rust successor of the Python tenancy
matrix. It drives the real router (`create_router`) in-process against a throw-away libsql file
and two seeded organizations (A and B), so cross-tenant leakage cannot slip in unnoticed.

Run it:

```bash
cd rust_api
cargo test --test tenancy_matrix_test                 # the whole matrix
cargo test --test tenancy_matrix_test -- --ignored    # also the documented known gaps
```

## What it proves

| Test | Guarantee |
| --- | --- |
| `route_table_is_fully_catalogued` | Every `.route(...)` in `src/routes/mod.rs` has a row in `ORG_ROUTES` (if it contains `{org_id}`) or `EXEMPT_ROUTES` (with a reason). A new route without a row fails and is named. Stale rows fail too. |
| `anonymous_requests_get_401_on_every_authenticated_route` | No token means 401 on every org route and every user-scoped route. |
| `non_members_are_refused_on_every_org_route` | Users of another org (any role) and users with no org get 403/404 with an application error body, and never see the target org's data, on every org route. |
| `other_tenants_child_ids_are_unreachable_and_unmodified` | The owner of one org calling its own org path with the other org's record ids (clients, projects, documents, letters, items, employees, attachments, suppliers, contracts, price lists, templates, sales, ...) gets 404 and the victim's rows stay byte-identical. |
| `bodies_that_reference_other_tenants_records_are_refused` | Request bodies naming another tenant's client or project are refused and leave no dangling reference. |
| `sampled_role_floors_hold` | Documented role floors (viewer, member, cashier, admin) from `ROLE_FLOOR_ROWS` return 403. |
| `list_and_export_endpoints_never_contain_other_tenants_rows` | Every parameterless GET (lists, reports, exports, the org export) contains no row of the other tenant. |
| `user_scoped_routes_only_show_the_callers_orgs` | `/organizations` and `/deleted-organizations` are scoped to the caller. |

All seeded names start with `TENANT-A` / `TENANT-B`, so a leak is a plain substring check.
All modules and the `milestone_billing` feature are enabled for both orgs, so a 403 can only come
from membership or role, never from a disabled module.

## Adding a route row

1. Add the route to `src/routes/mod.rs` as usual.
2. Run the test. `route_table_is_fully_catalogued` prints the exact `METHOD path`.
3. In `tests/tenancy_support/matrix.rs` add `("METHOD", "/path/after/the/org/prefix")` to
   `ORG_ROUTES` (use the same `{placeholder}` names as `mod.rs`). Routes without `{org_id}` go to
   `EXEMPT_ROUTES` with `Auth::Public` or `Auth::Bearer` and a one-line reason.
4. If the route takes a child id, add a `CROSS_ID_ROWS` row (`Expect::NotFound` unless the
   handler is a scoped no-op). If it takes a body field pointing at another record (client,
   project, ...), add a `CROSS_REF_ROWS` row. If it has a role floor worth pinning, add a
   `ROLE_FLOOR_ROWS` row with the roles that must get 403.
5. Parameterless GET routes are picked up automatically by the list/export isolation test.

Rows in the sampled tables must also exist in `ORG_ROUTES` (the first test checks this), so a
typo cannot silently weaken the matrix.

## Known gaps (documented, not enforced in CI)

* `known_gap_recurring_invoice_accepts_foreign_project_id` (`#[ignore]`): `POST
  /recurring-invoices` checks `client_id` against the org but stores `project_id` unchecked.
* The cashier role is not in the read/edit/manage roles, but several read handlers only call
  `require_module` and no role guard (clients, projects and their expenses/milestones/
  profitability, contracts, price lists, goods ledger), so a cashier can read them when the
  module is on. Payment reads (invoice payments, allocations, the invoice summary and payment
  applications) now have a read-floor guard, pinned in `ROLE_FLOOR_ROWS`. That is a role-floor question, not a
  cross-tenant one, and is intentionally not pinned here.
