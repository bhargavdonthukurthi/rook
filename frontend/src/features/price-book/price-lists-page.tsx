import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Archive,
  ArchiveRestore,
  ListOrdered,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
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
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { safeMessage } from "../../api/errors";
import {
  useArchivePriceList,
  useDeletePriceList,
  usePriceLists,
  useRestorePriceList,
  type PriceList,
} from "../../api/price-lists";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { PriceBookTabs } from "./price-book-tabs";
import { PriceListDialog } from "./price-list-dialog";
import { useDebounced } from "./use-debounced";

const SHOW_PARAM = "show";
/** How long typing must pause before the search request is sent. */
const SEARCH_DELAY_MS = 300;
/** Lists counted for the summary strip (the server's page maximum; a shop has a handful). */
const SUMMARY_LIMIT = 200;

export default function PriceListsPage() {
  const [params] = useSearchParams();
  const { modules } = useWorkspace();
  const showCustomers =
    modules.includes("customer_accounts") && modules.includes("clients");
  return params.get("section") === "report"
    ? <PriceListsReport showCustomers={showCustomers} />
    : <PriceListRecords showCustomers={showCustomers} />;
}

function PriceListRecords({ showCustomers }: { showCustomers: boolean }) {
  const { context, role } = useWorkspace();
  const navigate = useNavigate();
  const manager = canManage(role);
  const base = `/org/${context.orgId}/price_book`;
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<PriceList | "new" | null>(null);
  const [deleting, setDeleting] = useState<PriceList | null>(null);
  const archive = useArchivePriceList();
  const restore = useRestorePriceList();
  const remove = useDeletePriceList();
  const rowsBusy = archive.pending || restore.pending;

  const table = readTableState(params);
  const includeArchived = params.get(SHOW_PARAM) === "all";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = usePriceLists({
    include_archived: includeArchived,
    q: search,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });

  const latest = useRef({ includeArchived });
  function withFilters(updated: URLSearchParams, all: boolean) {
    if (all) updated.set(SHOW_PARAM, "all");
    else updated.delete(SHOW_PARAM);
    return updated;
  }
  function changeShow(all: boolean) {
    latest.current = { includeArchived: all };
    const updated = withFilters(new URLSearchParams(params), all);
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const chips: FilterChip[] = includeArchived
    ? [
        {
          id: SHOW_PARAM,
          label: "Including archived lists",
          onRemove: () => changeShow(false),
        },
      ]
    : [];

  const newList = manager ? (
    <Button onClick={() => setDialog("new")}>
      <Plus aria-hidden="true" />
      New price list
    </Button>
  ) : undefined;

  const columns: ColumnDef<PriceList>[] = [
    tableTextColumn({
      id: "name",
      enableHiding: false,
      header: "Price list",
      enableSorting: false,
      cell: ({ row }) => (
        <div>
          <Link
            className="font-medium"
            to={`${base}/price-lists/${row.original.id}`}
          >
            {row.original.name}
          </Link>
          {row.original.description && (
            <span className="text-secondary block">
              {row.original.description}
            </span>
          )}
        </div>
      ),
    }),
    tableAmountColumn({
      id: "items",
      header: "Items priced",
      enableSorting: false,
      cell: ({ row }) => formatNumber(row.original.item_count),
    }),
  ];
  if (showCustomers)
    columns.push(
      tableAmountColumn({
        id: "customers",
        header: "Customers",
        enableSorting: false,
        cell: ({ row }) => formatNumber(row.original.assigned_customer_count),
      }),
    );
  columns.push(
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
    tableTokenColumn(
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => {
          const list = row.original;
          const items: RowActionItem[] = [];
          if (manager)
            items.push(
              ...(!list.archived_at ? [{
                label: "Rename",
                icon: <Pencil />,
                // Open after the modal kebab menu has fully closed (Radix leaves pointer-events: none on the body).
                onSelect: () => window.setTimeout(() => setDialog(list), 0),
              } satisfies RowActionItem] : []),
              list.archived_at
                ? {
                    label: "Restore",
                    icon: <ArchiveRestore />,
                    disabled: rowsBusy,
                    onSelect: () => void restore.run(list.id),
                  }
                : {
                    label: "Archive",
                    icon: <Archive />,
                    disabled: rowsBusy,
                    onSelect: () => void archive.run(list.id),
                  },
              ...(list.archived_at ? [{
                label: "Delete",
                icon: <Trash2 />,
                destructive: true,
                onSelect: () => window.setTimeout(() => setDeleting(list), 0),
              } satisfies RowActionItem] : []),
            );
          return (
            <RowActions
              subject={list.name}
              primary={{
                label: "Open prices",
                icon: <ListOrdered />,
                href: `${base}/price-lists/${list.id}`,
              }}
              items={items}
            />
          );
        },
      },
      "actions-inline",
    ),
  );

  return (
    <ListPage
      operational
      title="Price book"
      description="Items, prices and categories you sell."
      actions={<ModuleReportLink />}
      metrics={<PriceBookTabs active="lists" />}
      filters={
        <ListHeader
          icon={<ListOrdered />}
          objectLabel="Price book"
          title="Price lists"
          primaryAction={newList}
          chips={chips}
          onClearChips={() => changeShow(false)}
        />
      }
    >
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "price-lists" }}
        mode="server"
        label="Price lists"
        itemLabel={["price list", "price lists"]}
        data={query.data?.data ?? []}
        rowCount={query.data?.total ?? 0}
        columns={columns}
        getRowId={(row) => String(row.id)}
        state={table}
        onStateChange={(state) =>
          setParams(
            withFilters(writeTableState(params, state), latest.current.includeArchived),
            { replace: true },
          )
        }
        filters={
          <FilterField label="Show">
            <Select
              value={includeArchived ? "all" : "active"}
              onChange={(event) => changeShow(event.target.value === "all")}
            >
              <option value="active">Active lists</option>
              <option value="all">Active and archived lists</option>
            </Select>
          </FilterField>
        }
        isFiltered={includeArchived || search !== ""}
        onResetFilters={() => changeShow(false)}
        resultCount
        emptyTitle="No price lists yet"
        emptyDescription={
          manager
            ? "Give a kind of customer their own prices, such as Wholesale. Items without a price in a list use their base price."
            : "Price lists will appear here when they are added."
        }
        emptyAction={
          manager ? (
            <Button onClick={() => setDialog("new")}>
              <Plus aria-hidden="true" />
              Create your first price list
            </Button>
          ) : undefined
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {dialog && (
        <PriceListDialog
          current={dialog === "new" ? undefined : dialog}
          close={() => setDialog(null)}
          onSaved={(saved) => {
            if (dialog === "new") navigate(`${base}/price-lists/${saved.id}`);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete price list"
          description={`Delete ${deleting.name} permanently? Lists with linked prices or customers cannot be deleted.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            // A 204 resolves to undefined; a failure resolves to null and keeps the server's reason (409: customers use it).
            const deleted = await remove.run(deleting.id);
            if (deleted === null)
              throw new Error(safeMessage(remove.lastError.current));
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}

function PriceListsReport({ showCustomers }: { showCustomers: boolean }) {
  const summary = usePriceLists({ limit: SUMMARY_LIMIT });
  const customersOnLists = summary.data?.data.reduce(
    (total, list) => total + list.assigned_customer_count,
    0,
  );
  return (
    <ModuleReportPage title="Price lists report">
      {summary.isError ? (
        <ErrorState description={safeMessage(summary.error)} onRetry={() => void summary.refetch()} />
      ) : (
        <SummaryStrip label="Price list summary">
          <SummaryTile
            label="Price lists"
            icon={ListOrdered}
            tone="info"
            pending={summary.isPending}
            value={summary.data?.total ?? "Unavailable"}
            scope="Active lists"
          />
          {showCustomers && (
            <SummaryTile
              label="Customers on a list"
              icon={Users}
              tone="neutral"
              pending={summary.isPending}
              value={customersOnLists ?? "Unavailable"}
              scope={summary.data && summary.data.total > summary.data.data.length
                ? `Assigned customers across the first ${summary.data.data.length} active lists only`
                : "Customers with their own prices"}
            />
          )}
        </SummaryStrip>
      )}
    </ModuleReportPage>
  );
}
