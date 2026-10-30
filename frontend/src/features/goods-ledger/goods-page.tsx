import { useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { Package, Plus, Users } from "lucide-react";
import {
  Button,
  DataTable,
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
import { useGoodsList, useGoodsSummary } from "../../api/goods";
import { useClients } from "../../api/resource-hooks";
import { safeMessage } from "../../api/errors";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { clientDisplayName } from "../clients/schemas";
import { goodsColumns } from "./goods-columns";
import { goodsStatusOptions, readStatus, type GoodsStatusParam } from "./model";
import { useDebouncedValue } from "./use-debounced";
import { useGoodsDialogs } from "./use-goods-dialogs";

/** URL parameters that carry the filters next to the shared `table.*` state. */
const STATUS_PARAM = "status";
const CUSTOMER_PARAM = "customer";
const DEFAULT_STATUS: GoodsStatusParam = "held";

type Filters = { status: GoodsStatusParam; customer: string };

function applyFilters(params: URLSearchParams, filters: Filters) {
  if (filters.status === DEFAULT_STATUS) params.delete(STATUS_PARAM);
  else params.set(STATUS_PARAM, filters.status);
  if (filters.customer) params.set(CUSTOMER_PARAM, filters.customer);
  else params.delete(CUSTOMER_PARAM);
  return params;
}

export default function GoodsPage() {
  const { context, role } = useWorkspace();
  const base = `/org/${context.orgId}`;
  const canEdit = role !== "viewer";
  const manager = canManage(role);
  const [params, setParams] = useSearchParams();
  const status = readStatus(params.get(STATUS_PARAM));
  const customerRaw = params.get(CUSTOMER_PARAM) ?? "";
  const customer = /^\d+$/.test(customerRaw) ? customerRaw : "";
  const tableState = readTableState(params);
  const search = useDebouncedValue(tableState.globalFilter.trim());
  const clients = useClients();
  const summary = useGoodsSummary();
  const list = useGoodsList({
    status,
    clientId: customer ? Number(customer) : undefined,
    q: search,
    limit: tableState.pagination.pageSize,
    offset: tableState.pagination.pageIndex * tableState.pagination.pageSize,
  });
  const { actions, dialogs } = useGoodsDialogs({ canDeleteReleases: manager });
  const today = useMemo(() => localCalendarDate(new Date()), []);

  // DataTable resets its search and our filters in one click ("Clear filters"); both write the URL
  // from this render's params, so the newest filters are kept here and re-applied to each write.
  const latest = useRef<Filters>({ status, customer });
  useEffect(() => {
    latest.current = { status, customer };
  }, [status, customer]);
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
  ];
  const filtered = status !== DEFAULT_STATUS || customer !== "";

  const columns = useMemo(
    () =>
      goodsColumns({
        base,
        today,
        showCustomer: true,
        canEdit,
        canManage: manager,
        actions,
      }),
    [base, today, canEdit, manager, actions],
  );
  const receiveGoods = canEdit ? (
    <Button onClick={actions.receive}>
      <Plus aria-hidden="true" />
      Receive goods
    </Button>
  ) : undefined;
  const customersWithGoods = summary.data?.data.length;

  return (
    <ListPage
      title="Goods held"
      description="Goods you hold for customers. Each receipt stays on the list until it is released."
      metrics={
        <SummaryStrip label="Goods held summary">
          <SummaryTile
            label="Customers with goods"
            icon={Users}
            tone="info"
            pending={summary.isPending}
            value={customersWithGoods ?? "Unavailable"}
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
      }
      filters={
        <ListHeader
          icon={<Package />}
          objectLabel="Goods held"
          title="All holdings"
          primaryAction={receiveGoods}
          chips={chips}
          onClearChips={() =>
            changeFilters({ status: DEFAULT_STATUS, customer: "" })
          }
        />
      }
    >
      <DataTable
        mode="server"
        label="Goods held"
        itemLabel={["holding", "holdings"]}
        data={list.data?.data ?? []}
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
              <Select
                value={customer}
                onChange={(event) =>
                  changeFilters({ customer: event.target.value })
                }
              >
                <option value="">All customers</option>
                {customers.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {clientDisplayName(c)}
                  </option>
                ))}
              </Select>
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
          </>
        }
        isFiltered={filtered}
        onResetFilters={() =>
          changeFilters({ status: DEFAULT_STATUS, customer: "" })
        }
        resultCount
        emptyTitle={
          status === "held" ? "No goods held right now" : "No holdings found"
        }
        emptyDescription={
          canEdit
            ? "Use Receive goods when a customer leaves something with you."
            : "Holdings will appear here when goods are received."
        }
        emptyAction={receiveGoods}
        loading={list.isPending}
        error={list.isError ? safeMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
      />
      {dialogs}
    </ListPage>
  );
}
