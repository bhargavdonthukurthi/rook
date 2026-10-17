import { useWriteRecovery, financeRecoveryKey } from "./recovery";
import { useState } from "react";
import {
  Button,
  DataTable,
  DateText,
  MoneyText,
  StatusBadge,
  InlineAlert,
  LoadingState,
  ErrorState,
  FormField,
  Select,
  DetailPanel,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { normalizeCurrency } from "../../domain/money";
import { useFinanceRows, useFinanceSummary, useEmployeeLedger } from "./hooks";
import { FinanceDialog, FinanceActionDialog } from "./finance-dialog";
import {
  financeActions,
  financeCurrency,
  financeCurrencyError,
  currencySummary,
  ledgerBalances,
  recordText,
  outstanding,
  type FinanceKind,
  type FinanceRecord,
  type FinanceAction,
} from "./model";
export function EmployeeFinancialHub({
  employeeId,
  currency,
}: {
  employeeId: number;
  currency: string;
}) {
  const { context, modules } = useWorkspace();
  if (!modules.includes("employees"))
    return (
      <InlineAlert>Enable Employees to view employee financials.</InlineAlert>
    );
  if (!normalizeCurrency(currency))
    return (
      <DetailPanel title="Employee financials">
        <InlineAlert tone="error">{financeCurrencyError}</InlineAlert>
      </DetailPanel>
    );
  return (
    <FinancialHub
      key={`${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${employeeId}`}
      employeeId={employeeId}
      currency={currency}
    />
  );
}
function FinancialHub({
  employeeId,
  currency,
}: {
  employeeId: number;
  currency: string;
}) {
  const { role } = useWorkspace();
  const advances = useFinanceRows("advances", employeeId),
    loans = useFinanceRows("loans", employeeId),
    claims = useFinanceRows("reimbursements", employeeId),
    summary = useFinanceSummary(employeeId),
    ledger = useEmployeeLedger(employeeId);
  const advanceRecovery = useWriteRecovery(
    financeRecoveryKey(employeeId, "advances"),
  );
  const loanRecovery = useWriteRecovery(
    financeRecoveryKey(employeeId, "loans"),
  );
  const claimRecovery = useWriteRecovery(
    financeRecoveryKey(employeeId, "reimbursements"),
  );
  const needsReview = [advanceRecovery, loanRecovery, claimRecovery].some(
    (r) => r.state.required,
  );
  const [tab, setTab] = useState<"overview" | FinanceKind>("overview"),
    [direction, setDirection] = useState(""),
    [status, setStatus] = useState(""),
    [dialog, setDialog] = useState<{
      kind: FinanceKind;
      action: FinanceAction;
      row?: FinanceRecord;
    }>();
  const queries = [advances, loans, claims, summary, ledger],
    refresh = () => queries.forEach((q) => void q.refetch());
  if (queries.some((q) => q.isPending))
    return <LoadingState label="Loading employee financials" />;
  if (queries.some((q) => !q.data))
    return (
      <ErrorState
        description={safeMessage(queries.find((q) => q.error)?.error)}
        onRetry={refresh}
      />
    );
  if (
    [...advances.data!, ...loans.data!, ...claims.data!].some((r) => {
      const value = recordText(r, "currency");
      return !!value && !normalizeCurrency(value);
    }) ||
    ledger.data!.some((r) => !!r.currency && !normalizeCurrency(r.currency))
  )
    return <ErrorState description={financeCurrencyError} onRetry={refresh} />;
  const groupedRows = currencySummary(
      advances.data!,
      loans.data!,
      claims.data!,
      currency,
    ),
    allCurrencies = new Set(
      [...advances.data!, ...loans.data!, ...claims.data!].map((r) =>
        financeCurrency(r, currency),
      ),
    ),
    mixed = allCurrencies.size > 1;
  const summaryCurrency =
    allCurrencies.values().next().value ?? financeCurrency(undefined, currency);
  const groups = mixed
    ? groupedRows
    : [
        {
          currency: summaryCurrency,
          advances: summary.data!.total_advance_balance_minor,
          loans: summary.data!.total_loan_balance_minor,
          claims: summary.data!.total_pending_reimbursement_minor,
          net: summary.data!.net_receivable_minor,
        },
      ];
  const balances = ledgerBalances(ledger.data!, currency),
    rows =
      tab === "advances"
        ? advances.data!
        : tab === "loans"
          ? loans.data!
          : claims.data!;
  const name = (row: FinanceRecord) =>
    "advance_number" in row
      ? row.advance_number || `Advance #${row.id}`
      : "loan_number" in row
        ? row.loan_number || `Loan #${row.id}`
        : row.claim_number || `Claim #${row.id}`;
  const actLabel: Record<FinanceAction, string> = {
    create: "New",
    edit: "Edit",
    delete: "Delete",
    disburse: "Disburse",
    repay: "Repay",
    submit: "Submit",
    approve: "Approve",
    reject: "Reject",
    pay: "Pay",
  };
  return (
    <DetailPanel title="Employee financials">
      {needsReview && (
        <InlineAlert tone="error">
          A financial write requires persisted review. Refresh financials
          successfully before repeating a closed action or creating another
          request.
        </InlineAlert>
      )}
      <div
        className="page-actions"
        role="group"
        aria-label="Financial sections"
      >
        {(["overview", "advances", "loans", "reimbursements"] as const).map(
          (t) => (
            <Button
              key={t}
              variant={tab === t ? "primary" : "secondary"}
              onClick={() => {
                setTab(t);
                setStatus("");
              }}
            >
              {t === "overview"
                ? "Overview & ledger"
                : t[0]!.toUpperCase() + t.slice(1)}
            </Button>
          ),
        )}
        <Button variant="ghost" onClick={refresh}>
          Refresh financials
        </Button>
      </div>
      {queries
        .filter((q) => q.isError)
        .map((q, i) => (
          <InlineAlert tone="error" key={i}>
            {safeMessage(q.error)}
          </InlineAlert>
        ))}
      {advances.data!.some(
        (row) => row.status === "PARTIALLY_REPAID" && outstanding(row) > 0,
      ) && (
        <InlineAlert tone="warning">
          The summary excludes partially repaid advances. See Advances for their
          remaining balances.
        </InlineAlert>
      )}
      {tab === "overview" ? (
        <>
          <p>
            {summary.data!.active_advances_count} active advances ·{" "}
            {summary.data!.active_loans_count} active loans ·{" "}
            {summary.data!.pending_reimbursements_count} approved claims ·{" "}
            {summary.data!.pending_requests_count} pending requests
          </p>
          {mixed && (
            <InlineAlert>
              Records use different currencies. Balances below are grouped from
              persisted records; the server aggregate has no currency breakdown
              and is not displayed as a grand total.
            </InlineAlert>
          )}
          <div className="metric-grid">
            {groups.map((group) => (
              <DetailPanel key={group.currency} title={group.currency}>
                <dl>
                  <dt>Advances balance</dt>
                  <dd>
                    <MoneyText
                      minor={group.advances}
                      currency={group.currency}
                    />
                  </dd>
                  <dt>Loans balance</dt>
                  <dd>
                    <MoneyText minor={group.loans} currency={group.currency} />
                  </dd>
                  <dt>Approved claims payable</dt>
                  <dd>
                    <MoneyText minor={group.claims} currency={group.currency} />
                  </dd>
                  <dt>
                    {group.net < 0
                      ? "Net company payable"
                      : "Net debt receivable"}
                  </dt>
                  <dd>
                    <MoneyText
                      minor={Math.abs(group.net)}
                      currency={group.currency}
                    />
                  </dd>
                </dl>
              </DetailPanel>
            ))}
            {!groups.length && (
              <p>No outstanding advances, loans or approved claims.</p>
            )}
          </div>
          <FormField label="Ledger direction">
            <Select
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            >
              <option value="">All transactions</option>
              <option value="DEBIT">Debits</option>
              <option value="CREDIT">Credits</option>
              <option value="PAYOUT">Salary payouts</option>
            </Select>
          </FormField>
          {balances.some((b) => b === null) && (
            <InlineAlert>
              Running net balance is unavailable for this mixed-currency ledger.
              Each transaction retains its original currency.
            </InlineAlert>
          )}
          <DataTable
            mode="client"
            label="Employee financial ledger"
            data={ledger
              .data!.map((r, i) => ({ ...r, balance: balances[i] }))
              .filter((r) => !direction || r.direction === direction)}
            getRowId={(r) => String(r.id)}
            columns={[
              {
                accessorKey: "entry_date",
                header: "Date",
                cell: ({ row }) => <DateText value={row.original.entry_date} />,
              },
              {
                accessorKey: "entry_type",
                header: "Event type",
                cell: ({ row }) => (
                  <StatusBadge
                    domain="employee_ledger"
                    value={row.original.entry_type}
                  />
                ),
              },
              {
                id: "description",
                header: "Description",
                accessorFn: (r) => r.description || r.notes,
              },
              {
                accessorKey: "direction",
                header: "Direction",
                cell: ({ row }) => (
                  <StatusBadge
                    domain="ledger_direction"
                    value={row.original.direction}
                  />
                ),
              },
              {
                id: "amount",
                header: "Amount",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <MoneyText
                    minor={row.original.amount_minor}
                    currency={
                      normalizeCurrency(row.original.currency) ?? currency
                    }
                  />
                ),
              },
              {
                id: "balance",
                header: "Net balance",
                meta: { align: "right" },
                cell: ({ row }) =>
                  row.original.balance == null ? (
                    "Unavailable"
                  ) : (
                    <MoneyText
                      minor={row.original.balance}
                      currency={
                        normalizeCurrency(row.original.currency) ?? currency
                      }
                    />
                  ),
              },
              {
                id: "reference",
                header: "Reference",
                accessorFn: (r) =>
                  r.reference_type
                    ? `${r.reference_type} #${r.reference_id ?? ""}`
                    : "",
              },
            ]}
          />
        </>
      ) : (
        <>
          <div className="page-actions">
            {financeActions(tab, role).includes("create") && (
              <Button
                onClick={() => setDialog({ kind: tab, action: "create" })}
              >
                {tab === "advances"
                  ? "Request advance"
                  : tab === "loans"
                    ? "New loan"
                    : "New claim"}
              </Button>
            )}
            {tab === "reimbursements" && (
              <FormField label="Claim status">
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {["DRAFT", "SUBMITTED", "APPROVED", "PAID", "REJECTED"].map(
                    (s) => (
                      <option key={s}>{s}</option>
                    ),
                  )}
                </Select>
              </FormField>
            )}
          </div>
          <DataTable
            mode="client"
            label={
              tab === "advances"
                ? "Employee advances"
                : tab === "loans"
                  ? "Employee loans"
                  : "Employee reimbursements"
            }
            data={(rows as FinanceRecord[]).filter(
              (r) => !status || r.status === status,
            )}
            getRowId={(r) => String(r.id)}
            columns={[
              { id: "number", header: "Reference", accessorFn: name },
              {
                id: "type",
                header: "Type",
                accessorFn: (r) =>
                  recordText(r, "advance_type") ||
                  recordText(r, "loan_type") ||
                  recordText(r, "category"),
              },
              {
                id: "amount",
                header: tab === "loans" ? "Principal" : "Amount",
                meta: { align: "right" },
                cell: ({ row }) => (
                  <MoneyText
                    minor={
                      "principal_minor" in row.original
                        ? row.original.principal_minor
                        : row.original.amount_minor
                    }
                    currency={financeCurrency(row.original, currency)}
                  />
                ),
              },
              {
                id: "status",
                header: "Status",
                cell: ({ row }) => (
                  <StatusBadge
                    domain={
                      tab === "advances"
                        ? "advance"
                        : tab === "loans"
                          ? "loan"
                          : "reimbursement"
                    }
                    value={row.original.status}
                  />
                ),
              },
              {
                id: "details",
                header: "Details",
                cell: ({ row }) => {
                  const r = row.original,
                    c = financeCurrency(r, currency);
                  return (
                    <details>
                      <summary>View details {name(r)}</summary>
                      <p>
                        {recordText(r, "purpose") || recordText(r, "title")}
                      </p>
                      <p>{r.notes}</p>
                      {"principal_minor" in r ? (
                        <>
                          <p>
                            Annual interest: {r.interest_rate}% · Term:{" "}
                            {r.term_months} months
                          </p>
                          <p>
                            Server monthly EMI:{" "}
                            <MoneyText
                              minor={r.monthly_installment_minor}
                              currency={c}
                            />
                          </p>
                          <p>
                            Server total repayable:{" "}
                            {r.total_repayable_minor == null ? (
                              "Not supplied by backend"
                            ) : (
                              <MoneyText
                                minor={r.total_repayable_minor}
                                currency={c}
                              />
                            )}
                          </p>
                          <p>
                            Repaid:{" "}
                            <MoneyText
                              minor={r.total_repaid_minor}
                              currency={c}
                            />
                          </p>
                          <p>
                            Balance:{" "}
                            <MoneyText minor={r.balance_minor} currency={c} />
                          </p>
                          <p>
                            Deduction starts:{" "}
                            <DateText
                              value={recordText(r, "start_deduction_date")}
                            />
                          </p>
                          <p>
                            The current backend balance tracks principal; the
                            server repayment cap is authoritative.
                          </p>
                        </>
                      ) : "repaid_amount_minor" in r ? (
                        <>
                          <p>
                            Repaid:{" "}
                            <MoneyText
                              minor={r.repaid_amount_minor}
                              currency={c}
                            />
                          </p>
                          <p>
                            Remaining:{" "}
                            <MoneyText minor={outstanding(r)} currency={c} />
                          </p>
                          <p>
                            Recovery: {r.recovery_method} ·{" "}
                            {r.installments_count ??
                              (r.meta_json.installments_count as string) ??
                              1}{" "}
                            installment(s)
                          </p>
                          <p>
                            Needed by:{" "}
                            <DateText value={recordText(r, "needed_by_date")} />
                          </p>
                        </>
                      ) : (
                        <>
                          <p>
                            {r.title} · {r.description}
                          </p>
                          <p>
                            Project:{" "}
                            {r.project_name ||
                              r.project_id ||
                              "General / Overhead"}{" "}
                            · {r.is_billable ? "Billable" : "Nonbillable"}
                          </p>
                          <p>Receipt: {r.receipt_url || "None attached"}</p>
                          <p>
                            Expense date: <DateText value={r.expense_date} />
                          </p>
                          {r.rejection_reason && (
                            <p>Rejection reason: {r.rejection_reason}</p>
                          )}
                          <p>
                            Payment: {r.payment_method || "Not paid"} ·{" "}
                            <DateText value={r.paid_date || r.paid_at} />
                          </p>
                        </>
                      )}
                      <p>
                        Requested:{" "}
                        <DateText value={recordText(r, "request_date")} />
                      </p>
                      <p>
                        Disbursed: <DateText value={r.disbursed_date} />
                      </p>
                      {recordText(r, "payment_reference") && (
                        <p>
                          Payment reference:{" "}
                          {recordText(r, "payment_reference")}
                        </p>
                      )}
                    </details>
                  );
                },
              },
              {
                id: "actions",
                header: "Actions",
                cell: ({ row }) => (
                  <div className="page-actions">
                    {financeActions(
                      tab,
                      role,
                      row.original.status,
                      outstanding(row.original),
                    ).map((a) => (
                      <Button
                        key={a}
                        variant="ghost"
                        onClick={() =>
                          setDialog({ kind: tab, action: a, row: row.original })
                        }
                      >
                        {actLabel[a]} {name(row.original)}
                      </Button>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      {dialog &&
        (dialog.action === "create" || dialog.action === "edit" ? (
          <FinanceDialog
            key={`${employeeId}:${dialog.kind}:${dialog.row?.id ?? "new"}:${dialog.action}`}
            employeeId={employeeId}
            currency={currency}
            kind={dialog.kind}
            current={dialog.row}
            close={() => setDialog(undefined)}
          />
        ) : (
          dialog.row && (
            <FinanceActionDialog
              key={`${employeeId}:${dialog.kind}:${dialog.row.id}:${dialog.action}`}
              employeeId={employeeId}
              currency={currency}
              kind={dialog.kind}
              row={dialog.row}
              operation={dialog.action}
              close={() => setDialog(undefined)}
            />
          )
        ))}
    </DetailPanel>
  );
}
