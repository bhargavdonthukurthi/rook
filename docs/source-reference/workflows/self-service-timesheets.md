# Employee self-service timesheets

## Invite a worker

An owner or admin can create, inspect, or revoke a worker invite when the
employees module is enabled. The employee must belong to the organization,
must not be terminated or archived, and must not already have a linked login.
The server validates the supplied email or the employee's existing email.
Creating an invite revokes previous pending invites for that employee and
returns a one-time token; only its hash is stored. The invite expires after
seven days. No email is sent: the manager UI displays the tokenized link once
and provides a copy action so the manager can share it through another
channel. The status endpoint never returns the token; to share again, the
manager creates a replacement invite, which revokes the previous pending one.

The public invite page previews the organization, employee, email, and whether
that email already has a login. A new user chooses a password: the server
requires at least ten Unicode characters. An existing user must provide their
current password instead. The UI also requires confirmation for a new
password; its length check uses JavaScript string length, which can differ from
the server's Unicode character count.

Acceptance checks that the invitation is open, the organization is active,
and the employee is still eligible and unlinked. In a transaction it creates
or reuses the user, creates an `employee` membership when needed, links the
employee, and marks the invite accepted. An existing membership with a
different role produces a conflict. The transaction commits before the
`employee.invite_accepted` event is emitted; if event emission fails, the API
can return an error although the login is linked and the token is consumed.
After acceptance the page directs the worker to sign in; acceptance itself
does not establish a browser session. Revocation and expiry prevent later
preview or acceptance.

## Access and entry

A non-super-admin organization member with role `employee` receives the
personal timesheet workspace. The self-service handlers also permit `owner`,
`admin`, and `member`, but require timesheet capability and an employee record
linked to the signed-in user in the current organization. A missing link
returns a not-found error. The employee ID is derived from that link rather
than accepted as the identity of the worker in the request.

The workspace loads `/me`, including organization name, work standards,
editable weeks, and whether direct-report review is available. The personal
screen displays this week or last week, with daily hours, totals, overtime,
status, and rejection information when present. Its projects selector is
loaded separately; the server returns active project IDs and names when the
projects module check succeeds, otherwise an empty list.

## Save and submit

1. The user opens the week editor and saves entries. The API checks that the
   week starts on the configured day and belongs to the allowed editable weeks.
   It computes the current and previous weeks using UTC today and the days
   immediately before and after it, to accommodate timezone boundaries.
2. The handler builds each entry from an allowlist of ID, row index, notes,
   work date, project, time, and hours fields. It supplies the linked employee
   ID itself. For existing entries it carries over selected protected fields;
   cost and billing rates are retained only when the project is unchanged.
   New entries set `is_billable` according to whether a project is present and
   use the `standard` billing category. The underlying week-save function
   applies further validations that have not yet been fully audited.
3. Submit collects the worker's `DRAFT` and `REJECTED` entries in the selected
   week and submits them. No eligible entries produces a bad-request error.
   The UI disables submit if its loaded rows have no such entries and shows a
   confirmation before sending.

The UI disables editing when all loaded entries are `APPROVED` or `LOCKED`.
This is a UI condition; the database save and status rules remain authoritative.
The self-service list requires valid `YYYY-MM-DD` start and end dates, with
end not before start and a difference of at most 42 days. It requests up to
500 rows. Date-range and save validation errors can occur independently.

## Team review

When organization team approval is enabled and the linked employee has direct
reports, the UI shows team approvals. Server team endpoints reject a caller
when approval is disabled or no one reports to them. Review accepts 1-200 IDs,
verifies each timesheet belongs to a direct report, and rejects the caller's
own entries. The accepted requested statuses are `APPROVED` and `REJECTED`;
the underlying approval/rejection logic can impose additional rules.

## API entry points

Paths below are relative to `/api/v1/organizations/{org_id}`.

| Method and path | Purpose |
| --- | --- |
| `GET /me` | Linked employee profile, standards, and editable weeks |
| `GET /me/projects` | Available active project IDs and names |
| `GET /me/timesheets` | Own entries, with required `start_date` and `end_date` |
| `POST /me/timesheets/week` | Save the worker's week |
| `POST /me/timesheets/submit` | Submit eligible entries using `week_start` |
| `GET /me/team/timesheets` | Direct-report entries for a date range and optional status |
| `POST /me/team/timesheets/status` | Approve or reject direct-report entries |

Detailed week-save fields, overtime policy, locking, and payroll effects
remain to be traced.

## Evidence

- [Employee workspace](../../../frontend/src/features/my-timesheet/employee-workspace.tsx),
  [timesheet page](../../../frontend/src/features/my-timesheet/my-timesheet-page.tsx),
   [invite page](../../../frontend/src/features/my-timesheet/invite-page.tsx),
   and [employee portal adapter](../../../frontend/src/api/employee-portal.ts).
- [Self-service handlers](../../../rust_api/src/routes/employee_portal.rs),
   [invitation logic](../../../rust_api/src/db/employee_portal.rs),
  [router](../../../rust_api/src/routes/mod.rs), and
  [timesheet database logic](../../../rust_api/src/db/timesheets.rs).
- Backend invite behavior is covered in
   [employee portal tests](../../../rust_api/tests/employee_portal_test.rs);
   these tests do not exercise event-emission failure after acceptance commit.
- Existing [personal timesheet tests](../../../frontend/src/features/my-timesheet/my-timesheet.test.tsx).