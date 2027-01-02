import { isRatesOnly } from "../../domain/quote-pricing";
import {
  formatQuoteRevision,
  formatQuoteRevisionBadge,
} from "../../domain/quote-revision";
import { QuoteKanbanBoard } from "./quote-kanban-board";
import { useId, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import { ChevronDown, Copy, Funnel, Pencil, Plus } from "lucide-react";
import {
  Badge,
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
  Input,
  ListingPanel,
  AdvancedFilterSection,
  LoadingState,
  DateText,
  StatusBadge,
  Select,
  InlineAlert,
  QuickViewPanel,
  QuickViewTabs,
  RowActions,
  selectionColumn,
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
import { currencyExponent, currencyScaleMismatch, normalizeCurrency } from "../../domain/money";
import { dateOnly, orgCalendarDate } from "../../domain/dates";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { useAnyDocumentsInfinite, useAnyDocumentsPaged, useDocumentCustomerOptions, useInvalidateDocuments } from "./hooks";
import {
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  type AnyDocumentRow,
} from "./model";
import { ApiError, safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { ExportButton } from "../exports/public";
import { documentReportRoutes } from "../reports/public";
import { useResourceAction } from "../../api/resource-hooks";

/** URL parameters that carry the list filters next to the shared `table.*` state. */
const STATUS_PARAM = "status";
const CLIENT_PARAM = "client";
const FROM_PARAM = "from";
const TO_PARAM = "to";
const CURRENCY_PARAM = "currency";
const PO_PARAM = "po";
const TOTAL_MIN_PARAM = "total_min";
const TOTAL_MAX_PARAM = "total_max";
const BALANCE_MIN_PARAM = "balance_min";
const BALANCE_MAX_PARAM = "balance_max";
const DUE_FROM_PARAM = "due_from";
const DUE_TO_PARAM = "due_to";
const OVERDUE_DAYS_PARAM = "overdue_days";
const RETENTION_STATUS_PARAM = "retention_status";
const ALL = "all";

/** Exact string-to-minor-unit conversion with integer math only (zero floating point). */
function decimalToMinor(raw: string, exponent: number): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = "0", fracPart = ""] = unsigned.split(".");
  if (fracPart.length > exponent) return null;
  const padded = intPart + fracPart.padEnd(exponent, "0");
  const num = Number(padded);
  if (!Number.isSafeInteger(num)) return null;
  const signed = negative ? -num : num;
  return Object.is(signed, -0) ? 0 : signed;
}

function isStrictDocDate(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  try {
    const valid = dateOnly(trimmed);
    const year = Number(valid.slice(0, 4));
    return year >= 1 && year <= 9999;
  } catch {
    return false;
  }
}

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

const QUICK_STATUS_TABS = {
  quote: [ALL, "draft", "open", "approved"],
  invoice: [ALL, "unpaid", "overdue", "draft"],
  credit_note: [ALL, "draft", "approved", "void"],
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
  const invalidateDocuments = useInvalidateDocuments();
  const [selectionState, setSelectionState] = useState<{ scope: string; rows: RowSelectionState }>({ scope: "", rows: {} });
  const [bulkRequest, setBulkRequest] = useState<{ docs: AnyDocumentRow[]; operation: "archive" | "restore"; scope: string } | null>(null);
  const [bulkReport, setBulkReport] = useState<{ scope: string; action: "archive" | "restore"; succeeded: number; failures: { label: string; message: string }[] } | null>(null);
  const capabilities = useWorkspaceCapabilities();
  const [params, setParams] = useSearchParams();
  const isInvoice = kind === "invoice";

  // Advanced URL-driven server filters
  const advCurrencyRaw = (params.get(CURRENCY_PARAM) ?? "").trim();
  const advCurrency = advCurrencyRaw ? normalizeCurrency(advCurrencyRaw) : null;
  const advPo = (params.get(PO_PARAM) ?? "").trim();
  const advTotalMinRaw = (params.get(TOTAL_MIN_PARAM) ?? "").trim();
  const advTotalMaxRaw = (params.get(TOTAL_MAX_PARAM) ?? "").trim();
  const advBalanceMinRaw = (params.get(BALANCE_MIN_PARAM) ?? "").trim();
  const advBalanceMaxRaw = (params.get(BALANCE_MAX_PARAM) ?? "").trim();
  const advDueFromRaw = (params.get(DUE_FROM_PARAM) ?? "").trim();
  const advDueToRaw = (params.get(DUE_TO_PARAM) ?? "").trim();
  const advOverdueDaysRaw = (params.get(OVERDUE_DAYS_PARAM) ?? "").trim();
  const advRetentionStatus = isInvoice
    ? (params.get(RETENTION_STATUS_PARAM) ?? "").trim()
    : "";

  const advExp = advCurrency ? currencyExponent(advCurrency) : 2;
  const advErrors: string[] = [];
  const hasTotalRange = advTotalMinRaw !== "" || advTotalMaxRaw !== "";
  const hasBalanceRange =
    isInvoice && (advBalanceMinRaw !== "" || advBalanceMaxRaw !== "");
  if (advCurrencyRaw && !advCurrency) {
    advErrors.push(`Currency "${advCurrencyRaw}" is not recognized.`);
  }
  if ((hasTotalRange || hasBalanceRange) && !advCurrency) {
    advErrors.push("Select a currency before filtering by amount or balance range.");
  }
  const totalMinMinor =
    advTotalMinRaw && advCurrency ? decimalToMinor(advTotalMinRaw, advExp) : undefined;
  const totalMaxMinor =
    advTotalMaxRaw && advCurrency ? decimalToMinor(advTotalMaxRaw, advExp) : undefined;
  if (advTotalMinRaw && advCurrency && totalMinMinor === null)
    advErrors.push(`Total minimum "${advTotalMinRaw}" is invalid for ${advCurrency}.`);
  if (advTotalMaxRaw && advCurrency && totalMaxMinor === null)
    advErrors.push(`Total maximum "${advTotalMaxRaw}" is invalid for ${advCurrency}.`);
  if (
    typeof totalMinMinor === "number" &&
    typeof totalMaxMinor === "number" &&
    totalMinMinor > totalMaxMinor
  ) {
    advErrors.push("Total minimum cannot exceed maximum.");
  }
  const balanceMinMinor =
    isInvoice && advBalanceMinRaw && advCurrency
      ? decimalToMinor(advBalanceMinRaw, advExp)
      : undefined;
  const balanceMaxMinor =
    isInvoice && advBalanceMaxRaw && advCurrency
      ? decimalToMinor(advBalanceMaxRaw, advExp)
      : undefined;
  if (isInvoice && advBalanceMinRaw && advCurrency && balanceMinMinor === null)
    advErrors.push(`Outstanding minimum "${advBalanceMinRaw}" is invalid for ${advCurrency}.`);
  if (isInvoice && advBalanceMaxRaw && advCurrency && balanceMaxMinor === null)
    advErrors.push(`Outstanding maximum "${advBalanceMaxRaw}" is invalid for ${advCurrency}.`);
  if (
    typeof balanceMinMinor === "number" &&
    typeof balanceMaxMinor === "number" &&
    balanceMinMinor > balanceMaxMinor
  ) {
    advErrors.push("Outstanding minimum cannot exceed maximum.");
  }
  if (isInvoice && advDueFromRaw && !isStrictDocDate(advDueFromRaw))
    advErrors.push(`Due date from "${advDueFromRaw}" is not a valid YYYY-MM-DD date.`);
  if (isInvoice && advDueToRaw && !isStrictDocDate(advDueToRaw))
    advErrors.push(`Due date to "${advDueToRaw}" is not a valid YYYY-MM-DD date.`);
  if (
    isInvoice &&
    advDueFromRaw &&
    advDueToRaw &&
    isStrictDocDate(advDueFromRaw) &&
    isStrictDocDate(advDueToRaw) &&
    advDueFromRaw > advDueToRaw
  ) {
    advErrors.push("Due date from cannot be after due date to.");
  }
  const overdueMinDays =
    isInvoice && advOverdueDaysRaw !== ""
      ? /^\d+$/.test(advOverdueDaysRaw)
        ? Number(advOverdueDaysRaw)
        : -1
      : undefined;
  if (
    overdueMinDays !== undefined &&
    (overdueMinDays < 1 || overdueMinDays > 3650)
  ) {
    advErrors.push("Overdue days must be a whole number between 1 and 3650.");
  }
  const hasInvalidAdv = advErrors.length > 0;
  const serverDocFilters = useMemo(
    () =>
      hasInvalidAdv
        ? undefined
        : {
            currency: advCurrency ?? undefined,
            po_number: advPo || undefined,
            total_min_minor: typeof totalMinMinor === "number" ? totalMinMinor : undefined,
            total_max_minor: typeof totalMaxMinor === "number" ? totalMaxMinor : undefined,
            balance_min_minor:
              isInvoice && typeof balanceMinMinor === "number"
                ? balanceMinMinor
                : undefined,
            balance_max_minor:
              isInvoice && typeof balanceMaxMinor === "number"
                ? balanceMaxMinor
                : undefined,
            due_from: isInvoice && advDueFromRaw ? advDueFromRaw : undefined,
            due_to: isInvoice && advDueToRaw ? advDueToRaw : undefined,
            overdue_min_days:
              isInvoice && overdueMinDays !== undefined && overdueMinDays >= 1
                ? overdueMinDays
                : undefined,
            retention_status:
              isInvoice && advRetentionStatus ? advRetentionStatus : undefined,
          },
    [
      hasInvalidAdv,
      advCurrency,
      advPo,
      totalMinMinor,
      totalMaxMinor,
      isInvoice,
      balanceMinMinor,
      balanceMaxMinor,
      advDueFromRaw,
      advDueToRaw,
      overdueMinDays,
      advRetentionStatus,
    ],
  );
  const hasActiveAdv = Boolean(
    advCurrencyRaw ||
      advPo ||
      advTotalMinRaw ||
      advTotalMaxRaw ||
      (isInvoice &&
        (advBalanceMinRaw ||
          advBalanceMaxRaw ||
          advDueFromRaw ||
          advDueToRaw ||
          advOverdueDaysRaw ||
          advRetentionStatus)),
  );
  function setAdvParam(key: string, value: string) {
    const updated = new URLSearchParams(params);
    if (value) updated.set(key, value);
    else updated.delete(key);
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  function clearAllAdvParams(target: URLSearchParams) {
    for (const key of [
      CURRENCY_PARAM,
      PO_PARAM,
      TOTAL_MIN_PARAM,
      TOTAL_MAX_PARAM,
      BALANCE_MIN_PARAM,
      BALANCE_MAX_PARAM,
      DUE_FROM_PARAM,
      DUE_TO_PARAM,
      OVERDUE_DAYS_PARAM,
      RETENTION_STATUS_PARAM,
    ]) {
      target.delete(key);
    }
    return target;
  }

  const isKanban = kind === "quote" && params.get("view") === "kanban";
  const tableState = readTableState(params);
  const filters: Filters = {
    status: params.get(STATUS_PARAM) ?? ALL,
    client: params.get(CLIENT_PARAM) ?? "",
    from: params.get(FROM_PARAM) ?? "",
    to: params.get(TO_PARAM) ?? "",
    archived: params.get("archived") === "1" ? "1" : "",
  };
  const { status, client, from, to, archived } = filters;
  const showArchived = archived === "1";
  const selectionScope = JSON.stringify([context.sessionKey, context.generation, context.orgId, context.userId, kind, params.toString()]);
  const selectedRows = selectionState.scope === selectionScope ? selectionState.rows : {};
  const SERVER_SORTS = new Set([
    "created_at",
    "reference",
    "issue_date",
    "due_date",
    "total",
    "balance_due",
    "status",
  ]);
  const activeSort = tableState.sorting[0];
  const pagedFilters = useMemo(
    () =>
      hasInvalidAdv
        ? undefined
        : {
            ...serverDocFilters,
            q: tableState.globalFilter.trim() || undefined,
            status: status !== ALL ? status : undefined,
            client_name: client || undefined,
            archived: showArchived,
            issue_from: from || undefined,
            issue_to: to || undefined,
            sort:
              activeSort && SERVER_SORTS.has(activeSort.id)
                ? activeSort.id
                : undefined,
            desc:
              activeSort && SERVER_SORTS.has(activeSort.id)
                ? activeSort.desc
                : undefined,
            limit: tableState.pagination.pageSize,
            offset:
              tableState.pagination.pageIndex * tableState.pagination.pageSize,
          },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      hasInvalidAdv,
      serverDocFilters,
      tableState.globalFilter,
      status,
      client,
      showArchived,
      from,
      to,
      activeSort?.id,
      activeSort?.desc,
      tableState.pagination.pageSize,
      tableState.pagination.pageIndex,
    ],
  );
  // Both views use bounded server pages. The pipeline loads additional pages on demand.
  const pagedQuery = useAnyDocumentsPaged(
    kind,
    !isKanban && !hasInvalidAdv,
    pagedFilters,
  );
  const kanbanQuery = useAnyDocumentsInfinite(
    kind,
    isKanban && !hasInvalidAdv,
    pagedFilters,
  );
  const optionsQuery = useDocumentCustomerOptions(kind, showArchived);
  const query = isKanban ? kanbanQuery : pagedQuery;
  // Retain a previously loaded page after a background error, but do not
  // offer record mutations until its current state has been refreshed.
  const listStale = !isKanban && pagedQuery.isRefetchError && Boolean(pagedQuery.data);
  function changeFilters(patch: Partial<Filters>) {
    const updated = applyFilters(new URLSearchParams(params), { ...filters, ...patch });
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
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
      ...(canManage(role) && !listStale ? [selectionColumn<AnyDocumentRow>((row) => row.reference || `${noun} #${row.id}`)] : []),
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
                {row.original.kind === "quote" && (row.original.quote_pricing_valid === false || row.original.quote_pricing_valid === 0) && <Badge tone="warning">Pricing needs review</Badge>}
                {row.original.debit_note_source_id && <Badge tone="neutral">Debit note</Badge>}
                {currencyScaleMismatch(effectiveCurrency(row.original, organization.currency)) && <Badge tone="warning">Currency review</Badge>}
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
              (r.kind === "quote" && (r.quote_pricing_valid === false || r.quote_pricing_valid === 0)) || isRatesOnly(r.kind, r.meta_json) || r[`${key}_minor`] == null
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
              ) : row.original.kind === "quote" && (row.original.quote_pricing_valid === false || row.original.quote_pricing_valid === 0) ? (
                "Pricing unavailable"
              ) : isRatesOnly(row.original.kind, row.original.meta_json) ? (
                "Rates only"
              ) : row.original[`${key}_minor`] == null ? (
                "Unavailable"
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
            if (listStale) return null;
            const doc = row.original;
            const unknownQuotePricing = doc.kind === "quote" && (doc.quote_pricing_valid === false || doc.quote_pricing_valid === 0);
            const decidedQuote = doc.kind === "quote" && (Boolean(doc.issued_at) || ["approved", "rejected", "superseded", "expired"].includes(doc.status));
            const items: RowActionItem[] =
              canEdit && !doc.archived_at && !unknownQuotePricing && kind !== "credit_note"
                ? [
                    ...((doc.kind === "quote" && !decidedQuote || doc.kind === "invoice" && ["draft", "open", "pending_approval"].includes(doc.status)) ? [{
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
    [path, kind, noun, organization.currency, canEdit, capabilities.projects, role, listStale],
  );

  const rows = useMemo(() => {
    if (!isKanban) return pagedQuery.data?.data ?? [];
    const loaded = kanbanQuery.data?.pages.flatMap((page) => page.data) ?? [];
    return Array.from(new Map(loaded.map((row) => [row.id, row])).values());
  }, [isKanban, kanbanQuery.data, pagedQuery.data]);
  // Both views use the same authoritative server predicates.
  const data = rows;
  const hasRetentionHistory = useMemo(
    () =>
      rows.some(
        (r) =>
          (r.retention_amount_minor != null ? r.retention_amount_minor > 0 : r.retention_amount > 0) ||
          r.status === "paid_retention",
      ),
    [rows],
  );
  const statusOptions: string[] = [...STATUS_TABS[kind]].filter(
    (tab) =>
      tab !== "paid_retention" ||
      capabilities.progressiveInvoices ||
      hasRetentionHistory ||
      Boolean(optionsQuery.data?.has_retention_history) ||
      status === "paid_retention",
  );
  // Preserve any bookmarked/unknown status so it remains selectable and visible.
  if (!statusOptions.includes(status)) statusOptions.push(status);
  const quickTabValues: readonly string[] = QUICK_STATUS_TABS[kind];
  const activeTabValue = quickTabValues.includes(status) ? status : "";
  const panelId = useId();
  const pageTitle =
    kind === "quote"
      ? "Quotes"
      : kind === "credit_note"
        ? "Credit notes"
        : "Invoices";
  const statusGroupLabel = `${
    kind === "quote"
      ? "Quote"
      : kind === "credit_note"
        ? "Credit note"
        : "Invoice"
  } status`;
  const clients = useMemo(() => {
    const names = new Set(optionsQuery.customers);
    if (client) names.add(client);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [client, optionsQuery.customers]);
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
        {kind === "invoice" ? (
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
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Link
            to={`/org/${context.orgId}/documents/templates?kind=${kind}`}
            className={buttonVariants({ variant: "secondary" })}
          >
            Templates
          </Link>
        )}
        <Link to={`${path}/new`} className={buttonVariants()}>
          <Plus aria-hidden="true" />
          New {noun}
        </Link>
      </div>
    ) : undefined;
  const kanbanNeedle = tableState.globalFilter.trim().toLowerCase();
  const kanbanData = hasInvalidAdv ? [] : data;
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

  const clientFilterControl = (
    <FilterField label="Client">
      <Combobox
        aria-label="Client"
        clearable
        clearLabel="Show all clients"
        value={client || null}
        onValueChange={(value) => changeFilters({ client: value ?? "" })}
        options={clients.map((name) => ({ value: name, label: name }))}
        placeholder="All clients"
        emptyText={optionsQuery.isError ? "Customer options could not be loaded" : "No matching clients"}
        onQueryChange={optionsQuery.setInput}
        filterOptions={false}
        loading={optionsQuery.isSearching}
      />
    </FilterField>
  );
  const statusFilterControl = (
    <FilterField label="Status">
      <Select
        value={status}
        onChange={(event) => changeFilters({ status: event.target.value })}
      >
        {statusOptions.map((value) => (
          <option key={value} value={value}>
            {tabLabel(kind, value)}
          </option>
        ))}
      </Select>
    </FilterField>
  );
  const basicFiltersPanel = (
    <>
      <FilterField label="View">
        <Select
          value={showArchived ? "archived" : "active"}
          onChange={(event) =>
            changeFilters({
              archived: event.target.value === "archived" ? "1" : "",
            })
          }
        >
          <option value="active">Active {noun}s</option>
          <option value="archived">Archived {noun}s</option>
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
  );
  const advChips: FilterChip[] = [];
  if (advCurrencyRaw)
    advChips.push({
      id: CURRENCY_PARAM,
      label: `Currency: ${advCurrency ?? advCurrencyRaw}`,
      onRemove: () => setAdvParam(CURRENCY_PARAM, ""),
    });
  if (advPo)
    advChips.push({
      id: PO_PARAM,
      label: `PO: ${advPo}`,
      onRemove: () => setAdvParam(PO_PARAM, ""),
    });
  if (advTotalMinRaw || advTotalMaxRaw)
    advChips.push({
      id: "total_range",
      label: `Total: ${advTotalMinRaw || "—"} – ${advTotalMaxRaw || "—"}`,
      onRemove: () => {
        const updated = new URLSearchParams(params);
        updated.delete(TOTAL_MIN_PARAM);
        updated.delete(TOTAL_MAX_PARAM);
        if (updated.has("table.page")) updated.set("table.page", "0");
        setParams(updated, { replace: true });
      },
    });
  if (isInvoice && (advBalanceMinRaw || advBalanceMaxRaw))
    advChips.push({
      id: "balance_range",
      label: `Outstanding: ${advBalanceMinRaw || "—"} – ${advBalanceMaxRaw || "—"}`,
      onRemove: () => {
        const updated = new URLSearchParams(params);
        updated.delete(BALANCE_MIN_PARAM);
        updated.delete(BALANCE_MAX_PARAM);
        if (updated.has("table.page")) updated.set("table.page", "0");
        setParams(updated, { replace: true });
      },
    });
  if (isInvoice && (advDueFromRaw || advDueToRaw))
    advChips.push({
      id: "due_range",
      label: `Due: ${advDueFromRaw || "—"} – ${advDueToRaw || "—"}`,
      onRemove: () => {
        const updated = new URLSearchParams(params);
        updated.delete(DUE_FROM_PARAM);
        updated.delete(DUE_TO_PARAM);
        if (updated.has("table.page")) updated.set("table.page", "0");
        setParams(updated, { replace: true });
      },
    });
  if (isInvoice && advOverdueDaysRaw)
    advChips.push({
      id: OVERDUE_DAYS_PARAM,
      label: `Overdue ≥ ${advOverdueDaysRaw}d`,
      onRemove: () => setAdvParam(OVERDUE_DAYS_PARAM, ""),
    });
  if (isInvoice && advRetentionStatus)
    advChips.push({
      id: RETENTION_STATUS_PARAM,
      label: `Retention: ${advRetentionStatus}`,
      onRemove: () => setAdvParam(RETENTION_STATUS_PARAM, ""),
    });
  const advancedFiltersPanel = (
    <>
      <FilterField label="Currency">
        <Input
          aria-label="Currency"
          placeholder="e.g. AED"
          value={advCurrencyRaw}
          onChange={(e) => setAdvParam(CURRENCY_PARAM, e.target.value)}
        />
      </FilterField>
      <FilterField label="PO number">
        <Input
          aria-label="PO number"
          value={advPo}
          onChange={(e) => setAdvParam(PO_PARAM, e.target.value)}
        />
      </FilterField>
      <div className="grid grid-cols-2 gap-2">
        <FilterField label="Total min">
          <Input
            type="text"
            inputMode="decimal"
            aria-label="Total minimum"
            value={advTotalMinRaw}
            onChange={(e) => setAdvParam(TOTAL_MIN_PARAM, e.target.value)}
          />
        </FilterField>
        <FilterField label="Total max">
          <Input
            type="text"
            inputMode="decimal"
            aria-label="Total maximum"
            value={advTotalMaxRaw}
            onChange={(e) => setAdvParam(TOTAL_MAX_PARAM, e.target.value)}
          />
        </FilterField>
      </div>
      {isInvoice && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <FilterField label="Outstanding min">
              <Input
                type="text"
                inputMode="decimal"
                aria-label="Outstanding minimum"
                value={advBalanceMinRaw}
                onChange={(e) => setAdvParam(BALANCE_MIN_PARAM, e.target.value)}
              />
            </FilterField>
            <FilterField label="Outstanding max">
              <Input
                type="text"
                inputMode="decimal"
                aria-label="Outstanding maximum"
                value={advBalanceMaxRaw}
                onChange={(e) => setAdvParam(BALANCE_MAX_PARAM, e.target.value)}
              />
            </FilterField>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <FilterField label="Due from">
              <DateField
                aria-label="Due date from"
                value={advDueFromRaw}
                onValueChange={(value) => setAdvParam(DUE_FROM_PARAM, value)}
              />
            </FilterField>
            <FilterField label="Due to">
              <DateField
                aria-label="Due date to"
                value={advDueToRaw}
                onValueChange={(value) => setAdvParam(DUE_TO_PARAM, value)}
              />
            </FilterField>
          </div>
          <FilterField label="Overdue at least (days)">
            <Input
              type="text"
              inputMode="numeric"
              aria-label="Overdue at least days"
              value={advOverdueDaysRaw}
              onChange={(e) => setAdvParam(OVERDUE_DAYS_PARAM, e.target.value)}
            />
          </FilterField>
          <FilterField label="Retention status">
            <Select
              aria-label="Retention status"
              value={advRetentionStatus}
              onChange={(e) => setAdvParam(RETENTION_STATUS_PARAM, e.target.value)}
            >
              <option value="">Any</option>
              <option value="held">Held</option>
              <option value="released">Released</option>
            </Select>
          </FilterField>
        </>
      )}
    </>
  );
  const sharedQuoteFilterTrigger =
    kind === "quote" && isKanban ? (
      <ListingPanel title="Filters" triggerIcon={<Funnel aria-hidden="true" />}>
        {(close) => (
          <div className="listing-filter-editor">
            <div className="listing-filter-fields">{basicFiltersPanel}</div>
            <AdvancedFilterSection initiallyOpen={hasActiveAdv}>
              {advancedFiltersPanel}
            </AdvancedFilterSection>
            <div className="listing-filter-footer">
              <Button variant="secondary" onClick={close}>
                Done
              </Button>
            </div>
          </div>
        )}
      </ListingPanel>
    ) : null;

  const exportQuery = {
    ...serverDocFilters,
    status: status === ALL ? undefined : status,
    date_from: from || undefined,
    date_to: to || undefined,
    archived: showArchived,
    client_name: client || undefined,
    q: isKanban ? undefined : tableState.globalFilter.trim() || undefined,
    today: orgCalendarDate(organization.timezone).date,
  };

  return (
    <ListPage
      operational
      title={pageTitle}
      actions={<>
        <Link to={`/org/${context.orgId}/${documentReportRoutes[kind]}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>View reports</Link>
        {kind === "invoice" ? (
                  <ExportButton
                    unavailableReason={hasInvalidAdv ? "Correct the filters before exporting." : isKanban ? "Switch to list view to export the matching quotations." : undefined}
                    spec={{
                      route: "invoices/export",
                      name: "invoices",
                      query: exportQuery,
                    }}
                    variants={[
                      {
                        id: "xero",
                        label: "Xero Invoices CSV",
                        description: "Invoices only; debit notes export as invoices. Credit notes are excluded; complex invoices require review.",
                        spec: {
                          route: "exports/accounting/xero",
                          name: "xero-invoices",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                      {
                        id: "quickbooks",
                        label: "QuickBooks Online CSV",
                        description: "Invoices only; debit notes export as invoices. Credit notes are excluded; complex invoices require review.",
                        spec: {
                          route: "exports/accounting/quickbooks",
                          name: "quickbooks-invoices",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                      {
                        id: "tally",
                        label: "Accounting Voucher XML",
                        description: "Simple UAE 5% tax or non-UAE zero-tax vouchers in the organization currency. Other cases need review.",
                        spec: {
                          route: "exports/accounting/tally",
                          name: "accounting-b2b-vouchers",
                          extension: "xml",
                          query: { date_from: from || undefined, date_to: to || undefined },
                        },
                      },
                    ].map((variant) => ({
                      ...variant,
                      disabledReason: hasActiveAdv || status !== ALL || showArchived || Boolean(client) || Boolean(tableState.globalFilter.trim())
                        ? "Clear status, customer, search and advanced filters to use this format. Date filters still apply."
                        : undefined,
                    }))}
                  />
                ) : (
                  <ExportButton
                    unavailableReason={hasInvalidAdv ? "Correct the filters before exporting." : isKanban ? "Switch to list view to export the matching quotations." : undefined}
                    spec={{
                      route: kind === "quote" ? "quotes/export" : "credit-notes/export",
                      name: kind === "quote" ? "quotes" : "credit-notes",
                      query: exportQuery,
                    }}
                  />
                )}
        {newDocument}
      </>}
      filters={
        <QuickViewTabs
          label={statusGroupLabel}
          panelId={panelId}
          value={activeTabValue}
          items={quickTabValues.map((value) => ({
            value,
            label: !isKanban && pagedQuery.data ? `${tabLabel(kind, value)} (${pagedQuery.data.counts[value] ?? 0})` : tabLabel(kind, value),
          }))}
          onValueChange={(next) => changeFilters({ status: next })}
        />
      }
    >
      {bulkReport?.scope === selectionScope && <InlineAlert tone={bulkReport.failures.length ? "warning" : "info"}>
        {bulkReport.succeeded} {bulkReport.succeeded === 1 ? noun : `${noun}s`} {bulkReport.action === "archive" ? "archived" : "restored"}.
        {bulkReport.failures.length > 0 && <><p>{bulkReport.failures.length} need review. Refresh the list before trying again.</p><ul>{bulkReport.failures.map((failure) => <li key={failure.label}>{failure.label}: {failure.message}</li>)}</ul></>}
      </InlineAlert>}
      {listStale && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void pagedQuery.refetch()}>Retry</Button>}>
        The list could not be refreshed. Displayed documents may be out of date; refresh before changing them.
      </InlineAlert>}
      {rows.some((row) => currencyScaleMismatch(effectiveCurrency(row, organization.currency))) && (
        <InlineAlert tone="warning">
          Some documents use currencies whose standard decimal places differ from Rook's current ledger scale. Open each affected document to review its amounts before sharing or accounting.
        </InlineAlert>
      )}
      {rows.some(currencyConflict) && (
        <InlineAlert tone="warning">
          Stored document currency is used. Metadata contains a different
          currency; no conversion has been made.
        </InlineAlert>
      )}
      {kind === "quote" && hasTotalRange && !hasInvalidAdv && <InlineAlert tone="info">Total filters exclude rates-only quotations and quotations whose pricing mode cannot be read, because their fixed total cannot be established.</InlineAlert>}
      {hasInvalidAdv && (
        <InlineAlert tone="warning">
          {advErrors.join(" ")} Correct or remove the invalid filter to load
          matching {noun}s.
        </InlineAlert>
      )}
      <QuickViewPanel
        id={panelId}
        activeValue={activeTabValue}
        label={`${pageTitle} list`}
      >
        {isKanban && context.orgId !== null ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {clientFilterControl}
              {statusFilterControl}
              {viewSwitcher}
              {sharedQuoteFilterTrigger}
            </div>
            <FilterChips chips={[...kanbanChips, ...advChips]} onClearAll={() => setParams(clearAllAdvParams(applyFilters(writeTableState(params, { ...tableState, globalFilter: "", pagination: { ...tableState.pagination, pageIndex: 0 } }), emptyFilters)), { replace: true })} />
            {query.isPending && !hasInvalidAdv ? <LoadingState label="Loading quotes" /> :
              query.isError && !kanbanQuery.data && !hasInvalidAdv ? <ErrorState title="Could not load quotes" description={safeMessage(query.error)} onRetry={() => void query.refetch()} /> :
              !kanbanData.some((row) => row.status !== "superseded") ? <EmptyState filtered={isFiltered || hasActiveAdv || Boolean(kanbanNeedle)} onClear={() => setParams(clearAllAdvParams(applyFilters(writeTableState(params, { ...tableState, globalFilter: "", pagination: { ...tableState.pagination, pageIndex: 0 } }), emptyFilters)), { replace: true })} title={hasInvalidAdv ? "Fix invalid filter to view quotes" : isFiltered || hasActiveAdv || kanbanNeedle ? "No matching pipeline quotes" : "No pipeline quotes yet"} description="Superseded revisions are available in List view." action={isFiltered || hasActiveAdv || kanbanNeedle ? undefined : newDocument} /> :
              <QuoteKanbanBoard rows={kanbanData} orgId={context.orgId} canManage={canManage(role)} canEdit={canEdit} />}
            {!hasInvalidAdv && kanbanQuery.isRefetchError && !kanbanQuery.isFetchNextPageError && (
              <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void kanbanQuery.refetch()}>Retry</Button>}>
                The pipeline could not be refreshed. The displayed quotations may be out of date; refresh before making changes.
              </InlineAlert>
            )}
            {!hasInvalidAdv && kanbanQuery.isFetchNextPageError && <InlineAlert tone="error">Could not load more quotes. The quotes already loaded are still available.</InlineAlert>}
            {!hasInvalidAdv && kanbanQuery.data && <p className="text-sm text-muted-foreground">Loaded {rows.length} of {kanbanQuery.data.pages[0]?.total ?? 0} matching documents. Superseded revisions appear in List view.</p>}
            {!hasInvalidAdv && kanbanQuery.hasNextPage && <Button type="button" variant="secondary" pending={kanbanQuery.isFetchingNextPage} onClick={() => void kanbanQuery.fetchNextPage()}>{kanbanQuery.isFetchNextPageError ? "Retry loading quotes" : "Load more quotes"}</Button>}
          </>
        ) : (
        <DataTable
          label={pageTitle}
          operational={{ userId: context.userId, orgId: context.orgId, tableId: `documents.${kind}` }}
          itemLabel={[noun, `${noun}s`]}
          defaultColumnVisibility={{ next_follow_up_at: false, retention_amount: false }}
          mode="server"
          rowCount={hasInvalidAdv ? 0 : (pagedQuery.data?.total ?? 0)}
          state={tableState}
          onStateChange={(state) => setParams(writeTableState(params, state), { replace: true })}
          onClearAllFilters={(state) => setParams(clearAllAdvParams(applyFilters(writeTableState(params, state), emptyFilters)), { replace: true })}
          data={hasInvalidAdv ? [] : data}
          columns={columns}
          getRowId={(r) => String(r.id)}
          {...(canManage(role) && !listStale ? {
            rowSelection: selectedRows,
            onRowSelectionChange: (update: RowSelectionState | ((previous: RowSelectionState) => RowSelectionState)) => setSelectionState({ scope: selectionScope, rows: typeof update === "function" ? update(selectedRows) : update }),
            bulkActions: (ids: string[]) => <Button type="button" size="sm" variant="secondary" onClick={() => {
              const selected = data.filter((row) => ids.includes(String(row.id)));
              if (selected.length) { setBulkReport(null); setBulkRequest({ docs: selected, operation: showArchived ? "restore" : "archive", scope: selectionScope }); }
            }}>{showArchived ? "Restore selected" : "Archive selected"}</Button>,
          } : {})}
          filters={
            <>
              {clientFilterControl}
              {statusFilterControl}
              {viewSwitcher}
            </>
          }
          filterPanel={basicFiltersPanel}
          advancedFilters={advancedFiltersPanel}
          advancedFiltersActive={hasActiveAdv}
          filterChips={[...chips, ...advChips]}
          isFiltered={isFiltered || hasActiveAdv}
          resultCount
          emptyTitle={hasInvalidAdv ? `Fix invalid filter to view ${noun}s` : `No ${noun}s yet`}
          emptyDescription={
            hasInvalidAdv
              ? "Correct or remove the highlighted filter above to load matching records."
              : kind === "credit_note" ? "Credit notes will appear here when issued against invoices." : canEdit
                ? kind === "quote"
                  ? "Create a quote to send a proposal or estimate to a client."
                  : "Create an invoice to bill a client and track what is outstanding."
                : `${kind === "quote" ? "Quotes" : "Invoices"} will appear here when they are created.`
          }
          emptyAction={hasInvalidAdv ? undefined : newDocument}
          loading={!hasInvalidAdv && query.isPending}
          error={!hasInvalidAdv && query.isError && !pagedQuery.data ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
        )}
      </QuickViewPanel>
      {bulkRequest && <ConfirmDialog open title={`${bulkRequest.operation === "restore" ? "Restore" : "Archive"} selected ${noun}s?`} description={`${bulkRequest.docs.length} selected ${bulkRequest.docs.length === 1 ? noun : `${noun}s`} will be processed individually. Existing history remains available; any failures will be shown for review.`} confirmLabel={bulkRequest.operation === "restore" ? "Restore selected" : "Archive selected"} destructive={false} onOpenChange={(open) => { if (!open) setBulkRequest(null); }} onConfirm={async () => {
        const request = bulkRequest;
        if (!request || request.scope !== selectionScope || listStale || !store.isCurrent(context)) {
          setBulkRequest(null);
          throw new Error("The list changed. Select the documents again.");
        }
        const operation = request.operation;
        let succeeded = 0;
        const failures: { label: string; message: string }[] = [];
        for (const doc of request.docs) {
          if (!store.isCurrent(context)) return;
          try {
            await documentsApi[operation](store.api, context, doc.id);
            succeeded += 1;
          } catch (error) {
            const uncertain = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
            failures.push({ label: `${doc.reference || `Draft #${doc.id}`} (#${doc.id})`, message: uncertain ? "Outcome uncertain; check this record before retrying." : safeMessage(error) });
          }
        }
        if (!store.isCurrent(context)) return;
        setSelectionState({ scope: selectionScope, rows: {} });
        setBulkReport({ scope: request.scope, action: operation, succeeded, failures });
        void invalidateDocuments(context).catch(() => undefined);
        setBulkRequest(null);
      }} />}
      {lifecycle && <ConfirmDialog open title={`${lifecycle.kind === "delete" ? "Delete" : lifecycle.kind === "archive" ? "Archive" : "Restore"} ${noun}?`} description={lifecycle.kind === "delete" ? "Permanently delete this draft? Linked records or a saved PDF prevent deletion." : `${lifecycle.kind === "archive" ? "Archive" : "Restore"} ${lifecycle.doc.reference || "this draft"}? Existing history remains available.`} confirmLabel={lifecycle.kind === "delete" ? "Confirm deletion" : lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { lifecycleError.current = ""; const ok = await action.run(() => lifecycle.kind === "delete" ? documentsApi.remove(store.api, context, lifecycle.doc.id) : documentsApi[lifecycle.kind](store.api, context, lifecycle.doc.id), ["documents", "document"], "Document updated."); if (!ok) throw new Error(lifecycleError.current || "The document could not be updated."); setLifecycle(null); }} />}
    </ListPage>
  );
}
