import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { AlarmClock, CalendarClock, Hourglass, Timer, TriangleAlert } from "lucide-react";
import {
  CurrencyAmount,
  DataTable,
  DateField,
  ErrorState,
  FilterField,
  InlineAlert,
  MoneyText,
  SummaryStrip,
  SummaryTile,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import {
  agingBuckets,
  useAgingReport,
  type AgingBucket,
  type AgingRow,
} from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { dateOnly } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { useDebounced } from "../customer-accounts/public";
import { ExportButton } from "../exports/public";
import {
  AS_OF_PARAM,
  BUCKET_PARAM,
  bucketHints,
  bucketLabels,
  lateText,
  readBucket,
} from "./model";
import "./reports.css";

const SEARCH_DELAY_MS = 300;
const PAGE_SIZE = 50;
const bucketIcons = {
  not_due: CalendarClock,
  days_1_30: Timer,
  days_31_60: Hourglass,
  days_61_90: AlarmClock,
  over_90: TriangleAlert,
} as const;
const bucketTones = {
  not_due: "info",
  days_1_30: "neutral",
  days_31_60: "warning",
  days_61_90: "warning",
  over_90: "danger",
} as const;

/** A valid `YYYY-MM-DD` from the URL, or "" (the server then ages everything as of today in the shop's time zone). */
function readAsOf(raw: string | null): string {
  try {
    return raw ? dateOnly(raw) : "";
  } catch {
    return "";
  }
}

function Amount({ minor, currency }: { minor: number; currency: string }) {
  return minor === 0 ? (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  ) : (
    <CurrencyAmount minor={minor} currency={currency} />
  );
}

/**
 * Customer aging: what each customer still owes, by how late it is. The tiles are the bucket totals of the customers that
 * match the filters, and clicking one lists only the customers who owe something in that bucket. The amounts are what is
 * still unpaid after payments are applied to the oldest bills first, so a customer's total is their balance on the statement.
 */
export function AgingPanel() {
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const base = `/org/${context.orgId}`;
  const [params, setParams] = useSearchParams();
  const table = readTableState(params);
  if (!params.has("table.size")) table.pagination.pageSize = PAGE_SIZE;
  const asOf = readAsOf(params.get(AS_OF_PARAM));
  const bucket = readBucket(params);
  const search = useDebounced(table.globalFilter, SEARCH_DELAY_MS);
  const { pageIndex, pageSize } = table.pagination;
  const query = useAgingReport({
    as_of: asOf || undefined,
    q: search.trim() || undefined,
    bucket: bucket ?? undefined,
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const data = query.data;
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = data?.currency || currency;

  function change(next: { asOf?: string; bucket?: AgingBucket | null }) {
    const updated = new URLSearchParams(params);
    const nextAsOf = next.asOf ?? asOf;
    const nextBucket = next.bucket === undefined ? bucket : next.bucket;
    if (nextAsOf) updated.set(AS_OF_PARAM, nextAsOf);
    else updated.delete(AS_OF_PARAM);
    if (nextBucket) updated.set(BUCKET_PARAM, nextBucket);
    else updated.delete(BUCKET_PARAM);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }

  const columns = useMemo<ColumnDef<AgingRow>[]>(
    () => [
      tableTextColumn({
        id: "customer",
        header: "Customer",
        enableSorting: false,
        cell: ({ row }) => (
          <Link
            to={`${base}/customer_accounts/${row.original.client_id}`}
            title={row.original.name || undefined}
          >
            {row.original.name || `Customer ${row.original.client_id}`}
          </Link>
        ),
      }),
      ...agingBuckets.map((key) =>
        tableAmountColumn<AgingRow>({
          id: key,
          header: bucketLabels[key],
          enableSorting: false,
          cell: ({ row }) => (
            <Amount minor={row.original.buckets[key]} currency={reportCurrency} />
          ),
        }),
      ),
      tableAmountColumn({
        id: "total",
        header: "Total owed",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            bold
            minor={row.original.total_minor}
            currency={reportCurrency}
          />
        ),
      }),
      tableTokenColumn({
        id: "late",
        header: "Oldest",
        enableSorting: false,
        cell: ({ row }) => lateText(row.original.oldest_days_past_due) || "On time",
      }),
    ],
    [base, reportCurrency],
  );

  if (failed && !data)
    return (
      <ErrorState
        title="The aging report is unavailable"
        description={failed}
        onRetry={() => void query.refetch()}
      />
    );
  const totals = data?.totals;
  const busy = query.isPending || query.isPlaceholderData;
  const filtered = bucket !== null || search !== "" || asOf !== "";
  return (
    <>
      <div className="reports-filters">
        <FilterField label="As of">
          <DateField
            value={asOf}
            onValueChange={(value) => change({ asOf: value })}
          />
        </FilterField>
        <p className="reports-note">
          {totals
            ? `Owed: ${formatMoney(totals.total_minor, reportCurrency)} by ${formatNumber(totals.customers)} ${totals.customers === 1 ? "customer" : "customers"}.`
            : ""}
        </p>
      </div>
      <div className="reports-strip" data-tiles="5" aria-busy={busy || undefined}>
        <SummaryStrip label="Owed by how late">
          {agingBuckets.map((key) => (
            <SummaryTile
              key={key}
              label={bucketLabels[key]}
              icon={bucketIcons[key]}
              tone={bucketTones[key]}
              pending={busy}
              value={<MoneyText minor={totals?.[key] ?? 0} currency={reportCurrency} />}
              scope={bucketHints[key]}
              pressed={bucket === key}
              onSelect={() => change({ bucket: bucket === key ? null : key })}
              selectLabel={`Show only customers who owe ${bucketLabels[key].toLowerCase()}`}
            />
          ))}
        </SummaryStrip>
      </div>
      {data && data.other_currency_count > 0 && (
        <InlineAlert tone="info">
          {`${formatNumber(data.other_currency_count)} open ${data.other_currency_count === 1 ? "bill is" : "bills are"} in another currency and ${data.other_currency_count === 1 ? "is" : "are"} not included in these figures.`}
        </InlineAlert>
      )}
      <div className="reports-table">
        <DataTable
          mode="server"
          label="Customer aging"
          itemLabel={["customer", "customers"]}
          data={data?.data ?? []}
          rowCount={data?.total ?? 0}
          columns={columns}
          getRowId={(row) => String(row.client_id)}
          loading={busy}
          error={failed}
          onRetry={() => void query.refetch()}
          state={table}
          onStateChange={(state) =>
            setParams((current) => writeTableState(current, state), { replace: true })
          }
          filters={
            <ExportButton
              spec={{
                route: "reports/aging",
                name: "customer-aging",
                query: {
                  format: "csv",
                  as_of: asOf || undefined,
                  q: search.trim() || undefined,
                  bucket: bucket ?? undefined,
                },
              }}
            />
          }
          isFiltered={filtered}
          onResetFilters={() => {
            const updated = new URLSearchParams(params);
            for (const key of [AS_OF_PARAM, BUCKET_PARAM, "table.q", "table.page"])
              updated.delete(key);
            setParams(updated, { replace: true });
          }}
          emptyTitle="Nobody owes you anything"
          emptyDescription="Every bill is paid. Customers appear here when they have an unpaid bill."
          resultCount
        />
      </div>
    </>
  );
}
