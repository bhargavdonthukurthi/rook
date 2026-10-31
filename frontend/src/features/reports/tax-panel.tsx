import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Landmark, Undo2, WalletCards } from "lucide-react";
import {
  DataTable,
  EmptyState,
  ErrorState,
  MoneyText,
  RelatedList,
  SummaryStrip,
  SummaryTile,
  type RelatedListState,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useTaxSummary, type TaxSlot } from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { formatCalendarDate } from "../../domain/dates";
import { formatNumber } from "../../domain/number-format";
import { formatTaxRate } from "../../domain/sales-tax";
import { ExportButton } from "../exports/public";
import { SalesRangeBar } from "../sales/public";
import { useReportRange } from "./use-report-range";
import "./reports.css";

type RateRow = TaxSlot & { rate: number };
type MonthRow = TaxSlot & { month: string };

const monthLabel = (month: string) => formatCalendarDate(month, "month");

function slotColumns<T extends TaxSlot>(
  currency: string,
  label: string,
): ColumnDef<T>[] {
  const money = (id: string, header: string, pick: (row: T) => number): ColumnDef<T> => ({
    id,
    header,
    enableSorting: false,
    meta: { align: "right" },
    cell: ({ row }) => <MoneyText minor={pick(row.original)} currency={currency} />,
  });
  return [
    money("sales", "Sales before tax", (row) => row.sales_taxable_minor),
    money("charged", `${label} charged`, (row) => row.sales_tax_minor),
    money("credited", `${label} given back`, (row) => row.returns_tax_minor),
    money("net", `${label} to pay`, (row) => row.net_tax_minor),
  ];
}

/**
 * Tax summary for a period: tax charged on sales, less the tax given back when goods came back (returns made from lines),
 * by rate and by month. With sales tax switched off the report is empty and says how to turn it on.
 */
export function TaxPanel() {
  const { organization } = useWorkspace();
  const currency = organization.currency;
  const { selection, reversed, range, setPreset, setCustom } = useReportRange();
  const query = useTaxSummary(range, !reversed);
  const data = reversed ? undefined : query.data;
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = data?.currency || currency;
  const label = data?.tax.label || "Tax";


  const rateColumns = useMemo<ColumnDef<RateRow>[]>(
    () => [
      {
        id: "rate",
        header: "Rate",
        enableSorting: false,
        cell: ({ row }) => formatTaxRate(row.original.rate),
      },
      ...slotColumns<RateRow>(reportCurrency, label),
    ],
    [reportCurrency, label],
  );
  const monthColumns = useMemo<ColumnDef<MonthRow>[]>(
    () => [
      {
        id: "month",
        header: "Month",
        enableSorting: false,
        cell: ({ row }) => monthLabel(row.original.month),
      },
      ...slotColumns<MonthRow>(reportCurrency, label),
    ],
    [reportCurrency, label],
  );

  const bar = (
    <div className="reports-filters">
      <SalesRangeBar selection={selection} onPreset={setPreset} onCustom={setCustom} />
      <ExportButton
        disabled={reversed}
        spec={{
          route: "reports/tax-summary",
          name: "tax-summary",
          query: { format: "csv", ...range },
        }}
      />
    </div>
  );
  if (failed && !data)
    return (
      <>
        {bar}
        <ErrorState
          title="The tax summary is unavailable"
          description={failed}
          onRetry={() => void query.refetch()}
        />
      </>
    );
  const pending = !reversed && (query.isPending || query.isPlaceholderData);
  const totals = data?.totals;
  const none =
    data !== undefined &&
    !data.tax.enabled &&
    data.by_rate.length === 0 &&
    data.by_month.length === 0;
  if (none)
    return (
      <>
        {bar}
        <EmptyState
          title="Sales tax is off"
          description="This organization does not charge sales tax, so there is nothing to report. An owner or admin can turn it on in Settings."
        />
      </>
    );
  const stateOf = (empty: boolean): RelatedListState =>
    pending ? "loading" : empty ? "empty" : "ready";
  return (
    <>
      {bar}
      {data?.tax.registration_number && (
        <p className="reports-note">{`Registration number: ${data.tax.registration_number}`}</p>
      )}
      <div className="reports-strip" data-tiles="3" aria-busy={pending || undefined}>
        <SummaryStrip label="Tax totals">
          <SummaryTile
            label={`${label} charged`}
            icon={Landmark}
            tone="info"
            pending={pending}
            value={<MoneyText minor={totals?.sales_tax_minor ?? 0} currency={reportCurrency} />}
            scope={
              data
                ? `${formatNumber(data.sales_count)} ${data.sales_count === 1 ? "sale" : "sales"}`
                : ""
            }
          />
          <SummaryTile
            label={`${label} given back`}
            icon={Undo2}
            tone="neutral"
            pending={pending}
            value={<MoneyText minor={totals?.returns_tax_minor ?? 0} currency={reportCurrency} />}
            scope={
              data
                ? `${formatNumber(data.returns_count)} ${data.returns_count === 1 ? "return" : "returns"}`
                : ""
            }
          />
          <SummaryTile
            label={`${label} to pay`}
            icon={WalletCards}
            tone="success"
            pending={pending}
            value={<MoneyText minor={totals?.net_tax_minor ?? 0} currency={reportCurrency} />}
            scope="Charged, less given back"
          />
        </SummaryStrip>
      </div>
      <div className="reports-two-cards">
        <RelatedList
          title={`${label} by rate`}
          state={stateOf(!data || data.by_rate.length === 0)}
          emptyText="No tax was charged in this period."
          errorText={failed}
          onRetry={() => void query.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label={`${label} by rate`}
            data={data?.by_rate ?? []}
            columns={rateColumns}
            getRowId={(row) => String(row.rate)}
          />
        </RelatedList>
        <RelatedList
          title={`${label} by month`}
          state={stateOf(!data || data.by_month.length === 0)}
          emptyText="No tax was charged in this period."
          errorText={failed}
          onRetry={() => void query.refetch()}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label={`${label} by month`}
            data={data?.by_month ?? []}
            columns={monthColumns}
            getRowId={(row) => row.month}
          />
        </RelatedList>
      </div>
      <p className="reports-note">
        Returns made from items give their tax back; a return entered as an amount only cannot be split, so it gives none back.
      </p>
    </>
  );
}
