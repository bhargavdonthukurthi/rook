import { isRatesOnly } from "../../domain/quote-pricing";
import { QuoteKanbanBoard } from "./quote-kanban-board";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, Copy, Pencil, Plus, Upload } from "lucide-react";
import {
  Button,
  ButtonGroup,
  ConfirmDialog,
  Combobox,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DateField,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FilterField,
  EmptyState,
  ErrorState,
  FilterChips,
  LoadingState,
  DateText,
  StatusBadge,
  Select,
  InlineAlert,
  RowActions,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  readTableState,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { useAnyDocuments, useDocumentPage } from "./hooks";
import {
  filterDocuments,
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  calendarToday,
  type AnyDocumentRow,
} from "./model";
import { safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { ExportButton } from "../exports/public";
import { documentReportRoutes } from "../reports/public";
import { DraftImportDialog } from "./draft-import-dialog";

/** URL parameters that carry the list filters next to the shared `table.*` state. */
const STATUS_PARAM = "status";
const CLIENT_PARAM = "client";
const FROM_PARAM = "from";
const TO_PARAM = "to";
const ALL = "all";

/**
 * Status tabs per kind. The values are the existing `filterDocuments` filters (so saved URLs keep
 * working); "unpaid" and the quote "pending" group are derived filters, the rest are server statuses.
 */
const STATUS_TABS = {
  quote: [
    ALL,
    "draft",
    "pending",
    "changes_requested",
    "approved",
    "rejected",
    "withdrawn",
    "superseded",
  ],
  invoice: [
    ALL,
    "unpaid",
    "draft",
    "open",
    "pending_approval",
    "approved",
    "overdue",
    "partially_paid",
    "paid_retention",
    "paid",
    "void",
  ],
  credit_note: [ALL, "draft", "pending_approval", "approved", "void"],
} as const;

function tabLabel(kind: "quote" | "invoice" | "credit_note", value: string) {
  if (value === ALL) return "All";
  if (value === "unpaid") return "Unpaid";
  if (kind === "quote" && value === "pending") return "Pending";
  return statusLabel(kind === "credit_note" ? "invoice" : kind, value);
}

type Filters = { status: string; client: string; from: string; to: string; archived: string };
const emptyFilters: Filters = { status: ALL, client: "", from: "", to: "", archived: "" };

/** Display name shown in the Client column; also what the client filter compares. */
function clientName(row: AnyDocumentRow) {
  const display = row.meta_json.client_display_name;
  return typeof display === "string" && display.trim()
    ? display.trim()
    : row.recipient;
}

function applyFilters(params: URLSearchParams, filters: Filters) {
  const entries: [string, string, string][] = [
    [STATUS_PARAM, filters.status, ALL],
    [CLIENT_PARAM, filters.client, ""],
    [FROM_PARAM, filters.from, ""],
    [TO_PARAM, filters.to, ""],
    ["archived", filters.archived, ""],
  ];
  for (const [key, value, empty] of entries) {
    if (value && value !== empty) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

export default function DocumentsPage() {
  const location = useLocation();
  const kind: "quote" | "invoice" | "credit_note" =
    location.pathname.includes("/credit-notes")
      ? "credit_note"
      : location.pathname.includes("/quotes")
        ? "quote"
        : "invoice";
  const noun =
    kind === "quote"
      ? "quote"
      : kind === "credit_note"
        ? "credit note"
        : "invoice";
  const { context, organization, role } = useWorkspace();
  const { store } = useAuth();
  const lifecycleError = useRef("");
  const action = useResourceAction((error) => { lifecycleError.current = safeMessage(error); });
  const [lifecycle, setLifecycle] = useState<{doc: AnyDocumentRow; kind: "archive" | "restore" | "delete"} | null>(null);
  const capabilities = useWorkspaceCapabilities();
  const [importOpen, setImportOpen] = useState(false);
  const [params, setParams] = useSearchParams();
  const filters: Filters = {
    status: params.get(STATUS_PARAM) ?? ALL,
    client: params.get(CLIENT_PARAM) ?? "",
    from: params.get(FROM_PARAM) ?? "",
    to: params.get(TO_PARAM) ?? "",
    archived: params.get("archived") === "1" ? "1" : "",
  };
  const { status, client, from, to, archived } = filters;
  const showArchived = archived === "1";
  const isKanban = kind === "quote" && params.get("view") === "kanban";
  const rawTableState = readTableState(params);
  const tableState = { ...rawTableState, sorting: rawTableState.sorting.slice(0, 1) };
  const [searchQuery, setSearchQuery] = useState(tableState.globalFilter);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(tableState.globalFilter), 250);
    return () => window.clearTimeout(timer);
  }, [tableState.globalFilter]);
  const sort = tableState.sorting[0];
  const pageQuery = useDocumentPage(kind, {
    status,
    client_name: client || undefined,
    date_from: from || undefined,
    date_to: to || undefined,
    archived: showArchived,
    q: searchQuery || undefined,
    sort: sort?.id,
    descending: sort?.desc,
    today: calendarToday(),
    limit: tableState.pagination.pageSize,
    offset: tableState.pagination.pageIndex * tableState.pagination.pageSize,
  }, !isKanban);
  const boardQuery = useAnyDocuments(kind, isKanban);
  const query = isKanban ? boardQuery : pageQuery;
  useEffect(() => {
    if (isKanban || !pageQuery.data || tableState.pagination.pageIndex === 0) return;
    const lastPage = Math.max(0, Math.ceil(pageQuery.data.total / tableState.pagination.pageSize) - 1);
    if (tableState.pagination.pageIndex > lastPage) {
      const next = new URLSearchParams(params);
      next.set("table.page", String(lastPage));
      setParams(next, { replace: true });
    }
  }, [isKanban, pageQuery.data, tableState.pagination.pageIndex, tableState.pagination.pageSize, params, setParams]);
  function changeFilters(patch: Partial<Filters>) {
    const updated = applyFilters(new URLSearchParams(params), { ...filters, ...patch });
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const clearFilters = () => changeFilters(emptyFilters);

  const path = `/org/${context.orgId}/${
    kind === "quote"
      ? "quotes"
      : kind === "credit_note"
        ? "credit-notes"
        : "invoices"
  }`;
  const canEdit = canEditNonRetail(role);

  const columns = useMemo<ColumnDef<AnyDocumentRow>[]>(
    () => [
      tableTokenColumn(
        {
          accessorKey: "reference",
          enableHiding: false,
          header: "Reference",
          cell: ({ row }) => (
            <Link to={`${path}/${row.original.id}`} aria-label={`View ${row.original.reference || `draft ${noun} ${row.original.id}`}`}>
              {row.original.reference || "Draft"}
              {kind === "quote" && row.original.revision_number > 1
                ? ` (Rev ${row.original.revision_number})`
                : ""}
            </Link>
          ),
        },
        "reference",
      ),
      tableTextColumn({
        id: "recipient",
        accessorFn: (r) => `${clientName(r)} ${r.recipient}`,
        cell: ({ row }) => clientName(row.original),
        header: "Client",
      }),
      ...(capabilities.projects
        ? [
            tableTextColumn<AnyDocumentRow>({
              accessorKey: "project",
              header: "Project",
              meta: { mobileHidden: true },
            }),
          ]
        : []),
      tableTokenColumn({
        accessorKey: "issue_date",
        meta: { mobileHidden: true },
        header: "Issue date",
        cell: ({ row }) => <DateText value={row.original.issue_date} />,
      }),
      tableTokenColumn({
        accessorKey: "due_date",
        meta: { mobileHidden: true },
        header: kind === "quote" ? "Valid until" : "Due date",
        cell: ({ row }) => <DateText value={row.original.due_date} />,
      }),
      tableTokenColumn({
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge
            domain={kind === "credit_note" ? "invoice" : kind}
            value={row.original.status}
          />
        ),
      }),
      ...(["total", "balance_due"] as const)
        .filter((key) => kind === "invoice" || key === "total")
        .map((key) =>
          tableAmountColumn<AnyDocumentRow>({
            id: key,
            accessorFn: (r) =>
              isRatesOnly(r.kind, r.meta_json)
                ? undefined
                : savedMinor(
                    r[`${key}_minor`],
                    r[key],
                    effectiveCurrency(r, organization.currency),
                  ),
            header: key === "total" ? "Total" : "Outstanding",
            cell: ({ row }) =>
              key === "balance_due" && row.original.status === "draft" ? (
                <span className="data-table-empty-value">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">Not issued</span>
                </span>
              ) : isRatesOnly(row.original.kind, row.original.meta_json) ? (
                "Rates only"
              ) : (
                <CurrencyAmount
                  currency={effectiveCurrency(
                    row.original,
                    organization.currency,
                  )}
                  minor={savedMinor(
                    row.original[`${key}_minor`],
                    row.original[key],
                    effectiveCurrency(row.original, organization.currency),
                  )}
                />
              ),
          }),
        ),
      ...(canManage(role) || (canEdit && kind !== "credit_note") ? [tableTokenColumn<AnyDocumentRow>(
        {
          id: "actions",
          size: 116,
          minSize: 116,
          meta: { mobileLabel: "Actions" },
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const doc = row.original;
            const issuedQuote = kind === "quote" && (Boolean(doc.issued_at) || ["approved", "rejected", "changes_requested", "superseded", "expired"].includes(doc.status));
            const issuedInvoice = kind === "invoice" && !["draft", "open", "pending_approval"].includes(doc.status);
            const items: RowActionItem[] =
              canEdit && !doc.archived_at && kind !== "credit_note"
                ? [
                    ...(!issuedQuote && !issuedInvoice ? [{
                      label: `Edit ${noun}`,
                      icon: <Pencil />,
                      href: `${path}/${doc.id}/edit`,
                    }] : []),
                    {
                      label: "Duplicate as draft",
                      icon: <Copy />,
                      href: `${path}/${doc.id}/edit?duplicate=1`,
                    },
                  ]
                : [];
            if (canManage(role)) {
              items.push({ label: doc.archived_at ? "Restore" : "Archive", onSelect: () => setLifecycle({ doc, kind: doc.archived_at ? "restore" : "archive" }) });
              if (doc.archived_at && doc.status === "draft") items.push({ label: "Delete permanently", destructive: true, onSelect: () => setLifecycle({ doc, kind: "delete" }) });
            }
            return (
              <RowActions
                subject={doc.reference || "Draft"}
                items={items}
              />
            );
          },
        },
        "actions",
      )] : []),
    ],
    [path, kind, noun, organization.currency, canEdit, capabilities.projects, role],
  );

  const rows = useMemo(() => isKanban ? boardQuery.data ?? [] : pageQuery.data?.data ?? [], [isKanban, boardQuery.data, pageQuery.data]);
  // The pipeline applies its filters locally; paged list counts come from the server.
  const scoped = useMemo(
    () =>
      rows.filter((r) => {
        if (Boolean(r.archived_at) !== showArchived) return false;
        if (client && clientName(r) !== client) return false;
        const issued = r.issue_date.slice(0, 10);
        if (from && issued < from) return false;
        if (to && issued > to) return false;
        return true;
      }),
    [rows, client, from, to, showArchived],
  );
  const data = useMemo(
    () => isKanban ? filterDocuments(scoped, kind, status) : rows,
    [scoped, kind, status, isKanban, rows],
  );
  const hasRetentionHistory = useMemo(
    () =>
      isKanban ? rows.some(
        (r) =>
          r.retention_amount > 0 ||
          (r.retention_amount_minor ?? 0) > 0 ||
          r.status === "paid_retention",
      ) : Boolean(pageQuery.data?.has_retention_history),
    [rows, isKanban, pageQuery.data],
  );
  const tabValues: string[] = [...STATUS_TABS[kind]].filter(
    (tab) =>
      tab !== "paid_retention" ||
      capabilities.progressiveInvoices ||
      hasRetentionHistory ||
      status === "paid_retention",
  );
  // A status from an old link that has no tab still gets one so the active filter stays visible.
  if (!tabValues.includes(status)) tabValues.push(status);
  const clients = useMemo(() => {
    const names = new Set(isKanban ? rows.map(clientName).filter(Boolean) : pageQuery.data?.clients ?? []);
    if (client) names.add(client);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [rows, client, isKanban, pageQuery.data]);
  const isFiltered = status !== ALL || !!client || !!from || !!to || showArchived;
  const chips: FilterChip[] = [
    ...(status !== ALL ? [{ id: STATUS_PARAM, label: `Status: ${tabLabel(kind, status)}`, onRemove: () => changeFilters({ status: ALL }) }] : []),
    ...(showArchived ? [{ id: "archived", label: "Archived", onRemove: () => changeFilters({ archived: "" }) }] : []),
    ...(client
      ? [
          {
            id: CLIENT_PARAM,
            label: `Client: ${client}`,
            onRemove: () => changeFilters({ client: "" }),
          },
        ]
      : []),
    ...(from
      ? [
          {
            id: FROM_PARAM,
            label: `Issued from: ${from}`,
            onRemove: () => changeFilters({ from: "" }),
          },
        ]
      : []),
    ...(to
      ? [
          {
            id: TO_PARAM,
            label: `Issued to: ${to}`,
            onRemove: () => changeFilters({ to: "" }),
          },
        ]
      : []),
  ];

  const exportQuery = {
    status: status === ALL ? undefined : status,
    date_from: from || undefined,
    date_to: to || undefined,
    archived: showArchived,
    client_name: client || undefined,
    q: isKanban ? undefined : tableState.globalFilter.trim() || undefined,
    today: calendarToday(),
  };

  const newDocument =
    kind === "credit_note" ? (
      <Link
        to={`/org/${context.orgId}/invoices`}
        className={buttonVariants({ variant: "secondary" })}
      >
        Invoices
      </Link>
    ) : canEdit ? (
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary">
              Manage
              <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link to={`/org/${context.orgId}/documents/templates?kind=${kind}`}>
                Templates
              </Link>
            </DropdownMenuItem>
            {kind === "invoice" && (
              <>
                <DropdownMenuItem asChild>
                  <Link to={`/org/${context.orgId}/credit-notes`}>
                    Credit notes
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={`${path}/recurring`}>
                    Recurring invoices
                  </Link>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setImportOpen(true)}
        >
          <Upload aria-hidden="true" />
          Import draft
        </Button>
        <Link to={`${path}/new`} className={buttonVariants()}>
          <Plus aria-hidden="true" />
          New {noun}
        </Link>
      </div>
    ) : undefined;
  const viewSwitcher = kind === "quote" && (
    <ButtonGroup label="Quote display">
      {(["list", "kanban"] as const).map((view) => {
        const selected = (view === "kanban") === isKanban;
        return (
          <Button key={view} size="sm" variant={selected ? "secondary" : "ghost"} aria-pressed={selected} onClick={() => {
            const next = new URLSearchParams(params);
            next.set("view", view);
            setParams(next, { replace: true });
          }}>
            {view === "list" ? "List view" : "Kanban pipeline"}
          </Button>
        );
      })}
    </ButtonGroup>
  );

  return (
    // Radix Tabs needs one root around the tab list (filters slot) and the panel (table).
    <Tabs
      value={status}
      onValueChange={(next) => changeFilters({ status: next })}
      style={{ display: "contents" }}
    >
      <ListPage
        operational
        title={
          kind === "quote"
            ? "Quotes"
            : kind === "credit_note"
              ? "Credit notes"
              : "Invoices"
        }
        actions={
          <>
            <Link
              to={`/org/${context.orgId}/${documentReportRoutes[kind]}`}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              View reports
            </Link>
            {
                kind === "invoice" ? (
                  <ExportButton
                    spec={{
                      route: "invoices/export",
                      name: "invoices",
                      query: exportQuery,
                    }}
                    variants={status === ALL && !showArchived && !client && !tableState.globalFilter.trim() ? [
                      {
                        id: "xero",
                        label: "Xero Invoices CSV",
                        description: "Line-item import format for Xero",
                        spec: {
                          route: "exports/accounting/xero",
                          name: "xero-invoices",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                      {
                        id: "quickbooks",
                        label: "QuickBooks Online CSV",
                        description: "Invoice & credit memo import format",
                        spec: {
                          route: "exports/accounting/quickbooks",
                          name: "quickbooks-invoices",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                      {
                        id: "tally",
                        label: "Accounting Voucher XML",
                        description: "Tally Prime / B2B XML vouchers",
                        spec: {
                          route: "exports/accounting/tally",
                          name: "accounting-b2b-vouchers",
                          extension: "xml",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                    ] : undefined}
                  />
                ) : (
                  <ExportButton
                    spec={{
                      route: kind === "quote" ? "quotes/export" : "credit-notes/export",
                      name: kind === "quote" ? "quotes" : "credit-notes",
                      query: exportQuery,
                    }}
                  />
                )
              }
            {newDocument}
          </>
        }
        filters={
          <>
            <TabsList
              label={`${
                kind === "quote"
                  ? "Quote"
                  : kind === "credit_note"
                    ? "Credit note"
                    : "Invoice"
              } status`}
            >
              {tabValues.map((value) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  count={
                    query.isSuccess
                      ? isKanban ? filterDocuments(scoped, kind, value).length : pageQuery.data?.counts[value] ?? 0
                      : undefined
                  }
                >
                  {tabLabel(kind, value)}
                </TabsTrigger>
              ))}
            </TabsList>
          </>
        }
      >
        {rows.some(currencyConflict) && (
          <InlineAlert tone="warning">
            Stored document currency is used. Metadata contains a different
            currency; no conversion has been made.
          </InlineAlert>
        )}
        <TabsContent value={status}>
          {isKanban && context.orgId !== null ? (
            <>
              {viewSwitcher}
              <FilterChips chips={chips} onClearAll={clearFilters} />
              {query.isPending ? <LoadingState label="Loading quotes" /> :
                query.isError ? <ErrorState title="Could not load quotes" description={safeMessage(query.error)} onRetry={() => void query.refetch()} /> :
                !data.some((row) => row.status !== "superseded") ? <EmptyState filtered={isFiltered} onClear={clearFilters} title={isFiltered ? "No matching pipeline quotes" : "No pipeline quotes yet"} description="Superseded revisions are available in List view." action={isFiltered ? undefined : newDocument} /> :
                <QuoteKanbanBoard rows={data} orgId={context.orgId} canManage={canManage(role)} canEdit={canEdit} />}
            </>
          ) : (
          <DataTable
            label={kind === "quote" ? "Quotes" : kind === "credit_note" ? "Credit notes" : "Invoices"}
            operational={{ userId: context.userId, orgId: context.orgId, tableId: `documents.${kind}` }}
            itemLabel={[noun, `${noun}s`]}
            mode="server"
            rowCount={pageQuery.data?.total ?? 0}
            state={tableState}
            onStateChange={(state) => setParams(writeTableState(params, { ...state, sorting: state.sorting.slice(0, 1) }), { replace: true })}
            onClearAllFilters={(state) => setParams(applyFilters(writeTableState(params, state), emptyFilters), { replace: true })}
            data={data}
            columns={columns}
            getRowId={(r) => String(r.id)}
            filters={
              <>
                <FilterField label="Client">
                  <Combobox
                    aria-label="Client"
                    value={client || null}
                    clearable
                    onValueChange={(value) => changeFilters({ client: value ?? "" })}
                    options={clients.map((name) => ({ value: name, label: name }))}
                    placeholder="Search clients"
                    emptyText="No matching clients"
                  />
                </FilterField>
                {viewSwitcher}
              </>
            }
            filterChips={chips}
            advancedFilters={
              <>
                <FilterField label="View"><Select value={showArchived ? "archived" : "active"} onChange={(event) => changeFilters({ archived: event.target.value === "archived" ? "1" : "" })}><option value="active">Active {noun}s</option><option value="archived">Archived {noun}s</option></Select></FilterField>
                <FilterField label="Issued from">
                  <DateField
                    value={from}
                    max={to || undefined}
                    onValueChange={(value) => changeFilters({ from: value })}
                  />
                </FilterField>
                <FilterField label="Issued to">
                  <DateField
                    value={to}
                    min={from || undefined}
                    onValueChange={(value) => changeFilters({ to: value })}
                  />
                </FilterField>
              </>
            }
            isFiltered={isFiltered}
            resultCount
            emptyTitle={`No ${noun}s yet`}
            emptyDescription={
              kind === "credit_note" ? "Credit notes will appear here when issued against invoices." : canEdit
                ? kind === "quote"
                  ? "Create a quote to send a proposal or estimate to a client."
                  : "Create an invoice to bill a client and track what is outstanding."
                : `${kind === "quote" ? "Quotes" : "Invoices"} will appear here when they are created.`
            }
            emptyAction={newDocument}
            loading={query.isPending || searchQuery !== tableState.globalFilter}
            error={query.isError ? safeMessage(query.error) : undefined}
            onRetry={() => void query.refetch()}
          />
          )}
        </TabsContent>
      </ListPage>
      {importOpen && kind !== "credit_note" && (
        <DraftImportDialog
          kind={kind}
          onClose={() => setImportOpen(false)}
        />
      )}
      {lifecycle && <ConfirmDialog open title={`${lifecycle.kind === "delete" ? "Delete" : lifecycle.kind === "archive" ? "Archive" : "Restore"} ${noun}?`} description={lifecycle.kind === "delete" ? "Permanently delete this draft? Linked records or a saved PDF prevent deletion." : `${lifecycle.kind === "archive" ? "Archive" : "Restore"} ${lifecycle.doc.reference || "this draft"}? Existing history remains available.`} confirmLabel={lifecycle.kind === "delete" ? "Confirm deletion" : lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { lifecycleError.current = ""; const ok = await action.run(() => lifecycle.kind === "delete" ? documentsApi.remove(store.api, context, lifecycle.doc.id) : documentsApi[lifecycle.kind](store.api, context, lifecycle.doc.id), ["documents", "document"], "Document updated."); if (!ok) throw new Error(lifecycleError.current || "The document could not be updated."); setLifecycle(null); }} />}
    </Tabs>
  );
}
