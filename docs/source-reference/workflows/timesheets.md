# Manager timesheets

## Access and entry

Manager timesheet routes require both `timesheets` and `employees` modules.
Owner, admin, member, and viewer can read; owner, admin, and member can create,
update, delete, save a week, and submit. Only owner or admin can use the
manager status endpoint to approve, reject, or lock. Employee self-service and
direct-report approval use the separate [self-service routes](self-service-timesheets.md).

The manager UI provides weekly and monthly views, filters, and a week editor.
The API list accepts employee, project, date, status, limit and offset filters
and returns an array. Rate visibility and the complete summary formulas need
separate review.

## Save constraints

The save logic verifies the employee and any supplied project or contract are
in the organization. It validates `work_date`, finite total hours between 0
and 24, and break minutes between 0 and 1,440. When total hours are not
positive and start/end times are supplied, it attempts to calculate hours from
those times and the break. Total hours across an employee's entries on the
same day cannot exceed 24. Configured daily and weekly caps, rest-day policy,
and override rules add further restrictions.

Locked entries cannot be changed or deleted. Approved entries require an
administrator to change or delete them. The code also rejects writes affecting
an employee/date locked by an approved or paid payroll run. The whole-week
save accepts at most 200 entry and deletion changes, checks that existing rows
belong to the selected employee and week, rejects duplicate IDs, and executes
the batch in an immediate transaction.

## Workforce policy and rate calculation

Policy comes from organization `meta_json`. Unless overridden, the workweek is
Mon-Fri (Sun-Thu for UAE/Saudi country metadata, Mon-Sat for India), standard
hours are 8/day and 40/week, overtime mode is daily, regular/weekend overtime
multipliers are 1.5, half-day threshold is 4 hours, daily cap is 24, weekly
cap is disabled (`0`), rest-day logging is allowed, and cap enforcement is a
hard block. Valid policy bounds include 0..24 daily standard/cap, 0..168
weekly cap, overtime multipliers 1..5, week start Sunday or Monday, and a
nonempty set of weekday indexes 0..6. Unsupported schedule names use the
Mon-Fri day preset.

Rate lookup order for a work date is employee+project rate rule, employee+site
rule, active employee compensation, role/trade rate rule, then employee
profile salary fallback. Rule/compensation dates are inclusive. Monthly and
annual compensation rates are converted to hourly cost using standard weekly
hours times 52/12 or 52 respectively; daily/shift rates are divided by
standard daily hours. Missing overtime rates use the policy multiplier.
Timesheet billing rates are stored separately and billable amount is regular
hours times billing rate plus overtime hours times billing overtime rate; a
non-billable entry stores zero billable amount. Owner/admin saves may supply a
cost-rate override, with the associated cost recomputed.

Daily overtime splits hours above the daily threshold. Weekly mode allocates
regular hours against remaining standard weekly hours; `both` applies both
daily and weekly thresholds. A Sunday multiplier on a pay agreement takes
precedence for cost. Otherwise, when a non-agreement entry falls on a policy
rest day and the weekend multiplier differs from the regular overtime
multiplier, that multiplier is applied to all cost hours for the entry.

The first submission or manager approval captures a policy snapshot in entry
metadata if none exists. The snapshot contains standard daily/weekly hours,
overtime multipliers/mode, schedule and week start; subsequent edits use its
overtime mode and selected standards even if organization policy changes.
New manager-entered rows are immediately `APPROVED`; member-entered rows start
as `DRAFT` and follow the submit/approve workflow.

The server validates total hours and break duration, not arbitrary supplied
`regular_hours`/`overtime_hours` consistency: if both are supplied, each is
clamped to nonnegative but their sum is not checked against `total_hours`.
When either is absent, the configured split is calculated. The UI derives
these values from policy; direct API callers can provide an inconsistent
split. The enforced daily 24-hour sum still uses `total_hours` across all
entries for that worker/date.

## Status changes

| Requested status | Eligible current status | Additional rule |
| --- | --- | --- |
| `SUBMITTED` | `DRAFT` or `REJECTED` | Captures a policy snapshot if none exists |
| `APPROVED` | `SUBMITTED` | Manager endpoint requires owner/admin; captures a policy snapshot if none exists |
| `REJECTED` | `SUBMITTED` | Manager endpoint requires owner/admin and a nonblank reason |
| `LOCKED` | `APPROVED` | Manager endpoint requires owner/admin |

The status functions skip rows not in the eligible current status and return
the number updated, rather than necessarily failing the whole request for a
status mismatch. Each ID is verified within the organization. Payroll approval
can also lock timesheets, as described in [payroll](payroll.md).

## Evidence

- [Timesheet handlers](../../../rust_api/src/routes/timesheets.rs),
  [timesheet policy, save and status logic](../../../rust_api/src/db/timesheets.rs),
  and [capability checks](../../../rust_api/src/capabilities.rs).
- [Timesheet page](../../../frontend/src/features/timesheets/timesheets-page.tsx),
  [API adapter](../../../frontend/src/api/timesheets.ts), and
  [timesheet tests](../../../frontend/src/features/timesheets/timesheets.test.tsx).