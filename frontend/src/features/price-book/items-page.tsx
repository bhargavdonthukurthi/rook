import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Archive,
  ArchiveRestore,
  Pencil,
  Plus,
  Tags,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  Select,
  StatusBadge,
  readTableState,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ApiError, safeMessage } from "../../api/errors";
import {
  itemsApi,
  useItemCategories,
  useItems,
  type Item,
} from "../../api/items";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { formatQuantity } from "../../domain/quantity";
import { ItemDialog } from "./item-dialog";
import { useDebounced } from "./use-debounced";

const ItemImportDialog = lazy(() =>
  import("./item-import-dialog").then((module) => ({
    default: module.ItemImportDialog,
  })),
);

const CATEGORY_PARAM = "category";
const ARCHIVED_PARAM = "archived";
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
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const currency = organization.currency;
  const canEdit = role !== "viewer";
  const manager = canManage(role);
  const showStock = modules.includes("inventory");
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const failure = useRef("");
  const action = useResourceAction((error) => {
    failure.current =
      error instanceof ApiError && error.status === 409
        ? "This item has stock history and cannot be deleted. Archive it instead."
        : safeMessage(error);
  });

  const table = readTableState(params);
  const category = params.get(CATEGORY_PARAM) ?? "";
  const archived = params.get(ARCHIVED_PARAM) === "true";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = useItems({
    q: search,
    category,
    archived,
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

  // "Clear filters" resets the search and our own filters in one click; both write the URL from this render's
  // params, so the newest filter values are kept here and re-applied to every table-state write.
  const latest = useRef({ category, archived });
  useEffect(() => {
    latest.current = { category, archived };
  }, [category, archived]);
  function withFilters(
    updated: URLSearchParams,
    next: { category: string; archived: boolean },
  ) {
    if (next.category) updated.set(CATEGORY_PARAM, next.category);
    else updated.delete(CATEGORY_PARAM);
    if (next.archived) updated.set(ARCHIVED_PARAM, "true");
    else updated.delete(ARCHIVED_PARAM);
    return updated;
  }
  function changeFilters(next: { category?: string; archived?: boolean }) {
    latest.current = { ...latest.current, ...next };
    const updated = withFilters(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const filtered = category !== "" || archived;
  const chips: FilterChip[] = [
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

  // Not memoized: the row actions close over `action.run`, whose identity follows the pending state.
  const columns = ((): ColumnDef<Item>[] => {
    const list: ColumnDef<Item>[] = [
      {
        id: "name",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          const codes = [item.sku, item.barcode].filter(Boolean).join(" · ");
          return (
            <div>
              <span className="font-medium">{item.name}</span>
              {codes && <span className="text-secondary block">{codes}</span>}
            </div>
          );
        },
      },
      {
        id: "category",
        header: "Category",
        enableSorting: false,
        cell: ({ row }) => row.original.category || <Unset />,
      },
      {
        id: "unit",
        header: "Unit",
        enableSorting: false,
        cell: ({ row }) => row.original.unit,
      },
      {
        id: "price",
        header: "Price",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText minor={row.original.price_minor} currency={currency} />
        ),
      },
    ];
    if (manager)
      list.push({
        id: "cost",
        header: "Cost",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.cost_price_minor === null ? (
            <Unset />
          ) : (
            <MoneyText
              minor={row.original.cost_price_minor}
              currency={currency}
            />
          ),
      });
    list.push(
      {
        id: "tax",
        header: "Tax rate",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.tax_rate === null ? (
            <Unset />
          ) : (
            `${formatNumber(row.original.tax_rate, { maximumFractionDigits: 4 })}%`
          ),
      },
      {
        id: "stock",
        header: "Stock",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.track_stock ? (
            <Badge tone="info">Tracked</Badge>
          ) : (
            <Unset />
          ),
      },
    );
    if (showStock)
      list.push({
        id: "on_hand",
        header: "On hand",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.stock_on_hand_milli === null ? (
            <Unset />
          ) : (
            formatQuantity(row.original.stock_on_hand_milli, row.original.unit)
          ),
      });
    if (archived)
      list.push({
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge
            domain="item"
            value={row.original.archived_at ? "archived" : "active"}
          />
        ),
      });
    list.push({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const item = row.original;
        const items: RowActionItem[] = [];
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
                  onSelect: () =>
                    void action.run(
                      () => itemsApi.archive(store.api, context, item.id),
                      ["items", "stock"],
                      "Item archived.",
                    ),
                },
            {
              label: "Delete",
              icon: <Trash2 />,
              destructive: true,
              // Open the confirmation after the modal kebab menu has fully closed (Radix leaves pointer-events: none
              // on the body when a dialog opens in the same tick).
              onSelect: () => window.setTimeout(() => setDeleting(item), 0),
            },
          );
        if (!canEdit && items.length === 0) return null;
        return (
          <RowActions
            subject={item.name}
            primary={
              canEdit
                ? {
                    label: "Edit",
                    icon: <Pencil />,
                    onSelect: () => setEditing(item),
                  }
                : undefined
            }
            items={items}
          />
        );
      },
    });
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
      title="Price book"
      description="Items, prices and categories you sell."
      filters={
        <ListHeader
          icon={<Tags />}
          objectLabel="Price book"
          title={archived ? "Archived items" : "All items"}
          primaryAction={addItem}
          actions={importItems}
          chips={chips}
          onClearChips={() => changeFilters({ category: "", archived: false })}
        />
      }
    >
      <DataTable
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
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}
      {importing && (
        <Suspense fallback={null}>
          <ItemImportDialog close={() => setImporting(false)} />
        </Suspense>
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete item"
          description={`Delete ${deleting.name}? Items that have stock history cannot be deleted; archive them instead.`}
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
