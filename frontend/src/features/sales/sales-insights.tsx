import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  ButtonGroup,
  DataTable,
  MoneyText,
  RelatedList,
  SkeletonCard,
  useTabParam,
  type RelatedListState,
} from "../../design-system";
import type { SalesSummary, TopItem } from "../../api/sales";
import { formatNumber } from "../../domain/number-format";
import { formatTaxRate } from "../../domain/sales-tax";
import { methodLabel, quantityLabel } from "../customer-accounts/public";
import { rangeNoun, type RangeKey } from "./model";
import { showsTax } from "./sales-summary";
import "./sales.css";

// Chart code stays out of the main bundle (AGENTS.md rule 16).
const SalesChart = lazy(() => import("./sales-chart"));

const itemOrders = ["revenue", "quantity"] as const;
const itemOrderLabels: Record<(typeof itemOrders)[number], string> = {
  revenue: "By revenue",
  quantity: "By quantity",
};
const ORDER_PARAM = "items";

type Customer = SalesSummary["top_customers"][number];
type Method = SalesSummary["by_method"][number];
type TaxRate = NonNullable<SalesSummary["by_tax_rate"]>[number];

function itemColumns(currency: string): ColumnDef<TopItem>[] {
  return [
    {
      id: "name",
      header: "Item",
      enableSorting: false,
      cell: ({ row }) => (
        <span title={row.original.name}>{row.original.name}</span>
      ),
    },
    {
      id: "quantity",
      header: "Quantity",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => quantityLabel(row.original.quantity),
    },
    {
      id: "revenue",
      header: "Revenue",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.revenue_minor} currency={currency} />
      ),
    },
  ];
}

function customerColumns(
  base: string,
  currency: string,
): ColumnDef<Customer>[] {
  return [
    {
      id: "name",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <Link
          to={`${base}/customer_accounts/${row.original.client_id}`}
          title={row.original.name || undefined}
        >
          {row.original.name || `Customer ${row.original.client_id}`}
        </Link>
      ),
    },
    {
      id: "count",
      header: "Sales",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => formatNumber(row.original.sales_count),
    },
    {
      id: "total",
      header: "Total",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText
          minor={row.original.sales_total_minor}
          currency={currency}
        />
      ),
    },
  ];
}

function methodColumns(currency: string): ColumnDef<Method>[] {
  return [
    {
      id: "method",
      header: "Method",
      enableSorting: false,
      cell: ({ row }) => methodLabel(row.original.method),
    },
    {
      id: "count",
      header: "Payments",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => formatNumber(row.original.count),
    },
    {
      id: "total",
      header: "Amount",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.total_minor} currency={currency} />
      ),
    },
  ];
}

function taxColumns(currency: string): ColumnDef<TaxRate>[] {
  return [
    {
      id: "rate",
      header: "Rate",
      enableSorting: false,
      cell: ({ row }) => formatTaxRate(row.original.rate),
    },
    {
      id: "taxable",
      header: "Taxable amount",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.taxable_minor} currency={currency} />
      ),
    },
    {
      id: "tax",
      header: "Tax",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.tax_minor} currency={currency} />
      ),
    },
  ];
}

/**
 * The panels under the KPI strip: sales by day, top items, top customers and money received by method. They all read the
 * one summary request, so a failure shows a retry in every panel and a slow response a loading state in every panel.
 * Each panel has its own empty state.
 */
export function SalesInsights({
  summary,
  currency,
  base,
  range,
  pending,
  failed,
  onRetry,
  taxEnabled = false,
}: {
  summary?: SalesSummary;
  currency: string;
  /** `/org/{id}`: links to customer statements. */
  base: string;
  range: RangeKey;
  pending: boolean;
  failed?: string;
  onRetry: () => void;
  /** The organization charges sales tax: a "Tax by rate" panel is shown. */
  taxEnabled?: boolean;
}) {
  const [order, setOrder] = useTabParam(itemOrders, "revenue", ORDER_PARAM);
  const stateOf = (empty: boolean): RelatedListState =>
    failed && !summary
      ? "error"
      : pending && !summary
        ? "loading"
        : empty
          ? "empty"
          : "ready";
  const items = summary?.top_items[
    order === "revenue" ? "by_revenue" : "by_quantity"
  ];
  const noun = rangeNoun(range);
  const common = {
    errorText: failed ?? "Could not load this panel.",
    onRetry,
  };
  return (
    <div className="sales-main-grid">
      <RelatedList
        {...common}
        title="Sales by day"
        state={stateOf(
          !summary || summary.by_day.every((day) => day.total_minor === 0),
        )}
        emptyText="No sales in this period yet."
      >
        <div className="sales-chart-slot" aria-busy={pending || undefined}>
          {summary && (
            <Suspense
              fallback={<SkeletonCard lines={4} label="Loading chart" />}
            >
              <SalesChart
                days={summary.by_day}
                currency={currency}
                label={`Sales by day, ${noun}`}
              />
            </Suspense>
          )}
        </div>
      </RelatedList>
      <div className="sales-cards-grid">
        <RelatedList
          {...common}
          title="Top items"
          state={stateOf(!items || items.length === 0)}
          emptyText="No items sold in this period. Sales entered as a total only are not listed here."
          flush
        >
          <div className="sales-panel-toggle">
            <ButtonGroup label="Order top items">
              {itemOrders.map((key) => (
                <Button
                  key={key}
                  variant="secondary"
                  size="sm"
                  aria-pressed={order === key}
                  onClick={() => setOrder(key)}
                >
                  {itemOrderLabels[key]}
                </Button>
              ))}
            </ButtonGroup>
          </div>
          <DataTable
            mode="client"
            variant="embedded"
            label="Top items"
            data={items ?? []}
            columns={itemColumns(currency)}
            getRowId={(item) => `${item.item_id ?? "name"}:${item.name}`}
          />
        </RelatedList>
        <RelatedList
          {...common}
          title="Top customers"
          state={stateOf(!summary || summary.top_customers.length === 0)}
          emptyText="No customers bought anything in this period."
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Top customers"
            data={summary?.top_customers ?? []}
            columns={customerColumns(base, currency)}
            getRowId={(customer) => String(customer.client_id)}
          />
        </RelatedList>
        <RelatedList
          {...common}
          title="Money received by method"
          state={stateOf(!summary || summary.by_method.length === 0)}
          emptyText="No money was taken when sales were recorded in this period."
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Money received by method"
            data={summary?.by_method ?? []}
            columns={methodColumns(currency)}
            getRowId={(method) => method.method}
          />
          <p className="sales-note sales-panel-note">
            Money taken when a sale was recorded. Payments received later are
            on the customer&apos;s statement.
          </p>
        </RelatedList>
        {showsTax(summary, taxEnabled) && (
          <RelatedList
            {...common}
            title="Tax by rate"
            state={stateOf(!summary || (summary.by_tax_rate ?? []).length === 0)}
            emptyText="No tax was charged in this period."
            flush
          >
            <DataTable
              mode="client"
              variant="embedded"
              label="Tax by rate"
              data={summary?.by_tax_rate ?? []}
              columns={taxColumns(currency)}
              getRowId={(row) => String(row.rate)}
            />
          </RelatedList>
        )}
      </div>
    </div>
  );
}
