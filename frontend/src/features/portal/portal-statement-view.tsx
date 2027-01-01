import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  Lock,
  Printer,
  Receipt,
} from "lucide-react";
import {
  Badge,
  Button,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailPanel,
  EmptyState,
  InlineAlert,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  Tabs,
  TabsList,
  TabsTrigger,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import type { PortalCurrencyTotal, PortalPaymentRow } from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { PortalBankCard } from "./portal-bank-card";
import { downloadPortalStatementPdf } from "./portal-pdf";
import { mapDocumentStatusForBadge, numVal, strVal } from "./portal-helpers";

type StatementDocRow = {
  id: string;
  kind: string;
  reference: string;
  status: string;
  issue_date: string;
  due_date: string;
  project: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  balance_due_minor: number;
  retention_amount_minor: number;
  retention_status: string;
};

type FilterTab = "all" | "open" | "paid";

function deriveCurrencyTotals(
  rows: StatementDocRow[],
  fallbackCurrency: string,
): PortalCurrencyTotal[] {
  const map = new Map<string, PortalCurrencyTotal>();
  const ensure = (currency: string): PortalCurrencyTotal => {
    const existing = map.get(currency);
    if (existing) return existing;
    const created: PortalCurrencyTotal = {
      currency,
      invoiced_minor: 0,
      credited_minor: 0,
      paid_minor: 0,
      retention_held_minor: 0,
      balance_due_minor: 0,
      open_count: 0,
      overdue_count: 0,
    };
    map.set(currency, created);
    return created;
  };

  for (const row of rows) {
    const bucket = ensure(row.currency || fallbackCurrency);
    if (row.kind === "credit_note") {
      bucket.credited_minor += row.total_minor;
      continue;
    }
    bucket.invoiced_minor += row.total_minor;
    bucket.paid_minor += row.paid_minor;
    bucket.balance_due_minor += row.balance_due_minor;
    if (row.retention_amount_minor > 0 && row.retention_status !== "released") {
      bucket.retention_held_minor += row.retention_amount_minor;
    }
    if (row.balance_due_minor > 0) {
      bucket.open_count += 1;
      if (row.status === "overdue") bucket.overdue_count += 1;
    }
  }
  return Array.from(map.values());
}

export function PortalStatementView({
  client,
  organization,
  rawDocuments,
  documentsTruncated = false,
  paymentsTruncated = false,
  rawEntries,
  payments,
  currencyTotals,
  advanceTotals,
  expiresAt,
}: {
  client: Record<string, unknown>;
  organization: Record<string, unknown>;
  rawDocuments?: Record<string, unknown>[];
  documentsTruncated?: boolean;
  paymentsTruncated?: boolean;
  rawEntries?: Record<string, unknown>[];
  payments: PortalPaymentRow[];
  currencyTotals?: PortalCurrencyTotal[];
  advanceTotals?: { currency: string; available_minor: number }[];
  expiresAt?: string | null;
}) {
  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [pdfPending, setPdfPending] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const defaultCurrency = strVal(organization, "currency", "AED");
  const orgBank = strVal(organization, "bank_details");

  const docRows: StatementDocRow[] = useMemo(() => {
    const source = rawDocuments ?? rawEntries ?? [];
    return source.map((item, idx) => ({
      id: String(item.id ?? idx),
      kind: strVal(item, "kind") || strVal(item, "entry_type", "invoice"),
      reference:
        strVal(item, "reference") || strVal(item, "reference_no") || `#${idx + 1}`,
      status: strVal(item, "status", "open"),
      issue_date: strVal(item, "issue_date") || strVal(item, "entry_date"),
      due_date: strVal(item, "due_date"),
      project: strVal(item, "project") || strVal(item, "note"),
      currency: strVal(item, "currency", defaultCurrency) || defaultCurrency,
      total_minor:
        numVal(item, "total_minor") || numVal(item, "amount_minor"),
      paid_minor: numVal(item, "paid_minor"),
      balance_due_minor: numVal(item, "balance_due_minor"),
      retention_amount_minor: numVal(item, "retention_amount_minor"),
      retention_status: strVal(item, "retention_status", "held"),
    }));
  }, [rawDocuments, rawEntries, defaultCurrency]);

  const effectiveCurrencyTotals = useMemo(() => {
    if (currencyTotals && currencyTotals.length > 0) return currencyTotals;
    return deriveCurrencyTotals(docRows, defaultCurrency);
  }, [currencyTotals, docRows, defaultCurrency]);

  const filteredRows = useMemo(() => {
    if (filterTab === "open") {
      return docRows.filter(
        (r) => r.kind === "invoice" && (r.balance_due_minor > 0 || r.status === "overdue"),
      );
    }
    if (filterTab === "paid") {
      return docRows.filter(
        (r) =>
          r.kind === "credit_note" ||
          r.status === "paid" ||
          (r.kind === "invoice" && r.balance_due_minor <= 0),
      );
    }
    return docRows;
  }, [docRows, filterTab]);

  const openCount = useMemo(
    () => docRows.filter((r) => r.kind === "invoice" && r.balance_due_minor > 0).length,
    [docRows],
  );
  const paidCount = useMemo(
    () =>
      docRows.filter(
        (r) =>
          r.kind === "credit_note" ||
          r.status === "paid" ||
          (r.kind === "invoice" && r.balance_due_minor <= 0),
      ).length,
    [docRows],
  );

  const columns = useMemo<ColumnDef<StatementDocRow>[]>(
    () => [
      tableTokenColumn<StatementDocRow>({
        id: "issue_date",
        header: "Issue Date",
        accessorFn: (row) => row.issue_date,
        cell: ({ row }) =>
          row.original.issue_date ? (
            <DateText value={row.original.issue_date} />
          ) : (
            "—"
          ),
      }),
      tableTextColumn<StatementDocRow>({
        id: "reference",
        header: "Document",
        accessorFn: (row) => `${row.reference} ${row.project}`,
        cell: ({ row }) => (
          <div className="space-y-0.5">
            <p className="font-medium text-foreground portal-tabular">
              {row.original.reference}
            </p>
            <p className="text-xs text-muted-foreground capitalize">
              {row.original.kind.replace(/_/g, " ")}
              {row.original.project ? ` · ${row.original.project}` : ""}
            </p>
          </div>
        ),
      }),
      tableTokenColumn<StatementDocRow>({
        id: "due_date",
        header: "Due Date",
        accessorFn: (row) => row.due_date,
        cell: ({ row }) =>
          row.original.due_date ? (
            <DateText value={row.original.due_date} />
          ) : (
            "—"
          ),
      }),
      tableAmountColumn<StatementDocRow>({
        id: "total",
        header: "Total",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.total_minor}
            currency={row.original.currency}
          />
        ),
      }),
      tableAmountColumn<StatementDocRow>({
        id: "paid",
        header: "Paid / credit applied",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.paid_minor}
            currency={row.original.currency}
          />
        ),
      }),
      tableAmountColumn<StatementDocRow>({
        id: "balance",
        header: "Balance",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.balance_due_minor}
            currency={row.original.currency}
          />
        ),
      }),
      tableTokenColumn<StatementDocRow>({
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge
            domain="invoice"
            value={mapDocumentStatusForBadge(row.original.status)}
          />
        ),
      }),
    ],
    [],
  );

  const paymentColumns = useMemo<ColumnDef<PortalPaymentRow>[]>(
    () => [
      tableTokenColumn<PortalPaymentRow>({
        id: "date",
        header: "Payment Date",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.payment_date ? (
            <DateText value={row.original.payment_date} />
          ) : (
            "—"
          ),
      }),
      tableTokenColumn<PortalPaymentRow>({
        id: "invoice",
        header: "Invoice",
        enableSorting: false,
        cell: ({ row }) => row.original.invoice_reference || "—",
      }),
      tableTextColumn<PortalPaymentRow>({
        id: "method",
        header: "Method",
        enableSorting: false,
        cell: ({ row }) => row.original.method || "Payment",
      }),
      tableAmountColumn<PortalPaymentRow>({
        id: "amount",
        header: "Amount",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.amount_minor}
            currency={row.original.currency || defaultCurrency}
          />
        ),
      }),
    ],
    [defaultCurrency],
  );

  const clientName = strVal(client, "name", "Client");
  const clientTaxId = strVal(client, "tax_id");
  const clientEmail = strVal(client, "email");
  const clientPhone = strVal(client, "phone");
  const clientAddress = strVal(client, "address");

  return (
    <div className="space-y-4">
      <section className="portal-doc-sheet flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Account Statement
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold text-foreground">{clientName}</h2>
            {clientTaxId && (
              <Badge tone="neutral">Tax ID / TRN: {clientTaxId}</Badge>
            )}
          </div>
          {clientAddress && (
            <p className="text-xs text-muted-foreground whitespace-pre-line">
              {clientAddress}
            </p>
          )}
        </div>
        <div className="text-xs text-muted-foreground md:text-right space-y-0.5">
          {clientEmail && <p>{clientEmail}</p>}
          {clientPhone && <p>{clientPhone}</p>}
          {expiresAt && (
            <p>
              Link valid until <DateText value={expiresAt} />
            </p>
          )}
        </div>
      </section>

      {(documentsTruncated || paymentsTruncated) && (
        <InlineAlert tone="warning">
          {documentsTruncated && "The document list shows the latest 200 records; account totals include all matching documents. The PDF download is unavailable for this partial history. "}
          {paymentsTruncated && "The payment list shows the latest 100 entries. "}
          Contact the business for a complete statement.
        </InlineAlert>
      )}
      {effectiveCurrencyTotals.length > 1 && (
        <InlineAlert tone="info">
          This account has documents in multiple currencies (
          {effectiveCurrencyTotals.map((t) => t.currency).join(", ")}). Totals are
          summarized separately per currency below.
        </InlineAlert>
      )}
      {advanceTotals && advanceTotals.length > 0 && <InlineAlert tone="info">Available customer credit: {advanceTotals.map((entry, index) => <span key={entry.currency}>{index > 0 && ", "}<CurrencyAmount currency={entry.currency} minor={entry.available_minor} /></span>)}. This has not yet been applied to an invoice.</InlineAlert>}

      {effectiveCurrencyTotals.map((totals) => (
        <SummaryStrip
          key={totals.currency}
          label={`Account summary in ${totals.currency}`}
        >
          <SummaryTile
            label={`Total Billed (${totals.currency})`}
            icon={FileText}
            tone="info"
            value={
              <CurrencyAmount
                minor={totals.invoiced_minor}
                currency={totals.currency}
              />
            }
            scope={`${docRows.filter((r) => r.currency === totals.currency).length} documents`}
          />
          <SummaryTile
            label="Paid & Credited"
            icon={CheckCircle2}
            tone="success"
            value={
              <CurrencyAmount
                minor={totals.paid_minor + totals.credited_minor}
                currency={totals.currency}
              />
            }
            scope="Settled receipts & credit notes"
          />
          <SummaryTile
            label="Retention Held"
            icon={Lock}
            tone="neutral"
            value={
              <CurrencyAmount
                minor={totals.retention_held_minor}
                currency={totals.currency}
              />
            }
            scope="Pending release"
          />
          <SummaryTile
            label="Balance Due"
            icon={totals.overdue_count > 0 ? AlertCircle : Receipt}
            tone={totals.overdue_count > 0 ? "danger" : "warning"}
            value={
              <CurrencyAmount
                minor={totals.balance_due_minor}
                currency={totals.currency}
              />
            }
            scope={
              totals.overdue_count > 0
                ? `${totals.overdue_count} overdue · ${totals.open_count} open`
                : `${totals.open_count} open invoices`
            }
          />
        </SummaryStrip>
      ))}

      <div className="portal-split-grid">
        <div className="space-y-4 min-w-0">
          <DetailPanel title="Invoices & credit notes">
            {docRows.length === 0 ? (
              <EmptyState
                title="No posted documents yet"
                description="No posted invoices or credit notes exist yet for this account."
              />
            ) : (
              <DataTable
                mode="client"
                label="Account statement ledger"
                data={filteredRows}
                columns={columns}
                getRowId={(r) => r.id}
                isFiltered={filterTab !== "all"}
                onResetFilters={() => setFilterTab("all")}
                filters={
                  <div className="portal-no-print">
                    <Tabs
                      value={filterTab}
                      onValueChange={(v) => setFilterTab(v as FilterTab)}
                    >
                      <TabsList label="Filter statement documents">
                        <TabsTrigger value="all" count={docRows.length}>
                          All
                        </TabsTrigger>
                        <TabsTrigger value="open" count={openCount}>
                          Open & Overdue
                        </TabsTrigger>
                        <TabsTrigger value="paid" count={paidCount}>
                          Paid & Credits
                        </TabsTrigger>
                      </TabsList>
                    </Tabs>
                  </div>
                }
              />
            )}
          </DetailPanel>

          {payments.length > 0 && (
            <DetailPanel title="Recent payments received">
              <DataTable
                mode="client"
                variant="embedded"
                label="Recent payments received"
                data={payments}
                columns={paymentColumns}
                getRowId={(r) =>
                  String(
                    r.id ??
                      `${r.invoice_id ?? ""}-${r.payment_date}-${r.amount_minor}-${r.method}`,
                  )
                }
              />
            </DetailPanel>
          )}
        </div>

        <aside className="portal-action-rail space-y-4">
          <div className="portal-rail-card portal-no-print space-y-2">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="flex-1"
                pending={pdfPending}
                disabled={documentsTruncated}
                onClick={() => {
                  setPdfError(null);
                  setPdfPending(true);
                  void downloadPortalStatementPdf({
                    client,
                    organization,
                    rows: docRows,
                    advanceTotals,
                  })
                    .catch((err) => setPdfError(safeMessage(err)))
                    .finally(() => setPdfPending(false));
                }}
              >
                <Download aria-hidden="true" />
                Download PDF
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => window.print()}
              >
                <Printer aria-hidden="true" />
                Print
              </Button>
            </div>
            {pdfError && <p className="text-xs text-danger">{pdfError}</p>}
          </div>
          {orgBank && (
            <PortalBankCard
              bankDetailsRaw={orgBank}
              title="Remittance & bank settlement"
            />
          )}
        </aside>
      </div>
    </div>
  );
}
