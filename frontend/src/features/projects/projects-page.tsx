import { PortfolioProfitability } from "../billing/public";
import { useState, useMemo, useRef, useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKey } from "../../auth/session";
import { FolderKanban, Plus, Trash2 } from "lucide-react";
import {
  Button,
  CurrencyAmount,
  DataTable,
  DateField,
  DateText,
  ConfirmDialog,
  FilterField,
  InlineAlert,
  Input,
  ListHeader,
  RowActions,
  Select,
  StatusBadge,
  readTableState,
  statusLabel,
  statusRegistry,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type DataTableState,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportPage } from "../../layouts/module-report";
import {
  useResourceAction,
} from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import { clientsApi } from "../../api/clients";
import { customFieldsApi, type CustomFieldDefinition } from "../../api/custom-fields";
import type { Project } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { dateOnly } from "../../domain/dates";
import { normalizeCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { savedMinor } from "../clients/public";
import { clientDisplayName } from "../clients/public";
import { ProjectDialog } from "./project-dialog";
import { formatProjectScope } from "./schemas";
const STATUS_PARAM = "status";
const ARCHIVED_PARAM = "archived";
const CF_PREFIX = "cf.";
const CF_MIN_PREFIX = "cf_min.";
const CF_MAX_PREFIX = "cf_max.";
const CF_FROM_PREFIX = "cf_from.";
const CF_TO_PREFIX = "cf_to.";
const MAX_CF_SELECT_VALUES = 20;

function isValidCfNumber(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return false;
  return Number.isFinite(Number(trimmed));
}

function isValidCfDate(raw: string): boolean {
  try {
    return dateOnly(raw.trim()) === raw.trim();
  } catch {
    return false;
  }
}

function readRawCustomParams(params: URLSearchParams): {
  entries: Map<string, string[]>;
  ranges: Map<string, { min?: string[]; max?: string[]; from?: string[]; to?: string[] }>;
  unsupportedKeys: string[];
} {
  const entries = new Map<string, string[]>();
  const ranges = new Map<string, { min?: string[]; max?: string[]; from?: string[]; to?: string[] }>();
  const unsupportedKeys = new Set<string>();
  const recordRange = (
    prefix: string,
    slot: "min" | "max" | "from" | "to",
    key: string,
  ) => {
    const fieldKey = key.slice(prefix.length);
    if (!fieldKey) {
      unsupportedKeys.add(key);
      return;
    }
    const existing = ranges.get(fieldKey) ?? {};
    if (!existing[slot]) {
      existing[slot] = params.getAll(key);
      ranges.set(fieldKey, existing);
    }
  };
  for (const [key] of params.entries()) {
    if (key.startsWith(CF_PREFIX)) {
      const fieldKey = key.slice(CF_PREFIX.length);
      if (!fieldKey) {
        unsupportedKeys.add(key);
      } else if (!entries.has(fieldKey)) {
        entries.set(fieldKey, params.getAll(key));
      }
    } else if (key.startsWith(CF_MIN_PREFIX)) {
      recordRange(CF_MIN_PREFIX, "min", key);
    } else if (key.startsWith(CF_MAX_PREFIX)) {
      recordRange(CF_MAX_PREFIX, "max", key);
    } else if (key.startsWith(CF_FROM_PREFIX)) {
      recordRange(CF_FROM_PREFIX, "from", key);
    } else if (key.startsWith(CF_TO_PREFIX)) {
      recordRange(CF_TO_PREFIX, "to", key);
    } else if (key.startsWith("cf_")) {
      unsupportedKeys.add(key);
    }
  }
  return { entries, ranges, unsupportedKeys: [...unsupportedKeys] };
}
export default function ProjectsPage() {
  const { store } = useAuth();
  const { context, role, organization, modules } = useWorkspace();
  const queryClient = useQueryClient();
  const action = useResourceAction();
  const [params, setParams] = useSearchParams();
  const report = params.get("section") === "report";
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [lifecycle, setLifecycle] = useState<{ project: Project; kind: "archive" | "restore" } | null>(null);
  const showArchived = params.get(ARCHIVED_PARAM) === "1";
  const prefill = useMemo(
    () => ({
      name: params.get("name") ?? "",
      tagline: params.get("tagline") ?? "",
      client_id: params.get("clientId") ?? "",
      client_name: params.get("clientName") ?? "",
      site_address: params.get("siteAddress") ?? "",
      po_number: params.get("poNumber") ?? "",
    }),
    [params],
  );
  const closeEditor = () => {
    setEditing(null);
    if (
      params.has("new") ||
      params.has("name") ||
      params.has("tagline") ||
      params.has("clientId") ||
      params.has("clientName") ||
      params.has("siteAddress") ||
      params.has("poNumber")
    ) {
      const next = new URLSearchParams(params);
      next.delete("new");
      next.delete("name");
      next.delete("tagline");
      next.delete("clientId");
      next.delete("clientName");
      next.delete("siteAddress");
      next.delete("poNumber");
      setParams(next, { replace: true });
    }
  };
  useNewDeepLink(() => setEditing("new"));
  const currency = normalizeCurrency(organization.currency);
  const status = params.get(STATUS_PARAM) ?? "";
  // DataTable clears its search and our filters in the same event; the refs keep the second
  // URL write from restoring a status or archive scope that the first write just removed.
  const statusRef = useRef(status);
  const archivedRef = useRef(showArchived);
  useEffect(() => {
    statusRef.current = status;
    archivedRef.current = showArchived;
  }, [status, showArchived]);
  function writeUrl(
    state: DataTableState,
    nextStatus: string,
    nextArchived: boolean,
  ) {
    statusRef.current = nextStatus;
    archivedRef.current = nextArchived;
    const next = writeTableState(params, state);
    if (nextStatus) next.set(STATUS_PARAM, nextStatus);
    else next.delete(STATUS_PARAM);
    if (nextArchived) next.set(ARCHIVED_PARAM, "1");
    else next.delete(ARCHIVED_PARAM);
    setParams(next, { replace: true });
  }
  const tableState = readTableState(params);
  const [search, setSearch] = useState(tableState.globalFilter);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(tableState.globalFilter), 250);
    return () => window.clearTimeout(timer);
  }, [tableState.globalFilter]);
  const sort = tableState.sorting[0];
  const customFieldDefsQuery = useQuery({
    queryKey: queryKey(context, "custom-fields", "project"),
    queryFn: ({ signal }) =>
      customFieldsApi.list(store.api, context, "project", signal),
    enabled: !report && modules.includes("projects"),
    retry: false,
  });
  const customFieldDefs = useMemo<CustomFieldDefinition[]>(
    () => customFieldDefsQuery.data ?? [],
    [customFieldDefsQuery.data],
  );
  const filterableCustomDefs = useMemo(
    () =>
      customFieldDefs.filter((def) =>
        ["select", "boolean", "number", "date"].includes(def.field_type),
      ),
    [customFieldDefs],
  );
  const {
    entries: rawCfEntries,
    ranges: rawCfRanges,
    unsupportedKeys: unsupportedCfKeys,
  } = useMemo(() => readRawCustomParams(params), [params]);
  const hasAnyCfParams =
    rawCfEntries.size > 0 ||
    rawCfRanges.size > 0 ||
    unsupportedCfKeys.length > 0;
  const cfState = useMemo(() => {
    const valid: Record<string, string[]> = {};
    const validRanges: Record<string, string> = {};
    const validRangePairs = new Map<
      string,
      { def: CustomFieldDefinition; low?: string; high?: string }
    >();
    const unavailable: { rawKeys: string[]; label: string }[] =
      unsupportedCfKeys.map((rawKey) => ({
        rawKeys: [rawKey],
        label: `Filter unavailable: ${rawKey}`,
      }));
    const rangeErrors: string[] = [];
    const waiting = hasAnyCfParams && customFieldDefsQuery.isPending;
    if (!waiting) {
      const defByKey = new Map(
        filterableCustomDefs.map((def) => [def.field_key, def]),
      );
      for (const [fieldKey, values] of rawCfEntries.entries()) {
        const def = defByKey.get(fieldKey);
        if (
          !def ||
          (def.field_type !== "select" && def.field_type !== "boolean")
        ) {
          unavailable.push({
            rawKeys: [`${CF_PREFIX}${fieldKey}`],
            label: `Filter unavailable: ${fieldKey}`,
          });
          continue;
        }
        if (def.field_type === "select") {
          const validOptions =
            values.length > 0 &&
            values.length <= MAX_CF_SELECT_VALUES &&
            values.every((v) => def.options.includes(v));
          if (!validOptions) {
            unavailable.push({
              rawKeys: [`${CF_PREFIX}${fieldKey}`],
              label: `Filter unavailable: ${fieldKey}`,
            });
          } else {
            valid[fieldKey] = [...new Set(values)];
          }
        } else {
          if (
            values.length === 1 &&
            (values[0] === "true" || values[0] === "false")
          ) {
            valid[fieldKey] = values;
          } else {
            unavailable.push({
              rawKeys: [`${CF_PREFIX}${fieldKey}`],
              label: `Filter unavailable: ${fieldKey}`,
            });
          }
        }
      }
      for (const [fieldKey, spec] of rawCfRanges.entries()) {
        const def = defByKey.get(fieldKey);
        const rawKeys = [
          ...(spec.min ? [`${CF_MIN_PREFIX}${fieldKey}`] : []),
          ...(spec.max ? [`${CF_MAX_PREFIX}${fieldKey}`] : []),
          ...(spec.from ? [`${CF_FROM_PREFIX}${fieldKey}`] : []),
          ...(spec.to ? [`${CF_TO_PREFIX}${fieldKey}`] : []),
        ];
        if (!def || (def.field_type !== "number" && def.field_type !== "date")) {
          unavailable.push({
            rawKeys,
            label: `Filter unavailable: ${fieldKey}`,
          });
          continue;
        }
        if (def.field_type === "number") {
          if (spec.from || spec.to) {
            unavailable.push({
              rawKeys,
              label: `Filter unavailable: ${fieldKey}`,
            });
            continue;
          }
          if ((spec.min?.length ?? 0) > 1 || (spec.max?.length ?? 0) > 1) {
            rangeErrors.push(`Duplicate boundary for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          const minRaw = spec.min?.[0]?.trim() ?? "";
          const maxRaw = spec.max?.[0]?.trim() ?? "";
          const minOk = !minRaw || isValidCfNumber(minRaw);
          const maxOk = !maxRaw || isValidCfNumber(maxRaw);
          if (!minOk || !maxOk) {
            rangeErrors.push(`Enter a valid number for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          if (minRaw && maxRaw && Number(minRaw) > Number(maxRaw)) {
            rangeErrors.push(`Minimum cannot be greater than maximum for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          if (minRaw) validRanges[`${CF_MIN_PREFIX}${fieldKey}`] = minRaw;
          if (maxRaw) validRanges[`${CF_MAX_PREFIX}${fieldKey}`] = maxRaw;
          if (minRaw || maxRaw) {
            validRangePairs.set(fieldKey, {
              def,
              low: minRaw || undefined,
              high: maxRaw || undefined,
            });
          }
        } else {
          if (spec.min || spec.max) {
            unavailable.push({
              rawKeys,
              label: `Filter unavailable: ${fieldKey}`,
            });
            continue;
          }
          if ((spec.from?.length ?? 0) > 1 || (spec.to?.length ?? 0) > 1) {
            rangeErrors.push(`Duplicate date boundary for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          const fromRaw = spec.from?.[0]?.trim() ?? "";
          const toRaw = spec.to?.[0]?.trim() ?? "";
          const fromOk = !fromRaw || isValidCfDate(fromRaw);
          const toOk = !toRaw || isValidCfDate(toRaw);
          if (!fromOk || !toOk) {
            rangeErrors.push(`Enter a valid YYYY-MM-DD date for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          if (fromRaw && toRaw && fromRaw > toRaw) {
            rangeErrors.push(`Start date cannot be after end date for "${def.label}".`);
            unavailable.push({ rawKeys, label: `Invalid range: ${def.label}` });
            continue;
          }
          if (fromRaw) validRanges[`${CF_FROM_PREFIX}${fieldKey}`] = fromRaw;
          if (toRaw) validRanges[`${CF_TO_PREFIX}${fieldKey}`] = toRaw;
          if (fromRaw || toRaw) {
            validRangePairs.set(fieldKey, {
              def,
              low: fromRaw || undefined,
              high: toRaw || undefined,
            });
          }
        }
      }
    }
    return { valid, validRanges, validRangePairs, unavailable, rangeErrors, waiting };
  }, [
    customFieldDefsQuery.isPending,
    filterableCustomDefs,
    hasAnyCfParams,
    rawCfEntries,
    rawCfRanges,
    unsupportedCfKeys,
  ]);
  const hasInvalidCf =
    cfState.unavailable.length > 0 || cfState.rangeErrors.length > 0;
  const cfQueryKey = useMemo(
    () =>
      [
        ...Object.entries(cfState.valid)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, vs]) => `${k}=${JSON.stringify(vs)}`),
        ...Object.entries(cfState.validRanges)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`),
      ].join("&"),
    [cfState.valid, cfState.validRanges],
  );
  const query = useQuery({
    enabled: !report && !cfState.waiting && !hasInvalidCf,
    queryKey: queryKey(
      context,
      "projects",
      "page",
      search,
      status,
      showArchived,
      cfQueryKey,
      tableState.pagination.pageIndex,
      tableState.pagination.pageSize,
      sort?.id,
      sort?.desc,
    ),
    queryFn: ({ signal }) =>
      projectsApi.search(
        store.api,
        context,
        {
          q: search,
          status,
          archived: showArchived,
          limit: tableState.pagination.pageSize,
          offset: tableState.pagination.pageIndex * tableState.pagination.pageSize,
          sort: sort?.id ?? "created_at",
          desc: sort?.desc ?? true,
          customFilters: cfState.valid,
          customRanges: cfState.validRanges,
        },
        signal,
      ),
    retry: false,
  });
  const clientIds = [...new Set((query.data?.data ?? []).map((project) => project.client_id).filter((id): id is number => id != null))].sort((a, b) => a - b).join(",");
  const clients = useQuery({
    queryKey: queryKey(context, "clients", "project-page", clientIds),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { ids: clientIds, limit: 100, include_archived: true }, signal),
    enabled: !report && !hasInvalidCf && modules.includes("clients") && !!clientIds,
    retry: false,
  });
  const clientNames = useMemo(
    () =>
      new Map((clients.data?.data ?? []).map((c) => [c.id, clientDisplayName(c)])),
    [clients.data],
  );
  const statuses = useMemo(
    () => [
      ...new Set([
        ...Object.keys(statusRegistry.project ?? {}),
        ...(query.data?.data ?? []).map((p) => p.status),
      ]),
    ],
    [query.data],
  );
  const rows = useMemo(
    () => (hasInvalidCf ? [] : (query.data?.data ?? [])),
    [hasInvalidCf, query.data],
  );
  function setCustomFilter(fieldKey: string, values: string[]) {
    const next = new URLSearchParams(params);
    const paramName = `${CF_PREFIX}${fieldKey}`;
    next.delete(paramName);
    for (const val of values) next.append(paramName, val);
    if (next.has("table.page")) next.set("table.page", "0");
    setParams(next, { replace: true });
  }
  function setCustomRangeParam(paramName: string, value: string) {
    const next = new URLSearchParams(params);
    next.delete(paramName);
    if (value) next.set(paramName, value);
    if (next.has("table.page")) next.set("table.page", "0");
    setParams(next, { replace: true });
  }
  function removeRawKeys(rawKeys: string[]) {
    const next = new URLSearchParams(params);
    for (const rawKey of rawKeys) next.delete(rawKey);
    if (next.has("table.page")) next.set("table.page", "0");
    setParams(next, { replace: true });
  }
  function clearAllProjectFilters(state: DataTableState) {
    statusRef.current = "";
    archivedRef.current = false;
    const next = writeTableState(params, state);
    next.delete(STATUS_PARAM);
    next.delete(ARCHIVED_PARAM);
    for (const key of [...next.keys()]) {
      if (key.startsWith(CF_PREFIX) || key.startsWith("cf_")) next.delete(key);
    }
    setParams(next, { replace: true });
  }
  const customChips: FilterChip[] = [];
  for (const [fieldKey, values] of Object.entries(cfState.valid)) {
    const def = filterableCustomDefs.find((d) => d.field_key === fieldKey);
    if (!def) continue;
    const valueLabel =
      def.field_type === "boolean"
        ? values[0] === "true"
          ? "Yes"
          : "No"
        : values.join(", ");
    customChips.push({
      id: `${CF_PREFIX}${fieldKey}`,
      label: `${def.label}: ${valueLabel}`,
      onRemove: () => setCustomFilter(fieldKey, []),
    });
  }
  for (const [fieldKey, entry] of cfState.validRangePairs.entries()) {
    const { def, low, high } = entry;
    const rangeLabel =
      low && high
        ? `${low} – ${high}`
        : low
          ? def.field_type === "date"
            ? `From ${low}`
            : `≥ ${low}`
          : def.field_type === "date"
            ? `To ${high}`
            : `≤ ${high}`;
    const keys =
      def.field_type === "date"
        ? [`${CF_FROM_PREFIX}${fieldKey}`, `${CF_TO_PREFIX}${fieldKey}`]
        : [`${CF_MIN_PREFIX}${fieldKey}`, `${CF_MAX_PREFIX}${fieldKey}`];
    customChips.push({
      id: `${def.field_type === "date" ? "cf_date" : "cf_num"}.${fieldKey}`,
      label: `${def.label}: ${rangeLabel}`,
      onRemove: () => removeRawKeys(keys),
    });
  }
  for (const item of cfState.unavailable) {
    customChips.push({
      id: item.rawKeys.join(","),
      label: item.label,
      onRemove: () => removeRawKeys(item.rawKeys),
    });
  }
  const chips: FilterChip[] = status
    ? [
        {
          id: STATUS_PARAM,
          label: `Status: ${statusLabel("project", status)}`,
          onRemove: () => writeUrl(tableState, "", archivedRef.current),
        },
      ]
    : [];
  const canClientLink = modules.includes("clients");
  const columns = useMemo<ColumnDef<Project>[]>(
    () => [
      tableTextColumn({
        accessorKey: "name",
        enableHiding: false,
        header: "Project",
        cell: ({ row }) => (
          <Link to={`/org/${context.orgId}/projects/${row.original.id}`}>
            {row.original.name}
          </Link>
        ),
      }),
      tableTextColumn({
        id: "client",
        header: "Client",
        enableSorting: false,
        accessorFn: (project) =>
          project.client_id ? (clientNames.get(project.client_id) ?? "") : "",
        cell: ({ row }) => {
          const clientId = row.original.client_id;
          if (!clientId) return "—";
          const name = clientNames.get(clientId);
          if (!name) return clients.isPending ? "—" : `Client #${clientId}`;
          return canClientLink ? (
            <Link to={`/org/${context.orgId}/clients/${clientId}`}>{name}</Link>
          ) : (
            name
          );
        },
      }),
      tableTextColumn({
        accessorKey: "tagline",
        header: "Scope",
        cell: ({ row }) => {
          const scope = formatProjectScope(row.original.tagline);
          return <span>{scope}</span>;
        },
      }),
      tableTokenColumn({
        accessorKey: "start_date",
        header: "Start date",
        cell: ({ row }) => <DateText value={row.original.start_date} />,
      }),
      tableTokenColumn({
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="project" value={row.original.status} />
        ),
      }),
      tableAmountColumn({
        accessorKey: "contract_value",
        header: "Contract value",
        cell: ({ row }) => (
          <CurrencyAmount
            currency={currency!}
            minor={savedMinor(
              row.original.contract_value_minor,
              row.original.contract_value,
              currency!,
            )}
          />
        ),
      }),
      ...customFieldDefs.map((def): ColumnDef<Project> => {
        const readVal = (project: Project): unknown => {
          const cf = project.meta_json?.custom_fields;
          if (!cf || typeof cf !== "object" || Array.isArray(cf)) return undefined;
          return (cf as Record<string, unknown>)[def.field_key];
        };
        if (def.field_type === "number") {
          return tableAmountColumn({
            id: `custom:${def.field_key}`,
            header: def.label,
            enableSorting: false,
            enableGlobalFilter: false,
            cell: ({ row }) => {
              const raw = readVal(row.original);
              return typeof raw === "number" && Number.isFinite(raw) ? (
                <span>{formatNumber(raw)}</span>
              ) : (
                <span className="data-table-empty-value">—</span>
              );
            },
          });
        }
        return tableTextColumn({
          id: `custom:${def.field_key}`,
          header: def.label,
          enableSorting: false,
          enableGlobalFilter: false,
          cell: ({ row }) => {
            const raw = readVal(row.original);
            if (raw === undefined || raw === null || raw === "") {
              return <span className="data-table-empty-value">—</span>;
            }
            if (def.field_type === "boolean") {
              return typeof raw === "boolean" ? (
                <span>{raw ? "Yes" : "No"}</span>
              ) : (
                <span className="data-table-empty-value">—</span>
              );
            }
            if (def.field_type === "date" && typeof raw === "string") {
              return <DateText value={raw} />;
            }
            const text = String(raw);
            return <span>{text}</span>;
          },
        });
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => (
            <RowActions
              subject={row.original.name}
              primary={
                role !== "viewer" && !row.original.archived_at
                  ? {
                      label: "Edit",
                      onSelect: () => setEditing(row.original),
                    }
                  : undefined
              }
              items={
                canManage(role)
                  ? [
                      ...(row.original.archived_at ? [{
                        label: "Restore project",
                        onSelect: () => setLifecycle({ project: row.original, kind: "restore" }),
                      }, {
                        label: "Delete project",
                        icon: <Trash2 />,
                        destructive: true,
                        onSelect: () => setDeleting(row.original),
                      }] : [{ label: "Archive project", onSelect: () => setLifecycle({ project: row.original, kind: "archive" }) }]),
                    ]
                  : []
              }
            />
          ),
        },
        "actions",
      ),
    ],
    [
      currency,
      context.orgId,
      role,
      clientNames,
      clients.isPending,
      canClientLink,
      customFieldDefs,
    ],
  );
  if (!currency)
    return (
      <InlineAlert tone="error">
        Organization currency is not recognized. Review saved preferences before
        displaying amounts.
      </InlineAlert>
    );
  if (report) return (
    <ModuleReportPage title="Project financial report">
      <PortfolioProfitability />
    </ModuleReportPage>
  );
  const newProject =
    role !== "viewer" ? (
      <Button onClick={() => setEditing("new")}>
        <Plus aria-hidden="true" />
        New project
      </Button>
    ) : undefined;
  return (
    <ListPage
      operational
      title="Projects"
      description="Track contracts, sites, milestones and billing for every client project."
      filters={
        <ListHeader
          icon={<FolderKanban />}
          objectLabel="Contracts and sites"
          title="All projects"
          primaryAction={newProject}
        />
      }
    >
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {hasInvalidCf && (
        <div className="mb-3">
          <InlineAlert tone="warning">
            {cfState.rangeErrors.length > 0
              ? cfState.rangeErrors.join(" ")
              : "One or more custom-field filters are unavailable."}{" "}
            Correct or remove the highlighted filter chip to view matching projects.
          </InlineAlert>
        </div>
      )}
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "projects.list" }}
        defaultColumnVisibility={{ tagline: false }}
        customFields={{
          entityLabel: "Project",
          canCreate: canManage(role),
          onCreate: async (input) => {
            const created = await customFieldsApi.create(store.api, context, {
              entity_type: "project",
              ...input,
            });
            await queryClient.invalidateQueries({
              queryKey: queryKey(context, "custom-fields", "project"),
            });
            return {
              columnId: `custom:${created.field_key}`,
              label: created.label,
            };
          },
        }}
        filterChips={[
          ...chips,
          ...(showArchived
            ? [
                {
                  id: "archived",
                  label: "Archived records",
                  onRemove: () =>
                    writeUrl(
                      {
                        ...tableState,
                        pagination: { ...tableState.pagination, pageIndex: 0 },
                      },
                      statusRef.current,
                      false,
                    ),
                },
              ]
            : []),
          ...customChips,
        ]}
        mode="server"
        rowCount={hasInvalidCf ? 0 : (query.data?.total ?? 0)}
        label="Projects"
        itemLabel={["project", "projects"]}
        resultCount
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id)}
        state={tableState}
        onStateChange={(state) =>
          writeUrl(state, statusRef.current, archivedRef.current)
        }
        loading={
          !hasInvalidCf &&
          (cfState.waiting ||
            query.isPending ||
            (modules.includes("clients") && !!clientIds && clients.isPending))
        }
        error={
          !hasInvalidCf && query.isError ? safeMessage(query.error) : undefined
        }
        onRetry={() => void query.refetch()}
        isFiltered={status !== "" || showArchived || hasAnyCfParams}
        onClearAllFilters={clearAllProjectFilters}
        emptyTitle={
          hasInvalidCf
            ? "Remove unavailable filter to view projects"
            : showArchived
              ? "No archived projects"
              : "No projects yet"
        }
        emptyDescription={
          hasInvalidCf
            ? "Remove the unavailable custom-field filter above to load matching projects."
            : showArchived
              ? "Archived projects will appear here."
              : "Create a project to track its contract, milestones and expenses."
        }
        emptyAction={hasInvalidCf || showArchived ? undefined : newProject}
        filters={
          <FilterField label="Status">
            <Select
              value={status}
              onChange={(event) =>
                writeUrl(
                  {
                    ...tableState,
                    pagination: { ...tableState.pagination, pageIndex: 0 },
                  },
                  event.target.value,
                  archivedRef.current,
                )
              }
            >
              <option value="">All statuses</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {statusLabel("project", value)}
                </option>
              ))}
            </Select>
          </FilterField>
        }
        filterPanel={
          <FilterField label="View">
            <Select
              value={showArchived ? "archived" : "active"}
              onChange={(event) =>
                writeUrl(
                  {
                    ...tableState,
                    pagination: { ...tableState.pagination, pageIndex: 0 },
                  },
                  statusRef.current,
                  event.target.value === "archived",
                )
              }
            >
              <option value="active">Active projects</option>
              <option value="archived">Archived projects</option>
            </Select>
          </FilterField>
        }
        advancedFilters={
          filterableCustomDefs.length > 0
            ? filterableCustomDefs.map((def) => {
                if (def.field_type === "boolean") {
                  return (
                    <FilterField key={def.field_key} label={def.label}>
                      <Select
                        aria-label={def.label}
                        value={cfState.valid[def.field_key]?.[0] ?? ""}
                        onChange={(event) => {
                          const val = event.target.value;
                          setCustomFilter(def.field_key, val ? [val] : []);
                        }}
                      >
                        <option value="">Any</option>
                        <option value="true">Yes</option>
                        <option value="false">No</option>
                      </Select>
                    </FilterField>
                  );
                }
                if (def.field_type === "number") {
                  const minRaw = rawCfRanges.get(def.field_key)?.min?.[0] ?? "";
                  const maxRaw = rawCfRanges.get(def.field_key)?.max?.[0] ?? "";
                  return (
                    <fieldset
                      key={def.field_key}
                      className="flex flex-col gap-2"
                    >
                      <legend className="text-xs font-medium text-muted">
                        {def.label}
                      </legend>
                      <div className="grid grid-cols-2 gap-2">
                        <FilterField label="Min">
                          <Input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${def.label} minimum`}
                            value={minRaw}
                            onChange={(event) =>
                              setCustomRangeParam(
                                `${CF_MIN_PREFIX}${def.field_key}`,
                                event.target.value,
                              )
                            }
                          />
                        </FilterField>
                        <FilterField label="Max">
                          <Input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${def.label} maximum`}
                            value={maxRaw}
                            onChange={(event) =>
                              setCustomRangeParam(
                                `${CF_MAX_PREFIX}${def.field_key}`,
                                event.target.value,
                              )
                            }
                          />
                        </FilterField>
                      </div>
                    </fieldset>
                  );
                }
                if (def.field_type === "date") {
                  const fromRaw =
                    rawCfRanges.get(def.field_key)?.from?.[0] ?? "";
                  const toRaw = rawCfRanges.get(def.field_key)?.to?.[0] ?? "";
                  return (
                    <fieldset
                      key={def.field_key}
                      className="flex flex-col gap-2"
                    >
                      <legend className="text-xs font-medium text-muted">
                        {def.label}
                      </legend>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <FilterField label="From">
                          <DateField
                            aria-label={`${def.label} from`}
                            value={fromRaw}
                            onValueChange={(value) =>
                              setCustomRangeParam(
                                `${CF_FROM_PREFIX}${def.field_key}`,
                                value,
                              )
                            }
                          />
                        </FilterField>
                        <FilterField label="To">
                          <DateField
                            aria-label={`${def.label} to`}
                            value={toRaw}
                            onValueChange={(value) =>
                              setCustomRangeParam(
                                `${CF_TO_PREFIX}${def.field_key}`,
                                value,
                              )
                            }
                          />
                        </FilterField>
                      </div>
                    </fieldset>
                  );
                }
                return (
                  <fieldset
                    key={def.field_key}
                    className="flex flex-col gap-1"
                  >
                    <legend className="text-xs font-medium text-muted">
                      {def.label}
                    </legend>
                    <div className="flex flex-wrap gap-1.5">
                      {def.options.map((option) => {
                        const selected =
                          cfState.valid[def.field_key]?.includes(option) ??
                          false;
                        return (
                          <Button
                            key={option}
                            type="button"
                            size="sm"
                            variant={selected ? "primary" : "secondary"}
                            aria-pressed={selected}
                            onClick={() => {
                              const current =
                                cfState.valid[def.field_key] ?? [];
                              const next = selected
                                ? current.filter((item) => item !== option)
                                : [...current, option];
                              setCustomFilter(def.field_key, next);
                            }}
                          >
                            {option}
                          </Button>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              })
            : undefined
        }
        advancedFiltersActive={
          Object.keys(cfState.valid).length > 0 ||
          cfState.validRangePairs.size > 0
        }
      />
      {editing && (
        <ProjectDialog
          current={editing === "new" ? undefined : editing}
          prefill={editing === "new" ? prefill : undefined}
          close={closeEditor}
        />
      )}
      {lifecycle && (
        <ConfirmDialog open title={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} project`}
          description={lifecycle.kind === "archive" ? `Archive ${lifecycle.project.name}? Its history remains available.` : `Restore ${lifecycle.project.name}?`}
          confirmLabel={lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"}
          onOpenChange={(open) => { if (!open) setLifecycle(null); }}
          onConfirm={async () => {
            let failure = "";
            const ok = await action.run(async () => {
              try { await projectsApi[lifecycle.kind](store.api, context, lifecycle.project.id); }
              catch (error) { failure = safeMessage(error); throw error; }
            }, ["projects"], "Project updated.");
            if (!ok) throw new Error(failure || "The project could not be updated.");
            setLifecycle(null);
          }} />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete project"
          description={`Permanently delete ${deleting.name}? Projects with linked records cannot be deleted.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            let failure = "";
            const ok = await action.run(
              async () => {
                try {
                  await projectsApi.remove(store.api, context, deleting.id);
                } catch (error) {
                  failure = safeMessage(error);
                  throw error;
                }
              },
              ["projects"],
              "Project deleted.",
            );
            if (!ok)
              throw new Error(failure || "Project could not be deleted.");
            setDeleting(null);
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}
