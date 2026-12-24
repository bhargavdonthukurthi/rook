import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Package, Plus, Users } from "lucide-react";
import {
  Button,
  Combobox,
  DataTable,
  ErrorState,
  FilterField,
  ListHeader,
  Select,
  SummaryStrip,
  SummaryTile,
  readTableState,
  writeTableState,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { useGoodsList, useGoodsSummary } from "../../api/goods";
import { useClientSearch } from "../../api/record-search";
import { safeMessage } from "../../api/errors";
import {
  canEditRecords,
  canManage,
  canUseCounter,
} from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { today as shopToday } from "../../domain/dates";
import { clientDisplayName } from "../clients/public";
import { goodsColumns } from "./goods-columns";
import {
  OLD_HOLDING_DAYS,
  goodsStatusOptions,
  isHeldLongerThan,
  readStatus,
  type GoodsStatusParam,
} from "./model";
import { useDebouncedValue } from "./use-debounced";
import { ExportButton } from "../exports/public";
import { useGoodsDialogs } from "./use-goods-dialogs";

/** URL parameters that carry the filters next to the shared `table.*` state. */
const STATUS_PARAM = "status";
const CUSTOMER_PARAM = "customer";
/** `older=1` keeps only the loaded rows held longer than OLD_HOLDING_DAYS; it is applied in the browser. */
const OLDER_PARAM = "older";
const DEFAULT_STATUS: GoodsStatusParam = "held";

type Filters = {
  status: GoodsStatusParam;
  customer: string;
  older: boolean;
};

function applyFilters(params: URLSearchParams, filters: Filters) {
  if (filters.status === DEFAULT_STATUS) params.delete(STATUS_PARAM);
  else params.set(STATUS_PARAM, filters.status);
  if (filters.customer) params.set(CUSTOMER_PARAM, filters.customer);
  else params.delete(CUSTOMER_PARAM);
  if (filters.older) params.set(OLDER_PARAM, "1");
  else params.delete(OLDER_PARAM);
  return params;
}

export default function GoodsPage() {
  const [params] = useSearchParams();
  return params.get("section") === "report" ? <GoodsReport /> : <GoodsRecords />;
}

function GoodsRecords() {
  const { context, organization, role, modules } = useWorkspace();
  const statements = modules.includes("customer_accounts");
  const base = `/org/${context.orgId}`;
  const canEdit = canEditRecords(role);
  // Taking goods in and releasing them is counter work: a cashier does it, but cannot edit or delete a holding.
  const counter = canUseCounter(role);
  const manager = canManage(role);
  const [params, setParams] = useSearchParams();
  const status = readStatus(params.get(STATUS_PARAM));
  const customerRaw = params.get(CUSTOMER_PARAM) ?? "";
  const customer = /^\d+$/.test(customerRaw) ? customerRaw : "";
  const older = params.get(OLDER_PARAM) === "1";
  const tableState = readTableState(params);
  const search = useDebouncedValue(tableState.globalFilter.trim());
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const clients = useClientSearch(
    customerSearchOpen || Boolean(customer),
    Number(customer) || undefined,
  );
  const list = useGoodsList({
    status,
    clientId: customer ? Number(customer) : undefined,
    q: search,
    limit: tableState.pagination.pageSize,
    offset: tableState.pagination.pageIndex * tableState.pagination.pageSize,
  });
  const { actions, dialogs } = useGoodsDialogs({ canDeleteReleases: manager });
  // Read on every render so "days held" is right after midnight too; the string is stable within a day.
  // The shop's calendar day (the organization timezone), not the browser's.
  const today = shopToday(organization);

  // DataTable resets its search and our filters in one click ("Clear filters"); both write the URL
  // from this render's params, so the newest filters are kept here and re-applied to each write.
  const latest = useRef<Filters>({ status, customer, older });
  useEffect(() => {
    latest.current = { status, customer, older };
  }, [status, customer, older]);
  function changeFilters(next: Partial<Filters>) {
    latest.current = { ...latest.current, ...next };
    const updated = applyFilters(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }

  const customers = useMemo(
    () =>
      [...(clients.data ?? [])].sort((a, b) =>
        clientDisplayName(a).localeCompare(clientDisplayName(b)),
      ),
    [clients.data],
  );
  const customerName =
    customers.find((c) => String(c.id) === customer)?.name ?? `#${customer}`;
  const chips: FilterChip[] = [
    ...(status !== DEFAULT_STATUS
      ? [
          {
            id: STATUS_PARAM,
            label: `Status: ${goodsStatusOptions.find((o) => o.value === status)?.label}`,
            onRemove: () => changeFilters({ status: DEFAULT_STATUS }),
          },
        ]
      : []),
    ...(customer
      ? [
          {
            id: CUSTOMER_PARAM,
            label: `Customer: ${customerName}`,
            onRemove: () => changeFilters({ customer: "" }),
          },
        ]
      : []),
    ...(older
      ? [
          {
            id: OLDER_PARAM,
            label: `Held over ${OLD_HOLDING_DAYS} days (this page)`,
            onRemove: () => changeFilters({ older: false }),
          },
        ]
      : []),
  ];
  const filtered = status !== DEFAULT_STATUS || customer !== "" || older;
  // The list API cannot filter by age, so this works on the rows that are loaded (the current page).
  const rows = useMemo(() => {
    const loaded = list.data?.data ?? [];
    return older
      ? loaded.filter((row) => isHeldLongerThan(row, OLD_HOLDING_DAYS, today))
      : loaded;
  }, [list.data, older, today]);

  const columns = useMemo(
    () =>
      goodsColumns({
        customerHref: (id) =>
          statements
            ? `${base}/customer_accounts/${id}`
            : `${base}/clients/${id}`,
        today,
        showCustomer: true,
        canEdit,
        canCounter: counter,
        canManage: manager,
        actions,
      }),
    [base, statements, today, canEdit, counter, manager, actions],
  );
  const takeInGoods = counter ? (
    <Button onClick={actions.receive}>
      <Plus aria-hidden="true" />
      Take in goods
    </Button>
  ) : undefined;
  return (
    <ListPage
      operational
      title="Goods held"
      description={`Goods you hold for customers. Each receipt stays on the list until it is released.${counter ? "" : " You can view goods held but not change it."}`}
      actions={<ModuleReportLink />}
      filters={
        <ListHeader
          icon={<Package />}
          objectLabel="Goods held"
          title="All holdings"
          primaryAction={takeInGoods}
          actions={
            <ExportButton
              // "Held over 30 days" is applied in the browser; the export route cannot reproduce it.
              unavailableReason={
                older
                  ? `Clear the Held over ${OLD_HOLDING_DAYS} days filter to export`
                  : undefined
              }
              spec={{
                route: "goods-ledger/export",
                name: "goods-held",
                query: {
                  status,
                  client_id: customer ? Number(customer) : undefined,
                  q: search,
                },
              }}
            />
          }
          chips={chips}
          onClearChips={() =>
            changeFilters({ status: DEFAULT_STATUS, customer: "", older: false })
          }
        />
      }
    >
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "goods-ledger" }}
        mode="server"
        label="Goods held"
        itemLabel={["holding", "holdings"]}
        data={rows}
        rowCount={list.data?.total ?? 0}
        columns={columns}
        getRowId={(row) => String(row.id)}
        state={tableState}
        onStateChange={(state) =>
          setParams(
            applyFilters(writeTableState(params, state), latest.current),
            {
              replace: true,
            },
          )
        }
        filters={
          <>
            <FilterField label="Customer">
              <div onFocusCapture={() => { if (!customerSearchOpen) setCustomerSearchOpen(true); }}>
              <Combobox
                aria-label="Customer"
                value={customer || null}
                onValueChange={(value) => changeFilters({ customer: value ?? "" })}
                options={customers.map((c) => ({ value: String(c.id), label: clientDisplayName(c) }))}
                placeholder="All customers"
                clearable
                onQueryChange={(q) => {
                  if (!customerSearchOpen) setCustomerSearchOpen(true);
                  clients.setQuery(q);
                }}
                filterOptions={false}
                loading={clients.isFetching}
                emptyText={clients.isError ? "Could not load customers." : "No matching customers."}
              />
              </div>
            </FilterField>
            <FilterField label="Status">
              <Select
                value={status}
                onChange={(event) =>
                  changeFilters({ status: readStatus(event.target.value) })
                }
              >
                {goodsStatusOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FilterField>
            <Button
              variant="secondary"
              aria-pressed={older}
              onClick={() => changeFilters({ older: !older })}
            >
              Held over {OLD_HOLDING_DAYS} days (this page)
            </Button>
          </>
        }
        isFiltered={filtered}
        onResetFilters={() =>
          changeFilters({ status: DEFAULT_STATUS, customer: "", older: false })
        }
        resultCount
        emptyTitle={
          status === "held" ? "No goods held right now" : "No holdings found"
        }
        emptyDescription={
          counter
            ? "Use Take in goods when a customer leaves something with you."
            : "Holdings will appear here when goods are received."
        }
        emptyAction={takeInGoods}
        loading={list.isPending}
        error={list.isError ? safeMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
      />
      {dialogs}
    </ListPage>
  );
}

function GoodsReport() {
  const summary = useGoodsSummary();
  return (
    <ModuleReportPage title="Goods held report">
      {summary.isError ? (
        <ErrorState description={safeMessage(summary.error)} onRetry={() => void summary.refetch()} />
      ) : (
        <SummaryStrip label="Goods held summary">
          <SummaryTile
            label="Customers with goods"
            icon={Users}
            tone="info"
            pending={summary.isPending}
            value={summary.data?.data.length ?? "Unavailable"}
            scope="Holding goods right now"
          />
          <SummaryTile
            label="Open holdings"
            icon={Package}
            tone="warning"
            pending={summary.isPending}
            value={summary.data?.total_open_holdings ?? "Unavailable"}
            scope="Not yet fully released"
          />
        </SummaryStrip>
      )}
    </ModuleReportPage>
  );
}
