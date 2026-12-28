import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Ban, MessageCircle, Plus, Printer, Truck, UserRound } from "lucide-react";
import {
  Button,
  ButtonGroup,
  buttonVariants,
  Combobox,
  CurrencyAmount,
  DataTable,
  DateField,
  DateText,
  FilterField,
  IconButton,
  InlineAlert,
  RowActions,
  Select,
  StatusBadge,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type ComboboxOption,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useCustomerSearch } from "../../api/accounts";
import { clientsApi } from "../../api/clients";
import { useClientSearch } from "../../api/record-search";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import {
  SALES_PAGE_SIZE,
  useSales,
  type SaleRow,
} from "../../api/sales";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { formatMoney } from "../../domain/money";
import {
  customerName,
  methodLabel,
  useDebounced,
  VoidDialog,
} from "../customer-accounts/public";
import {
  CLIENT_PARAM,
  PAYMENT_METHOD_PARAM,
  SALE_DATE_FROM_PARAM,
  SALE_DATE_TO_PARAM,
  STATUS_PARAM,
  extractNoteTag,
  hasReceipt,
  isOverdue,
  isVoidSale,
  listParams,
  readClientId,
  readPaymentMethodParam,
  readSaleDateParam,
  readStatusFilter,
  saleDateRangeIsReversed,
  saleEntry,
  salePaymentMethodLabel,
  salePaymentMethods,
  statusFilterLabels,
  statusFilters,
  type StatusFilter,
} from "./model";
import { useSaleReceipt } from "./use-sale-receipt";
import "./sales.css";

/** How long typing must pause before a search request is sent. */
const SEARCH_DELAY_MS = 300;

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  );
}

/**
 * Customer filter: the server searches names and phones as you type (the same search the Record sale dialog uses) and
 * the chosen customer stays selectable even when a later search no longer lists them.
 */
function CustomerFilter({
  clientId,
  onChange,
}: {
  clientId: number | null;
  onChange: (id: number | null) => void;
}) {
  const [typed, setTyped] = useState("");
  const search = useCustomerSearch(useDebounced(typed, SEARCH_DELAY_MS));
  const clients = useClientSearch(clientId !== null, clientId ?? undefined);
  const options = useMemo<ComboboxOption[]>(() => {
    const list = (search.data?.data ?? []).map(
      (row): ComboboxOption => ({
        value: String(row.client_id),
        label: row.name || `Customer ${row.client_id}`,
        description: row.phone || undefined,
      }),
    );
    if (clientId !== null && !list.some((o) => o.value === String(clientId))) {
      const known = clients.data?.find((client) => client.id === clientId);
      list.unshift({
        value: String(clientId),
        label: known ? customerName(known) : `Customer ${clientId}`,
      });
    }
    return list;
  }, [search.data, clients.data, clientId]);
  return (
    <FilterField label="Customer">
      <Combobox
        aria-label="Customer"
        placeholder="All customers"
        clearable
        clearLabel="Show all customers"
        options={options}
        value={clientId === null ? null : String(clientId)}
        onValueChange={(value) => {
          setTyped("");
          onChange(value === null ? null : Number(value));
        }}
        onInput={(event) => setTyped(event.currentTarget.value)}
        onBlur={() => setTyped("")}
      />
    </FilterField>
  );
}

/**
 * The sales register: every sale across customers, server-paged, with status, customer and search filters (all in the
 * URL) and sorting by date or amount. A row opens the sale; the bill number is its link, so keyboard and screen reader
 * users never depend on clicking the row.
 */
export function SalesRegister({ newSaleHref }: { newSaleHref?: string }) {
  const { context, organization, role } = useWorkspace();
  const { store } = useAuth();
  const navigate = useNavigate();
  const manager = canManage(role);
  const base = `/org/${context.orgId}`;
  const [params, setParams] = useSearchParams();
  const [voiding, setVoiding] = useState<SaleRow | null>(null);
  const receipt = useSaleReceipt();

  const table = readTableState(params);
  // The shared reader defaults to 20 rows; the register shows 50 unless the URL says otherwise.
  if (!params.has("table.size")) table.pagination.pageSize = SALES_PAGE_SIZE;
  const status = readStatusFilter(params);
  const clientId = readClientId(params);
  const dateFromState = readSaleDateParam(params, SALE_DATE_FROM_PARAM);
  const dateToState = readSaleDateParam(params, SALE_DATE_TO_PARAM);
  const methodState = readPaymentMethodParam(params);
  const dateFrom = dateFromState.value;
  const dateTo = dateToState.value;
  const paymentMethod = methodState.value;
  const reversedDates = saleDateRangeIsReversed(dateFrom, dateTo);
  const invalidFilterReasons: string[] = [];
  if (dateFromState.invalid)
    invalidFilterReasons.push(`Sale date from "${dateFromState.raw}" is not a valid date.`);
  if (dateToState.invalid)
    invalidFilterReasons.push(`Sale date to "${dateToState.raw}" is not a valid date.`);
  if (reversedDates)
    invalidFilterReasons.push("End date cannot be before start date.");
  if (methodState.invalid)
    invalidFilterReasons.push(`Payment method "${methodState.raw}" is not recognized.`);
  const hasInvalidFilters = invalidFilterReasons.length > 0;
  // Single-record lookup shares the cache key with `useClientSearch` inside `CustomerFilter`
  // so bookmarked `?client=<id>` resolves without eagerly fetching the 50-row customer list.
  const selectedCustomer = useQuery({
    queryKey: queryKey(context, "clients", "search-selected", clientId ?? undefined),
    queryFn: ({ signal }) =>
      clientsApi.search(
        store.api,
        context,
        { id: clientId!, limit: 1, include_archived: true },
        signal,
      ),
    enabled: clientId !== null,
    retry: false,
  });
  const selectedCustomerRow =
    clientId !== null ? selectedCustomer.data?.data[0] : undefined;
  const selectedCustomerChipLabel = selectedCustomerRow
    ? `Customer: ${customerName(selectedCustomerRow)}`
    : selectedCustomer.isPending
      ? "Customer: Loading…"
      : "Customer: Unavailable";
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = useSales(
    listParams({
      status,
      clientId,
      dateFrom,
      dateTo,
      paymentMethod,
      q: search,
      sorting: table.sorting,
      limit: pageSize,
      offset: pageIndex * pageSize,
    }),
    !hasInvalidFilters,
  );
  const rows = useMemo(
    () => (hasInvalidFilters ? [] : (query.data?.data ?? [])),
    [hasInvalidFilters, query.data],
  );

  // "Clear filters" resets the search and our own filters in one click; both write the URL from this render's params,
  // so the newest filter values are kept here and re-applied to every table-state write.
  type RegisterFilters = {
    status: StatusFilter;
    clientId: number | null;
    dateFrom: string;
    dateTo: string;
    paymentMethod: string;
  };
  const latest = useRef<RegisterFilters>({
    status,
    clientId,
    dateFrom: dateFromState.raw,
    dateTo: dateToState.raw,
    paymentMethod: methodState.raw,
  });
  useEffect(() => {
    latest.current = {
      status,
      clientId,
      dateFrom: dateFromState.raw,
      dateTo: dateToState.raw,
      paymentMethod: methodState.raw,
    };
  }, [status, clientId, dateFromState.raw, dateToState.raw, methodState.raw]);
  function withFilters(updated: URLSearchParams, next: RegisterFilters) {
    if (next.status !== "all") updated.set(STATUS_PARAM, next.status);
    else updated.delete(STATUS_PARAM);
    if (next.clientId !== null) updated.set(CLIENT_PARAM, String(next.clientId));
    else updated.delete(CLIENT_PARAM);
    if (next.dateFrom) updated.set(SALE_DATE_FROM_PARAM, next.dateFrom);
    else updated.delete(SALE_DATE_FROM_PARAM);
    if (next.dateTo) updated.set(SALE_DATE_TO_PARAM, next.dateTo);
    else updated.delete(SALE_DATE_TO_PARAM);
    if (next.paymentMethod)
      updated.set(PAYMENT_METHOD_PARAM, next.paymentMethod);
    else updated.delete(PAYMENT_METHOD_PARAM);
    return updated;
  }
  function changeFilters(next: Partial<RegisterFilters>) {
    const merged: RegisterFilters = {
      status,
      clientId,
      dateFrom: dateFromState.raw,
      dateTo: dateToState.raw,
      paymentMethod: methodState.raw,
      ...next,
    };
    const updated = withFilters(new URLSearchParams(params), merged);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const filtered =
    status !== "all" ||
    clientId !== null ||
    dateFromState.raw !== "" ||
    dateToState.raw !== "" ||
    methodState.raw !== "" ||
    search !== "";
  const filterChips: FilterChip[] = [];
  if (clientId !== null)
    filterChips.push({
      id: CLIENT_PARAM,
      label: selectedCustomerChipLabel,
      onRemove: () => changeFilters({ clientId: null }),
    });
  if (dateFrom)
    filterChips.push({
      id: SALE_DATE_FROM_PARAM,
      label: `From: ${dateFrom}`,
      onRemove: () => changeFilters({ dateFrom: "" }),
    });
  else if (dateFromState.invalid)
    filterChips.push({
      id: SALE_DATE_FROM_PARAM,
      label: `From: invalid (${dateFromState.raw})`,
      onRemove: () => changeFilters({ dateFrom: "" }),
    });
  if (dateTo)
    filterChips.push({
      id: SALE_DATE_TO_PARAM,
      label: `To: ${dateTo}`,
      onRemove: () => changeFilters({ dateTo: "" }),
    });
  else if (dateToState.invalid)
    filterChips.push({
      id: SALE_DATE_TO_PARAM,
      label: `To: invalid (${dateToState.raw})`,
      onRemove: () => changeFilters({ dateTo: "" }),
    });
  if (paymentMethod)
    filterChips.push({
      id: PAYMENT_METHOD_PARAM,
      label: `Method: ${salePaymentMethodLabel(paymentMethod)}`,
      onRemove: () => changeFilters({ paymentMethod: "" }),
    });
  else if (methodState.invalid)
    filterChips.push({
      id: PAYMENT_METHOD_PARAM,
      label: `Method: invalid (${methodState.raw})`,
      onRemove: () => changeFilters({ paymentMethod: "" }),
    });

  // Not memoized: the row actions close over the receipt hook and the current role.
  const columns: ColumnDef<SaleRow>[] = [
    tableTokenColumn({
      id: "date",
      header: "Date",
      enableSorting: true,
      accessorFn: (sale) => sale.entry_date,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    }),
    tableTokenColumn(
      {
        id: "reference",
        enableHiding: false,
        header: "Bill no",
        enableSorting: false,
        cell: ({ row }) => {
          const outlet =
            row.original.outlet?.trim() || extractNoteTag(row.original.note, "Outlet");
          return (
            <div className="flex flex-col">
              <Link to={`${base}/sales/${row.original.id}`} data-sale-link>
                {row.original.reference_no || `Sale ${row.original.id}`}
              </Link>
              {outlet && (
                <span className="text-xs text-muted font-medium">{outlet}</span>
              )}
            </div>
          );
        },
      },
      "reference",
    ),
    tableTextColumn({
      id: "customer",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <Link
          to={`${base}/customer_accounts/${row.original.client_id}`}
          title={row.original.client_name || undefined}
        >
          {row.original.client_name || `Customer ${row.original.client_id}`}
        </Link>
      ),
    }),
    tableTextColumn({
      id: "items",
      header: "Items",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.items_summary ? (
          <span>{row.original.items_summary}</span>
        ) : (
          <Unset />
        ),
    }),
    tableAmountColumn({
      id: "amount",
      header: "Total",
      enableSorting: true,
      accessorFn: (sale) => sale.amount_minor,
      cell: ({ row }) => (
        <span className={isVoidSale(row.original) ? "sales-void-amount" : undefined}>
          <CurrencyAmount
            minor={row.original.amount_minor}
            currency={row.original.currency || organization.currency}
          />
        </span>
      ),
    }),
    tableAmountColumn({
      id: "paid",
      header: "Paid",
      enableSorting: false,
      cell: ({ row }) =>
        isVoidSale(row.original) ? (
          <Unset />
        ) : (
          <CurrencyAmount
            minor={row.original.settled_minor}
            currency={row.original.currency || organization.currency}
          />
        ),
    }),
    tableAmountColumn({
      id: "balance",
      header: "Balance",
      enableSorting: false,
      cell: ({ row }) =>
        isVoidSale(row.original) ? (
          <Unset />
        ) : (
          <CurrencyAmount
            minor={row.original.remaining_minor}
            currency={row.original.currency || organization.currency}
          />
        ),
    }),
    tableTokenColumn({
      id: "status",
      header: "Status",
      enableSorting: false,
      cell: ({ row }) => {
        const sale = row.original;
        const currency = sale.currency || organization.currency;
        return (
          <span className="sales-status">
            <StatusBadge domain="sale" value={sale.status} />
            {isOverdue(sale) && <StatusBadge domain="sale" value="overdue" />}
            {!isVoidSale(sale) && sale.remaining_minor > 0 && (
              <span className="sales-balance-note">
                Balance {formatMoney(sale.remaining_minor, currency)}
              </span>
            )}
          </span>
        );
      },
    }),
    tableTokenColumn({
      id: "method",
      header: "Method",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.is_cash_sale && row.original.method ? (
          methodLabel(row.original.method)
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
        const sale = row.original;
        const items: RowActionItem[] = [];
        if (hasReceipt(sale))
          items.push(
            {
              label: "Receipt (A4 PDF)",
              icon: <Printer />,
              onSelect: () => void receipt.show(sale.id, "a4"),
            },
            {
              label: "Delivery Challan (PDF)",
              icon: <Truck />,
              onSelect: () => void receipt.showChallanById(sale.id, "a4"),
            },
            {
              label: "Share via WhatsApp",
              icon: <MessageCircle />,
              onSelect: () => void receipt.shareWhatsAppById(sale.id),
            },
          );
        items.push({
          label: "Open customer statement",
          icon: <UserRound />,
          href: `${base}/customer_accounts/${sale.client_id}`,
        });
        if (manager && !isVoidSale(sale))
          items.push({
            label: "Void",
            icon: <Ban />,
            destructive: true,
            // Open the dialog after the modal kebab menu has fully closed (Radix leaves pointer-events: none).
            onSelect: () => window.setTimeout(() => setVoiding(sale), 0),
          });
        return (
          <div className="flex items-center justify-end gap-1">
            {!isVoidSale(sale) && (
              <IconButton
                label={`Print receipt for ${sale.reference_no || sale.id}`}
                variant="ghost"
                size="sm"
                onClick={() => void receipt.show(sale.id, "a4")}
              >
                <Printer aria-hidden="true" />
              </IconButton>
            )}
            <RowActions
              subject={sale.reference_no || `sale ${sale.id}`}
              items={items}
            />
          </div>
        );
      },
      },
      "actions",
    ),
  ];

  // Clicking anywhere on a row opens the sale. Links, buttons and menus keep their own behaviour.
  function openRow(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest("a, button, input, select, textarea, label, [role='menu']"))
      return;
    const href = target
      .closest("tbody tr")
      ?.querySelector("a[data-sale-link]")
      ?.getAttribute("href");
    if (href) void navigate(href);
  }

  return (
    // The row click is a mouse convenience only: every row has the bill-number link and a View action for the keyboard.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div className="sales-table" onClick={openRow}>
      {hasInvalidFilters && (
        <div className="mb-3">
          <InlineAlert tone="warning">
            {invalidFilterReasons.join(" ")} Results are paused until the invalid
            filter is corrected or removed.
          </InlineAlert>
        </div>
      )}
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "sales-register" }}
        mode="server"
        label="Sales"
        itemLabel={["sale", "sales"]}
        data={rows}
        rowCount={hasInvalidFilters ? 0 : (query.data?.total ?? 0)}
        columns={columns}
        getRowId={(sale) => String(sale.id)}
        state={table}
        onStateChange={(state) =>
          setParams(
            withFilters(writeTableState(params, state), latest.current),
            { replace: true },
          )
        }
        filters={
          <>
            <ButtonGroup label="Status" className="sales-filter-status">
              {statusFilters.map((key) => (
                <Button
                  key={key}
                  variant="secondary"
                  size="sm"
                  aria-pressed={status === key}
                  onClick={() => changeFilters({ status: key })}
                >
                  {statusFilterLabels[key]}
                </Button>
              ))}
            </ButtonGroup>
            <CustomerFilter
              clientId={clientId}
              onChange={(id) => changeFilters({ clientId: id })}
            />
          </>
        }
        filterPanel={
          <>
            <FilterField label="Sale date from">
              <DateField
                value={dateFrom}
                max={dateTo || undefined}
                onValueChange={(value) => changeFilters({ dateFrom: value })}
              />
            </FilterField>
            <FilterField label="Sale date to">
              <DateField
                value={dateTo}
                min={dateFrom || undefined}
                onValueChange={(value) => changeFilters({ dateTo: value })}
              />
            </FilterField>
            {reversedDates && (
              <p role="alert" className="sales-range-error">
                End date cannot be before start date.
              </p>
            )}
            <FilterField label="Payment method">
              <Select
                aria-label="Payment method"
                value={paymentMethod ?? ""}
                onChange={(event) => {
                  const value = event.target.value;
                  changeFilters({ paymentMethod: value });
                }}
              >
                <option value="">All methods</option>
                {salePaymentMethods.map((method) => (
                  <option key={method} value={method}>
                    {salePaymentMethodLabel(method)}
                  </option>
                ))}
              </Select>
              <span className="text-xs text-muted">
                Cash sales only (not later credit allocations).
              </span>
            </FilterField>
          </>
        }
        filterChips={filterChips.length > 0 ? filterChips : undefined}
        isFiltered={filtered}
        onResetFilters={() =>
          changeFilters({
            status: "all",
            clientId: null,
            dateFrom: "",
            dateTo: "",
            paymentMethod: "",
          })
        }
        resultCount
        emptyTitle={hasInvalidFilters ? "Fix invalid filter to view sales" : "No sales yet"}
        emptyDescription={
          hasInvalidFilters
            ? "Correct or remove the highlighted filter above to load matching sales."
            : newSaleHref
              ? "Record a sale and it will show up here with its status and balance."
              : "Sales will appear here when they are recorded."
        }
        emptyAction={
          hasInvalidFilters ? undefined : newSaleHref ? (
            <Link to={newSaleHref} className={buttonVariants()}>
              <Plus aria-hidden="true" />
              Record your first sale
            </Link>
          ) : undefined
        }
        loading={!hasInvalidFilters && query.isPending}
        error={!hasInvalidFilters && query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {receipt.view}
      {voiding && (
        <VoidDialog entry={saleEntry(voiding)} close={() => setVoiding(null)} />
      )}
    </div>
  );
}
