import { isRatesOnly } from "../../domain/quote-pricing";
import { QuoteKanbanBoard } from "./quote-kanban-board";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, Copy, FileText, Pencil, Plus, Receipt, Upload } from "lucide-react";
import {
  Button,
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
  MoneyText,
  DateText,
  StatusBadge,
  Select,
  StatCard,
  InlineAlert,
  ListHeader,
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
import { useAnyDocuments } from "./hooks";
import {
  filterDocuments,
  financialSummary,
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  type AnyDocumentRow,
} from "./model";
import { safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { ExportButton } from "../exports/public";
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

type Filters = { status: string; client: string; from: string; to: string };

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
  const [showArchived, setShowArchived] = useState(false);
  const [lifecycle, setLifecycle] = useState<{doc: AnyDocumentRow; kind: "archive" | "restore" | "delete"} | null>(null);
  const capabilities = useWorkspaceCapabilities();
  const [importOpen, setImportOpen] = useState(false);
  const query = useAnyDocuments(kind);
  const analyticsQuery = useQuery({
    queryKey: queryKey(context, "quote-analytics"),
    queryFn: ({ signal }) => documentsApi.quoteAnalytics(store.api, context, signal),
    enabled: kind === "quote" && context.orgId !== null,
  });
  const [params, setParams] = useSearchParams();
  const filters: Filters = {
    status: params.get(STATUS_PARAM) ?? ALL,
    client: params.get(CLIENT_PARAM) ?? "",
    from: params.get(FROM_PARAM) ?? "",
    to: params.get(TO_PARAM) ?? "",
  };
  // DataTable's "Clear filters" resets our filters and its own search in one click; both write the
  // URL from this render's params, so the newest filters are kept here and re-applied to each write.
  const latest = useRef(filters);
  const { status, client, from, to } = filters;
  useEffect(() => {
    latest.current = { status, client, from, to };
  }, [status, client, from, to]);
  function changeFilters(patch: Partial<Filters>) {
    latest.current = { ...latest.current, ...patch };
    const updated = applyFilters(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const clearFilters = () =>
    changeFilters({ status: ALL, client: "", from: "", to: "" });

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
          header: "Reference",
          cell: ({ row }) => (
            <Link to={`${path}/${row.original.id}`}>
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
            }),
          ]
        : []),
      tableTokenColumn({
        accessorKey: "issue_date",
        header: "Issue date",
        cell: ({ row }) => <DateText value={row.original.issue_date} />,
      }),
      tableTokenColumn({
        accessorKey: "due_date",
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
              isRatesOnly(row.original.kind, row.original.meta_json) ? (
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
      tableTokenColumn(
        {
          id: "actions",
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
                primary={{
                  label: "View",
                  icon: <FileText />,
                  href: `${path}/${doc.id}`,
                }}
                items={items}
              />
            );
          },
        },
        "actions",
      ),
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
  const groups = query.isSuccess
    ? financialSummary(rows, organization.currency)
    : [];

  const isFiltered = status !== ALL || !!client || !!from || !!to;
  const chips: FilterChip[] = [
    ...(status !== ALL
      ? [
          {
            id: STATUS_PARAM,
            label: `Status: ${tabLabel(kind, status)}`,
            onRemove: () => changeFilters({ status: ALL }),
          },
        ]
      : []),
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
  const metricLabels = {
    total: "Total quoted",
    approved: "Approved quotes",
    pending: "Other quotes",
    outstanding: "Outstanding",
    overdue: "Overdue",
    dueToday: "Due today",
    due30: "Due within 30 days",
  } as const;
  const metricScopes = {
    total: "All quotes",
    approved: "Ready to invoice",
    pending: "Drafts & pending",
    outstanding: "Open balance",
    overdue: "Past due date",
    dueToday: "Maturing today",
    due30: "Next 30 days",
  } as const;
  const metricKeys =
    kind === "quote"
      ? (["total", "approved", "pending"] as const)
      : (["outstanding", "overdue", "dueToday", "due30"] as const);

  return (
    // Radix Tabs needs one root around the tab list (filters slot) and the panel (table).
    <Tabs
      value={status}
      onValueChange={(next) => changeFilters({ status: next })}
      style={{ display: "contents" }}
    >
      <ListPage
        title={
          kind === "quote"
            ? "Quotes"
            : kind === "credit_note"
              ? "Credit notes"
              : "Invoices"
        }
        description={
          kind === "quote"
            ? "Create, track, and convert client proposals and cost estimates."
            : kind === "credit_note"
              ? "Issued credit notes reducing approved invoice balances and VAT liabilities."
              : capabilities.progressiveInvoices
                ? "Manage billing, track outstanding receivables, and record retention."
                : "Manage billing and track outstanding receivables."
        }
        filters={
          <>
            <ListHeader
              icon={kind === "quote" ? <FileText /> : <Receipt />}
              objectLabel={
                kind === "quote"
                  ? "Quotes"
                  : kind === "credit_note"
                    ? "Credit notes"
                    : "Invoices"
              }
              title={`All ${noun}s`}
              actions={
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
              primaryAction={newDocument}
              chips={chips}
              onClearChips={clearFilters}
            />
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
        metrics={
          query.isPending ? (
            <section aria-label="Summary" className="metric-grid">
              {metricKeys.map((key) => (
                <StatCard
                  key={key}
                  label={metricLabels[key]}
                  scope="Per currency"
                  pending
                />
              ))}
              {kind === "invoice" && (
                <StatCard
                  label="Average days to pay"
                  scope="Paid invoices, per currency"
                  pending
                />
              )}
            </section>
          ) : (
            <>
              {groups.map((g) => (
                <section
                  key={g.currency}
                  aria-label={`${g.currency} summary`}
                  className="metric-grid"
                >
                  {metricKeys.map((key) => (
                    <StatCard
                      key={key}
                      label={metricLabels[key]}
                      scope={metricScopes[key]}
                      value={
                        <MoneyText
                          currency={g.currency}
                          minor={g[key as "total"]}
                        />
                      }
                    />
                  ))}
                  {kind === "invoice" && (
                    <StatCard
                      label="Average days to pay"
                      scope="Paid invoices"
                      value={
                        g.paidCount
                          ? `${Math.round(g.paidDays / g.paidCount)} days`
                          : "No paid history"
                      }
                    />
                  )}
                </section>
              ))}
              {kind === "quote" && analyticsQuery.data && (
                <section aria-label="Quotation negotiation analytics" className="metric-grid">
                  <StatCard
                    label="Win rate"
                    scope="Approved vs declined"
                    value={`${analyticsQuery.data.win_rate_percent}%`}
                  />
                  <StatCard
                    label="Converted to invoice"
                    scope="Approved quotes"
                    value={String(analyticsQuery.data.converted_count)}
                  />
                  <StatCard
                    label="Avg revisions"
                    scope="Per quotation"
                    value={String(analyticsQuery.data.avg_revisions)}
                  />
                  <StatCard
                    label="Avg approval rounds"
                    scope="Customer decisions"
                    value={String(analyticsQuery.data.avg_approval_rounds)}
                  />
                  <StatCard
                    label="Under negotiation"
                    scope="Active pipeline"
                    value={String(analyticsQuery.data.under_negotiation_count)}
                  />
                  <StatCard
                    label="Overdue follow-ups"
                    scope="Action needed"
                    value={String(analyticsQuery.data.overdue_follow_ups_count)}
                  />
                </section>
              )}
            </>
          )
        }
      >
        {rows.some(currencyConflict) && (
          <InlineAlert tone="warning">
            Stored document currency is used. Metadata contains a different
            currency; no conversion has been made.
          </InlineAlert>
        )}
        {kind === "quote" && (
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant={!params.get("view") || params.get("view") === "list" ? "secondary" : "ghost"}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("view", "list");
                setParams(next, { replace: true });
              }}
            >
              List view
            </Button>
            <Button
              size="sm"
              variant={params.get("view") === "kanban" ? "secondary" : "ghost"}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("view", "kanban");
                setParams(next, { replace: true });
              }}
            >
              Kanban pipeline
            </Button>
          </div>
        )}
        {kind === "quote" && params.get("view") === "kanban" && context.orgId !== null ? (
          <QuoteKanbanBoard
            rows={rows}
            orgId={context.orgId}
            canManage={canManage(role)}
            canEdit={canEdit}
          />
        ) : (
        <TabsContent value={status}>
          <DataTable
            label={kind === "quote" ? "Quotes" : "Invoices"}
            itemLabel={[noun, `${noun}s`]}
            mode="client"
            state={readTableState(params)}
            onStateChange={(state) =>
              setParams(
                applyFilters(
                  writeTableState(params, state),
                  latest.current,
                ),
                { replace: true },
              )
            }
            data={data}
            columns={columns}
            getRowId={(r) => String(r.id)}
            filters={
              <>
                <FilterField label="View"><Select value={showArchived ? "archived" : "active"} onChange={(event) => setShowArchived(event.target.value === "archived")}><option value="active">Active {noun}s</option><option value="archived">Archived {noun}s</option></Select></FilterField>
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
            onResetFilters={clearFilters}
            resultCount
            emptyTitle={`No ${noun}s yet`}
            emptyDescription={
              canEdit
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
        </TabsContent>
        )}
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
