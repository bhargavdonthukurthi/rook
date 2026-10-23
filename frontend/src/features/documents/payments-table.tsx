import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import {
  Button,
  DataTable,
  MoneyText,
  DateText,
  ConfirmDialog,
  InlineAlert,
  FormField,
  Select,
  StatCard,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { paymentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { usePayments, useInvalidateDocuments } from "./hooks";
import {
  savedMinor,
  paymentSummary,
  paymentMethods,
  type PaymentRow,
} from "./model";
import { normalizeCurrency } from "../../domain/money";
export function PaymentsTable({
  invoiceId,
  currency,
}: {
  invoiceId?: number;
  currency?: string;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const query = usePayments(invoiceId);
  const action = useResourceAction();
  const invalidate = useInvalidateDocuments();
  const [method, setMethod] = useState("All");
  const [removal, setRemoval] = useState<PaymentRow | null>(null);
  const columns = useMemo<ColumnDef<PaymentRow>[]>(
    () => [
      {
        accessorKey: "invoice_ref",
        header: "Invoice",
        cell: ({ row }) => (
          <Link
            to={`/org/${context.orgId}/invoices/${row.original.invoice_id}`}
          >
            {row.original.invoice_ref || `Invoice ${row.original.invoice_id}`}
          </Link>
        ),
      },
      { accessorKey: "client_name", header: "Client" },
      {
        accessorKey: "payment_date",
        header: "Payment date",
        cell: ({ row }) => <DateText value={row.original.payment_date} />,
      },
      { accessorKey: "method", header: "Method" },
      {
        id: "amount",
        header: "Amount",
        meta: { align: "right" },
        accessorFn: (r) => r.amount_minor ?? r.amount,
        cell: ({ row }) => {
          const c = normalizeCurrency(
            row.original.currency || currency || organization.currency,
          );
          return c ? (
            <MoneyText
              currency={c}
              minor={savedMinor(
                row.original.amount_minor,
                row.original.amount,
                c,
              )}
            />
          ) : (
            <span>Review currency</span>
          );
        },
      },
      { accessorKey: "notes", header: "Notes" },
      ...(canManage(role)
        ? [
            {
              id: "actions",
              header: "Actions",
              enableSorting: false,
              cell: ({ row }: { row: { original: PaymentRow } }) => (
                <div className="flex items-center justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0 text-text-tertiary hover:text-destructive hover:bg-destructive/10"
                    title="Remove payment"
                    onClick={() => setRemoval(row.original)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ),
            },
          ]
        : []),
    ],
    [context.orgId, currency, organization.currency, role],
  );
  return (
    <>
      {invoiceId === undefined && (
        <>
          <div className="metric-grid">
            {query.isSuccess &&
              paymentSummary(query.data, organization.currency).map((g) => (
                <section
                  key={g.currency}
                  aria-label={`${g.currency} payment summary`}
                >
                  <StatCard
                    label="Total collected"
                    value={<MoneyText currency={g.currency} minor={g.total} />}
                    scope={g.currency}
                  />
                  <StatCard
                    label="Collected this month"
                    value={
                      <MoneyText currency={g.currency} minor={g.thisMonth} />
                    }
                    scope={g.currency}
                  />
                  <StatCard
                    label="Payment count"
                    value={g.count}
                    scope={g.currency}
                  />
                </section>
              ))}
          </div>
          <FormField label="Payment method filter">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {["All", ...paymentMethods].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </Select>
          </FormField>
        </>
      )}
      <DataTable
        label="Payments"
        mode="client"
        data={(query.data ?? []).filter(
          (r) => method === "All" || r.method === method,
        )}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {removal && (
        <ConfirmDialog
          open
          title="Remove payment"
          description="This removes the payment log and recalculates the invoice balance and status on the server."
          confirmLabel="Confirm removal"
          onOpenChange={(v) => {
            if (!v) setRemoval(null);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(
                async () => {
                  await paymentsApi.remove(store.api, context, removal.id);
                  await invalidate(context);
                },
                [],
                "Payment removed.",
              ))
            )
              throw Error("Removal failed");
            setRemoval(null);
          }}
        />
      )}
    </>
  );
}
