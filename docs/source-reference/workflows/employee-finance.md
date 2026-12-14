# Employee financial records

## Access

These handlers require the employees module. Owner, admin, member, and viewer
can list and read advances, loans, reimbursements, financial summaries, and
the employee ledger. Members may create advances and create, update, or submit
reimbursements. Loan creation and the inspected disbursement, repayment,
approval, rejection, payment, and deletion operations require owner or admin.
The employee financial hub groups these records and payslips in the UI.

## Advances and loans

An advance repayment is accepted only while the advance is `DISBURSED`, must
be positive, and cannot exceed its outstanding amount. A partial repayment
leaves this direct-repayment path in `DISBURSED`; a full repayment sets
`REPAID`. Disbursed or repaid advances cannot be deleted by the inspected
delete function.

Loan disbursement sets the loan to `ACTIVE` and records a principal
disbursement in the employee ledger. Active, paid-off, or cancelled loans are
rejected by that disbursement function. Repayment requires an `ACTIVE` loan,
a positive amount no greater than the balance, and changes the status to
`PAID_OFF` when the remaining balance reaches zero. The inspected repayment
functions update financial records and ledger entries in immediate
transactions and have conditional update conflict checks. Full interest,
installment, and concurrent-write semantics remain to be audited.

## Amount calculations and write paths

Loan installment defaults use a monthly-rate amortization formula with
`monthly_rate = annual_interest_rate / 100 / 12`; nonpositive rate or term
falls back to principal divided by `max(term_months, 1)`. A supplied positive
`monthly_installment_minor` overrides the calculation. However, the loan
balance is initialized to principal and repayment reduces that principal
balance directly; no interest accrual is added to the balance in manual or
payroll repayment. The annual rate affects the scheduled installment only.
Payroll deducts `min(balance, monthly_installment_minor)` from each active
loan; the inspected payroll query does not use `start_deduction_date`.

Advance recovery during payroll uses the entire remaining balance for
`NEXT_PAYROLL`; `INSTALLMENTS` uses the ceiling of original advance amount
divided by installment count, capped at remaining amount. Direct repayments
instead accept a caller-supplied positive amount no greater than remaining and
leave a partial advance in `DISBURSED`; only full repayment changes it to
`REPAID`.

The form submits new advances without a status, so the server default is
`REQUESTED`. The server also accepts an explicit status in the create payload;
because member roles may call that route, direct API creation with
`DISBURSED` writes the disbursement ledger entry without the owner/admin
disbursement endpoint. The save function does not validate positive advance
amount or a recovery-method allowlist. This is distinct from the ordinary UI
flow.

## Reimbursements

The submit operation accepts a `DRAFT` or `REJECTED` claim and sets it to
`SUBMITTED`. Only submitted claims can be approved or rejected. Approval sets
`APPROVED` and records an expense-approved credit in the employee ledger.
Only an approved claim can be marked `PAID`; that operation uses an immediate
transaction and records a reimbursement-paid debit. Rejection uses a supplied
reason or a default when omitted. Creation, receipt storage, and all deletion
constraints are not yet fully audited.

Reimbursement creation defaults to `DRAFT`; amount, expense date, and
description are stored from the payload after checking only that referenced
employee/project/contract IDs belong to the organization. The server save path
does not validate positive amount, date shape, or nonblank description. The
UI validates these fields; a direct API caller can create or update other
values before submission.

Payroll payment can also apply advance, loan, and reimbursement effects; see
the [payroll workflow](payroll.md). Recording a payment in the application
does not by itself establish that an external transfer occurred.

## Evidence

- [Employee-finance handlers](../../../rust_api/src/routes/employee_financials.rs)
  and [financial state and ledger logic](../../../rust_api/src/db/employee_financials.rs).
- [Employee financial hub](../../../frontend/src/features/employee-finance/financial-hub.tsx)
  and existing [finance UI tests](../../../frontend/src/features/employee-finance/finance.test.tsx).