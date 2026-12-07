import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Badge,
  CurrencyAmount,
  DataTable,
  DateText,
  RelatedList,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type RelatedListState,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useCloseHistory, type CloseRecord } from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { DATE_PARAM, varianceOf } from "./model";
import "./reports.css";

/** Closed days per page: the server's `limit` / `offset`, so the list never stops at a fixed number of days. */
const HISTORY_PAGE_SIZE = 10;

/** The days that have been closed (reopened ones too), newest first, a page at a time; a date opens that day above. */
export function CloseHistory() {
  const { organization } = useWorkspace();
  const currency = organization.currency;
  const [params, setParams] = useSearchParams();
  const table = readTableState(params);
  table.pagination.pageSize = HISTORY_PAGE_SIZE;
  const { pageIndex, pageSize } = table.pagination;
  const query = useCloseHistory({
    limit: pageSize,
    offset: pageIndex * pageSize,
  });
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const columns = useMemo<ColumnDef<CloseRecord>[]>(
    () => [
      tableTokenColumn({
        id: "date",
        header: "Day",
        enableSorting: false,
        cell: ({ row }) => {
          const next = new URLSearchParams(params);
          next.set(DATE_PARAM, row.original.close_date);
          return (
            <Link to={`?${next.toString()}`}>
              <DateText value={row.original.close_date} />
            </Link>
          );
        },
      }),
      tableTokenColumn({
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.status === "closed" ? (
            <Badge tone="success">Closed</Badge>
          ) : (
            <Badge tone="warning">Reopened</Badge>
          ),
      }),
      tableTextColumn({
        id: "by",
        header: "Closed by",
        enableSorting: false,
        cell: ({ row }) => row.original.closed_by_name || "Unknown",
      }),
      tableAmountColumn({
        id: "difference",
        header: "Difference",
        enableSorting: false,
        cell: ({ row }) => {
          const variance = varianceOf(row.original.variance_total_minor, currency);
          return (
            <span className="close-variance" data-kind={variance.kind}>
              {variance.kind === "match" ? (
                variance.text
              ) : (
                <span className="inline-flex items-baseline justify-end gap-1">
                  <span>{variance.kind === "short" ? "Short by" : "Over by"}</span>
                  <CurrencyAmount minor={Math.abs(variance.minor)} currency={currency} />
                </span>
              )}
            </span>
          );
        },
      }),
      tableTextColumn({
        id: "note",
        header: "Note",
        enableSorting: false,
        cell: ({ row }) => (
          <span title={row.original.note || undefined}>{row.original.note}</span>
        ),
      }),
    ],
    [params, currency],
  );
  const rows = query.data?.data ?? [];
  const state: RelatedListState = failed
    ? "error"
    : query.isPending
      ? "loading"
      : rows.length === 0
        ? "empty"
        : "ready";
  return (
    <RelatedList
      title="Closed days"
      count={query.data?.total}
      state={state}
      emptyText="No day has been closed yet."
      errorText={failed}
      onRetry={() => void query.refetch()}
      flush
    >
      <DataTable
        mode="server"
        variant="embedded"
        label="Closed days"
        itemLabel={["day", "days"]}
        data={rows}
        rowCount={query.data?.total ?? 0}
        columns={columns}
        getRowId={(row) => String(row.id)}
        state={table}
        onStateChange={(state) =>
          setParams((current) => writeTableState(current, state), { replace: true })
        }
      />
    </RelatedList>
  );
}
