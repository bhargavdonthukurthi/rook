import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Banknote,
  Boxes,
  History,
  PackageMinus,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import {
  buttonVariants,
  DataTable,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  readTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useItemCategories, useItems } from "../../api/items";
import { useStockSummary, type StockItem } from "../../api/stock";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { formatQuantity } from "../../domain/quantity";
import { stockStatus, stockValueMinor } from "../../domain/stock";
import { AdjustStockDialog } from "./adjust-stock-dialog";
import { useUrlFilters } from "./url-filters";

const FILTER_KEYS = ["stock", "category"] as const;
const STOCK_FILTERS = ["low", "negative"] as const;
type StockFilter = (typeof STOCK_FILTERS)[number];
const stockFilterLabels: Record<StockFilter, string> = {
  low: "Low stock",
  negative: "Negative stock",
};

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">Not set</span>
    </>
  );
}

export default function StockPage() {
  const { context, role, organization } = useWorkspace();
  const filters = useUrlFilters(FILTER_KEYS);
  const { params, values } = filters;
  const [adjusting, setAdjusting] = useState<StockItem | null>(null);
  const base = `/org/${context.orgId}`;
  const canEdit = role !== "viewer";
  const stock: StockFilter | "" = (STOCK_FILTERS as readonly string[]).includes(
    values.stock,
  )
    ? (values.stock as StockFilter)
    : "";
  const category = values.category;
  const tableState = readTableState(params);
  const { pageIndex, pageSize } = tableState.pagination;
  const query = useItems({
    q: tableState.globalFilter.trim() || undefined,
    category: category || undefined,
    trackStock: true,
    stock: stock || undefined,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const summary = useStockSummary();
  const categories = useItemCategories();
  const rows = useMemo(() => query.data?.data ?? [], [query.data]);
  const isFiltered = stock !== "" || category !== "";
  const searching = tableState.globalFilter.trim() !== "";

  const columns = useMemo<ColumnDef<StockItem>[]>(
    () => [
      {
        id: "name",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => (
          <Link to={`${base}/inventory/${row.original.id}`}>
            {row.original.name}
          </Link>
        ),
      },
      {
        id: "sku",
        header: "SKU",
        enableSorting: false,
        cell: ({ row }) => row.original.sku || <Unset />,
      },
      {
        id: "unit",
        header: "Unit",
        enableSorting: false,
        cell: ({ row }) => row.original.unit || <Unset />,
      },
      {
        id: "on_hand",
        header: "On hand",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.stock_on_hand_milli == null ? (
            <Unset />
          ) : (
            formatQuantity(row.original.stock_on_hand_milli)
          ),
      },
      {
        id: "reorder",
        header: "Reorder level",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.reorder_level_milli == null ? (
            <Unset />
          ) : (
            formatQuantity(row.original.reorder_level_milli)
          ),
      },
      {
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.stock_on_hand_milli == null ? (
            <Unset />
          ) : (
            <StatusBadge
              domain="stock"
              value={stockStatus(
                row.original.stock_on_hand_milli,
                row.original.reorder_level_milli,
              )}
            />
          ),
      },
      {
        id: "value",
        header: "Value",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => {
          const value =
            row.original.stock_on_hand_milli == null
              ? null
              : stockValueMinor(
                  row.original.stock_on_hand_milli,
                  row.original.cost_price_minor,
                );
          return value === null ? (
            <Unset />
          ) : (
            <MoneyText minor={value} currency={organization.currency} />
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { align: "right" },
        cell: ({ row }) => {
          const item = row.original;
          const href = `${base}/inventory/${item.id}`;
          const history: RowActionItem = {
            label: "View movements",
            icon: <History />,
            href,
          };
          return (
            <RowActions
              subject={item.name}
              primary={
                canEdit
                  ? {
                      label: "Adjust stock",
                      icon: <SlidersHorizontal />,
                      onSelect: () => setAdjusting(item),
                    }
                  : {
                      label: "View movements",
                      icon: <History />,
                      href,
                    }
              }
              items={canEdit ? [history] : []}
            />
          );
        },
      },
    ],
    [base, canEdit, organization.currency],
  );

  const chips: FilterChip[] = [
    ...(stock
      ? [
          {
            id: "stock",
            label: `Stock: ${stockFilterLabels[stock]}`,
            onRemove: () => filters.change({ stock: "" }),
          },
        ]
      : []),
    ...(category
      ? [
          {
            id: "category",
            label: `Category: ${category}`,
            onRemove: () => filters.change({ category: "" }),
          },
        ]
      : []),
  ];
  const categoryOptions = useMemo(() => {
    const names = [...(categories.data ?? [])];
    if (category && !names.includes(category)) names.push(category);
    return names;
  }, [categories.data, category]);

  const summaryData = summary.data;
  const priceBook = (
    <Link
      to={`${base}/price_book`}
      className={buttonVariants({ variant: "secondary" })}
    >
      Open price book
    </Link>
  );

  return (
    <ListPage
      title="Inventory"
      description="Stock on hand for the items you track, with reorder alerts and a movement history per item."
      metrics={
        <SummaryStrip label="Stock summary">
          <SummaryTile
            label="Tracked items"
            icon={Boxes}
            tone="info"
            pending={summary.isPending}
            value={summaryData ? summaryData.tracked_items : "Unavailable"}
            scope="Items with stock tracking on"
          />
          <SummaryTile
            label="Low stock"
            icon={TriangleAlert}
            tone={
              summaryData && summaryData.low_stock_count > 0
                ? "warning"
                : "neutral"
            }
            pending={summary.isPending}
            value={summaryData ? summaryData.low_stock_count : "Unavailable"}
            scope="At or below the reorder level"
          />
          <SummaryTile
            label="Negative stock"
            icon={PackageMinus}
            tone={
              summaryData && summaryData.negative_count > 0
                ? "danger"
                : "neutral"
            }
            pending={summary.isPending}
            value={summaryData ? summaryData.negative_count : "Unavailable"}
            scope="Sold or removed more than recorded"
          />
          <SummaryTile
            label="Stock value"
            icon={Banknote}
            tone="success"
            pending={summary.isPending}
            value={
              summaryData ? (
                <MoneyText
                  minor={summaryData.stock_value_minor}
                  currency={organization.currency}
                />
              ) : (
                "Unavailable"
              )
            }
            scope="On hand at cost price"
          />
        </SummaryStrip>
      }
      filters={
        <ListHeader
          icon={<Boxes />}
          objectLabel="Inventory"
          title="Tracked items"
          chips={chips}
          onClearChips={filters.clear}
        />
      }
    >
      <DataTable
        mode="server"
        label="Stock"
        itemLabel={["item", "items"]}
        data={rows}
        columns={columns}
        getRowId={(row) => String(row.id)}
        rowCount={query.data?.total ?? 0}
        state={tableState}
        onStateChange={filters.writeState}
        filters={
          <>
            <FilterField label="Stock level">
              <Select
                value={stock}
                onChange={(event) =>
                  filters.change({ stock: event.target.value })
                }
              >
                <option value="">All levels</option>
                {STOCK_FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {stockFilterLabels[value]}
                  </option>
                ))}
              </Select>
            </FilterField>
            {categoryOptions.length > 0 && (
              <FilterField label="Category">
                <Select
                  value={category}
                  onChange={(event) =>
                    filters.change({ category: event.target.value })
                  }
                >
                  <option value="">All categories</option>
                  {categoryOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </FilterField>
            )}
          </>
        }
        isFiltered={isFiltered || searching}
        onResetFilters={filters.clear}
        resultCount
        emptyTitle="No stock-tracked items yet"
        emptyDescription="Turn on Track stock for an item in the price book and it will appear here. Then record its opening stock to start counting."
        emptyAction={priceBook}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {adjusting && (
        <AdjustStockDialog item={adjusting} close={() => setAdjusting(null)} />
      )}
    </ListPage>
  );
}
