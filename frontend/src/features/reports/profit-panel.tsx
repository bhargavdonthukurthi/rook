import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Percent, ReceiptText, TrendingUp } from "lucide-react";
import {
  CurrencyAmount,
  DataTable,
  ErrorState,
  InlineAlert,
  MoneyText,
  SummaryStrip,
  SummaryTile,
  tableAmountColumn,
  tableTextColumn,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useProfitMarginReport, type SalesByRow } from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { quantityLabel } from "../customer-accounts/public";
import { ExportButton } from "../exports/public";
import { SalesRangeBar } from "../sales/public";
import { useReportRange } from "./use-report-range";
import "./reports.css";

const ROWS = 50;

function marginPercent(row: {
  margin_minor: number | null;
  known_cost_revenue_minor: number | null;
}): number | null {
  if (
    row.margin_minor == null ||
    row.known_cost_revenue_minor == null ||
    row.known_cost_revenue_minor <= 0
  ) {
    return null;
  }
  return (row.margin_minor / row.known_cost_revenue_minor) * 100;
}

/** Gross profit and margin breakdown by item for any date range. */
export function ProfitPanel() {
  const { organization } = useWorkspace();
  const currency = organization.currency;
  const { selection, reversed, range, setPreset, setCustom } = useReportRange();
  const query = useProfitMarginReport({ ...range, limit: ROWS }, !reversed);
  const data = reversed ? undefined : query.data;
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = data?.currency || currency;
  const totals = data?.totals;
  const totalMarginPct = totals ? marginPercent(totals) : null;

  const columns = useMemo<ColumnDef<SalesByRow>[]>(
    () => [
      tableTextColumn({
        id: "label",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => (
          <span title={row.original.label}>{row.original.label}</span>
        ),
      }),
      tableAmountColumn({
        id: "quantity",
        header: "Qty sold",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.quantity == null
            ? "—"
            : quantityLabel(row.original.quantity),
      }),
      tableAmountColumn({
        id: "sales",
        header: "Net sales",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.revenue_minor}
            currency={reportCurrency}
          />
        ),
      }),
      tableAmountColumn({
        id: "cost",
        header: "Cost of goods",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.cost_minor == null ? (
            "—"
          ) : (
            <CurrencyAmount
              minor={row.original.cost_minor}
              currency={reportCurrency}
            />
          ),
      }),
      tableAmountColumn({
        id: "profit",
        header: "Gross profit",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.margin_minor == null ? (
            "—"
          ) : (
            <CurrencyAmount
              minor={row.original.margin_minor}
              currency={reportCurrency}
            />
          ),
      }),
      tableAmountColumn({
        id: "margin",
        header: "Margin",
        enableSorting: false,
        cell: ({ row }) => {
          const pct = marginPercent(row.original);
          return pct == null
            ? "—"
            : `${formatNumber(pct, {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              })}%`;
        },
      }),
    ],
    [reportCurrency],
  );

  return (
    <div className="reports-stack">
      <div className="reports-toolbar">
        <SalesRangeBar
          selection={selection}
          onPreset={setPreset}
          onCustom={setCustom}
        />
        <ExportButton
          spec={{
            route: "reports/profit-margin",
            name: "profit-margin",
            query: {
              format: "csv",
              date_from: range.date_from,
              date_to: range.date_to,
            },
          }}
        />
      </div>

      {failed ? (
        <ErrorState
          title="Could not load profit report"
          description={failed}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          {data && data.other_currency_count > 0 && (
            <InlineAlert tone="info">
              {`${formatNumber(data.other_currency_count)} ${data.other_currency_count === 1 ? "sale" : "sales"} in another currency ${data.other_currency_count === 1 ? "is" : "are"} not included in these figures.`}
            </InlineAlert>
          )}
          <SummaryStrip label="Profit summary">
            <SummaryTile
              label="Net sales"
              icon={ReceiptText}
              value={
                totals ? (
                  <MoneyText
                    minor={totals.revenue_minor}
                    currency={reportCurrency}
                  />
                ) : (
                  "—"
                )
              }
              scope="Pre-tax sales in period"
              tone="info"
              pending={query.isPending}
            />
            <SummaryTile
              label="Cost of goods"
              icon={ReceiptText}
              value={
                totals?.cost_minor != null ? (
                  <MoneyText
                    minor={totals.cost_minor}
                    currency={reportCurrency}
                  />
                ) : (
                  "—"
                )
              }
              scope="From item cost prices"
              pending={query.isPending}
            />
            <SummaryTile
              label="Gross profit"
              icon={TrendingUp}
              value={
                totals?.margin_minor != null ? (
                  <MoneyText
                    minor={totals.margin_minor}
                    currency={reportCurrency}
                  />
                ) : (
                  "—"
                )
              }
              scope="Net sales minus cost"
              tone="success"
              pending={query.isPending}
            />
            <SummaryTile
              label="Gross margin"
              icon={Percent}
              value={
                totalMarginPct != null
                  ? `${formatNumber(totalMarginPct, {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    })}%`
                  : "—"
              }
              scope="Profit / net sales"
              pending={query.isPending}
            />
          </SummaryStrip>

          {data && data.data.length === 0 ? (
            <InlineAlert tone="info">
              No sales recorded in this period.
            </InlineAlert>
          ) : (
            <div className="reports-table">
              <DataTable
                mode="client"
                label="Item profit and margin"
                data={data?.data ?? []}
                columns={columns}
                getRowId={(row) => row.key}
                loading={query.isPending}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
