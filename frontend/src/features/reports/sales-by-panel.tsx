import { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Landmark, Percent, ReceiptText } from "lucide-react";
import {
  Button,
  ButtonGroup,
  CurrencyAmount,
  DataTable,
  ErrorState,
  InlineAlert,
  MoneyText,
  RelatedList,
  SkeletonCard,
  SummaryStrip,
  SummaryTile,
  tableAmountColumn,
  tableTextColumn,
  type RelatedListState,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import {
  salesByGroups,
  useSalesByReport,
  type SalesByGroup,
  type SalesByRow,
} from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { quantityLabel } from "../customer-accounts/public";
import { ExportButton } from "../exports/public";
import { SalesRangeBar } from "../sales/public";
import { BY_PARAM, groupColumn, groupLabels, readGroup } from "./model";
import { useReportRange } from "./use-report-range";
import "./reports.css";

// Chart code stays out of the main bundle (AGENTS.md rule 16).
const ReportsChart = lazy(() => import("./reports-chart"));

const ROWS = 50;

const methodText = (row: SalesByRow) =>
  row.key === "credit" ? "On credit" : row.label;

/** Sales for a period grouped by item, customer, category, day or payment method. */
export function SalesByPanel() {
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const base = `/org/${context.orgId}`;
  const { params, setParams, selection, reversed, range, setPreset, setCustom } = useReportRange();
  const group = readGroup(params);
  const query = useSalesByReport({ group_by: group, ...range, limit: ROWS }, !reversed);
  const data = reversed ? undefined : query.data;
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = data?.currency || currency;

  function setGroup(next: SalesByGroup) {
    const updated = new URLSearchParams(params);
    if (next === "item") updated.delete(BY_PARAM);
    else updated.set(BY_PARAM, next);
    setParams(updated, { replace: true });
  }

  const totals = data?.totals;
  const showTax = (totals?.tax_minor ?? 0) > 0;
  const showMargin = totals?.margin_minor !== null && totals?.margin_minor !== undefined;
  const items = group === "item";

  const columns = useMemo<ColumnDef<SalesByRow>[]>(() => {
    const out: ColumnDef<SalesByRow>[] = [
      tableTextColumn({
        id: "label",
        header: groupColumn[group],
        enableSorting: false,
        cell: ({ row }) =>
          group === "customer" ? (
            <Link
              to={`${base}/customer_accounts/${row.original.key}`}
              title={row.original.label || undefined}
            >
              {row.original.label || `Customer ${row.original.key}`}
            </Link>
          ) : (
            <span title={row.original.label}>
              {group === "method" ? methodText(row.original) : row.original.label}
            </span>
          ),
      }),
      tableAmountColumn({
        id: "count",
        header: "Sales",
        enableSorting: false,
        cell: ({ row }) => formatNumber(row.original.count),
      }),
    ];
    if (items)
      out.push(
        tableAmountColumn({
          id: "quantity",
          header: "Quantity",
          enableSorting: false,
          cell: ({ row }) => quantityLabel(row.original.quantity ?? 0),
        }),
      );
    out.push(
      tableAmountColumn({
        id: "revenue",
        header: showTax ? "Sales before tax" : "Sales",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount minor={row.original.revenue_minor} currency={reportCurrency} />
        ),
      }),
    );
    if (showTax)
      out.push(
        tableAmountColumn({
          id: "tax",
          header: "Tax",
          enableSorting: false,
          cell: ({ row }) => (
            <CurrencyAmount minor={row.original.tax_minor} currency={reportCurrency} />
          ),
        }),
      );
    if (showMargin)
      out.push(
        tableAmountColumn({
          id: "margin",
          header: "Margin (estimate)",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.margin_minor === null ? (
              <>
                <span aria-hidden="true">{"—"}</span>
                <span className="sr-only">Cost not known</span>
              </>
            ) : (
              <CurrencyAmount minor={row.original.margin_minor} currency={reportCurrency} />
            ),
        }),
      );
    out.push(
      tableAmountColumn({
        id: "share",
        header: "Share",
        enableSorting: false,
        cell: ({ row }) =>
          `${formatNumber(row.original.share_percent, { maximumFractionDigits: 1 })}%`,
      }),
    );
    return out;
  }, [group, items, showTax, showMargin, base, reportCurrency]);

  if (failed && !data)
    return (
      <>
        <SalesRangeBar selection={selection} onPreset={setPreset} onCustom={setCustom} />
        <ErrorState
          title="This report is unavailable"
          description={failed}
          onRetry={() => void query.refetch()}
        />
      </>
    );
  const pending = !reversed && (query.isPending || query.isPlaceholderData);
  const rows = data?.data ?? [];
  const chartState: RelatedListState = pending
    ? "loading"
    : rows.length === 0 || rows.every((row) => row.revenue_minor === 0)
      ? "empty"
      : "ready";
  const tiles = 1 + (showTax ? 1 : 0) + (showMargin ? 1 : 0);
  return (
    <>
      <div className="reports-filters">
        <SalesRangeBar selection={selection} onPreset={setPreset} onCustom={setCustom} />
        <ButtonGroup label="Group sales by">
          {salesByGroups.map((key) => (
            <Button
              key={key}
              variant="secondary"
              size="sm"
              aria-pressed={group === key}
              onClick={() => setGroup(key)}
            >
              {groupLabels[key]}
            </Button>
          ))}
        </ButtonGroup>
        <ExportButton
          disabled={reversed}
          spec={{
            route: "reports/sales-by",
            name: `sales-by-${group}`,
            query: { format: "csv", group_by: group, ...range },
          }}
        />
      </div>
      <div className="reports-strip" data-tiles={String(Math.max(3, tiles))} aria-busy={pending || undefined}>
        <SummaryStrip label="Sales totals">
          <SummaryTile
            label="Sales"
            icon={ReceiptText}
            tone="info"
            pending={pending}
            value={<MoneyText minor={totals?.revenue_minor ?? 0} currency={reportCurrency} />}
            scope={
              totals
                ? `${formatNumber(totals.count)} ${totals.count === 1 ? "sale" : "sales"}${showTax ? ", before tax" : ""}`
                : ""
            }
          />
          {showTax && (
            <SummaryTile
              label="Tax charged"
              icon={Landmark}
              tone="neutral"
              pending={pending}
              value={<MoneyText minor={totals?.tax_minor ?? 0} currency={reportCurrency} />}
              scope="On these sales"
            />
          )}
          {showMargin && (
            <SummaryTile
              label="Margin (estimate)"
              icon={Percent}
              tone="warning"
              pending={pending}
              value={<MoneyText minor={totals?.margin_minor ?? 0} currency={reportCurrency} />}
              scope="Items with a known cost price"
            />
          )}
        </SummaryStrip>
      </div>
      {data && data.other_currency_count > 0 && (
        <InlineAlert tone="info">
          {`${formatNumber(data.other_currency_count)} ${data.other_currency_count === 1 ? "sale" : "sales"} in another currency ${data.other_currency_count === 1 ? "is" : "are"} not included in these figures.`}
        </InlineAlert>
      )}
      <RelatedList
        title={`Sales by ${groupLabels[group].toLowerCase()}`}
        state={chartState}
        emptyText="No sales in this period yet."
        errorText={failed}
        onRetry={() => void query.refetch()}
      >
        <Suspense fallback={<SkeletonCard lines={4} label="Loading chart" />}>
          <ReportsChart
            rows={rows}
            currency={reportCurrency}
            by={group === "day" ? "day" : "other"}
            label={`Sales by ${groupLabels[group].toLowerCase()}`}
          />
        </Suspense>
      </RelatedList>
      <div className="reports-table">
        <DataTable
          mode="client"
          variant="embedded"
          label={`Sales by ${groupLabels[group].toLowerCase()}`}
          itemLabel={["row", "rows"]}
          data={rows}
          columns={columns}
          getRowId={(row) => row.key || "none"}
          pageSize={ROWS}
          loading={pending}
          emptyTitle="No sales in this period"
          emptyDescription="Sales appear here once they are recorded."
        />
      </div>
      {data && data.total > rows.length && (
        <p className="reports-note">
          {`Showing the biggest ${formatNumber(rows.length)} of ${formatNumber(data.total)}. The totals above include all of them; the export has every row.`}
        </p>
      )}
      {showMargin && (
        <p className="reports-note">
          Margin is an estimate: it uses each item&apos;s current cost price, not the
          cost when it was sold, and leaves out items without a cost.
        </p>
      )}
    </>
  );
}
