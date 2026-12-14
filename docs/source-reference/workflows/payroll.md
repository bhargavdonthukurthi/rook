# Payroll runs

## Access and creation

Payroll routes require the payroll capability, which checks both `payroll` and
`employees` modules. Owner, admin, member, and viewer may read runs and
payslips. Owner, admin, and member may create, update, and calculate runs;
approval, pay, cancel, and delete require owner or admin. Reversing a payment
record requires owner.

The payroll list shows run status and lets a permitted user open or create a
run. A new run is saved as `DRAFT`. The server validates the currency using
its document currency normalizer and can restrict the run to selected eligible
employee IDs. Editing an `APPROVED`, `PAID`, or `REVERSED` run is rejected.
Changing period start, period end, or currency on an editable run deletes its
payslips, clears totals, and resets it to `DRAFT`.
Changing only `employee_ids` does not trigger that reset: the save path updates
the selected scope but preserves existing payslips, totals, and status until a
separate calculation is performed. Treat this as a stale-calculation edge when
editing an already calculated run.

## Calculation inputs and rules

Calculation replaces the run's payslips and sets the run to `CALCULATED`.
Employees are eligible when `worker_type` is `employee`, their status is
`Active` or `Terminated` with a leaving date, and their joining/leaving dates
overlap the payroll period. Explicit employee IDs on a run are checked against
that set; invalid IDs reject the calculation. With no saved selection, all
eligible employees are included.

For each employee, the latest effective compensation row is selected. If none
exists, the engine falls back to the employee's `salary` as a monthly amount.
Annual salary is divided by 12 and rounded to the nearest minor unit. A
compensation currency that differs from the run currency rejects calculation.
Date comparisons are inclusive for compensation validity. A joining date,
leaving date, or compensation boundary strictly inside the run period creates
a `PARTIAL_PERIOD_PAY` exception; it does not prorate salary.

Timesheets in the period are payable only when `APPROVED` or `LOCKED`, except
IDs passed in the calculation's `override_entry_ids`. Other positive-hour
timesheets are excluded and produce an `UNAPPROVED_HOURS` exception. The
override reason is recorded in run metadata (defaulting to
`Payroll Admin Override`); overridden timesheets already carrying a
`cap_override` metadata key generate a separate exception.

Pay-type calculations:

- `hourly`: regular hours and overtime hours are paid per payable timesheet.
   The dated/project-aware worker rate resolver supplies each entry's base and
   optional overtime rate. Overtime uses the resolved fixed overtime rate, then
   the compensation overtime rate, then the configured multiplier (compensation
   value if positive, otherwise workforce policy).
- `daily`: payable total hours are grouped by work date. A day pays one daily
   rate at or above standard daily hours, or half the rate at or above half-day
   threshold. With a compensation record, that threshold is half its standard
   hours with a 0.5-hour floor; otherwise workforce policy supplies it. This
   branch does not add a separate overtime earning.
- Salaried types: monthly base salary is paid in full. Overtime hours from
   payable timesheets use an explicit compensation overtime rate when positive;
   otherwise the hourly equivalent is monthly base divided by the greater of
   `period workdays * standard hours/day` and 160, multiplied by the configured
   overtime multiplier. Period workdays follow the organization's rest-day
   policy; unparsable dates fall back to 22.
- `monthly_with_lop`: approved overlapping `UNPAID` leave creates a loss-of-pay
   deduction. Its daily rate is base salary divided by positive
   `meta_json.lop_divisor`, or by period workdays by default. Other salaried
   types do not apply this leave deduction.

The compensation UI also offers `monthly_timesheet_hours`,
`monthly_hourly_prorated`, `project_fixed`, `piece_rate`, `commission`,
`hybrid`, and `shift`. In the inspected payroll calculator, types other than
`hourly`, `daily`, `annual_salary`, and the special `monthly_with_lop` branch
fall through to full monthly base salary (with generic salaried overtime
handling); the UI-described hourly proration, one-time project fee, piece-rate,
commission, and shift rules are not implemented in this calculation path.
These type semantics require reconciliation before being treated as payroll
guarantees.

For loss of pay, the payroll query selects approved `UNPAID` leave whose date
range overlaps the payroll period, then sums each selected row's full
`days_count`; it does not prorate the leave count to the overlap portion. A
leave row spanning multiple payroll periods can therefore be counted in each
overlapping run unless its stored `days_count` and dates are managed per
period.

Compensation `EARNING` components are allowances, except names recognized as
basic salary. A positive fixed `amount_minor` wins; otherwise a positive
`percentage` is applied to basic pay and rounded. `DEDUCTION` components use
the same calculation but their percentage base is also basic pay. Gross is
basic pay plus allowances plus overtime. Deductions are applied in line-item
order (component deductions, loss of pay, advances, then loans), capped at
remaining nonnegative gross pay. A cap produces `DEDUCTION_CAPPED`; net is
gross minus applied deductions plus reimbursements.

Disbursed/partially repaid advances use their full remaining balance for
`NEXT_PAYROLL`, or the ceiling of original amount divided by installment count
for `INSTALLMENTS`, capped at remaining balance. Active loans deduct the lesser
of balance and monthly installment. All approved reimbursements are included
(the query does not filter by date); recording payment marks each as `PAID`.
Different currencies in rate or financial records reject calculation.

## Payment posting effects

Recording an approved run's payment happens in an immediate transaction. It
rejects an overlapping period already paid for any same employee, then marks
the run and payslips `PAID`. For each payslip, advance and loan balances are
rechecked against calculation snapshots before repayments and employee-ledger
entries are written. Approved reimbursements must still match employee,
amount, currency, and status before being marked paid. Any mismatch rolls back
the transaction. Positive net pay creates a `PAYROLL_NET_PAY` ledger payout;
no bank transfer is performed by this operation.

Reversal also runs transactionally and verifies that the referenced balances
and reimbursement states still match the recorded payment before undoing
those effects. Older payslips without required balance snapshots cannot safely
reverse advance/loan entries. Timesheets locked during approval are not
unlocked by this reversal path.

## Calculate, approve, and pay

1. Calculation generates payslips and sets the run to `CALCULATED`. It rejects
   recalculation of `APPROVED`, `PAID`, and `REVERSED` runs. The calculation
   includes multiple employee, compensation, timesheet, leave and financial
   inputs; their complete eligibility and formulas have not yet been audited.
2. Approval requires `CALCULATED`. It marks the run and its payslips
   `APPROVED` and locks approved timesheets in the run period for employees
   represented by its payslips.
3. Pay requires `APPROVED`. In an immediate transaction it checks for another
   paid run with an overlapping period for any included employee, marks the
   run and payslips `PAID`, and applies the relevant employee-finance effects.
   A conflicting overlapping paid run is rejected. This records payment in
   the application; the inspected code does not establish an external transfer.

Cancel rejects `PAID` and `REVERSED` runs and marks the run and payslips
`CANCELLED`. Delete rejects `APPROVED`, `PAID`, and `REVERSED` runs and removes
the run and its payslips. These are server checks; the UI may present a more
restricted set of actions.

## Reverse a mistaken payment record

Only an owner can call the reversal endpoint. The request must explicitly set
`no_payment_sent` to true and include a nonblank reason of at most 500 bytes.
The run must be `PAID`. The transaction verifies and reverses the recorded
employee-finance effects and marks the run and payslips `REVERSED`. The
operation is for a mistaken record, not for undoing an external transfer;
inconsistent or missing payslip details can cause a conflict.

The UI shows a recovery warning when a create request's outcome is uncertain;
the payroll adapter sends idempotency keys on several writes and disables
automatic session refresh for them. Server replay coverage is not established
by the adapter alone.

## Evidence

- [Payroll page](../../../frontend/src/features/payroll/payroll-page.tsx),
  [run page](../../../frontend/src/features/payroll/run-page.tsx), and
  [payroll adapter](../../../frontend/src/api/payroll.ts).
- [Payroll handlers](../../../rust_api/src/routes/payroll.rs),
  [payroll database logic](../../../rust_api/src/db/payroll.rs), and
  [capability checks](../../../rust_api/src/capabilities.rs).
- Existing [payroll UI tests](../../../frontend/src/features/payroll/payroll.test.tsx)
  and [scope tests](../../../frontend/src/features/payroll/payroll-scope.test.tsx).