import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Banknote,
  Clock,
  HandCoins,
  Plus,
  ReceiptText,
  UsersRound,
} from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  DateText,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  Select,
  SummaryStrip,
  SummaryTile,
  readTableState,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useAccountsList, type AccountRow } from "../../api/accounts";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { PaymentDialog } from "./payment-dialog";
import { SaleDialog } from "./sale-dialog";
import { useDebounced } from "./use-debounced";

/** URL parameter for the balance filter, next to the shared `table.*` state. */
const SHOW_PARAM = "show";
const SHOW_VALUES = ["owing", "overdue"] as const;
type Show = (typeof SHOW_VALUES)[number] | "";
const showLabels: Record<(typeof SHOW_VALUES)[number], string> = {
  owing: "Owing money",
  overdue: "Overdue",
};
/** How long typing must pause before the search request is sent. */
const SEARCH_DELAY_MS = 300;

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  );
}

type Dialog =
  | { kind: "sale"; row?: AccountRow }
  | { kind: "payment"; row: AccountRow };

export default function AccountsPage() {
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const canEdit = role !== "viewer";
  const base = `/org/${context.orgId}/customer_accounts`;
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const table = readTableState(params);
  const raw = params.get(SHOW_PARAM);
  const show: Show = raw === "owing" || raw === "overdue" ? raw : "";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = useAccountsList({
    q: search || undefined,
    only_owing: show === "owing" ? true : undefined,
    overdue: show === "overdue" ? true : undefined,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const rows = useMemo(() => query.data?.data ?? [], [query.data]);
  const summary = query.data?.summary;

  // "Clear filters" resets the search and our own filter in one click; both write the URL from this render's params,
  // so the newest filter is kept here and re-applied to every table-state write.
  const latestShow = useRef<Show>(show);
  useEffect(() => {
    latestShow.current = show;
  }, [show]);
  function withShow(updated: URLSearchParams, value: Show) {
    if (value) updated.set(SHOW_PARAM, value);
    else updated.delete(SHOW_PARAM);
    return updated;
  }
  function changeShow(next: Show) {
    latestShow.current = next;
    const updated = withShow(new URLSearchParams(params), next);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const chips: FilterChip[] = show
    ? [
        {
          id: SHOW_PARAM,
          label: `Showing: ${showLabels[show]}`,
          onRemove: () => changeShow(""),
        },
      ]
    : [];

  // Not memoized: the row actions open dialogs and follow the current role.
  const columns: ColumnDef<AccountRow>[] = [
    {
      id: "name",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <div>
          <Link to={`${base}/${row.original.client_id}`}>
            {row.original.name}
          </Link>
          {row.original.phone && (
            <span className="text-secondary block">{row.original.phone}</span>
          )}
        </div>
      ),
    },
    {
      id: "balance",
      header: "Balance",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const balance = row.original.balance_minor;
        return balance < 0 ? (
          <span>
            <MoneyText minor={-balance} currency={currency} />{" "}
            <span className="text-secondary">credit</span>
          </span>
        ) : (
          <MoneyText minor={balance} currency={currency} />
        );
      },
    },
    {
      id: "overdue",
      header: "Overdue",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const { overdue_minor: overdue, oldest_overdue_days: days } =
          row.original;
        if (overdue <= 0) return <Unset />;
        return (
          <span className="flex flex-wrap items-center justify-end gap-2">
            <MoneyText minor={overdue} currency={currency} />
            {days !== null && (
              <Badge tone="danger">
                {days === 1 ? "1 day overdue" : `${days} days overdue`}
              </Badge>
            )}
          </span>
        );
      },
    },
    {
      id: "last_payment",
      header: "Last payment",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.last_payment_date ? (
          <DateText value={row.original.last_payment_date} />
        ) : (
          <Unset />
        ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const account = row.original;
        const items: RowActionItem[] = [];
        if (canEdit)
          items.push(
            {
              label: "Record sale",
              icon: <Plus />,
              // Open the dialog after the modal kebab menu has fully closed (Radix leaves pointer-events: none).
              onSelect: () =>
                window.setTimeout(
                  () => setDialog({ kind: "sale", row: account }),
                  0,
                ),
            },
            {
              label: "Record payment",
              icon: <Banknote />,
              onSelect: () =>
                window.setTimeout(
                  () => setDialog({ kind: "payment", row: account }),
                  0,
                ),
            },
          );
        return (
          <RowActions
            subject={account.name}
            primary={{
              label: "Statement",
              icon: <ReceiptText />,
              href: `${base}/${account.client_id}`,
            }}
            items={items}
          />
        );
      },
    },
  ];

  const recordSale = canEdit ? (
    <Button onClick={() => setDialog({ kind: "sale" })}>
      <Plus aria-hidden="true" />
      Record sale
    </Button>
  ) : undefined;

  return (
    <ListPage
      title="Customer accounts"
      description="What each customer owes, what is overdue, and their statements."
      metrics={
        <SummaryStrip label="Account totals">
          <SummaryTile
            label="Total owed"
            icon={HandCoins}
            tone="info"
            pending={query.isPending}
            value={
              <MoneyText
                minor={summary?.total_owed_minor ?? 0}
                currency={currency}
              />
            }
            scope="Across all customers"
          />
          <SummaryTile
            label="Customers owing"
            icon={UsersRound}
            tone="neutral"
            pending={query.isPending}
            value={summary?.customers_owing ?? 0}
            scope="With a balance to pay"
          />
          <SummaryTile
            label="Overdue"
            icon={Clock}
            tone={(summary?.overdue_minor ?? 0) > 0 ? "danger" : "neutral"}
            pending={query.isPending}
            value={
              <MoneyText
                minor={summary?.overdue_minor ?? 0}
                currency={currency}
              />
            }
            scope="Past the due date"
          />
        </SummaryStrip>
      }
      filters={
        <ListHeader
          icon={<HandCoins />}
          objectLabel="Customer accounts"
          title="All customers"
          primaryAction={recordSale}
          chips={chips}
          onClearChips={() => changeShow("")}
        />
      }
    >
      <DataTable
        mode="server"
        label="Customer accounts"
        itemLabel={["customer", "customers"]}
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.client_id)}
        rowCount={query.data?.total ?? 0}
        state={table}
        onStateChange={(next) =>
          setParams(
            withShow(writeTableState(params, next), latestShow.current),
            { replace: true },
          )
        }
        filters={
          <FilterField label="Show">
            <Select
              value={show}
              onChange={(event) => changeShow(event.target.value as Show)}
            >
              <option value="">All customers</option>
              {SHOW_VALUES.map((value) => (
                <option key={value} value={value}>
                  {showLabels[value]}
                </option>
              ))}
            </Select>
          </FilterField>
        }
        isFiltered={show !== ""}
        onResetFilters={() => changeShow("")}
        resultCount
        emptyTitle="No customer accounts yet"
        emptyDescription={
          canEdit
            ? "Record a credit sale to start a customer's account."
            : "Customer accounts will appear here when sales are recorded."
        }
        emptyAction={recordSale}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {dialog?.kind === "sale" && (
        <SaleDialog
          clientId={dialog.row?.client_id}
          clientName={dialog.row?.name}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "payment" && (
        <PaymentDialog
          clientId={dialog.row.client_id}
          clientName={dialog.row.name}
          close={() => setDialog(null)}
        />
      )}
    </ListPage>
  );
}
