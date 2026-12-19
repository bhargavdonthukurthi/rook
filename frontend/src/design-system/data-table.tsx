/* Below 600px the card layout changes table display types, which drops native table semantics in some
   browsers; explicit table roles restore them (see .data-table-cards in components-data.css). */
/* eslint-disable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role */
import { Fragment, useState, useEffect, type CSSProperties, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  useReactTable,
  type Column,
  type ColumnDef,
  type RowData,
  type SortingState,
  type PaginationState,
  type VisibilityState,
  type Updater,
  type RowSelectionState,
  type OnChangeFn,
} from "@tanstack/react-table";
import { Button, SearchBar, FilterBar } from "./controls";
import { Select } from "./select";
import { EmptyState, ErrorState, LoadingState } from "./display";
import { BulkActionBar } from "./bulk-action-bar";
import { cn } from "./utils";
import { FilterChips, type FilterChip } from "./list-header";
import { InlineAlert } from "./inline-alert";
import { ColumnEditor, ColumnResize, ListingPanel } from "./operational-columns";
import {
  listingColumns, reconcileListing, useListingPreferences,
  type ListingController, type OperationalTableScope,
} from "./operational-table-preferences";
export type { OperationalTableScope } from "./operational-table-preferences";
declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    align?: "left" | "right" | "center";
    mobileLabel?: string;
    /** Initial visibility in the operational mobile profile only. */
    mobileHidden?: boolean;
    headerClassName?: string;
    cellClassName?: string;
    sticky?: "left" | "right";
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
export type TableDensity = "compact" | "comfortable";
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
  /**
   * Enables the record workspace for caller-authorized columns only. Supply stable IDs/accessor keys,
   * `enableHiding: false` for mandatory fields, and `size`/`minSize`/`maxSize` for pixel widths.
   * This presentation state is independent of controlled sorting, filters, pagination and selection.
   */
  operational?: OperationalTableScope;
  /** Additional operational filters. Their state belongs to the caller, outside the panel. */
  advancedFilters?: ReactNode;
  filterChips?: readonly FilterChip[];
  /** Atomic reset for URL-backed search and domain filters sharing one URL update. */
  onClearAllFilters?: (next: DataTableState) => void;
  onResetFilters?: () => void;
  showColumnVisibility?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  selectionDisabled?: boolean;
  /** `embedded`: no search, no rows-per-page, pager only with more than one page (<=10-row tables in record pages). */
  variant?: "default" | "embedded";
  /** Row density. Controlled when set, otherwise local state (see `showDensityToggle`). Default compact. */
  density?: TableDensity;
  onDensityChange?: (density: TableDensity) => void;
  showDensityToggle?: boolean;
  /** Sticky column headers inside the scroll container. Default: true for `default`, false for `embedded`. */
  stickyHeader?: boolean;
  /** Max height of the scroll container while the header is sticky (number = px). Default 70vh. */
  maxBodyHeight?: number | string;
  /** True when the consumer's filters are active; zero rows then shows the filtered empty state with "Clear filters". */
  isFiltered?: boolean;
  /** First-use empty state overrides; the filtered empty state keeps its own copy. */
  emptyTitle?: string;
  emptyDescription?: string;
  /** Renders "42 items · Sorted by Date (descending)" as a polite live line. */
  resultCount?: boolean;
  /** [singular, plural] noun for the result count. Default ["item", "items"]. */
  itemLabel?: readonly [string, string];
  /** Rendered inside a BulkActionBar while rows are selected; receives every selected row id, including off-page ones. */
  bulkActions?: (selectedIds: string[]) => ReactNode;
  /** Initial column visibility when the table state does not carry one. */
  defaultColumnVisibility?: VisibilityState;
  /** Below 600px stack cells as label/value pairs (default true). False keeps a horizontally scrolling table. */
  mobileCards?: boolean;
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
const columnTitle = <T,>(column: Column<T, unknown>) =>
  typeof column.columnDef.header === "string"
    ? column.columnDef.header
    : column.id;
export function DataTable<T>(props: DataTableProps<T>) {
  if (props.operational) {
    return <OperationalTable {...props} scope={props.operational}
      key={JSON.stringify([props.operational.userId, props.operational.orgId, props.operational.tableId, props.operational.profile])} />;
  }
  return <TableView {...props} />;
}

function OperationalTable<T>({ scope, ...props }: DataTableProps<T> & { scope: OperationalTableScope }) {
  const listing = useListingPreferences(scope);
  return <TableView {...props} listing={listing} />;
}

function TableView<T>({
  data,
  columns,
  getRowId,
  label,
  loading,
  error,
  onRetry,
  emptyAction,
  filters,
  listing,
  advancedFilters,
  filterChips = [],
  onClearAllFilters,
  onResetFilters,
  showColumnVisibility = false,
  rowSelection = {},
  onRowSelectionChange,
  selectionDisabled = false,
  variant = "default",
  density,
  onDensityChange,
  showDensityToggle = false,
  stickyHeader,
  maxBodyHeight,
  isFiltered,
  emptyTitle,
  emptyDescription,
  resultCount = false,
  itemLabel = ["item", "items"],
  bulkActions,
  defaultColumnVisibility,
  mobileCards = true,
  ...mode
}: DataTableProps<T> & { listing?: ListingController }) {
  const embedded = variant === "embedded";
  const sticky = stickyHeader ?? !embedded;
  const [localDensity, setLocalDensity] = useState<TableDensity>("compact");
  const activeDensity = density ?? localDensity;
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
    columnVisibility: defaultColumnVisibility ?? {},
  });
  const given = mode.state ?? localState;
  const state: DataTableState = {
    ...given,
    columnVisibility: given.columnVisibility ?? defaultColumnVisibility,
  };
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
  function clearFilters() {
    if (onClearAllFilters) {
      const next = { ...state, globalFilter: "", pagination: { ...state.pagination, pageIndex: 0 } };
      setLocalState(next);
      onClearAllFilters(next);
      return;
    }
    onResetFilters?.();
    // Skip the second state write when the search box is already empty: URL-backed consumers
    // (react-router setSearchParams is not queued) would otherwise overwrite their own reset.
    if (state.globalFilter !== "") filter("");
  }
  function chooseDensity(next: TableDensity) {
    setLocalDensity(next);
    onDensityChange?.(next);
  }
  const table = useReactTable({
    data,
    columns,
    ...(listing && { defaultColumn: { size: undefined, minSize: undefined, maxSize: undefined } }),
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
  const available = listing ? listingColumns(table.getAllFlatColumns(), defaultColumnVisibility ?? state.columnVisibility, listing.mobile) : [];
  const prefs = listing ? reconcileListing(available, listing.value) : null;
  if (prefs) {
    table.setOptions((options) => ({
      ...options,
      state: { ...options.state, columnVisibility: prefs.columnVisibility, columnOrder: prefs.columnOrder },
    }));
  }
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
  const pageCount = Math.max(1, Math.ceil(total / state.pagination.pageSize));
  const showPager = !embedded || pageCount > 1;
  const showToolbar =
    !!listing || !embedded || !!filters || showDensityToggle || onResetFilters !== undefined;
  const selectedIds = Object.keys(rowSelection).filter(
    (id) => rowSelection[id],
  );
  const filtered = !!isFiltered || !!state.globalFilter || filterChips.length > 0;
  const selectionToolbar = !!listing && !loading && !error && selectedIds.length > 0 && !!onRowSelectionChange;
  const ToolbarContainer = listing ? "div" : Fragment;
  const bulkBar = (bulkActions || selectionToolbar) && !loading && !error && selectedIds.length > 0 ? (
    <BulkActionBar count={selectedIds.length} onClear={() => onRowSelectionChange?.({})}>
      {bulkActions?.(selectedIds)}
    </BulkActionBar>
  ) : null;
  const chips = [...filterChips];
  if (listing && state.globalFilter) chips.push({
    id: "__table-search", label: `Search: ${state.globalFilter}`, onRemove: () => filter(""),
  });
  const sortSummary = (listing ? state.sorting : state.sorting.slice(0, 1)).flatMap((sort) => {
    const column = table.getAllFlatColumns().find((candidate) => candidate.id === sort.id);
    return column ? [`${columnTitle(column)} (${sort.desc ? "descending" : "ascending"})`] : [];
  }).join(", ");
  const summary = [
    `${total} ${total === 1 ? itemLabel[0] : itemLabel[1]}`,
    sortSummary ? `Sorted by ${sortSummary}` : "",
    state.globalFilter ? `Search: “${state.globalFilter}”` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const scrollStyle =
    sticky && maxBodyHeight !== undefined
      ? ({
          "--table-body-max-height":
            typeof maxBodyHeight === "number"
              ? `${maxBodyHeight}px`
              : maxBodyHeight,
        } as CSSProperties)
      : undefined;
  return (
    <section
      className={cn(
        "data-table",
        embedded && "data-table-embedded",
        sticky && "data-table-sticky",
        activeDensity === "comfortable" && "data-table-comfortable",
        !listing && mobileCards && "data-table-cards",
        listing && "data-table-operational",
      )}
      // Not a named landmark: the table already has its scroll region ("<label> table") and caption, and a name here
      // repeated the title of the panel or summary tile next to it (a RelatedList "Who owes you", a tile "Items"), which
      // axe reports as landmark-unique.
    >
      {showToolbar && (
        <ToolbarContainer {...(listing ? { className: "listing-toolbar" } : {})}>
        <FilterBar
          inert={selectionToolbar || undefined}
          onReset={
            (listing && chips.length > 0) || (embedded && !filters) || !filtered
              ? undefined
              : clearFilters
          }
          disabled={loading}
        >
          {!embedded && (
            <SearchBar
              label={`Search ${label}`}
              value={state.globalFilter}
              onValueChange={filter}
              disabled={loading}
            />
          )}
          {filters}
          {listing && advancedFilters && (
            <ListingPanel title="Filters" mobile={listing.mobile}>
              {(close) => <div className="listing-column-editor">{advancedFilters}
                <Button variant="secondary" onClick={close}>Done</Button></div>}
            </ListingPanel>
          )}
          {listing && prefs && (
            <ListingPanel key={listing.boundary} title="Columns" mobile={listing.mobile}>
              {(close) => <ColumnEditor columns={available} current={prefs} onApply={(value) => {
                const defaults = reconcileListing(available, null);
                listing.apply(JSON.stringify(defaults) === JSON.stringify(value) ? null : value);
              }} close={close} />}
            </ListingPanel>
          )}
          {showDensityToggle && (
            <Button
              variant="secondary"
              aria-pressed={activeDensity === "comfortable"}
              onClick={() =>
                chooseDensity(
                  activeDensity === "comfortable" ? "compact" : "comfortable",
                )
              }
            >
              Comfortable rows
            </Button>
          )}
          {resultCount && !listing && !loading && !error && (
            <p className="data-table-result-count" aria-live="polite">
              {summary}
            </p>
          )}
        </FilterBar>
        {listing && bulkBar}
        </ToolbarContainer>
      )}
      {listing?.visitOnly && (
        <InlineAlert tone="warning">
          Column preferences can’t be saved on this device. Your choices apply for this visit only.
        </InlineAlert>
      )}
      {listing && !selectionToolbar && chips.length > 0 &&
        <FilterChips chips={chips} onClearAll={clearFilters} className="listing-filter-chips" />}
      {showColumnVisibility && !listing && (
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
                {columnTitle(column)}
              </label>
            ))}
        </details>
      )}
      {!listing && resultCount && !loading && !error && (
        <p className="data-table-result-count" aria-live="polite">
          {summary}
        </p>
      )}
      {!listing && bulkBar}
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
          <div
            className="table-scroll"
            style={scrollStyle}
            role="region"
            aria-label={`${label} table`}
            tabIndex={0}
          >
            <table role="table" style={prefs ? {
              minWidth: table.getVisibleLeafColumns().reduce((sum, c) => sum + (prefs.columnWidths[c.id] ?? 0), 0),
            } : undefined}>
              <caption className="sr-only">{label}</caption>
              {prefs && <colgroup>{table.getVisibleLeafColumns().map((c) =>
                <col key={c.id} style={{ width: prefs.columnWidths[c.id] }} />)}</colgroup>}
              <thead role="rowgroup">
                {table.getHeaderGroups().map((group) => (
                  <tr key={group.id} role="row">
                    {group.headers.map((header) => {
                      const meta = header.column.columnDef.meta;
                      const column = available.find((c) => c.id === header.column.id);
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          colSpan={header.colSpan}
                          role="columnheader"
                          className={cn(
                            `align-${meta?.align ?? "left"}`,
                            !listing && meta?.sticky === "right" && "data-table-sticky-right",
                            !listing && meta?.sticky === "left" && "data-table-sticky-left",
                            meta?.headerClassName,
                          )}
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
                              aria-label={`Sort by ${columnTitle(header.column)}`}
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
                          {listing && prefs && column && !listing.mobile && !header.isPlaceholder && (
                            <ColumnResize column={column} width={prefs.columnWidths[column.id] ?? column.width}
                              onResize={(width) => listing.apply(reconcileListing(available, {
                                ...prefs, columnWidths: { ...prefs.columnWidths, [column.id]: width },
                              }))} />
                          )}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody role="rowgroup">
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} role="row">
                    {row.getVisibleCells().map((cell) => {
                      const meta = cell.column.columnDef.meta;
                      const value = flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      );
                      return (
                        <td
                          key={cell.id}
                          role="cell"
                          className={cn(
                            `align-${meta?.align ?? "left"}`,
                            !listing && meta?.sticky === "right" && "data-table-sticky-right",
                            !listing && meta?.sticky === "left" && "data-table-sticky-left",
                            meta?.cellClassName,
                          )}
                          data-label={
                            meta?.mobileLabel ??
                            (typeof cell.column.columnDef.header === "string"
                              ? cell.column.columnDef.header
                              : undefined)
                          }
                        >
                          {value === null || value === undefined || value === "" ? (
                            <span className="data-table-empty-value">
                              <span aria-hidden="true">—</span>
                              <span className="sr-only">Not set</span>
                            </span>
                          ) : value}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {total === 0 &&
            (filtered ? (
              <EmptyState
                title="No matching results"
                description="Try changing or clearing your filters."
                filtered
                action={
                  <Button variant="secondary" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={emptyTitle ?? `No ${label} yet`}
                description={
                  emptyDescription ??
                  "Records will appear here when they are available."
                }
                action={emptyAction}
              />
            ))}
        </>
      )}
      {showPager && (
        <div className="pagination">
          <span aria-live="polite">
            {start}–{end} of {total}
          </span>
          {!embedded && (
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
          )}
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
      )}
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
