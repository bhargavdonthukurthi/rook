import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Banknote,
  Boxes,
  History,
  PackageMinus,
  PackagePlus,
  Plus,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import {
  Button,
  ButtonGroup,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  ErrorState,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { useItemCategories, useItems } from "../../api/items";
import { useStockSummary, type StockItem } from "../../api/stock";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { can, canEditRecords, canSeeCost } from "../../auth/permissions";
import { formatQuantity } from "../../domain/quantity";
import { stockStatus, stockValueMinor } from "../../domain/stock";
import { AdjustStockDialog } from "./adjust-stock-dialog";
import { useUrlFilters } from "./url-filters";
import { ExportButton } from "../exports/public";

const FILTER_KEYS = ["stock", "category", "view"] as const;
const STOCK_FILTERS = ["low", "negative"] as const;
type StockFilter = (typeof STOCK_FILTERS)[number];
/** `view=untracked` lists the price-book items whose stock is not tracked yet, so shops can start tracking them. */
const UNTRACKED_VIEW = "untracked";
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
  const [params] = useSearchParams();
  return params.get("section") === "report" ? <StockReport /> : <StockRecords />;
}

function StockRecords() {
  const { context, role, organization, modules } = useWorkspace();
  const filters = useUrlFilters(FILTER_KEYS);
  const { params, values } = filters;
  // `item: null` is the header "Add stock" (the person picks the item inside the dialog).
  const [dialog, setDialog] = useState<{ item: StockItem | null } | null>(null);
  const base = `/org/${context.orgId}`;
  const canEdit = canEditRecords(role);
  const canRecord = can(role, "recordStockMovement");
  // A cashier and a viewer get no cost, so no stock value either (the server sends null).
  const seeCost = canSeeCost(role);
  const untrackedView = values.view === UNTRACKED_VIEW;
  const stock: StockFilter | "" =
    !untrackedView && (STOCK_FILTERS as readonly string[]).includes(values.stock)
      ? (values.stock as StockFilter)
      : "";
  const category = values.category;
  const tableState = readTableState(params);
  const { pageIndex, pageSize } = tableState.pagination;
  const query = useItems({
    q: tableState.globalFilter.trim() || undefined,
    category: category || undefined,
    trackStock: !untrackedView,
    stock: stock || undefined,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const summary = useStockSummary(modules.includes("suppliers"));
  // Only the count is needed here; the untracked view runs its own paged query above.
  const untracked = useItems({ trackStock: false, limit: 1, offset: 0 });
  const untrackedCount = untracked.data?.total;
  const categories = useItemCategories();
  const rows = useMemo(() => query.data?.data ?? [], [query.data]);
  const isFiltered = stock !== "" || category !== "";
  const searching = tableState.globalFilter.trim() !== "";

  const columns = useMemo<ColumnDef<StockItem>[]>(() => {
    const all: ColumnDef<StockItem>[] = [
      tableTextColumn({
        id: "name",
        enableHiding: false,
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => (
          <Link to={`${base}/inventory/${row.original.id}`}>
            {row.original.name}
          </Link>
        ),
      }),
      tableTokenColumn({
        id: "sku",
        header: "SKU",
        enableSorting: false,
        cell: ({ row }) => row.original.sku || <Unset />,
      }),
      tableTokenColumn({
        id: "unit",
        header: "Unit",
        enableSorting: false,
        cell: ({ row }) => row.original.unit || <Unset />,
      }),
      tableAmountColumn({
        id: "on_hand",
        header: "On hand",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.stock_on_hand_milli == null ? (
            <Unset />
          ) : (
            formatQuantity(row.original.stock_on_hand_milli)
          ),
      }),
      tableAmountColumn({
        id: "reorder",
        header: "Reorder level",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.reorder_level_milli == null ? (
            <Unset />
          ) : (
            formatQuantity(row.original.reorder_level_milli)
          ),
      }),
      tableTokenColumn({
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
      }),
      tableAmountColumn({
        id: "value",
        header: "Value",
        enableSorting: false,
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
            <CurrencyAmount minor={value} currency={organization.currency} />
          );
        },
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const item = row.original;
            const href = `${base}/inventory/${item.id}`;
            if (!item.track_stock)
              return canEdit ? (
                <RowActions
                  subject={item.name}
                  primary={{
                    label: "Track stock",
                    icon: <PackagePlus />,
                    onSelect: () => setDialog({ item }),
                  }}
                />
              ) : null;
            const history: RowActionItem = {
              label: "View movements",
              icon: <History />,
              href,
            };
            return (
              <RowActions
                subject={item.name}
                primary={
                  canRecord
                    ? {
                        label: "Adjust stock",
                        icon: <SlidersHorizontal />,
                        onSelect: () => setDialog({ item }),
                      }
                    : {
                        label: "View movements",
                        icon: <History />,
                        href,
                      }
                }
                items={canRecord ? [history] : []}
              />
            );
          },
        },
        "actions-inline",
      ),
    ];
    // Items without tracking have no on-hand, reorder level, status or value yet.
    const shown = seeCost ? all : all.filter((column) => column.id !== "value");
    return untrackedView
      ? shown.filter((column) =>
          ["name", "sku", "unit", "actions"].includes(column.id ?? ""),
        )
      : shown;
  }, [base, canEdit, canRecord, seeCost, organization.currency, untrackedView]);

  const chips: FilterChip[] = [
    ...(untrackedView
      ? [
          {
            id: "view",
            label: "Not tracked yet",
            onRemove: () => filters.change({ view: "" }),
          },
        ]
      : []),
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
      operational
      title="Inventory"
      description={`Stock on hand for the items you track, with reorder alerts and a movement history per item.${canRecord ? "" : " You can view stock but not change it."}`}
      actions={
        <>
          <ModuleReportLink />
          {!untrackedView && (
            <ExportButton
              spec={{
                route: "stock/export",
                name: "stock",
                query: {
                  q: tableState.globalFilter.trim(),
                  category,
                  stock,
                },
              }}
            />
          )}
          {canRecord ? (
            <Button onClick={() => setDialog({ item: null })}>
              <Plus aria-hidden="true" />
              Add stock
            </Button>
          ) : undefined}
        </>
      }
      filters={
        <ListHeader
          icon={<Boxes />}
          objectLabel="Inventory"
          title={untrackedView ? "Items not tracked yet" : "Tracked items"}
          primaryAction={
            modules.includes("suppliers") &&
            (summaryData?.low_stock_count ?? 0) > 0 ? (
              <Link className={buttonVariants({ variant: "secondary" })} to={`${base}/suppliers`}>
                Reorder low stock
              </Link>
            ) : undefined
          }
          actions={
            untrackedCount === undefined ||
            (untrackedCount === 0 && !untrackedView) ? undefined : (
              <ButtonGroup label="Items to show">
                <Button
                  variant="secondary"
                  aria-pressed={!untrackedView}
                  onClick={() => filters.change({ view: "" })}
                >
                  Tracked items
                </Button>
                <Button
                  variant="secondary"
                  aria-pressed={untrackedView}
                  onClick={() => filters.change({ view: UNTRACKED_VIEW })}
                >
                  Not tracked yet ({untrackedCount})
                </Button>
              </ButtonGroup>
            )
          }
          chips={chips}
          onClearChips={filters.clear}
        />
      }
    >
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "inventory" }}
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
            {!untrackedView && (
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
            )}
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
        emptyTitle={
          untrackedView
            ? "Every item is already tracked"
            : "No stock-tracked items yet"
        }
        emptyDescription={
          untrackedView
            ? "All the items in your price book have their stock tracked."
            : canEdit
              ? "Add stock for an item in your price book and it starts being tracked."
              : "Items appear here once someone on your team starts tracking their stock."
        }
        emptyAction={
          canEdit && !untrackedView ? (
            <Button onClick={() => setDialog({ item: null })}>
              <Plus aria-hidden="true" />
              Add stock
            </Button>
          ) : (
            priceBook
          )
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {dialog && (
        <AdjustStockDialog item={dialog.item} close={() => setDialog(null)} />
      )}
    </ListPage>
  );
}

function StockReport() {
  const { organization, role } = useWorkspace();
  const summary = useStockSummary();
  const [params, setParams] = useSearchParams();
  const stock = params.get("view") === UNTRACKED_VIEW ? null : params.get("stock");
  function toggleStock(level: StockFilter) {
    const updated = new URLSearchParams(params);
    updated.delete("section");
    updated.delete("view");
    updated.delete("table.page");
    if (stock === level) updated.delete("stock");
    else updated.set("stock", level);
    setParams(updated);
  }
  const data = summary.data;
  return (
    <ModuleReportPage title="Inventory report">
      {summary.isError ? (
        <ErrorState description={safeMessage(summary.error)} onRetry={() => void summary.refetch()} />
      ) : (
        <SummaryStrip label="Stock summary">
          <SummaryTile label="Tracked items" icon={Boxes} tone="info"
            pending={summary.isPending} value={data?.tracked_items ?? "Unavailable"}
            scope="Items with stock tracking on" />
          <SummaryTile label="Low stock" icon={TriangleAlert}
            tone={data && data.low_stock_count > 0 ? "warning" : "neutral"}
            pending={summary.isPending} value={data?.low_stock_count ?? "Unavailable"}
            scope="At or below the reorder level" pressed={stock === "low"}
            onSelect={() => toggleStock("low")} selectLabel="Show only low stock items" />
          <SummaryTile label="Negative stock" icon={PackageMinus}
            tone={data && data.negative_count > 0 ? "danger" : "neutral"}
            pending={summary.isPending} value={data?.negative_count ?? "Unavailable"}
            scope="Sold or removed more than recorded" pressed={stock === "negative"}
            onSelect={() => toggleStock("negative")} selectLabel="Show only negative stock items" />
          {canSeeCost(role) && data?.stock_value_minor !== null && (
            <SummaryTile label="Stock value" icon={Banknote} tone="success"
              pending={summary.isPending}
              value={data?.stock_value_minor != null
                ? <MoneyText minor={data.stock_value_minor} currency={organization.currency} />
                : "Unavailable"}
              scope="On hand at cost price" />
          )}
        </SummaryStrip>
      )}
    </ModuleReportPage>
  );
}
