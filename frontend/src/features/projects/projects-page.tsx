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
  DateText,
  ConfirmDialog,
  FilterField,
  InlineAlert,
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
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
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
import { normalizeCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { savedMinor } from "../clients/public";
import { clientDisplayName } from "../clients/public";
import { ProjectDialog } from "./project-dialog";
import { ExportButton } from "../exports/public";
import { formatProjectScope } from "./schemas";
const STATUS_PARAM = "status";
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
  const [showArchived, setShowArchived] = useState(false);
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
  // DataTable clears its search and our status filter in the same event; the ref keeps the second
  // URL write from restoring a status that the first write just removed.
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  function writeUrl(state: DataTableState, nextStatus: string) {
    statusRef.current = nextStatus;
    const next = writeTableState(params, state);
    if (nextStatus) next.set(STATUS_PARAM, nextStatus);
    else next.delete(STATUS_PARAM);
    setParams(next, { replace: true });
  }
  const tableState = readTableState(params);
  const [search, setSearch] = useState(tableState.globalFilter);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(tableState.globalFilter), 250);
    return () => window.clearTimeout(timer);
  }, [tableState.globalFilter]);
  const sort = tableState.sorting[0];
  const query = useQuery({
    enabled: !report,
    queryKey: queryKey(context, "projects", "page", search, status, showArchived, tableState.pagination.pageIndex, tableState.pagination.pageSize, sort?.id, sort?.desc),
    queryFn: ({ signal }) => projectsApi.search(store.api, context, { q: search, status, archived: showArchived, limit: tableState.pagination.pageSize, offset: tableState.pagination.pageIndex * tableState.pagination.pageSize, sort: sort?.id ?? "created_at", desc: sort?.desc ?? true }, signal),
    retry: false,
  });
  const clientIds = [...new Set((query.data?.data ?? []).map((project) => project.client_id).filter((id): id is number => id != null))].sort((a, b) => a - b).join(",");
  const clients = useQuery({
    queryKey: queryKey(context, "clients", "project-page", clientIds),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { ids: clientIds, limit: 100, include_archived: true }, signal),
    enabled: !report && modules.includes("clients") && !!clientIds,
    retry: false,
  });
  const clientNames = useMemo(
    () =>
      new Map((clients.data?.data ?? []).map((c) => [c.id, clientDisplayName(c)])),
    [clients.data],
  );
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
    () =>
      query.data?.data ?? [],
    [query.data],
  );
  const chips: FilterChip[] = status
    ? [
        {
          id: STATUS_PARAM,
          label: `Status: ${statusLabel("project", status)}`,
          onRemove: () => writeUrl(tableState, ""),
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
          return (
            <span className="data-table-truncate" title={scope}>
              {scope}
            </span>
          );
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
            return (
              <span className="data-table-truncate" title={text}>
                {text}
              </span>
            );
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
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <ModuleReportLink />
              <ExportButton
                spec={{ route: "projects/export", name: "projects" }}
              />
            </div>
          }
          primaryAction={newProject}
        />
      }
    >
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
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
        filterChips={[...chips, ...(showArchived ? [{ id: "archived", label: "Archived records", onRemove: () => setShowArchived(false) }] : [])]}
        mode="server"
        rowCount={query.data?.total ?? 0}
        label="Projects"
        itemLabel={["project", "projects"]}
        resultCount
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id)}
        state={tableState}
        onStateChange={(state) => writeUrl(state, statusRef.current)}
        loading={query.isPending || (modules.includes("clients") && !!clientIds && clients.isPending)}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        isFiltered={status !== "" || showArchived}
        onClearAllFilters={(next) => { setShowArchived(false); writeUrl(next, ""); }}
        emptyTitle={showArchived ? "No archived projects" : "No projects yet"}
        emptyDescription={showArchived ? "Archived projects will appear here." : "Create a project to track its contract, milestones and expenses."}
        emptyAction={showArchived ? undefined : newProject}
        filters={
          <>
          <FilterField label="View">
            <Select value={showArchived ? "archived" : "active"} onChange={(event) => { setShowArchived(event.target.value === "archived"); writeUrl({ ...tableState, pagination: { ...tableState.pagination, pageIndex: 0 } }, status); }}>
              <option value="active">Active projects</option>
              <option value="archived">Archived projects</option>
            </Select>
          </FilterField>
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
          </>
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
