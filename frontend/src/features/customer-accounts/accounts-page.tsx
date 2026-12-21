import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Banknote,
  Clock,
  HandCoins,
  Plus,
  ReceiptText,
  Upload,
  UsersRound,
} from "lucide-react";
import {
  Badge,
  Button,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DateText,
  ErrorState,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  Select,
  SummaryStrip,
  StatusBadge,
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
import { useAccountsList, type AccountRow } from "../../api/accounts";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { can, canEditRecords, canUseCounter } from "../../auth/permissions";
import { ChooseCustomerDialog } from "./choose-customer-dialog";
import { accountSortIds, sortAccounts } from "./model";
import { openFromMenu } from "./menu-focus";
import { PaymentDialog } from "./payment-dialog";
import { saleNewPath } from "./public";
import { useReceiptOffer } from "./receipt-flow";
import { useDebounced } from "./use-debounced";
import { ExportButton } from "../exports/public";

// The import needs the spreadsheet reader: loaded only when the dialog opens.
const CustomerImportDialog = lazy(() =>
  import("./customer-import-dialog").then((module) => ({
    default: module.CustomerImportDialog,
  })),
);

/** URL parameter for the balance filter, next to the shared `table.*` state. */
const SHOW_PARAM = "show";
const SHOW_VALUES = ["owing", "overdue", "over_limit"] as const;
type Show = (typeof SHOW_VALUES)[number] | "";
const showLabels: Record<(typeof SHOW_VALUES)[number], string> = {
  owing: "Owing money",
  overdue: "Overdue",
  over_limit: "Over credit limit",
};
/** How long typing must pause before the search request is sent. */
const SEARCH_DELAY_MS = 300;
/** URL parameter other pages use to open a dialog on arrival: `?new=sale` or `?new=payment`. */
const NEW_PARAM = "new";
/** The server's page maximum. The server orders by balance only, so another sort loads this many and sorts them here. */
const SORT_LOAD = 200;

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  );
}

type Dialog =
  | { kind: "choose-payment" }
  | { kind: "payment"; row: AccountRow }
  | { kind: "import" };

export default function AccountsPage() {
  const [params] = useSearchParams();
  return params.get("section") === "report" ? <AccountsReport /> : <AccountRecords />;
}

function useAccountListing(params: URLSearchParams) {
  const table = readTableState(params);
  const raw = params.get(SHOW_PARAM);
  const show: Show =
    raw === "owing" || raw === "overdue" || raw === "over_limit" ? raw : "";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const sort = table.sorting[0];
  const sorting =
    sort && (accountSortIds as readonly string[]).includes(sort.id)
      ? sort
      : undefined;
  const query = useAccountsList({
    q: search || undefined,
    only_owing: show === "owing" ? true : undefined,
    overdue: show === "overdue" ? true : undefined,
    over_limit: show === "over_limit" ? true : undefined,
    limit: sorting ? SORT_LOAD : pageSize,
    offset: sorting ? 0 : pageIndex * pageSize,
  });
  return { table, show, search, pageSize, pageIndex, sorting, query };
}

function AccountRecords() {
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const canEdit = canUseCounter(role);
  const canAddCustomer = canEditRecords(role);
  const canImport = can(role, "importCustomers");
  const base = `/org/${context.orgId}/customer_accounts`;
  const clientsHref = `/org/${context.orgId}/clients`;
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const receipts = useReceiptOffer();

  // `?new=sale` redirects to `/sales/new` (editors only); `?new=payment` opens the payment chooser, then cleans the URL.
  const wanted = params.get(NEW_PARAM);
  const [arrived, setArrived] = useState<string | null>(null);
  if (wanted !== arrived) {
    setArrived(wanted);
    if (canEdit && wanted === "payment") setDialog({ kind: "choose-payment" });
  }
  useEffect(() => {
    if (wanted !== "sale" && wanted !== "payment") return;
    if (wanted === "sale" && canEdit) return;
    const updated = new URLSearchParams(params);
    updated.delete(NEW_PARAM);
    setParams(updated, { replace: true });
  }, [wanted, canEdit, params, setParams]);

  const { table, show, search, pageSize, pageIndex, sorting, query } = useAccountListing(params);
  const loaded = useMemo(() => query.data?.data ?? [], [query.data]);
  // Sorted here (the server orders by balance only): the loaded customers are sorted, then paged.
  const rows = useMemo(
    () =>
      sorting
        ? sortAccounts(loaded, sorting).slice(
            pageIndex * pageSize,
            (pageIndex + 1) * pageSize,
          )
        : loaded,
    [loaded, sorting, pageIndex, pageSize],
  );
  const total = query.data?.total ?? 0;
  const sortCapped = sorting !== undefined && total > loaded.length;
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

  // Stable between renders: a new cell function each render would remount every cell, row menu buttons included, and a
  // dialog opened from one could not give focus back to it.
  const columns = useMemo<ColumnDef<AccountRow>[]>(
    () => [
      tableTextColumn({
        id: "name",
        enableHiding: false,
        header: "Customer",
        accessorFn: (row) => row.name,
        enableSorting: true,
        cell: ({ row }) => (
          <div>
            <Link to={`${base}/${row.original.client_id}`}>
              {row.original.name}
            </Link>
            {(row.original.account_code || row.original.phone) && (
              <span className="text-secondary block">
                {[row.original.account_code, row.original.phone]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
          </div>
        ),
      }),
      tableAmountColumn({
        id: "balance",
        header: "Balance owed",
        accessorFn: (row) => row.balance_minor,
        enableSorting: true,
        cell: ({ row }) => {
          const balance = row.original.balance_minor;
          const owed =
            balance < 0 ? (
              <span className="inline-flex flex-col items-end">
                <CurrencyAmount minor={-balance} currency={currency} />
                <span className="text-secondary text-xs">credit</span>
              </span>
            ) : (
              <CurrencyAmount minor={balance} currency={currency} />
            );
          // Only a customer with a credit limit that they are over (docs/retail-api-contract.md, "Credit terms and limits").
          return row.original.over_limit === true ? (
            <span className="flex flex-wrap items-center justify-end gap-2">
              {owed}
              <StatusBadge domain="account_entry" value="over_limit" />
            </span>
          ) : (
            owed
          );
        },
      }),
      tableAmountColumn({
        id: "overdue",
        header: "Overdue",
        accessorFn: (row) => row.overdue_minor,
        enableSorting: true,
        cell: ({ row }) => {
          const { overdue_minor: overdue, oldest_overdue_days: days } =
            row.original;
          if (overdue <= 0) return <Unset />;
          return (
            <span className="flex flex-wrap items-center justify-end gap-2">
              <CurrencyAmount minor={overdue} currency={currency} />
              {days !== null && (
                <Badge tone="danger">
                  {days === 1 ? "1 day overdue" : `${days} days overdue`}
                </Badge>
              )}
            </span>
          );
        },
      }),
      tableTokenColumn({
        id: "last_payment",
        header: "Last payment",
        accessorFn: (row) => row.last_payment_date ?? "",
        enableSorting: true,
        cell: ({ row }) =>
          row.original.last_payment_date ? (
            <DateText value={row.original.last_payment_date} />
          ) : (
            <Unset />
          ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const account = row.original;
            const items: RowActionItem[] = [];
            if (canEdit)
              items.push(
                {
                  label: "Record sale",
                  icon: <Plus />,
                  href: saleNewPath(context.orgId!, {
                    clientId: account.client_id,
                  }),
                },
                {
                  label: "Record payment",
                  icon: <Banknote />,
                  onSelect: () =>
                    openFromMenu(() =>
                      setDialog({ kind: "payment", row: account }),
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
        "actions-inline",
      ),
    ],
    [base, context.orgId, currency, canEdit],
  );

  const importCustomers = canImport ? (
    <Button variant="secondary" onClick={() => setDialog({ kind: "import" })}>
      <Upload aria-hidden="true" />
      Import customers
    </Button>
  ) : undefined;
  const recordSale = canEdit ? (
    <>
      <Link to={saleNewPath(context.orgId!)} className={buttonVariants()}>
        <Plus aria-hidden="true" />
        Record sale
      </Link>
      <Button
        variant="secondary"
        onClick={() => setDialog({ kind: "choose-payment" })}
      >
        <Banknote aria-hidden="true" />
        Record payment
      </Button>
      {importCustomers}
    </>
  ) : undefined;
  // With no customers at all the one thing to do is add one; sales and payments need somebody to record them for.
  const addCustomer = canAddCustomer ? (
    <Link to={clientsHref} className={buttonVariants()}>
      <Plus aria-hidden="true" />
      Add a customer
    </Link>
  ) : undefined;

  if (wanted === "sale" && canEdit) {
    return <Navigate replace to={saleNewPath(context.orgId!)} />;
  }

  return (
    <ListPage
      operational
      title="Customer accounts"
      description="What each customer owes, what is overdue, and their statements."
      actions={<ModuleReportLink />}
      filters={
        <ListHeader
          icon={<HandCoins />}
          objectLabel="Customer accounts"
          title="All customers"
          primaryAction={recordSale}
          actions={
            <ExportButton
              // The export route has no over-limit filter: the file would list every customer, not the ones on screen.
              unavailableReason={
                show === "over_limit"
                  ? "Clear the over credit limit filter to export"
                  : undefined
              }
              spec={{
                route: "customer-accounts/export",
                name: "customers",
                query: {
                  q: search,
                  only_owing: show === "owing",
                  overdue: show === "overdue",
                },
              }}
            />
          }
          chips={chips}
          onClearChips={() => changeShow("")}
        />
      }
    >
      {sortCapped && (
        <p className="text-secondary" role="status">
          Sorting covers the first {loaded.length} of {total} customers. Search
          to narrow the list.
        </p>
      )}
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "customer-accounts" }}
        mode="server"
        label="Customer accounts"
        itemLabel={["customer", "customers"]}
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.client_id)}
        rowCount={sorting ? loaded.length : total}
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
              {SHOW_VALUES.filter(
                (value) =>
                  value !== "over_limit" ||
                  show === "over_limit" ||
                  (summary?.customers_over_limit ?? 0) > 0,
              ).map((value) => (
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
        emptyTitle="No customers yet"
        emptyDescription={
          canAddCustomer
            ? "Add a customer first. Then record their sales and payments here."
            : "Customers will appear here once they are added."
        }
        emptyAction={addCustomer}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {dialog?.kind === "choose-payment" && (
        <ChooseCustomerDialog
          close={() => setDialog(null)}
          onChoose={(row) => setDialog({ kind: "payment", row })}
        />
      )}
      {dialog?.kind === "payment" && (
        <PaymentDialog
          clientId={dialog.row.client_id}
          clientName={dialog.row.name}
          balanceMinor={dialog.row.balance_minor}
          close={() => setDialog(null)}
          quiet
          onRecorded={(entry, name) =>
            receipts.announcePayment(entry, name, dialog.row.phone)
          }
        />
      )}
      {dialog?.kind === "import" && (
        <Suspense fallback={null}>
          <CustomerImportDialog close={() => setDialog(null)} />
        </Suspense>
      )}
      {receipts.view}
    </ListPage>
  );
}

function AccountsReport() {
  const { organization } = useWorkspace();
  const [params] = useSearchParams();
  const { query } = useAccountListing(params);
  const summary = query.data?.summary;
  return (
    <ModuleReportPage title="Customer accounts report">
      {query.isError ? (
        <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <SummaryStrip label="Account totals">
          <SummaryTile label="Total owed" icon={HandCoins} tone="info"
            pending={query.isPending}
            value={summary ? <MoneyText minor={summary.total_owed_minor} currency={organization.currency} /> : "Unavailable"}
            scope="Across all customers" />
          <SummaryTile label="Customers owing" icon={UsersRound} tone="neutral"
            pending={query.isPending} value={summary?.customers_owing ?? "Unavailable"}
            scope="With a balance to pay" />
          <SummaryTile label="Overdue" icon={Clock} tone={(summary?.overdue_minor ?? 0) > 0 ? "danger" : "neutral"}
            pending={query.isPending}
            value={summary ? <MoneyText minor={summary.overdue_minor} currency={organization.currency} /> : "Unavailable"}
            scope="Past the due date" />
        </SummaryStrip>
      )}
    </ModuleReportPage>
  );
}
