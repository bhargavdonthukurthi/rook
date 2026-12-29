import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateField,
  DateText,
  EmptyState,
  ErrorState,
  FilterField,
  InlineAlert,
  MoneyText,
  RowActions,
  Select,
  StatCard,
  buttonVariants,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { paymentsApi } from "../../api/documents";
import { customerCreditsApi } from "../../api/customer-credits";
import { queryKey } from "../../auth/session";
import { safeMessage } from "../../api/errors";
import { usePayments, useInvalidateDocuments } from "./hooks";
import {
  savedMinor,
  paymentSummary,
  paymentMethods,
  type PaymentRow,
} from "./model";
import { normalizeCurrency, sumMinor } from "../../domain/money";

/** Sentinel for "no method filter"; never sent to the server. */
export const ALL_METHODS = "All";

/** Totals per currency; currencies are never summed together. */
export function PaymentSummary() {
  const { organization, context } = useWorkspace();
  const { store } = useAuth();
  const query = usePayments();
  const advances = useQuery({ queryKey: queryKey(context, "customer-credit-summary"), queryFn: ({ signal }) => customerCreditsApi.summary(store.api, context, signal), retry: false });
  if (query.isPending || advances.isPending)
    return (
      <section aria-label="Payment summary" className="metric-grid">
        <StatCard
          label="Total collections"
          scope="All recorded payments"
          pending
        />
        <StatCard
          label="Collected this month"
          scope="Payments dated this calendar month"
          pending
        />
      </section>
    );
  if (query.isError)
    return <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />;
  if (advances.isError)
    return <ErrorState description={safeMessage(advances.error)} onRetry={() => void advances.refetch()} />;
  if (!query.data.length && !advances.data.data.length)
    return <EmptyState title="No invoice payments" description="Collections appear here after the first invoice payment is recorded." />;
  let groups: ReturnType<typeof paymentSummary>;
  try {
    groups = paymentSummary(query.data, organization.currency);
    for (const advance of advances.data.data) {
      const currency = normalizeCurrency(advance.currency);
      if (!currency) throw Error("Review advance currency.");
      let group = groups.find((entry) => entry.currency === currency);
      if (!group) { group = { currency, total: 0, thisMonth: 0, count: 0 }; groups.push(group); }
      group.total = sumMinor([group.total, advance.total_minor]);
      group.thisMonth = sumMinor([group.thisMonth, advance.this_month_minor]);
    }
  } catch (error) {
    return (
      <InlineAlert tone="warning">
        {error instanceof Error ? error.message : "Review payment currency."}
      </InlineAlert>
    );
  }
  return (
    <>
      {query.data.some((payment) => (payment.unapplied_minor ?? 0) !== 0) && <InlineAlert tone="warning">These totals exclude older unapplied split-payment amounts. Review those amounts in the invoice payment list.</InlineAlert>}
      {groups.map((group) => (
        <section
          key={group.currency}
          aria-label={`${group.currency} payment summary`}
          className="metric-grid"
        >
          <StatCard
            label="Total collections"
            scope={`${group.currency}, all recorded payments`}
            value={<MoneyText currency={group.currency} minor={group.total} />}
          />
          <StatCard
            label="Collected this month"
            scope={`${group.currency}, payments dated this calendar month`}
            value={
              <MoneyText currency={group.currency} minor={group.thisMonth} />
            }
          />
        </section>
      ))}
    </>
  );
}

export function PaymentsTable({
  invoiceId,
  currency,
  method = ALL_METHODS,
  onMethodChange,
  dateFrom = "",
  dateTo = "",
  onDateChange,
  invalidDates = false,
}: {
  invoiceId?: number;
  currency?: string;
  /** Payment-method filter owned by the list page; ignored when embedded in an invoice. */
  method?: string;
  onMethodChange?: (method: string) => void;
  dateFrom?: string;
  dateTo?: string;
  onDateChange?: (next: { dateFrom?: string; dateTo?: string }) => void;
  invalidDates?: boolean;
}) {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const listMode = invoiceId === undefined;
  const query = usePayments(
    invoiceId,
    !invalidDates,
    listMode && !invalidDates
      ? { date_from: dateFrom || undefined, date_to: dateTo || undefined }
      : undefined,
  );
  // Failures are re-thrown into ConfirmDialog so it shows the server message; success becomes a notice.
  const failure = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    failure.current = error;
  });
  const invalidate = useInvalidateDocuments();
  const [removal, setRemoval] = useState<PaymentRow | null>(null);
  const filtered =
    listMode && (method !== ALL_METHODS || dateFrom !== "" || dateTo !== "");
  const hasUnapplied = (query.data ?? []).some((payment) => (payment.unapplied_minor ?? 0) !== 0);
  const columns = useMemo<ColumnDef<PaymentRow>[]>(
    () => [
      tableTokenColumn(
        {
          accessorKey: "invoice_ref",
          enableHiding: false,
          header: "Invoice",
          cell: ({ row }) => (
            <Link
              to={`/org/${context.orgId}/invoices/${row.original.invoice_id}`}
              className="font-semibold text-brand hover:underline"
            >
              {row.original.invoice_ref || `Invoice ${row.original.invoice_id}`}
            </Link>
          ),
        },
        "reference",
      ),
      tableTextColumn({
        accessorKey: "client_name",
        header: "Client",
        cell: ({ row }) => (
          <span className="font-medium text-foreground">
            {row.original.client_name || "Unknown Client"}
          </span>
        ),
      }),
      tableTokenColumn({
        accessorKey: "payment_date",
        header: "Payment date",
        cell: ({ row }) => <DateText value={row.original.payment_date} />,
      }),
      tableTokenColumn({
        accessorKey: "method",
        header: "Method",
        cell: ({ row }) => <Badge>{row.original.method}</Badge>,
      }),
      tableAmountColumn({
        id: "amount",
        header: "Amount",
        accessorFn: (r) => r.amount_minor ?? r.amount,
        cell: ({ row }) => {
          const c = normalizeCurrency(
            row.original.currency || currency || organization.currency,
          );
          return c ? (
            <CurrencyAmount
              bold
              currency={c}
              minor={savedMinor(
                row.original.amount_minor,
                row.original.amount,
                c,
              )}
            />
          ) : (
            <span className="text-muted-foreground text-xs">
              Review currency
            </span>
          );
        },
      }),
      ...(hasUnapplied ? [tableAmountColumn<PaymentRow>({
        id: "unapplied_minor",
        header: "Unapplied (review)",
        accessorFn: (payment) => payment.unapplied_minor ?? 0,
        cell: ({ row }) => {
          const amount = row.original.unapplied_minor ?? 0;
          if (amount === 0) return <span className="text-muted-foreground">—</span>;
          const c = normalizeCurrency(row.original.currency || currency || organization.currency);
          return c ? <CurrencyAmount currency={c} minor={amount} /> : <span className="text-muted-foreground text-xs">Review currency</span>;
        },
      })] : []),
      tableTextColumn({
        accessorKey: "notes",
        header: "Notes",
        cell: ({ row }) => (
          <span
            className="text-secondary text-xs"
            title={row.original.notes || undefined}
          >
            {row.original.notes || "-"}
          </span>
        ),
      }),
      ...(canManage(role)
        ? [
            tableTokenColumn<PaymentRow>(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => (
                  <RowActions
                    subject={`${row.original.invoice_ref || `Invoice ${row.original.invoice_id}`} payment dated ${row.original.payment_date}`}
                    items={[
                      {
                        label: "Archive payment",
                        icon: <Trash2 />,
                        destructive: true,
                        onSelect: () => setRemoval(row.original),
                      },
                    ]}
                  />
                ),
              },
              "actions",
            ),
          ]
        : []),
    ],
    [context.orgId, currency, hasUnapplied, organization.currency, role],
  );
  return (
    <>
      {hasUnapplied && <InlineAlert tone="warning">Some older split payments have unapplied amounts. These amounts need review and cannot yet be reused as customer credit. The payment amount shown is the amount allocated to the invoice.</InlineAlert>}
      <DataTable
        operational={invoiceId === undefined ? { userId: context.userId, orgId: context.orgId, tableId: "payments.invoices" } : undefined}
        label="Payments"
        mode="client"
        variant={listMode ? "default" : "embedded"}
        data={(query.data ?? []).filter(
          (r) => method === ALL_METHODS || r.method === method,
        )}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        isFiltered={filtered}
        onResetFilters={
          listMode && onMethodChange
            ? () => onMethodChange(ALL_METHODS)
            : undefined
        }
        resultCount={listMode}
        itemLabel={["payment", "payments"]}
        emptyTitle={listMode ? "No payments recorded yet" : undefined}
        emptyDescription={
          listMode ? "Payments are recorded against invoices." : undefined
        }
        emptyAction={
          listMode && modules.includes("invoices") ? (
            <Link
              to={`/org/${context.orgId}/invoices`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Record a payment from an invoice
            </Link>
          ) : undefined
        }
        filters={
          listMode && onMethodChange ? (
            <FilterField label="Method">
              <Select
                value={method}
                onChange={(e) => onMethodChange(e.target.value)}
              >
                {[ALL_METHODS, ...paymentMethods].map((m) => (
                  <option key={m} value={m}>
                    {m === ALL_METHODS ? "All methods" : m}
                  </option>
                ))}
              </Select>
            </FilterField>
          ) : undefined
        }
        filterPanel={
          listMode && onDateChange ? (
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
      {invoiceId !== undefined && <InvoiceCreditApplications invoiceId={invoiceId} />}
      {removal && (
        <ConfirmDialog
          open
          title="Archive payment"
          description="Archive this payment? It will be hidden from the payment list but will continue to count toward the invoice balance. You can restore or reverse it in Cleanup."
          confirmLabel="Confirm archive"
          onOpenChange={(v) => {
            if (!v) setRemoval(null);
          }}
          onConfirm={async () => {
            failure.current = null;
            const ok = await action.run(
              async () => {
                await paymentsApi.archive(store.api, context, removal.id);
                await invalidate(context);
              },
              [],
              "Payment archived.",
            );
            if (!ok)
              throw new Error(
                failure.current
                  ? safeMessage(failure.current)
                  : "Archive failed",
              );
          }}
        />
      )}
    </>
  );
}

function InvoiceCreditApplications({ invoiceId }: { invoiceId: number }) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const query = useQuery({ queryKey: queryKey(context, "invoice-credit-applications", invoiceId), queryFn: ({ signal }) => customerCreditsApi.invoiceApplications(store.api, context, invoiceId, signal), retry: false });
  if (query.isPending) return <p className="text-sm">Loading customer advance applications…</p>;
  if (query.isError) return <InlineAlert tone="error">{safeMessage(query.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>Retry</Button></InlineAlert>;
  if (!query.data.data.length) return null;
  return <section className="space-y-2"><h3 className="font-semibold">Customer advance applications</h3><p className="text-sm text-muted-foreground">These reduce the invoice balance; they are not new receipts.</p><ul className="space-y-2">{query.data.data.map((row) => <li key={row.id} className="flex flex-wrap justify-between gap-2 border border-border p-3"><span><CurrencyAmount currency={row.currency} minor={row.amount_minor} /> · Applied <DateText value={row.created_at} />{row.reversed_at && " · Reversed"}</span><span className="text-sm text-muted-foreground">Advance received <DateText value={row.received_date} /></span></li>)}</ul></section>;
}
