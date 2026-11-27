import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Ban, Eye, MessageCircle, Plus, Printer, Truck, UserRound } from "lucide-react";
import {
  Button,
  ButtonGroup,
  buttonVariants,
  Combobox,
  DataTable,
  DateText,
  FilterField,
  IconButton,
  MoneyText,
  RowActions,
  StatusBadge,
  readTableState,
  writeTableState,
  type ComboboxOption,
  type RowActionItem,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useCustomerSearch } from "../../api/accounts";
import { useClients } from "../../api/resource-hooks";
import {
  SALES_PAGE_SIZE,
  useSales,
  type SaleRow,
} from "../../api/sales";
import { canManage } from "../../auth/permissions";
import { ExportButton } from "../exports/public";
import { useWorkspace } from "../../app/workspace-context";
import { formatMoney } from "../../domain/money";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import {
  customerName,
  methodLabel,
  useDebounced,
  VoidDialog,
} from "../customer-accounts/public";
import {
  CLIENT_PARAM,
  STATUS_PARAM,
  extractNoteTag,
  hasReceipt,
  isOverdue,
  isVoidSale,
  listParams,
  readClientId,
  readStatusFilter,
  saleEntry,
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
  const clients = useClients();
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
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageSize, pageIndex } = table.pagination;
  const query = useSales(
    listParams({
      status,
      clientId,
      q: search,
      sorting: table.sorting,
      limit: pageSize,
      offset: pageIndex * pageSize,
    }),
  );
  const rows = useMemo(() => query.data?.data ?? [], [query.data]);

  // "Clear filters" resets the search and our own filters in one click; both write the URL from this render's params,
  // so the newest filter values are kept here and re-applied to every table-state write.
  const latest = useRef({ status, clientId });
  useEffect(() => {
    latest.current = { status, clientId };
  }, [status, clientId]);
  function withFilters(
    updated: URLSearchParams,
    next: { status: StatusFilter; clientId: number | null },
  ) {
    if (next.status !== "all") updated.set(STATUS_PARAM, next.status);
    else updated.delete(STATUS_PARAM);
    if (next.clientId !== null) updated.set(CLIENT_PARAM, String(next.clientId));
    else updated.delete(CLIENT_PARAM);
    return updated;
  }
  function changeFilters(
    next: Partial<{ status: StatusFilter; clientId: number | null }>,
  ) {
    latest.current = { ...latest.current, ...next };
    const updated = withFilters(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const filtered = status !== "all" || clientId !== null || search !== "";

  // Not memoized: the row actions close over the receipt hook and the current role.
  const columns: ColumnDef<SaleRow>[] = [
    {
      id: "date",
      header: "Date",
      enableSorting: true,
      accessorFn: (sale) => sale.entry_date,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "reference",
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
    {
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
    },
    {
      id: "items",
      header: "Items",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.items_summary ? (
          <span title={row.original.items_summary}>
            {row.original.items_summary}
          </span>
        ) : (
          <Unset />
        ),
    },
    {
      id: "amount",
      header: "Total",
      enableSorting: true,
      meta: { align: "right" },
      accessorFn: (sale) => sale.amount_minor,
      cell: ({ row }) => (
        <span className={isVoidSale(row.original) ? "sales-void-amount" : undefined}>
          <MoneyText
            minor={row.original.amount_minor}
            currency={row.original.currency || organization.currency}
          />
        </span>
      ),
    },
    {
      id: "paid",
      header: "Paid",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        isVoidSale(row.original) ? (
          <Unset />
        ) : (
          <MoneyText
            minor={row.original.settled_minor}
            currency={row.original.currency || organization.currency}
          />
        ),
    },
    {
      id: "balance",
      header: "Balance",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        isVoidSale(row.original) ? (
          <Unset />
        ) : (
          <MoneyText
            minor={row.original.remaining_minor}
            currency={row.original.currency || organization.currency}
          />
        ),
    },
    {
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
    },
    {
      id: "method",
      header: "Method",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.is_cash_sale && row.original.method ? (
          methodLabel(row.original.method)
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
        const sale = row.original;
        const items: RowActionItem[] = [];
        if (hasReceipt(sale))
          items.push(
            {
              label: "Receipt (Thermal 80mm)",
              icon: <Printer />,
              onSelect: () => void receipt.show(sale.id, "thermal_80mm"),
            },
            {
              label: "Receipt (Thermal 58mm)",
              icon: <Printer />,
              onSelect: () => void receipt.show(sale.id, "thermal_58mm"),
            },
            {
              label: "Receipt (A5)",
              icon: <Printer />,
              onSelect: () => void receipt.show(sale.id, "a5"),
            },
            {
              label: "Receipt (A4)",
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
                onClick={() => void receipt.show(sale.id, "thermal_80mm")}
              >
                <Printer aria-hidden="true" />
              </IconButton>
            )}
            <RowActions
              subject={sale.reference_no || `sale ${sale.id}`}
              primary={{
                label: "View",
                icon: <Eye />,
                href: `${base}/sales/${sale.id}`,
              }}
              items={items}
            />
          </div>
        );
      },
    },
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
      <DataTable
        mode="server"
        label="Sales"
        itemLabel={["sale", "sales"]}
        data={rows}
        rowCount={query.data?.total ?? 0}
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
            {(() => {
              const exportQuery = {
                ...listParams({
                  status,
                  clientId,
                  q: search,
                  sorting: table.sorting,
                  limit: 1,
                  offset: 0,
                }),
                limit: undefined,
                offset: undefined,
              };
              const standardSpec = {
                route: "sales/export",
                name: "sales",
                query: exportQuery,
              };
              return (
                <ExportButton
                  label="Export"
                  spec={standardSpec}
                  variants={[
                    {
                      id: "standard",
                      label: "Sales register (CSV)",
                      description: "Standard sales ledger with items & totals",
                      spec: standardSpec,
                    },
                    {
                      id: "daybook",
                      label:
                        orgTaxJurisdiction(organization) === "uae"
                          ? "Daybook & VAT report (CSV)"
                          : "Daybook & GST report (CSV)",
                      description:
                        orgTaxJurisdiction(organization) === "uae"
                          ? "Includes VAT breakdown, outlet & salesperson"
                          : "Includes GST splits, outlet & salesperson",
                      spec: {
                        route: "sales/export/daybook",
                        name: "daybook",
                        query: exportQuery,
                      },
                    },
                    {
                      id: "tally",
                      label:
                        orgTaxJurisdiction(organization) === "uae"
                          ? "Accounting Voucher XML (Import file)"
                          : "Tally Prime XML (Import file)",
                      description: "Direct sales voucher XML for accounting import",
                      spec: {
                        route: "sales/export/tally",
                        name: "tally-sales",
                        extension: "xml",
                        query: exportQuery,
                      },
                    },
                  ]}
                />
              );
            })()}
          </>
        }
        isFiltered={filtered}
        onResetFilters={() => changeFilters({ status: "all", clientId: null })}
        resultCount
        emptyTitle="No sales yet"
        emptyDescription={
          newSaleHref
            ? "Record a sale and it will show up here with its status and balance."
            : "Sales will appear here when they are recorded."
        }
        emptyAction={
          newSaleHref ? (
            <Link to={newSaleHref} className={buttonVariants()}>
              <Plus aria-hidden="true" />
              Record your first sale
            </Link>
          ) : undefined
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {receipt.view}
      {voiding && (
        <VoidDialog entry={saleEntry(voiding)} close={() => setVoiding(null)} />
      )}
    </div>
  );
}
