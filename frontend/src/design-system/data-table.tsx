import { useState, useEffect, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
  type RowData,
  type SortingState,
  type PaginationState,
  type VisibilityState,
  type Updater,
  type RowSelectionState,
  type OnChangeFn,
} from "@tanstack/react-table";
import { Button, SearchBar, FilterBar, Select } from "./controls";
import { EmptyState, ErrorState, LoadingState } from "./display";
declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    align?: "left" | "right" | "center";
    mobileLabel?: string;
    _rowType?: TData;
    _valueType?: TValue;
  }
}
export type DataTableState = {
  sorting: SortingState;
  globalFilter: string;
  pagination: PaginationState;
  columnVisibility?: VisibilityState;
};
type SharedProps<T> = {
  data: T[];
  columns: ColumnDef<T>[];
  getRowId: (row: T) => string;
  label: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  emptyAction?: ReactNode;
  filters?: ReactNode;
  onResetFilters?: () => void;
  showColumnVisibility?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  selectionDisabled?: boolean;
};
export type DataTableProps<T> = SharedProps<T> &
  (
    | {
        mode: "client";
        pageSize?: number;
        state?: DataTableState;
        onStateChange?: (state: DataTableState) => void;
      }
    | {
        mode: "server";
        rowCount: number;
        state: DataTableState;
        onStateChange: (state: DataTableState) => void;
      }
  );
const resolve = <T,>(update: Updater<T>, value: T) =>
  typeof update === "function" ? (update as (old: T) => T)(value) : update;
export function DataTable<T>({
  data,
  columns,
  getRowId,
  label,
  loading,
  error,
  onRetry,
  emptyAction,
  filters,
  onResetFilters,
  showColumnVisibility = false,
  rowSelection = {},
  onRowSelectionChange,
  selectionDisabled = false,
  ...mode
}: DataTableProps<T>) {
  const [localState, setLocalState] = useState<DataTableState>({
    sorting: [],
    globalFilter: "",
    pagination: {
      pageIndex: 0,
      pageSize:
        mode.mode === "client"
          ? (mode.pageSize ?? 20)
          : mode.state.pagination.pageSize,
    },
    columnVisibility: {},
  });
  const state = mode.state ?? localState;
  function change(next: DataTableState) {
    setLocalState(next);
    mode.onStateChange?.(next);
  }
  function filter(value: string) {
    change({
      ...state,
      globalFilter: value,
      pagination: { ...state.pagination, pageIndex: 0 },
    });
  }
  const table = useReactTable({
    data,
    columns,
    getRowId,
    state: { ...state, rowSelection },
    onRowSelectionChange,
    enableRowSelection: !loading && !error && !selectionDisabled,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: mode.mode === "client" ? getSortedRowModel() : undefined,
    getFilteredRowModel:
      mode.mode === "client" ? getFilteredRowModel() : undefined,
    getPaginationRowModel:
      mode.mode === "client" ? getPaginationRowModel() : undefined,
    manualPagination: mode.mode === "server",
    manualSorting: mode.mode === "server",
    manualFiltering: mode.mode === "server",
    rowCount: mode.mode === "server" ? mode.rowCount : undefined,
    autoResetPageIndex: false,
    onSortingChange: (update) =>
      change({
        ...state,
        sorting: resolve(update, state.sorting),
        pagination: { ...state.pagination, pageIndex: 0 },
      }),
    onPaginationChange: (update) =>
      change({ ...state, pagination: resolve(update, state.pagination) }),
    onColumnVisibilityChange: (update) =>
      change({
        ...state,
        columnVisibility: resolve(update, state.columnVisibility ?? {}),
      }),
  });
  const total =
    mode.mode === "server"
      ? mode.rowCount
      : table.getFilteredRowModel().rows.length;
  // Normalize only complete client arrays. A server page remains owned by its API workflow.
  const canNormalize = mode.mode === "client" && !loading && !error;
  const requestedPageIndex = state.pagination.pageIndex;
  const pageIndex = canNormalize
    ? Math.max(
        0,
        Math.min(
          requestedPageIndex,
          Math.max(0, Math.ceil(total / state.pagination.pageSize) - 1),
        ),
      )
    : requestedPageIndex;
  const pagination = { ...state.pagination, pageIndex };
  // Render the valid page immediately; synchronize the public controlled/local state after commit.
  table.setOptions((options) => ({
    ...options,
    state: { ...options.state, pagination },
  }));
  useEffect(() => {
    if (canNormalize && requestedPageIndex !== pageIndex) {
      table.setPageIndex(pageIndex);
    }
  }, [table, canNormalize, requestedPageIndex, pageIndex]);
  const start = total === 0 ? 0 : pageIndex * state.pagination.pageSize + 1;
  const end = Math.min(
    total,
    pageIndex * state.pagination.pageSize + data.length,
    pageIndex * state.pagination.pageSize + state.pagination.pageSize,
  );
  return (
    <section className="data-table" aria-label={label}>
      <FilterBar
        onReset={() => {
          onResetFilters?.();
          filter("");
        }}
        disabled={loading}
      >
        <SearchBar
          label={`Search ${label}`}
          value={state.globalFilter}
          onValueChange={filter}
          disabled={loading}
        />
        {filters}
      </FilterBar>
      {showColumnVisibility && (
        <details className="column-visibility">
          <summary>Columns</summary>
          {table
            .getAllLeafColumns()
            .filter((column) => column.getCanHide())
            .map((column) => (
              <label key={column.id}>
                <input
                  type="checkbox"
                  checked={column.getIsVisible()}
                  onChange={column.getToggleVisibilityHandler()}
                />
                {typeof column.columnDef.header === "string"
                  ? column.columnDef.header
                  : column.id}
              </label>
            ))}
        </details>
      )}
      {loading ? (
        <LoadingState
          label={`Loading ${label}`}
          rows={state.pagination.pageSize}
        />
      ) : error ? (
        <ErrorState
          title={`Could not load ${label}`}
          description={error}
          onRetry={onRetry}
        />
      ) : (
        <>
          <div className="table-scroll">
            <table>
              <caption className="sr-only">{label}</caption>
              <thead>
                {table.getHeaderGroups().map((group) => (
                  <tr key={group.id}>
                    {group.headers.map((header) => (
                      <th
                        key={header.id}
                        scope="col"
                        className={`align-${header.column.columnDef.meta?.align ?? "left"}`}
                        aria-sort={
                          header.column.getCanSort()
                            ? header.column.getIsSorted() === "asc"
                              ? "ascending"
                              : header.column.getIsSorted() === "desc"
                                ? "descending"
                                : "none"
                            : undefined
                        }
                      >
                        {header.isPlaceholder ? null : header.column.getCanSort() ? (
                          <button
                            className="sort-button"
                            onClick={header.column.getToggleSortingHandler()}
                            aria-label={`Sort by ${typeof header.column.columnDef.header === "string" ? header.column.columnDef.header : header.column.id}`}
                          >
                            {flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                            <span aria-hidden="true">
                              {header.column.getIsSorted() === "asc"
                                ? " ↑"
                                : header.column.getIsSorted() === "desc"
                                  ? " ↓"
                                  : " ↕"}
                            </span>
                          </button>
                        ) : (
                          flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )
                        )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        className={`align-${cell.column.columnDef.meta?.align ?? "left"}`}
                        data-label={cell.column.columnDef.meta?.mobileLabel}
                      >
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {total === 0 && (
            <EmptyState
              title={
                state.globalFilter ? "No matching results" : `No ${label} yet`
              }
              description={
                state.globalFilter
                  ? "Try changing or clearing your filters."
                  : "Records will appear here when they are available."
              }
              filtered={!!state.globalFilter}
              action={emptyAction}
            />
          )}
        </>
      )}
      <div className="pagination">
        <span aria-live="polite">
          {start}–{end} of {total}
        </span>
        <label>
          Rows per page
          <Select
            value={state.pagination.pageSize}
            onChange={(event) =>
              change({
                ...state,
                pagination: {
                  pageIndex: 0,
                  pageSize: Number(event.target.value),
                },
              })
            }
            disabled={loading}
          >
            {[...new Set([state.pagination.pageSize, 10, 20, 50])]
              .sort((a, b) => a - b)
              .map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
          </Select>
        </label>
        <Button
          variant="secondary"
          onClick={() => table.previousPage()}
          disabled={loading || !table.getCanPreviousPage()}
          aria-label="Previous page"
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          onClick={() => table.nextPage()}
          disabled={loading || !table.getCanNextPage()}
          aria-label="Next page"
        >
          Next
        </Button>
      </div>
    </section>
  );
}

/** Selection targets TanStack's final displayed page, including sorting and filtering. */
export function selectionColumn<T>(getName: (row: T) => string): ColumnDef<T> {
  return {
    id: "selection",
    enableSorting: false,
    enableHiding: false,
    enableGlobalFilter: false,
    header: ({ table }) => {
      const rows = table.getRowModel().rows.filter((row) => row.getCanSelect());
      const selected = rows.filter((row) => row.getIsSelected()).length;
      return (
        <label className="data-table-selection-target">
          <span className="sr-only">Select current page</span>
          <input
            type="checkbox"
            aria-label="Select current page"
            ref={(node) => {
              if (node)
                node.indeterminate = selected > 0 && selected < rows.length;
            }}
            checked={rows.length > 0 && selected === rows.length}
            disabled={!rows.length}
            onChange={(event) => {
              const checked = event.target.checked;
              table.setRowSelection((previous) => {
                const next = { ...previous };
                for (const row of rows) {
                  if (checked) next[row.id] = true;
                  else delete next[row.id];
                }
                return next;
              });
            }}
          />
        </label>
      );
    },
    cell: ({ row }) => {
      const label = `Select ${getName(row.original)}`;
      return (
        <label className="data-table-selection-target">
          <span className="sr-only">{label}</span>
          <input
            type="checkbox"
            aria-label={label}
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onChange={row.getToggleSelectedHandler()}
          />
        </label>
      );
    },
  };
}
