import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  CurrencyAmount,
  DataTable,
  DateText,
  InlineAlert,
  MoneyText,
  RelatedList,
  StatusBadge,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type RelatedListState,
} from "../../design-system";
import { formatProjectScope } from "../projects/public";
import { safeMessage } from "../../api/errors";
import type { ClientDocument, Project } from "../../api/resource-schemas";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { sumMinor } from "../../domain/money";
import { savedMinor, transactionCurrency } from "./statement";
/** Related lists page after this many rows (design-standard 3: embedded tables stay short). */
const RELATED_PAGE_SIZE = 10;
function listState(query: {
  isPending: boolean;
  isError: boolean;
  data?: readonly unknown[];
}): RelatedListState {
  if (query.isPending) return "loading";
  if (query.isError) return "error";
  return (query.data ?? []).length === 0 ? "empty" : "ready";
}
/** A module that is switched off hides its data; say so inside the card instead of showing an empty list. */
function DisabledModuleList({
  title,
  moduleLabel,
}: {
  title: string;
  moduleLabel: string;
}) {
  return (
    <RelatedList title={title}>
      <InlineAlert tone="info">{`${moduleLabel} module is disabled.`}</InlineAlert>
    </RelatedList>
  );
}
/** Per-currency quote totals; currencies are never combined. */
function quoteTotals(
  quotes: readonly ClientDocument[],
  organizationCurrency: string,
): { groups: [string, number][]; error: string } {
  const totals = new Map<string, number>();
  try {
    for (const d of quotes) {
      const currency = transactionCurrency(d, organizationCurrency);
      totals.set(
        currency,
        sumMinor([
          totals.get(currency) ?? 0,
          savedMinor(d.total_minor, d.total, currency),
        ]),
      );
    }
  } catch (e) {
    return {
      groups: [],
      error:
        e instanceof Error ? e.message : "Saved currency cannot be displayed.",
    };
  }
  return { groups: [...totals], error: "" };
}
export function ClientRelatedTab({
  base,
  modules,
  organizationCurrency,
  projects,
  quotes,
  invoices,
  paymentApplications,
  paymentApplicationsData,
}: {
  base: string;
  modules: readonly string[];
  organizationCurrency: string;
  projects: UseQueryResult<Project[]>;
  quotes: UseQueryResult<ClientDocument[]>;
  invoices: UseQueryResult<ClientDocument[]>;
  paymentApplications?: UseQueryResult<PaymentApplicationRecord[]>;
  paymentApplicationsData?: readonly PaymentApplicationRecord[];
}) {
  const documentColumns: ColumnDef<ClientDocument>[] = [
    tableTokenColumn(
      {
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }) => (
          <Link
            to={`${base}/${row.original.kind === "quote" ? "quotes" : "invoices"}/${row.original.id}`}
          >
            {row.original.reference}
          </Link>
        ),
      },
      "reference",
    ),
    tableTokenColumn({
      accessorKey: "issue_date",
      header: "Date",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    }),
    tableTextColumn({ accessorKey: "project", header: "Project" }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain={row.original.kind} value={row.original.status} />
      ),
    }),
    tableAmountColumn({
      accessorKey: "total",
      header: "Gross amount",
      cell: ({ row }) => {
        try {
          const currency = transactionCurrency(
            row.original,
            organizationCurrency,
          );
          return (
            <CurrencyAmount
              currency={currency}
              minor={savedMinor(
                row.original.total_minor,
                row.original.total,
                currency,
              )}
            />
          );
        } catch {
          return <span>Review saved currency</span>;
        }
      },
    }),
  ];
  const projectColumns: ColumnDef<Project>[] = [
    tableTextColumn({
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link to={`${base}/projects/${row.original.id}`}>
          {row.original.name}
        </Link>
      ),
    }),
    tableTextColumn({
      accessorKey: "tagline",
      header: "Scope",
      cell: ({ row }) => formatProjectScope(row.original.tagline),
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="project" value={row.original.status} />
      ),
    }),
  ];
  const paymentApplicationColumns: ColumnDef<PaymentApplicationRecord>[] = [
    tableTokenColumn(
      {
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }) => (
          <Link to={`${base}/payment-applications/${row.original.id}`}>
            {row.original.reference}
          </Link>
        ),
      },
      "reference",
    ),
    tableTokenColumn({
      accessorKey: "issue_date",
      header: "Date",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    }),
    tableTextColumn({ accessorKey: "project_name", header: "Project" }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="payment_application" value={row.original.status} />
      ),
    }),
    tableAmountColumn({
      accessorKey: "total_amount_minor",
      header: "Claim amount",
      cell: ({ row }) => (
        <CurrencyAmount
          currency={row.original.currency || organizationCurrency}
          minor={row.original.total_amount_minor}
        />
      ),
    }),
  ];
  const clientPaymentApps = paymentApplicationsData ?? paymentApplications?.data ?? [];
  const quoteTotal = quoteTotals(quotes.data ?? [], organizationCurrency);
  return (
    <>
      {modules.includes("projects") ? (
        <RelatedList
          title="Projects"
          count={projects.data?.length}
          state={listState(projects)}
          emptyText="No projects are linked to this client."
          errorText={projects.isError ? safeMessage(projects.error) : undefined}
          onRetry={() => void projects.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Client projects"
            itemLabel={["project", "projects"]}
            pageSize={RELATED_PAGE_SIZE}
            data={projects.data ?? []}
            columns={projectColumns}
            getRowId={(r) => String(r.id)}
          />
          <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border/60">
            Client-issued contracts (signed agreements, LPOs, LOAs, and Schedule of Values) are stored inside each Project under Contracts &amp; Project files.
          </p>
        </RelatedList>
      ) : (
        <DisabledModuleList title="Projects" moduleLabel="Projects" />
      )}
      {modules.includes("quotes") ? (
        <RelatedList
          title="Quotes"
          count={quotes.data?.length}
          state={listState(quotes)}
          emptyText="No quotes have been sent to this client."
          errorText={quotes.isError ? safeMessage(quotes.error) : undefined}
          onRetry={() => void quotes.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Client quotes"
            itemLabel={["quote", "quotes"]}
            pageSize={RELATED_PAGE_SIZE}
            data={quotes.data ?? []}
            columns={documentColumns}
            getRowId={(r) => String(r.id)}
          />
          {quoteTotal.error ? (
            <InlineAlert tone="error">{quoteTotal.error}</InlineAlert>
          ) : (
            quoteTotal.groups.length > 0 && (
              <ul className="flex flex-wrap gap-4 p-3 text-secondary">
                {quoteTotal.groups.map(([currency, total]) => (
                  <li key={currency}>
                    Total Quoted ({currency}):{" "}
                    <strong>
                      <MoneyText currency={currency} minor={total} />
                    </strong>
                  </li>
                ))}
              </ul>
            )
          )}
        </RelatedList>
      ) : (
        <DisabledModuleList title="Quotes" moduleLabel="Quotes" />
      )}
      {modules.includes("invoices") ? (
        <RelatedList
          title="Invoices"
          count={invoices.data?.length}
          state={listState(invoices)}
          emptyText="No invoices have been issued to this client."
          errorText={invoices.isError ? safeMessage(invoices.error) : undefined}
          onRetry={() => void invoices.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Client invoices"
            itemLabel={["invoice", "invoices"]}
            pageSize={RELATED_PAGE_SIZE}
            data={invoices.data ?? []}
            columns={documentColumns}
            getRowId={(r) => String(r.id)}
          />
        </RelatedList>
      ) : (
        <DisabledModuleList title="Invoices" moduleLabel="Invoices" />
      )}
      {modules.includes("payment_applications") && paymentApplications && (
        <RelatedList
          title="Payment Applications"
          count={clientPaymentApps.length}
          state={listState({
            isPending: paymentApplications.isPending,
            isError: paymentApplications.isError,
            data: clientPaymentApps,
          })}
          emptyText="No payment applications are linked to this client."
          errorText={
            paymentApplications.isError
              ? safeMessage(paymentApplications.error)
              : undefined
          }
          onRetry={() => void paymentApplications.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Client payment applications"
            itemLabel={["payment application", "payment applications"]}
            pageSize={RELATED_PAGE_SIZE}
            data={[...clientPaymentApps]}
            columns={paymentApplicationColumns}
            getRowId={(r) => String(r.id)}
          />
        </RelatedList>
      )}
    </>
  );
}
