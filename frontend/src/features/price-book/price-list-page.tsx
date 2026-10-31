import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  ListOrdered,
  Pencil,
  Percent,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Breadcrumbs,
  Button,
  ConfirmDialog,
  DataTable,
  DetailPanel,
  ErrorState,
  FilterField,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  RelatedList,
  Select,
  StatusBadge,
  buttonVariants,
  readTableState,
  useOptionalToast,
  writeTableState,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage, UnsavedChangesGuard } from "../../layouts";
import { ApiError, safeMessage } from "../../api/errors";
import { useItemCategories } from "../../api/items";
import {
  PRICE_BATCH_SIZE,
  useArchivePriceList,
  useDeletePriceList,
  usePriceList,
  usePriceListAssignments,
  usePriceListItems,
  useRestorePriceList,
  useUpdatePriceListItems,
  type PriceListItemRow,
} from "../../api/price-lists";
import { useAuth } from "../../auth/provider";
import { canEditRecords, canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { FillFromBaseDialog, type FilledPrice } from "./fill-from-base-dialog";
import { chunk } from "./import-model";
import { PriceGridProvider, usePriceGridColumns } from "./price-grid";
import { PriceListDialog } from "./price-list-dialog";
import { updateRows, withEdit, type PriceEdit } from "./price-model";
import { useDebounced } from "./use-debounced";
import { ExportButton } from "../exports/public";
import "./price-lists.css";

const PriceImportDialog = lazy(() =>
  import("./price-import-dialog").then((module) => ({
    default: module.PriceImportDialog,
  })),
);

const CATEGORY_PARAM = "category";
const SHOW_PARAM = "show";
const SEARCH_DELAY_MS = 300;
/** The grid pages by 50 rows unless the person picks another size. */
const DEFAULT_PAGE_SIZE = 50;
/** Customers listed beside the grid; the rest are reachable from the customers screen. */
const CUSTOMER_LIMIT = 10;

export default function PriceListPage() {
  const { listId } = useParams();
  const { context } = useWorkspace();
  return (
    <PriceListScreen
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        listId,
      ])}
      id={Number(listId)}
    />
  );
}

type RowProblem = { itemId: number; name: string; message: string };

function PriceListScreen({ id }: { id: number }) {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const toast = useOptionalToast();
  const navigate = useNavigate();
  const currency = organization.currency;
  const base = `/org/${context.orgId}/price_book`;
  const manager = canManage(role);
  const canEdit = canEditRecords(role);
  const showCustomers =
    modules.includes("customer_accounts") && modules.includes("clients");

  const list = usePriceList(id);
  const archived = Boolean(list.data?.archived_at);
  const editable = canEdit && !archived;
  const [params, setParams] = useSearchParams();
  const tableState = readTableState(params);
  const state = params.has("table.size")
    ? tableState
    : {
        ...tableState,
        pagination: { ...tableState.pagination, pageSize: DEFAULT_PAGE_SIZE },
      };
  const category = params.get(CATEGORY_PARAM) ?? "";
  const onlyPriced = params.get(SHOW_PARAM) === "priced";
  const search = useDebounced(state.globalFilter.trim(), SEARCH_DELAY_MS);
  const { pageIndex, pageSize } = state.pagination;
  const filter = useMemo(
    () => ({
      q: search || undefined,
      category: category || undefined,
      only_overridden: onlyPriced || undefined,
    }),
    [search, category, onlyPriced],
  );
  const items = usePriceListItems(
    id,
    { ...filter, limit: pageSize, offset: pageIndex * pageSize },
    list.isSuccess,
  );
  const categories = useItemCategories();
  const customers = usePriceListAssignments(
    { price_list_id: id, limit: CUSTOMER_LIMIT },
    showCustomers && list.isSuccess,
  );

  const [edits, setEdits] = useState<ReadonlyMap<number, PriceEdit>>(new Map());
  const [problems, setProblems] = useState<RowProblem[]>([]);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<
    "rename" | "import" | "fill" | "delete" | null
  >(null);
  const updater = useUpdatePriceListItems();
  const archive = useArchivePriceList();
  const restore = useRestorePriceList();
  const remove = useDeletePriceList();

  function setPrice(row: PriceListItemRow, minor: number | null) {
    setEdits((previous) => withEdit(previous, row, minor));
  }
  const columns = usePriceGridColumns();

  // The latest filter values, re-applied to every table-state write (the search box writes the URL from its own render).
  const latest = useRef({ category, onlyPriced });
  useEffect(() => {
    latest.current = { category, onlyPriced };
  }, [category, onlyPriced]);
  function withFilters(
    updated: URLSearchParams,
    next: { category: string; onlyPriced: boolean },
  ) {
    if (next.category) updated.set(CATEGORY_PARAM, next.category);
    else updated.delete(CATEGORY_PARAM);
    if (next.onlyPriced) updated.set(SHOW_PARAM, "priced");
    else updated.delete(SHOW_PARAM);
    return updated;
  }
  function changeFilters(next: { category?: string; onlyPriced?: boolean }) {
    latest.current = { ...latest.current, ...next };
    const updated = withFilters(new URLSearchParams(params), latest.current);
    updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const categoryOptions = useMemo(() => {
    const values = [...(categories.data ?? [])];
    if (category && !values.includes(category)) values.push(category);
    return values;
  }, [categories.data, category]);
  async function save() {
    const all = [...edits.values()];
    if (all.length === 0 || saving) return;
    setSaving(true);
    setProblems([]);
    setSaveError("");
    const run = updater.run;
    let saved = 0;
    for (const group of chunk(all, PRICE_BATCH_SIZE)) {
      const rows = updateRows(
        new Map(group.map((edit) => [edit.itemId, edit])),
      );
      const report = await run(id, rows, { dryRun: false });
      if (!store.isCurrent(context)) return;
      if (report) {
        saved += group.length;
        // A saved batch is no longer an unsaved change; the rest stay so nothing typed is lost.
        const done = new Set(group.map((edit) => edit.itemId));
        setEdits((previous) => {
          const remaining = new Map(previous);
          for (const itemId of done) remaining.delete(itemId);
          return remaining;
        });
        continue;
      }
      const failure = updater.lastError.current;
      setSaveError(
        failure instanceof ApiError && failure.status === 422
          ? "Some prices could not be saved. Nothing in that group was changed; fix the rows below and save again."
          : safeMessage(failure),
      );
      if (failure instanceof ApiError && failure.status === 422) {
        // A refused batch wrote nothing; a dry run of the same rows says which rows are at fault.
        const dry = await run(id, rows, { dryRun: true });
        if (dry)
          setProblems(
            dry.errors.map((item) => {
              const edit = group[item.index];
              return {
                itemId: edit?.itemId ?? 0,
                name: edit?.name ?? "Item",
                message: item.message,
              };
            }),
          );
      }
      break;
    }
    if (!store.isCurrent(context)) return;
    setSaving(false);
    if (saved > 0)
      toast?.notify({
        tone: "success",
        title: `${formatNumber(saved)} ${saved === 1 ? "price" : "prices"} saved.`,
      });
  }

  function discard() {
    setEdits(new Map());
    setProblems([]);
    setSaveError("");
  }

  function applyFill(prices: FilledPrice[]) {
    setEdits((previous) => {
      let next: ReadonlyMap<number, PriceEdit> = previous;
      for (const { row, price } of prices) next = withEdit(next, row, price);
      return new Map(next);
    });
  }

  const crumbs = (current: string) => (
    <Breadcrumbs
      bare
      items={[
        { label: "Price book", href: base },
        { label: "Price lists", href: `${base}/price-lists` },
        { label: current },
      ]}
    />
  );

  if (!Number.isSafeInteger(id) || list.isPending)
    return (
      <DetailPage title="Price list" breadcrumbs={crumbs("Price list")}>
        {Number.isSafeInteger(id) ? (
          <LoadingState label="Loading price list" />
        ) : (
          <ErrorState
            title="Price list not found"
            description="This price list does not exist or is no longer available in this organization."
          />
        )}
      </DetailPage>
    );
  if (list.isError || !list.data)
    return (
      <DetailPage
        title="Price list unavailable"
        breadcrumbs={crumbs("Price list")}
      >
        <ErrorState
          title="Could not load the price list"
          description={safeMessage(list.error)}
          onRetry={() => void list.refetch()}
          action={
            <Link
              to={`${base}/price-lists`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to price lists
            </Link>
          }
        />
      </DetailPage>
    );

  const current = list.data;
  const fields: HighlightField[] = [
    { label: "Items priced", value: formatNumber(current.item_count) },
    ...(showCustomers
      ? [
          {
            label: "Customers",
            value: formatNumber(current.assigned_customer_count),
          },
        ]
      : []),
    { label: "Description", value: current.description || undefined },
  ];
  const count = edits.size;
  const filtered = category !== "" || onlyPriced || search !== "";

  return (
    <RecordPage
      breadcrumbs={crumbs(current.name)}
      highlights={
        <HighlightsPanel
          icon={<ListOrdered />}
          objectLabel="Price list"
          title={current.name}
          status={
            <StatusBadge
              domain="item"
              value={archived ? "archived" : "active"}
            />
          }
          fields={fields}
          actions={
            <>
              <ExportButton
                spec={{
                  route: `price-lists/${id}/export`,
                  name: `price-list-${current.name}`,
                  query: {
                    q: search,
                    category,
                    only_overridden: onlyPriced,
                  },
                }}
              />
              {editable && (
                <Button variant="secondary" onClick={() => setDialog("fill")}>
                  <Percent aria-hidden="true" />
                  Fill from base price
                </Button>
              )}
              {editable && (
                <Button variant="secondary" onClick={() => setDialog("import")}>
                  <Upload aria-hidden="true" />
                  Import prices
                </Button>
              )}
              {manager && (
                <Button variant="secondary" onClick={() => setDialog("rename")}>
                  <Pencil aria-hidden="true" />
                  Rename
                </Button>
              )}
              {manager &&
                (archived ? (
                  <Button
                    variant="secondary"
                    pending={restore.pending}
                    onClick={() => void restore.run(id)}
                  >
                    <ArchiveRestore aria-hidden="true" />
                    Restore
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    pending={archive.pending}
                    onClick={() => void archive.run(id)}
                  >
                    <Archive aria-hidden="true" />
                    Archive
                  </Button>
                ))}
              {manager && (
                <Button
                  variant="destructive"
                  onClick={() => setDialog("delete")}
                >
                  <Trash2 aria-hidden="true" />
                  Delete
                </Button>
              )}
            </>
          }
        />
      }
    >
      <UnsavedChangesGuard unsaved={count > 0} ignoreSearchChanges />
      {archived && (
        <InlineAlert tone="info">
          This price list is archived. Prices are read-only and customers on it
          pay base prices. Restore it to change prices.
        </InlineAlert>
      )}
      {(saveError || problems.length > 0) && (
        <InlineAlert tone="error" title="Prices not saved">
          {saveError}
          {problems.length > 0 && (
            <ul aria-label="Rows with problems">
              {problems.map((problem, index) => (
                <li key={`${problem.itemId}-${index}`}>
                  {`${problem.name}: ${problem.message}`}
                </li>
              ))}
            </ul>
          )}
        </InlineAlert>
      )}
      <DetailPanel title="Prices">
        <div className="price-grid">
          <PriceGridProvider value={{ edits, editable, currency, setPrice }}>
            <DataTable
              mode="server"
              label="Prices"
              itemLabel={["item", "items"]}
              data={items.data?.data ?? []}
              rowCount={items.data?.total ?? 0}
              columns={columns}
              getRowId={(row) => String(row.item_id)}
              state={state}
              onStateChange={(next) =>
                setParams(
                  withFilters(writeTableState(params, next), latest.current),
                  { replace: true },
                )
              }
              filters={
                <>
                  <FilterField label="Category">
                    <Select
                      value={category}
                      onChange={(event) =>
                        changeFilters({ category: event.target.value })
                      }
                    >
                      <option value="">All categories</option>
                      {categoryOptions.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </Select>
                  </FilterField>
                  <FilterField label="Show">
                    <Select
                      value={onlyPriced ? "priced" : "all"}
                      onChange={(event) =>
                        changeFilters({
                          onlyPriced: event.target.value === "priced",
                        })
                      }
                    >
                      <option value="all">All items</option>
                      <option value="priced">
                        Only items with a price in this list
                      </option>
                    </Select>
                  </FilterField>
                </>
              }
              isFiltered={filtered}
              onResetFilters={() =>
                changeFilters({ category: "", onlyPriced: false })
              }
              resultCount
              emptyTitle="No items yet"
              emptyDescription="Add items to the price book first. Then set a price for each here."
              loading={items.isPending}
              error={items.isError ? safeMessage(items.error) : undefined}
              onRetry={() => void items.refetch()}
            />
          </PriceGridProvider>
        </div>
      </DetailPanel>
      {showCustomers && (
        <RelatedList
          title="Customers on this list"
          count={customers.data?.total}
          state={
            customers.isPending
              ? "loading"
              : customers.isError
                ? "error"
                : customers.data && customers.data.total > 0
                  ? "ready"
                  : "empty"
          }
          emptyText="No customer uses this list yet. Choose it on a customer's account."
          errorText="Could not load the customers on this list."
          onRetry={() => void customers.refetch()}
        >
          <ul className="price-customers">
            {(customers.data?.data ?? []).map((row) => (
              <li key={row.client_id}>
                <Link
                  to={`/org/${context.orgId}/customer_accounts/${row.client_id}`}
                >
                  {row.client_name}
                </Link>
              </li>
            ))}
            {customers.data && customers.data.total > CUSTOMER_LIMIT && (
              <li className="text-secondary">
                {`and ${formatNumber(customers.data.total - CUSTOMER_LIMIT)} more`}
              </li>
            )}
          </ul>
        </RelatedList>
      )}
      {count > 0 && (
        <div
          className="price-action-bar"
          role="region"
          aria-label="Unsaved price changes"
        >
          <span className="price-action-count" aria-live="polite">
            {`${formatNumber(count)} ${count === 1 ? "change" : "changes"}`}
          </span>
          <Button variant="secondary" disabled={saving} onClick={discard}>
            Discard
          </Button>
          <Button pending={saving} onClick={() => void save()}>
            Save changes
          </Button>
        </div>
      )}
      {dialog === "rename" && (
        <PriceListDialog current={current} close={() => setDialog(null)} />
      )}
      {dialog === "fill" && (
        <FillFromBaseDialog
          listId={id}
          filter={filter}
          currency={currency}
          close={() => setDialog(null)}
          onApply={applyFill}
        />
      )}
      {dialog === "import" && (
        <Suspense fallback={null}>
          <PriceImportDialog
            listId={id}
            listName={current.name}
            currency={currency}
            close={() => setDialog(null)}
          />
        </Suspense>
      )}
      {dialog === "delete" && (
        <ConfirmDialog
          open
          title="Delete price list"
          description={`Delete ${current.name} and all of its prices? Items keep their base price. A list that customers use cannot be deleted; archive it instead.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            const deleted = await remove.run(id);
            if (deleted === null)
              throw new Error(safeMessage(remove.lastError.current));
            // Leave once the unsaved-changes guard has seen the cleared edits.
            discard();
            window.setTimeout(() => navigate(`${base}/price-lists`), 0);
          }}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        />
      )}
    </RecordPage>
  );
}
