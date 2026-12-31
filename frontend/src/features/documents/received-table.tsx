import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Badge,
  Button,
  CurrencyAmount,
  DataTable,
  DateField,
  DateText,
  FilterField,
  InlineAlert,
  MoneyText,
  Select,
  StatCard,
  buttonVariants,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { customerCreditsApi } from "../../api/customer-credits";
import { useAccountPayments } from "../../api/account-payments";
import { safeMessage } from "../../api/errors";
import { usePayments } from "./hooks";
import { ALL_METHODS } from "./payments-table";
import {
  accountMethodCode,
  accountReceivedRow,
  creditReceivedRow,
  invoiceReceivedRow,
  mergeReceived,
  receivedMethods,
  receivedTotals,
  type ReceivedRow,
  type ReceivedSource,
} from "./received-model";

/**
 * Money received from invoices AND from Customer accounts, as one list (shown only while the customer_accounts module is on).
 *
 * Paging: the invoice endpoint returns every payment, the customer-account endpoint returns pages of 50 newest first. The first
 * account page loads together with all invoice payments; `mergeReceived` shows the merged list newest first and holds back the
 * invoice rows that could still belong above account rows that are not loaded yet. "Load more" loads the next account page,
 * which only ever appends older rows. The table's own pager (20 rows) pages through what is loaded.
 * Totals are the sum of the rows currently listed (the source and method filters applied), per currency.
 * Each source fails on its own: when one fails the other is still listed, with a notice and a retry for the failed one.
 */
export function ReceivedPayments({
  source,
  method,
  onMethodChange,
  dateFrom = "",
  dateTo = "",
  onDateChange,
  invalidDates = false,
  report = false,
}: {
  source: Exclude<ReceivedSource, "invoices">;
  method: string;
  onMethodChange: (method: string) => void;
  dateFrom?: string;
  dateTo?: string;
  onDateChange?: (next: { dateFrom?: string; dateTo?: string }) => void;
  invalidDates?: boolean;
  report?: boolean;
}) {
  const { context, organization } = useWorkspace();
  const { store } = useAuth();
  const withInvoices = source === "all";
  const accountCode = method === ALL_METHODS ? undefined : accountMethodCode(method);
  // Check and Other only exist on invoice payments: asking the server for them would only return an empty list.
  const withAccounts = method === ALL_METHODS || accountCode !== null;
  const dateRange =
    !invalidDates && (dateFrom || dateTo)
      ? { date_from: dateFrom || undefined, date_to: dateTo || undefined }
      : undefined;
  const invoices = usePayments(undefined, withInvoices && !invalidDates, dateRange);
  const advances = useQuery({ queryKey: queryKey(context, "customer-credit-cash-entries", dateRange ?? null), queryFn: ({ signal }) => customerCreditsApi.cashEntries(store.api, context, dateRange ?? {}, signal), enabled: withInvoices && !invalidDates, retry: false });
  const accounts = useAccountPayments(
    {
      ...(accountCode ? { method: accountCode } : {}),
      ...(dateRange ?? {}),
    },
    withAccounts && !invalidDates,
  );

  const invoiceRows = useMemo(
    () =>
      withInvoices
        ? (invoices.data ?? [])
            .map((row) => invoiceReceivedRow(row, organization.currency))
            .filter((row) => method === ALL_METHODS || row.method === method)
        : [],
    [withInvoices, invoices.data, method, organization.currency],
  );
  const accountRows = useMemo(
    () =>
      withAccounts
        ? (accounts.data?.pages ?? [])
            .flatMap((page) => page.data)
            .map((row) => accountReceivedRow(row, organization.currency))
        : [],
    [withAccounts, accounts.data, organization.currency],
  );
  const creditRows = useMemo(() => withInvoices ? (advances.data?.data ?? []).map(creditReceivedRow).filter((row) => method === ALL_METHODS || row.method === method) : [], [withInvoices, advances.data, method]);
  const hasMore = withAccounts && accounts.hasNextPage === true;
  const rows = useMemo(
    () => mergeReceived([...invoiceRows, ...creditRows], accountRows, hasMore),
    [invoiceRows, creditRows, accountRows, hasMore],
  );
  const knownTotal =
    invoiceRows.length + creditRows.length + (accounts.data?.pages[0]?.total ?? accountRows.length);

  const pending =
    (withInvoices && (invoices.isPending || advances.isPending)) || (withAccounts && accounts.isPending);
  const invoiceFailed = withInvoices && invoices.isError;
  const creditFailed = withInvoices && advances.isError;
  const accountFailed = withAccounts && accounts.isError;
  // Every source that was asked for failed (a source that was not asked for neither succeeds nor fails).
  const allFailed =
    (withInvoices || withAccounts) &&
    (invoiceFailed || !withInvoices) &&
    (creditFailed || !withInvoices) &&
    (accountFailed || !withAccounts);
  const totals = useMemo(() => receivedTotals(rows), [rows]);

  const columns = useMemo<ColumnDef<ReceivedRow>[]>(
    () => [
      tableTokenColumn(
        {
          id: "source",
          enableHiding: false,
          header: "Source",
          accessorFn: (r) => (r.source === "invoice" ? r.invoiceRef : r.source === "credit" ? (r.entryType === "refund" ? "Customer credit refund" : "Customer advance") : "Customer account"),
          cell: ({ row }) => {
            const r = row.original;
            return r.source === "invoice" ? (
              <Link
                to={`/org/${context.orgId}/invoices/${r.invoiceId}`}
                className="font-semibold text-brand hover:underline"
              >
                {`Invoice ${r.invoiceRef}`}
              </Link>
            ) : r.source === "credit" ? (
              <Link to={`/org/${context.orgId}/clients/${r.clientId}`} className="font-semibold text-brand hover:underline">{r.entryType === "refund" ? "Credit refund" : "Customer advance"}</Link>
            ) : (
              <span className="flex flex-col">
                <Link
                  to={`/org/${context.orgId}/customer_accounts/${r.clientId}`}
                  className="font-semibold text-brand hover:underline"
                  aria-label={`Customer account: ${r.customer}`}
                >
                  Customer account
                </Link>
                {r.reference && (
                  <span className="text-muted-foreground text-xs">{r.reference}</span>
                )}
              </span>
            );
          },
        },
        "reference",
      ),
      tableTextColumn({
        accessorKey: "customer",
        header: "Customer",
        cell: ({ row }) => (
          <span className="font-medium text-foreground">{row.original.customer}</span>
        ),
      }),
      tableTokenColumn({
        accessorKey: "date",
        header: "Payment date",
        cell: ({ row }) => <DateText value={row.original.date} />,
      }),
      tableTokenColumn({
        accessorKey: "method",
        header: "Method",
        cell: ({ row }) => <Badge>{row.original.method}</Badge>,
      }),
      tableAmountColumn({
        id: "amount",
        header: "Amount",
        accessorFn: (r) => r.amountMinor,
        cell: ({ row }) =>
          row.original.currency ? (
            <CurrencyAmount
              bold
              currency={row.original.currency}
              minor={row.original.amountMinor}
            />
          ) : (
            <span className="text-muted-foreground text-xs">Review currency</span>
          ),
      }),
      tableTextColumn({
        id: "notes",
        header: "Notes",
        accessorFn: (r) =>
          [r.note, r.source === "account" ? r.settledRefs.join(" ") : ""]
            .filter(Boolean)
            .join(" "),
        cell: ({ row }) => {
          const r = row.original;
          const settled = r.source === "account" ? r.settledRefs : [];
          return (
            <span className="text-secondary text-xs">
              {r.note || (settled.length === 0 ? "-" : "")}
              {settled.length > 0 && (
                <span className="block">{`Settled ${settled.join(", ")}`}</span>
              )}
            </span>
          );
        },
      }),
    ],
    [context.orgId],
  );

  const filtered = method !== ALL_METHODS;
  const bothFailedMessage = [
    invoiceFailed ? safeMessage(invoices.error) : null,
    creditFailed ? safeMessage(advances.error) : null,
    accountFailed ? safeMessage(accounts.error) : null,
  ].find(Boolean);
  return (
    <>
      {creditFailed && !allFailed && <InlineAlert tone="warning">Customer credit receipts and refunds could not be loaded. <Button type="button" variant="secondary" size="sm" onClick={() => void advances.refetch()}>Retry</Button></InlineAlert>}
      {withInvoices && invoices.data?.some((payment) => (payment.unapplied_minor ?? 0) !== 0 && !payment.legacy_credit_id) && <InlineAlert tone="warning">Older invoice payments include unapplied amounts that are not included in the totals here. Select invoice payments to review them.</InlineAlert>}
      {report && !allFailed && <ReceivedSummary totals={totals} pending={pending} hasMore={hasMore} />}
      {invoiceFailed && !allFailed && (
        <InlineAlert
          tone="warning"
          title="Invoice payments could not be loaded"
          action={
            <Button variant="secondary" onClick={() => void invoices.refetch()}>
              Retry invoice payments
            </Button>
          }
        >
          {safeMessage(invoices.error)} The customer account payments below are still shown.
        </InlineAlert>
      )}
      {accountFailed && !allFailed && (
        <InlineAlert
          tone="warning"
          title="Customer account payments could not be loaded"
          action={
            <Button variant="secondary" onClick={() => void accounts.refetch()}>
              Retry customer account payments
            </Button>
          }
        >
          {safeMessage(accounts.error)}{" "}
          {withInvoices ? "The invoice payments below are still shown." : ""}
        </InlineAlert>
      )}
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "payments.received" }}
        label="Payments received"
        mode="client"
        data={rows}
        columns={columns}
        getRowId={(r) => r.key}
        loading={pending}
        error={allFailed ? (bothFailedMessage ?? "Could not load payments") : undefined}
        onRetry={() => {
          if (invoiceFailed) void invoices.refetch();
          if (creditFailed) void advances.refetch();
          if (accountFailed) void accounts.refetch();
        }}
        isFiltered={filtered}
        onResetFilters={() => onMethodChange(ALL_METHODS)}
        resultCount
        itemLabel={["payment", "payments"]}
        emptyTitle="No payments received yet"
        emptyDescription="Payments are recorded against invoices or in Customer accounts."
        emptyAction={
          <Link
            to={`/org/${context.orgId}/customer_accounts`}
            className={buttonVariants({ variant: "secondary" })}
          >
            Go to Customer accounts
          </Link>
        }
        filters={
          <FilterField label="Method">
            <Select value={method} onChange={(e) => onMethodChange(e.target.value)}>
              {[ALL_METHODS, ...receivedMethods].map((m) => (
                <option key={m} value={m}>
                  {m === ALL_METHODS ? "All methods" : m}
                </option>
              ))}
            </Select>
          </FilterField>
        }
        filterPanel={
          onDateChange ? (
            <>
              <FilterField label="Payment date from">
                <DateField
                  value={dateFrom}
                  onValueChange={(value) => onDateChange({ dateFrom: value })}
                />
              </FilterField>
              <FilterField label="Payment date to">
                <DateField
                  value={dateTo}
                  onValueChange={(value) => onDateChange({ dateTo: value })}
                />
              </FilterField>
            </>
          ) : undefined
        }
      />
      {hasMore && (
        <div className="received-more">
          <p className="text-secondary" aria-live="polite">
            {`Showing ${rows.length} of ${knownTotal} payments. Older customer account payments have not been loaded yet.`}
          </p>
          {accounts.isFetchNextPageError && <InlineAlert tone="error">Older customer account payments could not be loaded. The payments already shown remain available.</InlineAlert>}
          <Button
            variant="secondary"
            onClick={() => void accounts.fetchNextPage()}
            disabled={accounts.isFetchingNextPage}
          >
            {accounts.isFetchingNextPage ? "Loading..." : accounts.isFetchNextPageError ? "Retry loading payments" : "Load more"}
          </Button>
        </div>
      )}
    </>
  );
}

/** Totals of the rows listed, one card per currency; currencies are never summed together. */
function ReceivedSummary({
  totals,
  pending,
  hasMore,
}: {
  totals: ReturnType<typeof receivedTotals>;
  pending: boolean;
  hasMore: boolean;
}) {
  if (pending)
    return (
      <section aria-label="Payment summary" className="metric-grid">
        <StatCard label="Total received" scope="Payments listed below" pending />
      </section>
    );
  return (
    <>
      {totals.groups.map((group) => (
        <section
          key={group.currency}
          aria-label={`${group.currency} payment summary`}
          className="metric-grid"
        >
          <StatCard
            label="Total received"
            scope={`${group.currency}, ${group.count} ${group.count === 1 ? "payment" : "payments"} listed${hasMore ? " so far" : ""}`}
            value={<MoneyText currency={group.currency} minor={group.total} />}
          />
        </section>
      ))}
      {totals.unrecognised > 0 && (
        <InlineAlert tone="warning">
          {`${totals.unrecognised} ${totals.unrecognised === 1 ? "payment has" : "payments have"} a currency that is not recognized and is left out of the totals.`}
        </InlineAlert>
      )}
    </>
  );
}
