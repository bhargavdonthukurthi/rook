import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Archive,
  ArchiveRestore,
  Boxes,
  ListOrdered,
  Pencil,
  Plus,
  Printer,
  Tags,
  TriangleAlert,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  ErrorState,
  FilterField,
  ListHeader,
  RowActions,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { ApiError, safeMessage } from "../../api/errors";
import {
  itemsApi,
  useItemCategories,
  useItems,
  type Item,
} from "../../api/items";
import { usePriceLists } from "../../api/price-lists";
import { useResourceAction } from "../../api/resource-hooks";
import { useStockSummary } from "../../api/stock";
import { useAuth } from "../../auth/provider";
import { can, canEditRecords, canManage, canSeeCost } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { formatNumber } from "../../domain/number-format";
import { formatQuantity } from "../../domain/quantity";
import { stockStatus } from "../../domain/stock";
import { BarcodeLabelsDialog } from "./barcode-labels-dialog";
import { ItemDialog } from "./item-dialog";
import { EditItemPriceDialog } from "./item-price-dialog";
import { PriceBookTabs } from "./price-book-tabs";
import { useDebounced } from "./use-debounced";
import { ExportButton } from "../exports/public";

const ItemImportDialog = lazy(() =>
  import("./item-import-dialog").then((module) => ({
    default: module.ItemImportDialog,
  })),
);

const CATEGORY_PARAM = "category";
const ARCHIVED_PARAM = "archived";
const TYPE_PARAM = "type";
/** How long typing must pause before the search request is sent. */
const SEARCH_DELAY_MS = 300;

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">Not set</span>
    </>
  );
}

export default function ItemsPage() {
  const [params] = useSearchParams();
  return params.get("section") === "report" ? <ItemsReport /> : <ItemRecords />;
}

function ItemRecords() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const currency = organization.currency;
  const canEdit = canEditRecords(role);
  const canEditPriceOnly = !canEdit && can(role, "editItemPrice");
  const manager = canManage(role);
  const seeCost = canSeeCost(role);
  const showStock = modules.includes("inventory");
  const toast = useOptionalToast();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  useNewDeepLink(() => setEditing("new"));
  const [editingPrice, setEditingPrice] = useState<Item | null>(null);
  const [importing, setImporting] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const [archiving, setArchiving] = useState<Item | null>(null);
  const failure = useRef("");
  const action = useResourceAction((error) => {
    // A 409 on delete names its reason (stock history, or used on sales or invoices); the generic conflict text gets the
    // stock-history wording.
    failure.current =
      error instanceof ApiError &&
      error.status === 409 &&
      error.message === new ApiError(409).message
        ? "This item has stock history and cannot be deleted. Archive it instead."
        : safeMessage(error);
  });

  const table = readTableState(params);
  const category = params.get(CATEGORY_PARAM) ?? "";
  const archived = params.get(ARCHIVED_PARAM) === "true";
  const rawType = params.get(TYPE_PARAM);
  const itemType: "" | "product" | "service" =
    rawType === "product" || rawType === "service" ? rawType : "";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = useItems({
    q: search,
    category,
    archived,
    itemType: itemType || undefined,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const categories = useItemCategories();
  const categoryOptions = useMemo(() => {
    const values = [...(categories.data ?? [])];
    if (category && !values.includes(category)) values.push(category);
    return values;
  }, [categories.data, category]);
  const rows = useMemo(() => query.data?.data ?? [], [query.data]);
  // Units seen on any page so far: the unit list offered in the item form must not shrink when paging.
  const [seenUnits, setSeenUnits] = useState<string[]>([]);
  const newUnits = rows
    .map((item) => item.unit)
    .filter((unit) => !seenUnits.includes(unit));
  if (newUnits.length > 0) setSeenUnits([...seenUnits, ...new Set(newUnits)]);
  const base = `/org/${context.orgId}`;

  // "Clear filters" resets the search and our own filters in one click; both write the URL from this render's
  // params, so the newest filter values are kept here and re-applied to every table-state write.
  const latest = useRef({ category, archived, itemType });
  useEffect(() => {
    latest.current = { category, archived, itemType };
  }, [category, archived, itemType]);
  function withFilters(
    updated: URLSearchParams,
    next: {
      category: string;
      archived: boolean;
      itemType: "" | "product" | "service";
    },
  ) {
    if (next.category) updated.set(CATEGORY_PARAM, next.category);
    else updated.delete(CATEGORY_PARAM);
    if (next.archived) updated.set(ARCHIVED_PARAM, "true");
    else updated.delete(ARCHIVED_PARAM);
    if (next.itemType) updated.set(TYPE_PARAM, next.itemType);
    else updated.delete(TYPE_PARAM);
    return updated;
  }
  function changeFilters(next: {
    category?: string;
    archived?: boolean;
    itemType?: "" | "product" | "service";
  }) {
    latest.current = { ...latest.current, ...next };
    const updated = withFilters(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const filtered = category !== "" || archived || itemType !== "";
  const chips: FilterChip[] = [
    ...(itemType
      ? [
          {
            id: TYPE_PARAM,
            label: `Type: ${itemType === "service" ? "Services" : "Products"}`,
            onRemove: () => changeFilters({ itemType: "" }),
          },
        ]
      : []),
    ...(category
      ? [
          {
            id: CATEGORY_PARAM,
            label: `Category: ${category}`,
            onRemove: () => changeFilters({ category: "" }),
          },
        ]
      : []),
    ...(archived
      ? [
          {
            id: ARCHIVED_PARAM,
            label: "Showing archived items",
            onRemove: () => changeFilters({ archived: false }),
          },
        ]
      : []),
  ];

  /** Archive, then offer Undo on the toast (the item is restored through the normal restore route). */
  async function archiveItem(item: Item) {
    const archivedNow = await action.run(
      () => itemsApi.archive(store.api, context, item.id),
      ["items", "stock"],
      "",
    );
    if (archivedNow)
      toast?.notify({
        tone: "success",
        title: `${item.name} archived.`,
        duration: 8000,
        action: {
          label: "Undo",
          onSelect: () =>
            void action.run(
              () => itemsApi.restore(store.api, context, item.id),
              ["items", "stock"],
              "Item restored.",
            ),
        },
      });
    return archivedNow;
  }

  // Not memoized: the row actions close over `action.run`, whose identity follows the pending state.
  const columns = ((): ColumnDef<Item>[] => {
    const list: ColumnDef<Item>[] = [
      tableTextColumn({
        id: "name",
        enableHiding: false,
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          const codes = [item.sku, item.barcode].filter(Boolean).join(" · ");
          const isService =
            (item.meta_json as Record<string, unknown> | null)?.item_type ===
            "service";
          return (
            <div>
              <span className="inline-flex items-center gap-2">
                {showStock && item.track_stock ? (
                  <Link
                    className="font-medium"
                    to={`${base}/inventory/${item.id}`}
                  >
                    {item.name}
                  </Link>
                ) : (
                  <span className="font-medium">{item.name}</span>
                )}
                {isService && <Badge tone="info">Service</Badge>}
              </span>
              {codes && <span className="text-secondary block">{codes}</span>}
            </div>
          );
        },
      }),
      tableTextColumn({
        id: "category",
        header: "Category",
        enableSorting: false,
        cell: ({ row }) => row.original.category || <Unset />,
      }),
      tableTokenColumn({
        id: "unit",
        header: "Unit",
        enableSorting: false,
        cell: ({ row }) => row.original.unit,
      }),
      tableAmountColumn({
        id: "price",
        header: "Price",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount minor={row.original.price_minor} currency={currency} />
        ),
      }),
    ];
    if (seeCost)
      list.push(
        tableAmountColumn({
          id: "cost",
          header: "Cost",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.cost_price_minor === null ? (
              <Unset />
            ) : (
              <CurrencyAmount
                minor={row.original.cost_price_minor}
                currency={currency}
              />
            ),
        }),
      );
    list.push(
      tableAmountColumn({
        id: "tax",
        header: "Tax rate",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.tax_rate === null ? (
            <Unset />
          ) : (
            `${formatNumber(row.original.tax_rate, { maximumFractionDigits: 4 })}%`
          ),
      }),
    );
    // One stock column. With Inventory it shows the quantity (and a badge when low); without it, only whether the item
    // is tracked.
    list.push(
      showStock
        ? tableAmountColumn({
            id: "on_hand",
            header: "On hand",
            enableSorting: false,
            cell: ({ row }) => {
              const item = row.original;
              if (!item.track_stock || item.stock_on_hand_milli === null)
                return <span className="text-muted">Not tracked</span>;
              const level = stockStatus(
                item.stock_on_hand_milli,
                item.reorder_level_milli,
              );
              return (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  {formatQuantity(item.stock_on_hand_milli, item.unit)}
                  {level !== "in_stock" && (
                    <StatusBadge domain="stock" value={level} />
                  )}
                </span>
              );
            },
          })
        : tableTokenColumn({
            id: "stock",
            header: "Stock",
            enableSorting: false,
            cell: ({ row }) =>
              row.original.track_stock ? (
                <Badge tone="info">Tracked</Badge>
              ) : (
                <span className="text-muted">Not tracked</span>
              ),
          }),
    );
    if (archived)
      list.push(
        tableTokenColumn({
          id: "status",
          header: "Status",
          enableSorting: false,
          cell: ({ row }) => (
            <StatusBadge
              domain="item"
              value={row.original.archived_at ? "archived" : "active"}
            />
          ),
        }),
      );
    list.push(
      tableTokenColumn(
        {
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
        const item = row.original;
        const items: RowActionItem[] = [];
        if (showStock && item.track_stock)
          items.push({
            label: "View stock",
            icon: <Boxes />,
            href: `${base}/inventory/${item.id}`,
          });
        if (manager)
          items.push(
            item.archived_at
              ? {
                  label: "Restore",
                  icon: <ArchiveRestore />,
                  onSelect: () =>
                    void action.run(
                      () => itemsApi.restore(store.api, context, item.id),
                      ["items", "stock"],
                      "Item restored.",
                    ),
                }
              : {
                  label: "Archive",
                  icon: <Archive />,
                  onSelect: () => window.setTimeout(() => setArchiving(item), 0),
                },
            ...(item.archived_at ? [{
              label: "Delete",
              icon: <Trash2 />,
              destructive: true,
              // Open the confirmation after the modal kebab menu has fully closed (Radix leaves pointer-events: none
              // on the body when a dialog opens in the same tick).
              onSelect: () => window.setTimeout(() => setDeleting(item), 0),
            } satisfies RowActionItem] : []),
          );
        if (!canEdit && !canEditPriceOnly && items.length === 0) return null;
        return (
          <RowActions
            subject={item.name}
            primary={
              canEdit && !item.archived_at
                ? {
                    label: "Edit",
                    icon: <Pencil />,
                    onSelect: () => setEditing(item),
                  }
                : canEditPriceOnly && !item.archived_at
                  ? {
                      label: "Edit price",
                      icon: <Pencil />,
                      onSelect: () => setEditingPrice(item),
                    }
                  : undefined
            }
            items={items}
          />
        );
      },
    },
    "actions",
    ),
  );
  return list;
  })();

  const addItem = canEdit ? (
    <Button onClick={() => setEditing("new")}>
      <Plus aria-hidden="true" />
      Add item
    </Button>
  ) : undefined;
  const importItems = canEdit ? (
    <Button variant="secondary" onClick={() => setImporting(true)}>
      <Upload aria-hidden="true" />
      Import
    </Button>
  ) : undefined;

  return (
    <ListPage
      operational
      title="Price book"
      description="Items, prices and categories you sell."
      actions={<ModuleReportLink />}
      metrics={<PriceBookTabs active="items" />}
      filters={
        <ListHeader
          icon={<Tags />}
          objectLabel="Price book"
          title={archived ? "Archived items" : "All items"}
          primaryAction={addItem}
          actions={
            <>
              {rows.length > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setLabelsOpen(true)}
                >
                  <Printer size={16} aria-hidden="true" />
                  Labels
                </Button>
              )}
              {importItems}
              <ExportButton
                spec={{
                  route: "items/export",
                  name: "items",
                  query: { q: search, category, archived },
                }}
              />
            </>
          }
          chips={chips}
          onClearChips={() =>
            changeFilters({ category: "", archived: false, itemType: "" })
          }
        />
      }
    >
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "price-book-items" }}
        mode="server"
        label="Items"
        itemLabel={["item", "items"]}
        data={rows}
        rowCount={query.data?.total ?? 0}
        columns={columns}
        getRowId={(row) => String(row.id)}
        state={table}
        onStateChange={(state) =>
          setParams(
            withFilters(writeTableState(params, state), latest.current),
            {
              replace: true,
            },
          )
        }
        filters={
          <>
            <FilterField label="Type">
              <Select
                value={itemType}
                onChange={(event) =>
                  changeFilters({
                    itemType: event.target.value as "" | "product" | "service",
                  })
                }
              >
                <option value="">All types</option>
                <option value="product">Products</option>
                <option value="service">Services</option>
              </Select>
            </FilterField>
            <FilterField label="Category">
              <Select
                value={category}
                onChange={(event) =>
                  changeFilters({ category: event.target.value })
                }
              >
                <option value="">All categories</option>
                {categoryOptions.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="Show">
              <Select
                value={archived ? "archived" : "active"}
                onChange={(event) =>
                  changeFilters({ archived: event.target.value === "archived" })
                }
              >
                <option value="active">Active items</option>
                <option value="archived">Archived items</option>
              </Select>
            </FilterField>
          </>
        }
        isFiltered={filtered || search !== ""}
        onResetFilters={() => changeFilters({ category: "", archived: false })}
        resultCount
        emptyTitle={archived ? "No archived items" : "No items yet"}
        emptyDescription={
          archived
            ? "Items you archive are kept here so they can be restored."
            : canEdit
              ? "Add the things you sell, or import them from a spreadsheet."
              : "Items will appear here when they are added."
        }
        emptyAction={
          canEdit && !archived ? (
            <>
              {addItem}
              {importItems}
            </>
          ) : undefined
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {editing && (
        <ItemDialog
          key={editing === "new" ? "new" : editing.id}
          current={editing === "new" ? undefined : editing}
          knownUnits={seenUnits}
          close={() => setEditing(null)}
          onSelectExisting={(item) => setEditing(item)}
        />
      )}
      {editingPrice && (
        <EditItemPriceDialog
          item={editingPrice}
          close={() => setEditingPrice(null)}
        />
      )}
      {importing && (
        <Suspense fallback={null}>
          <ItemImportDialog close={() => setImporting(false)} />
        </Suspense>
      )}
      {labelsOpen && (
        <BarcodeLabelsDialog
          items={rows}
          close={() => setLabelsOpen(false)}
        />
      )}
      {archiving && (
        <ConfirmDialog open title="Archive item" description={`Archive ${archiving.name}? Existing stock history remains available.`} confirmLabel="Confirm archive" onOpenChange={(open) => { if (!open) setArchiving(null); }} onConfirm={async () => { if (!(await archiveItem(archiving))) throw new Error(failure.current || "The item could not be archived."); }} />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete item"
          description={`Delete ${deleting.name}? Items with stock history cannot be deleted.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            failure.current = "";
            const deleted = await action.run(
              () => itemsApi.remove(store.api, context, deleting.id),
              ["items", "stock"],
              "Item deleted.",
            );
            if (!deleted)
              throw new Error(
                failure.current || "The item could not be deleted.",
              );
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}

function ItemsReport() {
  const { modules } = useWorkspace();
  const showStock = modules.includes("inventory");
  const totals = useItems({ limit: 1, offset: 0 });
  const stockSummary = useStockSummary(showStock);
  const priceLists = usePriceLists({ limit: 1 });
  const failed = [totals, ...(showStock ? [stockSummary] : []), priceLists].filter(query => query.isError);
  const firstFailure = failed[0];
  return (
    <ModuleReportPage title="Price book items report">
      {firstFailure && (
        <ErrorState
          title="Some totals are unavailable"
          description={safeMessage(firstFailure.error)}
          onRetry={() => failed.forEach(query => void query.refetch())}
        />
      )}
      <SummaryStrip label="Price book summary">
        <SummaryTile
          label="Items"
          icon={Tags}
          tone="info"
          pending={totals.isPending}
          value={totals.data ? formatNumber(totals.data.total) : "Unavailable"}
          scope="Active items"
        />
        {showStock && (
          <SummaryTile
            label="Low stock"
            icon={TriangleAlert}
            tone={stockSummary.data && stockSummary.data.low_stock_count > 0 ? "warning" : "neutral"}
            pending={stockSummary.isPending}
            value={stockSummary.data ? formatNumber(stockSummary.data.low_stock_count) : "Unavailable"}
            scope="At or below the reorder level"
          />
        )}
        <SummaryTile
          label="Price lists"
          icon={ListOrdered}
          tone="neutral"
          pending={priceLists.isPending}
          value={priceLists.data ? formatNumber(priceLists.data.total) : "Unavailable"}
          scope="Active lists with their own prices"
        />
      </SummaryStrip>
    </ModuleReportPage>
  );
}
