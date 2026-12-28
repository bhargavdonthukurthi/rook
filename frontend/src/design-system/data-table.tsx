/* Below 600px the card layout changes table display types, which drops native table semantics in some
   browsers; explicit table roles restore them (see .data-table-cards in components-data.css). */
/* eslint-disable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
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
import { Columns3, Funnel } from "lucide-react";
import { Button, SearchBar, FilterBar } from "./controls";
import { Select } from "./select";
import { EmptyState, ErrorState, LoadingState } from "./display";
import { BulkActionBar } from "./bulk-action-bar";
import { cn } from "./utils";
import { FilterChips, type FilterChip } from "./list-header";
import { InlineAlert } from "./inline-alert";
import { useRegisterListingSearch } from "./listing-search";
import { CompactRowActionsContext } from "./row-actions";
import {
  AdvancedFilterSection,
  ColumnEditor,
  ListingPanel,
  type CustomFieldEditorConfig,
} from "./operational-columns";
import {
  listingColumns, listingColumnKind, reconcileListing, useListingPreferences,
  type ListingController, type ListingColumnKind, type OperationalTableScope,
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
    /** Semantic role for automatic operational sizing; never a pixel width. */
    listingKind?: ListingColumnKind;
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
   * `enableHiding: false` for mandatory fields and `meta.listingKind` for automatic semantic sizing.
   * This presentation state is independent of controlled sorting, filters, pagination and selection.
   */
  operational?: OperationalTableScope;
  /** Common operational filters rendered first inside the `Filters` panel. */
  filterPanel?: ReactNode;
  /** Additional operational filters. With `filterPanel`, rendered inside a collapsible `Advanced` section. */
  advancedFilters?: ReactNode;
  /** Initial open seed for the `Advanced` section when `Filters` opens (user can freely toggle afterward). */
  advancedFiltersActive?: boolean;
  /** Optional custom-field creation config inside Customize columns (only for entities with backend support). */
  customFields?: CustomFieldEditorConfig;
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

type WidthSpec = { min: number; preferred: number; max: number; flex: number; fixed?: boolean };
/* Semantic floors; the framework, not the module, decides the final pixel width. */
const WIDTH_SPECS: Record<ListingColumnKind, WidthSpec> = {
  selection: { min: 36, preferred: 40, max: 48, flex: 0, fixed: true },
  actions: { min: 40, preferred: 44, max: 52, flex: 0, fixed: true },
  "actions-inline": { min: 116, preferred: 132, max: 176, flex: 0, fixed: true },
  identity: { min: 150, preferred: 220, max: 520, flex: 1.3 },
  text: { min: 160, preferred: 240, max: 900, flex: 1.6 },
  date: { min: 88, preferred: 100, max: 128, flex: 0.1 },
  currency: { min: 128, preferred: 148, max: 320, flex: 0.35 },
  status: { min: 88, preferred: 104, max: 144, flex: 0.1 },
  reference: { min: 92, preferred: 108, max: 160, flex: 0.2 },
  default: { min: 100, preferred: 140, max: 320, flex: 0.5 },
};
function computeColumnWidths(
  ids: string[],
  kinds: Record<string, ListingColumnKind>,
  floors: Record<string, number>,
  availableWidth: number,
) {
  if (ids.length === 0) return {} as Record<string, number>;
  const specs = ids.map((id) => {
    const spec = WIDTH_SPECS[kinds[id] ?? "default"] ?? WIDTH_SPECS.default;
    const floorValue = floors[id] ?? 0;
    const floor = Math.ceil(floorValue);
    const need = Math.max(spec.min, floor);
    return { id, ...spec, max: Math.max(spec.max, need), need };
  });
  const width = Math.max(availableWidth, specs.reduce((sum, s) => sum + s.need, 0));
  const out: Record<string, number> = {};
  const flex: typeof specs = [];
  let remaining = width;
  for (const spec of specs) {
    if (spec.fixed) {
      const value = Math.min(spec.max, Math.max(spec.need, spec.preferred));
      out[spec.id] = value;
      remaining -= value;
    } else {
      flex.push(spec);
    }
  }
  let flexRemaining = Math.max(
    flex.reduce((sum, s) => sum + s.need, 0),
    remaining,
  );
  for (const spec of flex) {
    const outValue = out[spec.id] ?? spec.need;
    out[spec.id] = outValue;
    flexRemaining -= spec.need;
  }
  // Grow toward each column's comfortable width first, then share leftovers by flexibility.
  for (const spec of flex) {
    const outValue = out[spec.id] ?? spec.need;
    const give = Math.min(Math.max(0, spec.preferred - outValue), Math.max(0, flexRemaining));
    out[spec.id] = outValue + give;
    flexRemaining -= give;
  }
  const totalFlex = flex.reduce((sum, s) => sum + s.flex, 0) || 1;
  for (let pass = 0; pass < 4 && flexRemaining > 1; pass++) {
    let used = 0;
    for (const spec of flex) {
      const outValue = out[spec.id] ?? spec.need;
      const give = Math.min(spec.max - outValue, flexRemaining * (spec.flex / totalFlex));
      if (give > 0) { out[spec.id] = outValue + give; used += give; }
    }
    if (used < 0.5) break;
    flexRemaining -= used;
  }
  // Round without drifting from the measured table width.
  let total = 0;
  for (const id of ids) {
    const outValue = out[id] ?? 0;
    out[id] = Math.floor(outValue);
    total += outValue;
  }
  let drift = Math.round(width - total);
  for (const spec of specs) {
    if (drift === 0) break;
    const outValue = out[spec.id] ?? spec.need;
    const room = drift > 0 ? spec.max - outValue : outValue - spec.need;
    const give = Math.min(room, Math.abs(drift)) * Math.sign(drift);
    out[spec.id] = outValue + give;
    drift -= give;
  }
  return out;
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
  filterPanel,
  advancedFilters,
  advancedFiltersActive = false,
  customFields,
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
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const update = () => setViewportWidth(node.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, error]);
  const available = listing ? listingColumns(table.getAllFlatColumns(), defaultColumnVisibility ?? state.columnVisibility, listing.mobile) : [];
  const prefs = listing ? reconcileListing(available, listing.value) : null;
  if (prefs) {
    table.setOptions((options) => ({
      ...options,
      state: { ...options.state, columnVisibility: prefs.columnVisibility, columnOrder: prefs.columnOrder },
    }));
  }
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const columnKinds = useMemo(() => {
    const kinds: Record<string, ListingColumnKind> = {};
    for (const column of table.getAllFlatColumns()) kinds[column.id] = listingColumnKind(column);
    return kinds;
  }, [table]);
  const operational = Boolean(listing);
  const visibleColumnIds = useMemo(() => visibleLeafColumns.map((column) => column.id), [visibleLeafColumns]);
  const pageRows = table.getRowModel().rows;
  /* Measure one inert, intrinsically sized copy of the current page. Measuring the live
     allocated cell width feeds layout back into itself and can grow widths on every render. */
  const [contentFloors, setContentFloors] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const container = scrollRef.current;
    const source = container?.querySelector("table");
    if (!operational || !container || !source || loading || error) return;
    const measure = source.cloneNode(true) as HTMLTableElement;
    measure.classList.add("data-table-measure");
    measure.setAttribute("aria-hidden", "true");
    measure.inert = true;
    measure.querySelector("colgroup")?.remove();
    measure.style.width = "max-content";
    measure.style.minWidth = "0";
    measure.style.maxWidth = "none";
    measure.style.tableLayout = "auto";
    measure.querySelectorAll<HTMLElement>("[id]").forEach((node) => node.removeAttribute("id"));
    measure.querySelectorAll<HTMLTableCellElement>("th, td").forEach((cell) => {
      cell.style.width = "auto";
      cell.style.minWidth = "0";
      cell.style.maxWidth = "none";
      cell.style.whiteSpace = "nowrap";
    });
    container.append(measure);
    const next: Record<string, number> = {};
    try {
      measure.querySelectorAll<HTMLTableCellElement>("[data-column-id]").forEach((cell) => {
        const id = cell.dataset.columnId;
        const kind = id ? columnKinds[id] : undefined;
        if (!id || !visibleColumnIds.includes(id) || kind === "text" || kind === "identity" ||
            kind === "selection" || kind === "actions" || kind === "actions-inline") return;
        next[id] = Math.max(next[id] ?? 0, Math.ceil(cell.getBoundingClientRect().width));
      });
    } finally {
      measure.remove();
    }
    setContentFloors((previous) => {
      const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
      return [...keys].some((key) => Math.abs((previous[key] ?? 0) - (next[key] ?? 0)) > 1) ? next : previous;
    });
  }, [operational, loading, error, data, pageRows, visibleColumnIds, columnKinds, viewportWidth, activeDensity]);
  const columnLayout = useMemo(() => {
    if (!listing) return null;
    const ids = visibleLeafColumns.map((column) => column.id);
    const widths = computeColumnWidths(ids, columnKinds, contentFloors, viewportWidth);
    const total = ids.reduce((sum, id) => sum + (widths[id] ?? 0), 0);
    return { ids, widths, total, needsScroll: viewportWidth > 0 ? total > viewportWidth + 1 : false };
  }, [listing, visibleLeafColumns, columnKinds, contentFloors, viewportWidth]);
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
  const headerSearchConnected = useRegisterListingSearch(
    {
      label: `Search ${label}`,
      value: state.globalFilter,
      onChange: filter,
    },
    Boolean(listing) && !embedded,
  );
  const start = total === 0 ? 0 : pageIndex * state.pagination.pageSize + 1;
  const end = Math.min(
    total,
    pageIndex * state.pagination.pageSize + data.length,
    pageIndex * state.pagination.pageSize + state.pagination.pageSize,
  );
  const pageCount = Math.max(1, Math.ceil(total / state.pagination.pageSize));
  const showPager = !embedded || pageCount > 1;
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
  const hasConfigurableColumns =
    Boolean(prefs) &&
    (available.some((col) => !col.internal && !col.required) ||
      Boolean(customFields?.canCreate));
  const hasTableOptions = Boolean(listing) && (hasConfigurableColumns || showDensityToggle);
  const hasFiltersPanel = Boolean(listing) && (Boolean(filterPanel) || Boolean(advancedFilters));
  const hasSearch = !embedded && !headerSearchConnected;
  const hasResetButton = !(
    (listing && chips.length > 0) ||
    (embedded && !filters) ||
    !filtered
  );
  const showToolbar =
    hasSearch ||
    Boolean(filters) ||
    hasFiltersPanel ||
    hasTableOptions ||
    (!listing && showDensityToggle) ||
    hasResetButton;
  const sortSummary = (listing ? state.sorting : state.sorting.slice(0, 1)).flatMap((sort) => {
    const column = table.getAllFlatColumns().find((candidate) => candidate.id === sort.id);
    return column ? [`${columnTitle(column)}${column.getIsVisible() ? "" : " (hidden column)"} (${sort.desc ? "descending" : "ascending"})`] : [];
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
          {!embedded && !headerSearchConnected && (
            <SearchBar
              label={`Search ${label}`}
              value={state.globalFilter}
              onValueChange={filter}
              disabled={loading}
            />
          )}
          {filters}
          {hasFiltersPanel && listing && (
            <ListingPanel
              title="Filters"
              triggerIcon={<Funnel aria-hidden="true" />}
              mobile={listing.mobile}
            >
              {(close) => (
                <div className="listing-filter-editor">
                  {filterPanel && (
                    <div className="listing-filter-fields">{filterPanel}</div>
                  )}
                  {advancedFilters &&
                    (filterPanel ? (
                      <AdvancedFilterSection
                        initiallyOpen={advancedFiltersActive}
                      >
                        {advancedFilters}
                      </AdvancedFilterSection>
                    ) : (
                      <div className="listing-filter-fields">
                        {advancedFilters}
                      </div>
                    ))}
                  <div className="listing-filter-footer">
                    <Button variant="secondary" onClick={close}>
                      Done
                    </Button>
                  </div>
                </div>
              )}
            </ListingPanel>
          )}
          {hasTableOptions && listing && (
            <ListingPanel
              key={listing.boundary}
              title="Table options"
              triggerLabel="Table options"
              triggerIcon={<Columns3 aria-hidden="true" />}
              triggerVariant="ghost"
              triggerClassName="listing-table-options-trigger"
              description={
                hasConfigurableColumns
                  ? "Choose display options, visible columns, and field order."
                  : "Adjust table display options."
              }
              mobile={listing.mobile}
            >
              {(close) => (
                <div className="listing-column-editor">
                  {showDensityToggle && (
                    <Button
                      variant="secondary"
                      aria-pressed={activeDensity === "comfortable"}
                      onClick={() =>
                        chooseDensity(
                          activeDensity === "comfortable"
                            ? "compact"
                            : "comfortable",
                        )
                      }
                    >
                      Comfortable rows
                    </Button>
                  )}
                  {hasConfigurableColumns && prefs && (
                    <ColumnEditor
                      columns={available}
                      current={prefs}
                      customFields={customFields}
                      onApply={(value) => {
                        const defaults = reconcileListing(available, null);
                        listing.apply(
                          JSON.stringify(defaults) === JSON.stringify(value)
                            ? null
                            : value,
                        );
                      }}
                      close={close}
                    />
                  )}
                  {!hasConfigurableColumns && (
                    <div className="listing-filter-footer">
                      <Button variant="secondary" onClick={close}>
                        Done
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </ListingPanel>
          )}
          {!listing && showDensityToggle && (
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
            ref={scrollRef}
            className="table-scroll"
            style={scrollStyle}
            role="region"
            aria-label={`${label} table`}
            tabIndex={0}
          >
            <table
              role="table"
              className={cn(columnLayout?.needsScroll && "data-table-layout-scroll")}
              style={columnLayout && columnLayout.total > 0 ? { width: columnLayout.total, minWidth: columnLayout.total } : undefined}
            >
              <caption className="sr-only">{label}</caption>
              {columnLayout && columnLayout.ids.length > 0 && (
                <colgroup>
                  {visibleLeafColumns.map((column) => (
                    <col key={column.id} style={{ width: columnLayout.widths[column.id] }} />
                  ))}
                </colgroup>
              )}
              <thead role="rowgroup">
                {table.getHeaderGroups().map((group) => (
                  <tr key={group.id} role="row">
                    {group.headers.map((header) => {
                      const meta = header.column.columnDef.meta;
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          data-column-id={header.column.id}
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
                          data-column-id={cell.column.id}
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
                          ) : listing && columnKinds[cell.column.id] === "actions" ? (
                            <CompactRowActionsContext.Provider value={true}>{value}</CompactRowActionsContext.Provider>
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
            {start}–{end} of {total}{listing && sortSummary ? ` · Sorted by ${sortSummary}` : ""}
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
