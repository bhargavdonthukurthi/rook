import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Boxes, Pencil, Plus, SlidersHorizontal } from "lucide-react";
import {
  Breadcrumbs,
  Button,
  buttonVariants,
  DataTable,
  DateField,
  DateText,
  DetailPanel,
  ErrorState,
  FilterField,
  HighlightsPanel,
  LoadingState,
  MoneyText,
  Select,
  StatusBadge,
  readTableState,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import {
  useStockItem,
  useStockMovements,
  type StockMovement,
} from "../../api/stock";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { can, canEditRecords } from "../../auth/permissions";
import { formatQuantity } from "../../domain/quantity";
import { stockStatus } from "../../domain/stock";
import { AdjustStockDialog } from "./adjust-stock-dialog";
import { movementReference } from "./schemas";
import { useUrlFilters } from "./url-filters";

const FILTER_KEYS = ["reason", "from", "to"] as const;
const REASONS = [
  "opening",
  "purchase",
  "sale",
  "return",
  "adjustment",
  "void_restore",
] as const;

export default function ItemStockPage() {
  const { itemId } = useParams();
  const { context } = useWorkspace();
  return (
    <ItemStock
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        itemId,
      ])}
      id={Number(itemId)}
    />
  );
}

function ItemStock({ id }: { id: number }) {
  const { context, role, organization, modules } = useWorkspace();
  const item = useStockItem(id);
  const filters = useUrlFilters(FILTER_KEYS);
  const { params, values } = filters;
  const [adjusting, setAdjusting] = useState(false);
  const base = `/org/${context.orgId}`;
  const canEdit = canEditRecords(role);
  const canRecord = can(role, "recordStockMovement");
  const salesPage = modules.includes("sales");
  const tableState = readTableState(params);
  const { pageIndex, pageSize } = tableState.pagination;
  const movements = useStockMovements(
    {
      item_id: id,
      reason: values.reason || undefined,
      date_from: values.from || undefined,
      date_to: values.to || undefined,
      limit: pageSize,
      offset: pageIndex * pageSize,
    },
    item.isSuccess,
  );
  const rows = useMemo(() => movements.data?.data ?? [], [movements.data]);
  const unit = item.data?.unit || undefined;
  const isFiltered = Boolean(values.reason || values.from || values.to);

  const columns = useMemo<ColumnDef<StockMovement>[]>(
    () => [
      tableTokenColumn({
        id: "date",
        header: "Date",
        enableSorting: false,
        cell: ({ row }) => <DateText value={row.original.movement_date} />,
      }),
      tableTokenColumn({
        id: "reason",
        header: "Reason",
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge domain="stock_reason" value={row.original.reason} />
        ),
      }),
      tableAmountColumn({
        id: "quantity",
        header: "Quantity",
        enableSorting: false,
        cell: ({ row }) => {
          const milli = row.original.quantity_milli;
          return `${milli > 0 ? "+" : ""}${formatQuantity(milli, unit)}`;
        },
      }),
      tableTokenColumn(
        {
          id: "reference",
          header: "Reference",
          enableSorting: false,
          cell: ({ row }) => {
            const text = movementReference(
              row.original.reference_type,
              row.original.reference_id,
            );
            if (!text)
              return (
                <>
                  <span aria-hidden="true">{"—"}</span>
                  <span className="sr-only">No reference</span>
                </>
              );
            // A sale made through customer accounts points at its account entry (the movement carries no customer id, so
            // the customer's statement cannot be reached from here); the Sales page opens that entry when it is on.
            return salesPage &&
              row.original.reason === "sale" &&
              row.original.reference_type === "account_entry" ? (
              <Link to={`${base}/sales/${row.original.reference_id}`}>{text}</Link>
            ) : (
              text
            );
          },
        },
        "reference",
      ),
      tableTextColumn({
        id: "note",
        header: "Note",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.note || (
            <>
              <span aria-hidden="true">{"—"}</span>
              <span className="sr-only">No note</span>
            </>
          ),
      }),
    ],
    [unit, salesPage, base],
  );

  const crumbs = (current: string) => (
    <Breadcrumbs
      bare
      items={[
        { label: "Inventory", href: `${base}/inventory` },
        { label: current },
      ]}
    />
  );

  if (!Number.isSafeInteger(id) || item.isPending)
    return (
      <DetailPage title="Item stock" breadcrumbs={crumbs("Item")}>
        {Number.isSafeInteger(id) ? (
          <LoadingState label="Loading item" />
        ) : (
          <ErrorState
            title="Item not found"
            description="This item does not exist or is no longer available in this organization."
          />
        )}
      </DetailPage>
    );
  if (item.isError || !item.data)
    return (
      <DetailPage title="Item unavailable" breadcrumbs={crumbs("Item")}>
        <ErrorState
          title="Could not load item"
          description={safeMessage(item.error)}
          onRetry={() => void item.refetch()}
          action={
            <Link
              to={`${base}/inventory`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to Inventory
            </Link>
          }
        />
      </DetailPage>
    );

  const stockItem = item.data;
  const onHand = stockItem.stock_on_hand_milli;
  const tracked = stockItem.track_stock && onHand != null;
  const fields: HighlightField[] = [
    {
      label: "On hand",
      value: tracked ? formatQuantity(onHand, unit) : "Not tracked",
    },
    {
      label: "Reorder level", omitWhenEmpty: true,
      value:
        stockItem.reorder_level_milli == null
          ? undefined
          : formatQuantity(stockItem.reorder_level_milli, unit),
    },
    { label: "Unit", value: stockItem.unit },
    {
      label: "Price", kind: "financial",
      value: (
        <MoneyText
          minor={stockItem.price_minor}
          currency={organization.currency}
        />
      ),
    },
    { label: "SKU", omitWhenEmpty: true, value: stockItem.sku },
  ];

  return (
    <RecordPage
      breadcrumbs={crumbs(stockItem.name)}
      highlights={
        <HighlightsPanel
          icon={<Boxes />}
          objectLabel="Stock item"
          title={stockItem.name}
          status={
            tracked ? (
              <StatusBadge
                domain="stock"
                value={stockStatus(onHand, stockItem.reorder_level_milli)}
              />
            ) : undefined
          }
          fields={fields}
          actions={
            <>
              {canEdit && modules.includes("price_book") && (
                <Link
                  to={`${base}/price_book?table.q=${encodeURIComponent(stockItem.sku || stockItem.name)}`}
                  className={buttonVariants({ variant: "secondary" })}
                >
                  <Pencil aria-hidden="true" />
                  Edit item
                </Link>
              )}
              {canRecord && (
                <Button onClick={() => setAdjusting(true)}>
                  {tracked ? (
                    <SlidersHorizontal aria-hidden="true" />
                  ) : (
                    <Plus aria-hidden="true" />
                  )}
                  {tracked ? "Adjust stock" : "Add stock"}
                </Button>
              )}
            </>
          }
        />
      }
    >
      {!canEdit && (
        <p className="text-secondary">
          You can view this item&apos;s stock but not change it.
        </p>
      )}
      <DetailPanel title="Stock movements">
        <DataTable
          mode="server"
          variant="embedded"
          label="Stock movements"
          itemLabel={["movement", "movements"]}
          data={rows}
          columns={columns}
          getRowId={(row) => String(row.id)}
          rowCount={movements.data?.total ?? 0}
          state={tableState}
          onStateChange={filters.writeState}
          filters={
            <>
              <FilterField label="Reason">
                <Select
                  value={values.reason}
                  onChange={(event) =>
                    filters.change({ reason: event.target.value })
                  }
                >
                  <option value="">All reasons</option>
                  {REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {statusLabel("stock_reason", reason)}
                    </option>
                  ))}
                </Select>
              </FilterField>
              <FilterField label="From">
                <DateField
                  value={values.from}
                  max={values.to || undefined}
                  onValueChange={(value) => filters.change({ from: value })}
                />
              </FilterField>
              <FilterField label="To">
                <DateField
                  value={values.to}
                  min={values.from || undefined}
                  onValueChange={(value) => filters.change({ to: value })}
                />
              </FilterField>
            </>
          }
          isFiltered={isFiltered}
          onResetFilters={filters.clear}
          resultCount
          emptyTitle="No movements yet"
          emptyDescription={
            tracked
              ? "Record opening stock or a purchase to start the history for this item."
              : "This item is not tracked yet. Add stock to start tracking it."
          }
          loading={movements.isPending && item.isSuccess}
          error={movements.isError ? safeMessage(movements.error) : undefined}
          onRetry={() => void movements.refetch()}
        />
      </DetailPanel>
      {adjusting && (
        <AdjustStockDialog item={stockItem} close={() => setAdjusting(false)} />
      )}
    </RecordPage>
  );
}
