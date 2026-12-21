import { isRatesOnly } from "../../domain/quote-pricing";
import {
  formatQuoteRevision,
  formatQuoteRevisionBadge,
} from "../../domain/quote-revision";
import { QuoteKanbanBoard } from "./quote-kanban-board";
import { useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, Copy, Pencil, Plus, Upload } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  ConfirmDialog,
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
  useRegisterListingSearch,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { useAnyDocuments } from "./hooks";
import {
  filterDocuments,
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  type AnyDocumentRow,
} from "./model";
import { safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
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
    "open",
    "pending_approval",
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
  if (kind === "quote" && value === "pending") return "Awaiting review & customer";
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
  const query = useAnyDocuments(kind);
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
  const canEdit = role !== "viewer";

  const columns = useMemo<ColumnDef<AnyDocumentRow>[]>(
    () => [
      tableTokenColumn(
        {
          accessorKey: "reference",
          enableHiding: false,
          header: "Reference",
          cell: ({ row, table }) => {
            const revNum = row.original.revision_number;
            const isEarlier = !row.original.is_latest_revision;
            const revBadge =
              kind === "quote" ? formatQuoteRevisionBadge(revNum) : null;
            const showQuoteRev =
              kind === "quote" && (revBadge !== null || isEarlier);
            const revLabel =
              revBadge ?? (isEarlier ? "Original" : null);
            const revColVisible =
              kind === "quote" &&
              (table.getColumn("revision_number")?.getIsVisible() ?? true);
            const refLabel = row.original.reference || "Draft";
            const a11yRev = showQuoteRev
              ? ` (${revLabel}${isEarlier ? ", earlier revision" : ""})`
              : "";
            return (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <Link
                  to={`${path}/${row.original.id}`}
                  aria-label={`View ${row.original.reference || `draft ${noun} ${row.original.id}`}${a11yRev}`}
                >
                  {refLabel}
                </Link>
                {showQuoteRev && (
                  <span
                    className={
                      revColVisible
                        ? "inline-flex items-center gap-1 md:hidden"
                        : "inline-flex items-center gap-1"
                    }
                  >
                    {revLabel && (
                      <span className="text-xs text-secondary whitespace-nowrap">
                        {revLabel}
                      </span>
                    )}
                    {isEarlier && <Badge tone="neutral">Earlier</Badge>}
                  </span>
                )}
              </span>
            );
          },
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
        id: "due_date",
        accessorFn: (row) => kind === "quote" ? row.quote_expires_at || row.due_date : row.due_date,
        meta: { mobileHidden: true },
        header: kind === "quote" ? "Valid until" : "Due date",
        cell: ({ row }) => <DateText value={kind === "quote" ? row.original.quote_expires_at || row.original.due_date : row.original.due_date} />,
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
      ...(kind === "quote" ? [
        tableTokenColumn<AnyDocumentRow>(
          {
            accessorKey: "revision_number",
            header: "Revision",
            meta: { mobileHidden: true },
            cell: ({ row }) => {
              const revNum = row.original.revision_number;
              const isEarlier = !row.original.is_latest_revision;
              return (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span>{formatQuoteRevision(revNum)}</span>
                  {isEarlier && <Badge tone="neutral">Earlier</Badge>}
                </span>
              );
            },
          },
          "reference",
        ),
        tableTokenColumn<AnyDocumentRow>({ accessorKey: "next_follow_up_at", header: "Next follow-up", meta: { mobileHidden: true }, cell: ({ row }) => <DateText value={row.original.next_follow_up_at} /> }, "date"),
      ] : []),
      ...(kind === "invoice" ? [tableAmountColumn<AnyDocumentRow>({
        id: "retention_amount", header: "Retention",
        accessorFn: (row) => savedMinor(row.retention_amount_minor, row.retention_amount, effectiveCurrency(row, organization.currency)),
        cell: ({ row }) => <CurrencyAmount minor={savedMinor(row.original.retention_amount_minor, row.original.retention_amount, effectiveCurrency(row.original, organization.currency))} currency={effectiveCurrency(row.original, organization.currency)} />,
      })] : []),
      ...(canManage(role) || (canEdit && kind !== "credit_note") ? [tableTokenColumn<AnyDocumentRow>(
        {
          id: "actions",
          meta: { mobileLabel: "Actions" },
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const doc = row.original;
            const items: RowActionItem[] =
              canEdit && !doc.archived_at && kind !== "credit_note"
                ? [
                    {
                      label: `Edit ${noun}`,
                      icon: <Pencil />,
                      href: `${path}/${doc.id}/edit`,
                    },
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

  const rows = useMemo(() => query.data ?? [], [query.data]);
  // Client and issue-date filters narrow the list before the status tabs count it, so a tab's
  // count always matches the rows it shows.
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
    () => filterDocuments(scoped, kind, status),
    [scoped, kind, status],
  );
  const hasRetentionHistory = useMemo(
    () =>
      rows.some(
        (r) =>
          r.retention_amount > 0 ||
          (r.retention_amount_minor ?? 0) > 0 ||
          r.status === "paid_retention",
      ),
    [rows],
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
    const names = new Set(rows.map(clientName).filter(Boolean));
    if (client) names.add(client);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [rows, client]);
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
    status: status === ALL || status === "unpaid" || status === "pending" ? undefined : status,
    date_from: from || undefined,
    date_to: to || undefined,
  };
  const exportUnavailableReason = client
    ? "Clear the client filter to export this document list."
    : status === "unpaid" || status === "pending"
      ? "Select All or a specific server status to export."
      : undefined;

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
  const isKanban = kind === "quote" && params.get("view") === "kanban";
  const tableState = readTableState(params);
  const kanbanNeedle = tableState.globalFilter.trim().toLowerCase();
  const kanbanData = useMemo(() => {
    if (!isKanban || !kanbanNeedle) return data;
    return data.filter((row) =>
      [row.reference, clientName(row), row.recipient, row.project, row.status]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(kanbanNeedle)),
    );
  }, [isKanban, kanbanNeedle, data]);
  useRegisterListingSearch(
    {
      label: "Search quotations",
      value: tableState.globalFilter,
      onChange: (value) =>
        setParams(
          writeTableState(params, {
            ...tableState,
            globalFilter: value,
            pagination: { ...tableState.pagination, pageIndex: 0 },
          }),
          { replace: true },
        ),
    },
    isKanban,
  );
  const kanbanChips: FilterChip[] = kanbanNeedle
    ? [
        ...chips,
        {
          id: "__table-search",
          label: `Search: ${tableState.globalFilter}`,
          onRemove: () =>
            setParams(
              writeTableState(params, {
                ...tableState,
                globalFilter: "",
                pagination: { ...tableState.pagination, pageIndex: 0 },
              }),
              { replace: true },
            ),
        },
      ]
    : chips;
  const clearKanbanFilters = () =>
    setParams(
      applyFilters(
        writeTableState(params, {
          ...tableState,
          globalFilter: "",
          pagination: { ...tableState.pagination, pageIndex: 0 },
        }),
        emptyFilters,
      ),
      { replace: true },
    );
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
                    unavailableReason={exportUnavailableReason}
                    spec={{
                      route: "invoices/export",
                      name: "invoices",
                      query: exportQuery,
                    }}
                    variants={[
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
                    ]}
                  />
                ) : (
                  <ExportButton
                    unavailableReason={exportUnavailableReason}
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
              variant="status"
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
                      ? filterDocuments(scoped, kind, value).length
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
              <FilterChips chips={kanbanChips} onClearAll={clearKanbanFilters} />
              {query.isPending ? <LoadingState label="Loading quotes" /> :
                query.isError ? <ErrorState title="Could not load quotes" description={safeMessage(query.error)} onRetry={() => void query.refetch()} /> :
                !kanbanData.some((row) => row.status !== "superseded") ? <EmptyState filtered={isFiltered || Boolean(kanbanNeedle)} onClear={clearKanbanFilters} title={isFiltered || kanbanNeedle ? "No matching pipeline quotes" : "No pipeline quotes yet"} description="Superseded revisions are available in List view." action={isFiltered || kanbanNeedle ? undefined : newDocument} /> :
                <QuoteKanbanBoard rows={kanbanData} orgId={context.orgId} canManage={canManage(role)} canEdit={canEdit} />}
            </>
          ) : (
          <DataTable
            label={kind === "quote" ? "Quotes" : kind === "credit_note" ? "Credit notes" : "Invoices"}
            operational={{ userId: context.userId, orgId: context.orgId, tableId: `documents.${kind}` }}
            itemLabel={[noun, `${noun}s`]}
            defaultColumnVisibility={{ next_follow_up_at: false, retention_amount: false }}
            mode="client"
            state={readTableState(params)}
            onStateChange={(state) => setParams(writeTableState(params, state), { replace: true })}
            onClearAllFilters={(state) => setParams(applyFilters(writeTableState(params, state), emptyFilters), { replace: true })}
            data={data}
            columns={columns}
            getRowId={(r) => String(r.id)}
            filters={
              <>
                <FilterField label="Client">
                  <Select
                    value={client}
                    onChange={(event) =>
                      changeFilters({ client: event.target.value })
                    }
                  >
                    <option value="">All clients</option>
                    {clients.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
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
            loading={query.isPending}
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
