# Permission matrix

This matrix describes the frontend `can(role, action)` helper. It controls
which actions the UI offers; it is not an API authorization guarantee. The
server route inventory and each endpoint handler determine actual server
access.

| Frontend level | Roles | Example actions from the registry |
| --- | --- | --- |
| `counter` | owner, admin, member, cashier | Record sale/payment, return by lines, receive/release goods, change item sale price, record stock movement |
| `edit` | owner, admin, member | Edit customers, items, prices, stock records, goods, opening balances, and save letters |
| `manage` | owner, admin | Refund, void, adjust customer account or stock, archive/delete items, delete customers/goods, manage credit terms, templates, close day |
| `cost` | owner, admin, member | See cost price, unit cost, stock value and margin |
| `read` | owner, admin, member, viewer | Export lists and view reports |

These are action-level mappings, not broad module permissions. For example,
the UI lets cashier use the counter but withholds back-office records, exports,
cost data, and general report views. The sales register's day-close view is a
special case; closing or reopening the day is manager-only.

Non-retail helper predicates are broader summaries: `canEditNonRetail` excludes
viewer, cashier, and employee; `canReadBackOffice` excludes cashier and
employee. `effectiveRole` maps a super-admin to owner in the UI. Server
membership extraction and guards should still be checked for each route; do
not infer that every handler calls `require_edit` or uses the same role list.

Known differences in reviewed slices include:

- Backend `OrgContext::require_read` includes cashier, while `can_read`
  excludes cashier. Several retail read endpoints use the former.
- Stock movement list and summary handlers require the inventory module but
  have no explicit role guard in the inspected handler; movement creation
  requires counter permission.
- Goods entry update uses server counter permission while the inspected UI
  only offers edits for its record-edit roles.
- A return with immediate refund is manager-only in the UI action mapping,
  while the inspected server path rejects cashiers but does not contain the
  same member-role rejection.

Further route-specific differences are expected until the API inventory's
authorization column is audited for all 332 method/path pairs.

## Evidence

- [Frontend permissions](../../../frontend/src/auth/permissions.ts),
  [module navigation](../../../frontend/src/app/module-registry.ts),
  [server role guards](../../../rust_api/src/auth.rs), and
  [registered API routes](../api/routes.md).