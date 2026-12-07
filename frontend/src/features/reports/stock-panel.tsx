import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, Boxes, CircleDollarSign, TriangleAlert } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  CurrencyAmount,
  DataTable,
  ErrorState,
  InlineAlert,
  MoneyText,
  SummaryStrip,
  SummaryTile,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  writeTableState,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import {
  useStockCategories,
  useStockItems,
  type StockCategoryRow,
  type StockItemRow,
} from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { formatQuantity } from "../../domain/quantity";
import { ExportButton } from "../exports/public";
import { VIEW_PARAM, readStockView } from "./model";
import "./reports.css";

const PAGE_SIZE = 50;
/** Categories are listed on one page: the most the server returns in a request. Beyond it a hint says so. */
const CATEGORY_LIMIT = 200;

const dash = (
  <>
    <span aria-hidden="true">{"—"}</span>
    <span className="sr-only">Not shown</span>
  </>
);

/**
 * Stock value: what the stock on hand is worth at cost, per item or per category. Cost is hidden from some roles: then the
 * value tile and the cost and value columns are left out (never shown as zero), and the quantities remain.
 */
export function StockPanel() {
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const base = `/org/${context.orgId}`;
  const [params, setParams] = useSearchParams();
  const view = readStockView(params);
  const table = readTableState(params);
  if (!params.has("table.size")) table.pagination.pageSize = PAGE_SIZE;
  const { pageIndex, pageSize } = table.pagination;
  const items = useStockItems({ limit: pageSize, offset: pageIndex * pageSize }, view === "item");
  const categories = useStockCategories({ limit: CATEGORY_LIMIT }, view === "category");
  const query = view === "item" ? items : categories;
  const totals = query.data?.totals;
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = query.data?.currency || currency;
  // Null for a role that cannot see cost (and never for one that can).
  const valued = totals !== undefined && totals.stock_value_minor !== null;

  function setView(next: "item" | "category") {
    const updated = new URLSearchParams(params);
    if (next === "item") updated.delete(VIEW_PARAM);
    else updated.set(VIEW_PARAM, next);
    updated.delete("table.page");
    setParams(updated, { replace: true });
  }

  const itemColumns = useMemo<ColumnDef<StockItemRow>[]>(() => {
    const out: ColumnDef<StockItemRow>[] = [
      tableTextColumn({
        id: "item",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => (
          <span className="reports-item-name" title={row.original.name}>
            <Link to={`${base}/inventory/${row.original.item_id}`}>{row.original.name}</Link>
            {row.original.archived && (
              <>
                {" "}
                <Badge tone="warning">Archived</Badge>
              </>
            )}
          </span>
        ),
      }),
      tableTextColumn({
        id: "category",
        header: "Category",
        enableSorting: false,
        cell: ({ row }) => row.original.category || "Uncategorised",
      }),
      tableAmountColumn({
        id: "on_hand",
        header: "In stock",
        enableSorting: false,
        cell: ({ row }) =>
          formatQuantity(row.original.on_hand_milli, row.original.unit),
      }),
    ];
    if (valued)
      out.push(
        tableAmountColumn({
          id: "cost",
          header: "Cost each",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.unit_cost_minor === null ? (
              <>
                <span aria-hidden="true">{"—"}</span>
                <span className="sr-only">No cost price</span>
              </>
            ) : (
              <CurrencyAmount minor={row.original.unit_cost_minor} currency={reportCurrency} />
            ),
        }),
        tableAmountColumn({
          id: "value",
          header: "Value",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.value_minor === null ? dash : (
              <CurrencyAmount minor={row.original.value_minor} currency={reportCurrency} />
            ),
        }),
      );
    return out;
  }, [base, valued, reportCurrency]);

  const categoryColumns = useMemo<ColumnDef<StockCategoryRow>[]>(() => {
    const out: ColumnDef<StockCategoryRow>[] = [
      tableTextColumn({
        id: "category",
        header: "Category",
        enableSorting: false,
        cell: ({ row }) => row.original.label,
      }),
      tableAmountColumn({
        id: "items",
        header: "Items",
        enableSorting: false,
        cell: ({ row }) => formatNumber(row.original.item_count),
      }),
    ];
    if (valued)
      out.push(
        tableAmountColumn({
          id: "value",
          header: "Value",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.value_minor === null ? dash : (
              <CurrencyAmount minor={row.original.value_minor} currency={reportCurrency} />
            ),
        }),
      );
    return out;
  }, [valued, reportCurrency]);

  if (failed && !query.data)
    return (
      <ErrorState
        title="The stock report is unavailable"
        description={failed}
        onRetry={() => void query.refetch()}
      />
    );
  const pending = query.isPending || query.isPlaceholderData;
  const tiles = (valued ? 1 : 0) + 3;
  return (
    <>
      <div className="reports-filters">
        <ButtonGroup label="Show stock by">
          {(["item", "category"] as const).map((key) => (
            <Button
              key={key}
              variant="secondary"
              size="sm"
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {key === "item" ? "Item" : "Category"}
            </Button>
          ))}
        </ButtonGroup>
        <ExportButton
          spec={{
            route: "reports/stock-valuation",
            name: "stock-value",
            query: { format: "csv", group_by: view },
          }}
        />
      </div>
      <div className="reports-strip" data-tiles={String(tiles)} aria-busy={pending || undefined}>
        <SummaryStrip label="Stock totals">
          {valued && (
            <SummaryTile
              label="Stock value"
              icon={CircleDollarSign}
              tone="info"
              pending={pending}
              value={<MoneyText minor={totals?.stock_value_minor ?? 0} currency={reportCurrency} />}
              scope="At cost price, including archived items"
            />
          )}
          <SummaryTile
            label="Items in stock"
            icon={Boxes}
            tone="neutral"
            pending={pending}
            value={formatNumber(totals?.tracked_items ?? 0)}
            scope="Items you track stock for"
          />
          <SummaryTile
            label="Archived with stock"
            icon={Archive}
            tone="neutral"
            pending={pending}
            value={formatNumber(totals?.archived_items_with_stock ?? 0)}
            scope="Still on the shelf"
          />
          <SummaryTile
            label="No cost price"
            icon={TriangleAlert}
            tone={(totals?.items_without_cost ?? 0) > 0 ? "warning" : "neutral"}
            pending={pending}
            value={formatNumber(totals?.items_without_cost ?? 0)}
            scope="Left out of the value"
          />
        </SummaryStrip>
      </div>
      {valued && (totals?.items_without_cost ?? 0) > 0 && (
        <InlineAlert
          tone="warning"
          title={
            (totals?.stock_value_minor ?? 0) === 0
              ? "Stock valuation is incomplete (cost prices unset)"
              : "Stock valuation is partial"
          }
        >
          {(totals?.stock_value_minor ?? 0) === 0
            ? `${formatNumber(totals?.items_without_cost ?? 0)} tracked ${(totals?.items_without_cost ?? 0) === 1 ? "item has" : "items have"} no unit cost set, so total stock value shows zero. Set cost prices in Price Book to value your stock.`
            : `${formatNumber(totals?.items_without_cost ?? 0)} tracked ${(totals?.items_without_cost ?? 0) === 1 ? "item has" : "items have"} no unit cost set and ${(totals?.items_without_cost ?? 0) === 1 ? "is" : "are"} excluded from the total valuation.`}
        </InlineAlert>
      )}
      {(totals?.negative_count ?? 0) > 0 && (
        <InlineAlert tone="error" title="Negative stock detected">
          {`${formatNumber(totals?.negative_count ?? 0)} tracked ${(totals?.negative_count ?? 0) === 1 ? "item shows" : "items show"} negative stock on hand (counter sales exceeded recorded stock). Review receipts or record stock adjustments in Inventory.`}
        </InlineAlert>
      )}
      <div className="reports-table">
        {view === "item" ? (
          <DataTable
            mode="server"
            variant="embedded"
            label="Stock value by item"
            itemLabel={["item", "items"]}
            data={items.data?.data ?? []}
            rowCount={items.data?.total ?? 0}
            columns={itemColumns}
            getRowId={(row) => String(row.item_id)}
            loading={items.isPending || items.isPlaceholderData}
            error={items.isError ? safeMessage(items.error) : undefined}
            onRetry={() => void items.refetch()}
            state={table}
            onStateChange={(state) =>
              setParams((current) => writeTableState(current, state), { replace: true })
            }
            emptyTitle="No stock yet"
            emptyDescription="Items you track stock for appear here with what is on hand."
          />
        ) : (
          <DataTable
            mode="client"
            variant="embedded"
            label="Stock value by category"
            itemLabel={["category", "categories"]}
            data={categories.data?.data ?? []}
            columns={categoryColumns}
            getRowId={(row) => row.key || "none"}
            pageSize={CATEGORY_LIMIT}
            loading={categories.isPending || categories.isPlaceholderData}
            error={categories.isError ? safeMessage(categories.error) : undefined}
            onRetry={() => void categories.refetch()}
            emptyTitle="No stock yet"
            emptyDescription="Items you track stock for appear here with what is on hand."
          />
        )}
        {view === "category" &&
          categories.data &&
          categories.data.total > categories.data.data.length && (
            <p className="reports-note">
              {`Showing the first ${formatNumber(categories.data.data.length)} of ${formatNumber(categories.data.total)} categories.`}
            </p>
          )}
      </div>
    </>
  );
}
