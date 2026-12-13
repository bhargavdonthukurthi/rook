import { useWriteRecovery, financeRecoveryKey } from "./recovery";
import { useState, type ReactNode } from "react";
import {
  Button,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  RowActions,
  DetailPanel,
  EmptyState,
  ErrorState,
  FilterField,
  InlineAlert,
  LoadingState,
  MoneyText,
  Select,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useTabParam,
  type DetailGridItem,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { normalizeCurrency } from "../../domain/money";
import { useFinanceRows, useFinanceSummary, useEmployeeLedger } from "./hooks";
import { PayslipsSection } from "./payslips-section";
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

const SECTIONS = [
  "overview",
  "payslips",
  "advances",
  "loans",
  "reimbursements",
] as const;
type Section = (typeof SECTIONS)[number];
const CLAIM_STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "PAID", "REJECTED"];
const typeLabel = (value: string) =>
  value
    ? value[0]!.toUpperCase() +
      value.slice(1).toLowerCase().replaceAll("_", " ")
    : "";

/** Minimal shape shared by the TanStack queries the hub reads. */
type QueryLike<T> = {
  isPending: boolean;
  data: T | undefined;
  error: unknown;
  refetch: () => unknown;
};

/**
 * Gates one tab's content on its own queries: a failed or slow query only affects the
 * sections that need it, never the whole hub.
 */
function Gate({
  queries,
  label,
  children,
}: {
  queries: readonly QueryLike<unknown>[];
  label: string;
  children: () => ReactNode;
}) {
  if (queries.some((q) => q.isPending))
    return <LoadingState label={`Loading ${label}`} />;
  const failed = queries.find((q) => !q.data);
  if (failed)
    return (
      <ErrorState
        title={`Could not load ${label}`}
        description={safeMessage(failed.error)}
        onRetry={() => queries.forEach((q) => void q.refetch())}
      />
    );
  return <>{children()}</>;
}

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

const hasBadCurrency = (rows: readonly FinanceRecord[]) =>
  rows.some((r) => {
    const value = recordText(r, "currency");
    return !!value && !normalizeCurrency(value);
  });

const recordName = (row: FinanceRecord) =>
  "advance_number" in row
    ? row.advance_number || `Advance #${row.id}`
    : "loan_number" in row
      ? row.loan_number || `Loan #${row.id}`
      : row.claim_number || `Claim #${row.id}`;

const actLabel: Record<FinanceAction, string> = {
  create: "New",
  edit: "Edit",
  delete: "Archive",
  disburse: "Disburse",
  repay: "Repay",
  submit: "Submit",
  approve: "Approve",
  reject: "Reject",
  pay: "Pay",
};

/** Edit is the inline primary when allowed (like clients/projects); other actions sit in the kebab, destructive ones last. */
type RecordAction = Exclude<FinanceAction, "create">;
const primaryOrder: RecordAction[] = [
  "edit",
  "disburse",
  "repay",
  "approve",
  "pay",
  "submit",
];
const destructiveActions: RecordAction[] = ["delete", "reject"];
function FinanceRowActions({
  name,
  actions,
  onAction,
}: {
  name: string;
  actions: FinanceAction[];
  onAction: (action: RecordAction) => void;
}) {
  const usable = actions.filter((a): a is RecordAction => a !== "create");
  if (usable.length === 0) return null;
  const primary = primaryOrder.find((a) => usable.includes(a)) ?? usable[0]!;
  const rest = usable
    .filter((a) => a !== primary)
    .sort(
      (x, y) =>
        Number(destructiveActions.includes(x)) -
        Number(destructiveActions.includes(y)),
    );
  return (
    <RowActions
      subject={name}
      primary={{ label: actLabel[primary], onSelect: () => onAction(primary) }}
      items={rest.map((a) => ({
        label: actLabel[a],
        destructive: destructiveActions.includes(a),
        onSelect: () => onAction(a),
      }))}
    />
  );
}

const money = (minor: number, currency: string) => (
  <MoneyText minor={minor} currency={currency} />
);

/** Plain-language record details shown under each row. */
function recordDetails(r: FinanceRecord, currency: string): DetailGridItem[] {
  const c = financeCurrency(r, currency);
  const common: DetailGridItem[] = [
    {
      label: "Requested",
      value: <DateText value={recordText(r, "request_date")} />,
    },
    { label: "Disbursed", value: <DateText value={r.disbursed_date} /> },
    {
      label: "Payment reference",
      value: recordText(r, "payment_reference"),
    },
  ];
  if ("principal_minor" in r)
    return [
      { label: "Purpose", value: recordText(r, "purpose") },
      { label: "Notes", value: r.notes },
      { label: "Annual interest", value: `${r.interest_rate}%` },
      { label: "Term", value: `${r.term_months} months` },
      {
        label: "Monthly installment",
        value: money(r.monthly_installment_minor, c),
      },
      {
        label: "Total repayable",
        value:
          r.total_repayable_minor == null
            ? "Not available"
            : money(r.total_repayable_minor, c),
      },
      { label: "Repaid", value: money(r.total_repaid_minor, c) },
      { label: "Outstanding principal", value: money(r.balance_minor, c) },
      {
        label: "Deduction starts",
        value: <DateText value={recordText(r, "start_deduction_date")} />,
      },
      ...common,
    ];
  if ("repaid_amount_minor" in r)
    return [
      { label: "Purpose", value: recordText(r, "purpose") },
      { label: "Notes", value: r.notes },
      { label: "Repaid", value: money(r.repaid_amount_minor, c) },
      { label: "Remaining", value: money(outstanding(r), c) },
      {
        label: "Recovery",
        value: `${typeLabel(r.recovery_method)} · ${
          r.installments_count ??
          (r.meta_json.installments_count as string) ??
          1
        } installment(s)`,
      },
      {
        label: "Needed by",
        value: <DateText value={recordText(r, "needed_by_date")} />,
      },
      ...common,
    ];
  return [
    { label: "Title", value: r.title },
    { label: "Description", value: r.description },
    {
      label: "Project",
      value: r.project_name || r.project_id || "General / Overhead",
    },
    { label: "Billing", value: r.is_billable ? "Billable" : "Nonbillable" },
    { label: "Receipt link", value: r.receipt_url || "None attached" },
    { label: "Expense date", value: <DateText value={r.expense_date} /> },
    { label: "Rejection reason", value: r.rejection_reason },
    {
      label: "Payment",
      value: (
        <>
          {r.payment_method ? typeLabel(r.payment_method) : "Not paid"}
          {(r.paid_date || r.paid_at) && (
            <>
              {" · "}
              <DateText value={r.paid_date || r.paid_at} />
            </>
          )}
        </>
      ),
    },
    ...common,
  ];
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
  const [tab, setTab] = useTabParam<Section>(SECTIONS, "overview", "section"),
    [direction, setDirection] = useState(""),
    [status, setStatus] = useState(""),
    [dialog, setDialog] = useState<{
      kind: FinanceKind;
      action: FinanceAction;
      row?: FinanceRecord;
    }>();
  const queries = [advances, loans, claims, summary, ledger],
    refresh = () => queries.forEach((q) => void q.refetch());
  const kindQuery = { advances, loans, reimbursements: claims } as const;

  const renderOverview = () => {
    const [a, l, c, s] = [
      advances.data!,
      loans.data!,
      claims.data!,
      summary.data!,
    ];
    if (hasBadCurrency([...a, ...l, ...c]))
      return (
        <ErrorState description={financeCurrencyError} onRetry={refresh} />
      );
    const groupedRows = currencySummary(a, l, c, currency),
      allCurrencies = new Set(
        [...a, ...l, ...c].map((r) => financeCurrency(r, currency)),
      ),
      mixed = allCurrencies.size > 1;
    const summaryCurrency =
      allCurrencies.values().next().value ??
      financeCurrency(undefined, currency);
    const groups = mixed
      ? groupedRows
      : [
          {
            currency: summaryCurrency,
            advances: s.total_advance_balance_minor,
            loans: s.total_loan_balance_minor,
            claims: s.total_pending_reimbursement_minor,
            net: s.net_receivable_minor,
          },
        ];
    return (
      <>
        {a.some(
          (row) => row.status === "PARTIALLY_REPAID" && outstanding(row) > 0,
        ) && (
          <InlineAlert tone="warning">
            Partially repaid advances are not included in these totals. See
            Advances for their remaining balances.
          </InlineAlert>
        )}
        <p>
          {s.active_advances_count} active advances · {s.active_loans_count}{" "}
          active loans · {s.pending_reimbursements_count} approved claims ·{" "}
          {s.pending_requests_count} pending requests
        </p>
        {mixed && (
          <InlineAlert>
            Records use different currencies. Balances are shown separately for
            each currency and are never added together.
          </InlineAlert>
        )}
        {groups.length === 0 ? (
          <EmptyState
            title="No outstanding balances"
            description="There are no outstanding advances, loans or approved claims."
          />
        ) : (
          <div className="metric-grid">
            {groups.map((group) => (
              <DetailPanel key={group.currency} title={group.currency}>
                <DetailGrid
                  columns={1}
                  items={[
                    {
                      label: "Advances balance",
                      value: money(group.advances, group.currency),
                    },
                    {
                      label: "Loans balance",
                      value: money(group.loans, group.currency),
                    },
                    {
                      label: "Approved claims payable",
                      value: money(group.claims, group.currency),
                    },
                    {
                      label:
                        group.net < 0
                          ? "Net company payable"
                          : "Net debt receivable",
                      value: money(Math.abs(group.net), group.currency),
                    },
                  ]}
                />
              </DetailPanel>
            ))}
          </div>
        )}
      </>
    );
  };

  const renderLedger = () => {
    const rows = ledger.data!;
    if (rows.some((r) => !!r.currency && !normalizeCurrency(r.currency)))
      return (
        <ErrorState description={financeCurrencyError} onRetry={refresh} />
      );
    const balances = ledgerBalances(rows, currency);
    const ledgerRows = rows
      .map((r, i) => ({ ...r, balance: balances[i] }))
      .filter((r) => !direction || r.direction === direction);
    return (
      <>
        {balances.some((b) => b === null) && (
          <InlineAlert>
            Running net balance is unavailable for this mixed-currency ledger.
            Each transaction retains its original currency.
          </InlineAlert>
        )}
        <DataTable<(typeof ledgerRows)[number]>
          mode="client"
          label="Employee financial ledger"
          data={ledgerRows}
          getRowId={(r) => String(r.id)}
          isFiltered={!!direction}
          onResetFilters={() => setDirection("")}
          emptyTitle="No ledger entries yet"
          emptyDescription="Advances, loans, claims and payroll postings for this worker appear here."
          filters={
            <FilterField label="Direction">
              <Select
                value={direction}
                onChange={(e) => setDirection(e.target.value)}
              >
                <option value="">All transactions</option>
                <option value="DEBIT">Debits</option>
                <option value="CREDIT">Credits</option>
                <option value="PAYOUT">Salary payouts</option>
              </Select>
            </FilterField>
          }
          columns={[
            tableTokenColumn({
              accessorKey: "entry_date",
              header: "Date",
              cell: ({ row }) => <DateText value={row.original.entry_date} />,
            }),
            tableTokenColumn({
              accessorKey: "entry_type",
              header: "Event type",
              cell: ({ row }) => (
                <StatusBadge
                  domain="employee_ledger"
                  value={row.original.entry_type}
                />
              ),
            }),
            tableTextColumn({
              id: "description",
              header: "Description",
              accessorFn: (r) => r.description || r.notes,
            }),
            tableTokenColumn({
              accessorKey: "direction",
              header: "Direction",
              cell: ({ row }) => (
                <StatusBadge
                  domain="ledger_direction"
                  value={row.original.direction}
                />
              ),
            }),
            tableAmountColumn({
              id: "amount",
              header: "Amount",
              cell: ({ row }) => (
                <CurrencyAmount
                  minor={row.original.amount_minor}
                  currency={
                    normalizeCurrency(row.original.currency) ?? currency
                  }
                />
              ),
            }),
            tableAmountColumn({
              id: "balance",
              header: "Net balance",
              cell: ({ row }) =>
                row.original.balance == null ? (
                  "Unavailable"
                ) : (
                  <CurrencyAmount
                    minor={row.original.balance}
                    currency={
                      normalizeCurrency(row.original.currency) ?? currency
                    }
                  />
                ),
            }),
            tableTokenColumn(
              {
                id: "reference",
                header: "Reference",
                accessorFn: (r) =>
                  r.reference_type
                    ? `${typeLabel(r.reference_type)} #${r.reference_id ?? ""}`
                    : "",
              },
              "reference",
            ),
          ]}
        />
      </>
    );
  };

  const renderKind = (kind: FinanceKind) => {
    const all = kindQuery[kind].data!;
    if (hasBadCurrency(all))
      return (
        <ErrorState description={financeCurrencyError} onRetry={refresh} />
      );
    const filtered = (all as FinanceRecord[]).filter(
      (r) => !status || r.status === status,
    );
    return (
      <>
        {financeActions(kind, role).includes("create") && (
          <div className="page-actions">
            <Button onClick={() => setDialog({ kind, action: "create" })}>
              {kind === "advances"
                ? "Request advance"
                : kind === "loans"
                  ? "New loan"
                  : "New claim"}
            </Button>
          </div>
        )}
        <DataTable<FinanceRecord>
          mode="client"
          label={
            kind === "advances"
              ? "Employee advances"
              : kind === "loans"
                ? "Employee loans"
                : "Employee reimbursements"
          }
          data={filtered}
          getRowId={(r) => String(r.id)}
          isFiltered={!!status}
          onResetFilters={() => setStatus("")}
          emptyTitle={
            kind === "advances"
              ? "No advances yet"
              : kind === "loans"
                ? "No loans yet"
                : "No reimbursement claims yet"
          }
          emptyDescription="Requests for this worker will be listed here."
          filters={
            kind === "reimbursements" ? (
              <FilterField label="Status">
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {CLAIM_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {statusLabel("reimbursement", s)}
                    </option>
                  ))}
                </Select>
              </FilterField>
            ) : undefined
          }
          columns={[
            tableTokenColumn(
              { id: "number", header: "Reference", accessorFn: recordName },
              "reference",
            ),
            tableTokenColumn({
              id: "type",
              header: "Type",
              accessorFn: (r) =>
                typeLabel(
                  recordText(r, "advance_type") ||
                    recordText(r, "loan_type") ||
                    recordText(r, "category"),
                ),
            }),
            tableAmountColumn({
              id: "amount",
              header: kind === "loans" ? "Principal" : "Amount",
              cell: ({ row }) => (
                <CurrencyAmount
                  minor={
                    "principal_minor" in row.original
                      ? row.original.principal_minor
                      : row.original.amount_minor
                  }
                  currency={financeCurrency(row.original, currency)}
                />
              ),
            }),
            tableTokenColumn({
              id: "status",
              header: "Status",
              cell: ({ row }) => (
                <StatusBadge
                  domain={
                    kind === "advances"
                      ? "advance"
                      : kind === "loans"
                        ? "loan"
                        : "reimbursement"
                  }
                  value={row.original.status}
                />
              ),
            }),
            tableTextColumn({
              id: "details",
              header: "Details",
              enableSorting: false,
              cell: ({ row }) => (
                <details>
                  <summary>View details {recordName(row.original)}</summary>
                  <DetailGrid
                    columns={1}
                    items={recordDetails(row.original, currency)}
                  />
                  {"principal_minor" in row.original && (
                    <p className="text-secondary">
                      The balance shown is the outstanding principal; a
                      repayment cannot exceed it.
                    </p>
                  )}
                </details>
              ),
            }),
            tableTokenColumn(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => (
                  <FinanceRowActions
                    name={recordName(row.original)}
                    actions={financeActions(
                      kind,
                      role,
                      row.original.status,
                      outstanding(row.original),
                    )}
                    onAction={(a) =>
                      setDialog({ kind, action: a, row: row.original })
                    }
                  />
                ),
              },
              "actions",
            ),
          ]}
        />
      </>
    );
  };

  return (
    <DetailPanel
      title="Employee financials"
      actions={
        <Button variant="ghost" size="sm" onClick={refresh}>
          Refresh financials
        </Button>
      }
    >
      {needsReview && (
        <InlineAlert tone="error">
          A financial write requires persisted review. Refresh financials
          successfully before repeating a closed action or creating another
          request.
        </InlineAlert>
      )}
      {queries
        .filter((q) => q.isError && q.data)
        .map((q, i) => (
          <InlineAlert tone="error" key={i}>
            {safeMessage(q.error)}
          </InlineAlert>
        ))}
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next as Section);
          setStatus("");
        }}
      >
        <TabsList label="Financial sections">
          <TabsTrigger value="overview">Overview & ledger</TabsTrigger>
          <TabsTrigger value="payslips">Payslips</TabsTrigger>
          <TabsTrigger value="advances">Advances</TabsTrigger>
          <TabsTrigger value="loans">Loans</TabsTrigger>
          <TabsTrigger value="reimbursements">Reimbursements</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="page-content">
          <Gate
            queries={[advances, loans, claims, summary]}
            label="financial balances"
          >
            {renderOverview}
          </Gate>
          <Gate queries={[ledger]} label="the financial ledger">
            {renderLedger}
          </Gate>
        </TabsContent>
        <TabsContent value="payslips" className="page-content">
          <PayslipsSection employeeId={employeeId} currency={currency} />
        </TabsContent>
        {(["advances", "loans", "reimbursements"] as const).map((kind) => (
          <TabsContent key={kind} value={kind} className="page-content">
            <Gate queries={[kindQuery[kind]]} label={`employee ${kind}`}>
              {() => renderKind(kind)}
            </Gate>
          </TabsContent>
        ))}
      </Tabs>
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
