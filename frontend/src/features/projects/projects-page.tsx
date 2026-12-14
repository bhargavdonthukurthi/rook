import { PortfolioProfitability } from "../billing/public";
import { useState, useMemo, useRef, useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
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
import {
  useClients,
  useProjects,
  useResourceAction,
} from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import type { Project } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { normalizeCurrency } from "../../domain/money";
import { savedMinor } from "../clients/public";
import { clientDisplayName } from "../clients/public";
import { ProjectDialog } from "./project-dialog";
import { ExportButton } from "../exports/public";
import { formatProjectScope } from "./schemas";
const STATUS_PARAM = "status";
export default function ProjectsPage() {
  const { store } = useAuth();
  const { context, role, organization, modules } = useWorkspace();
  const query = useProjects(true, undefined, true);
  const clients = useClients(modules.includes("clients"), true);
  const action = useResourceAction();
  const [params, setParams] = useSearchParams();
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
  const clientNames = useMemo(
    () =>
      new Map((clients.data ?? []).map((c) => [c.id, clientDisplayName(c)])),
    [clients.data],
  );
  const statuses = useMemo(
    () => [
      ...new Set([
        ...Object.keys(statusRegistry.project ?? {}),
        ...(query.data ?? []).map((p) => p.status),
      ]),
    ],
    [query.data],
  );
  const rows = useMemo(
    () =>
      (query.data ?? []).filter(
        (project) => Boolean(project.archived_at) === showArchived && (!status || project.status === status),
      ),
    [query.data, status, showArchived],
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
        cell: ({ row }) => formatProjectScope(row.original.tagline),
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
    ],
  );
  if (!currency)
    return (
      <InlineAlert tone="error">
        Organization currency is not recognized. Review saved preferences before
        displaying amounts.
      </InlineAlert>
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
      title="Projects"
      description="Track contracts, sites, milestones and billing for every client project."
      filters={
        <ListHeader
          icon={<FolderKanban />}
          objectLabel="Contracts and sites"
          title="All projects"
          actions={
            <ExportButton
              spec={{ route: "projects/export", name: "projects" }}
            />
          }
          primaryAction={newProject}
          chips={chips}
          onClearChips={() => writeUrl(tableState, "")}
        />
      }
    >
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      <DataTable
        mode="client"
        label="Projects"
        itemLabel={["project", "projects"]}
        resultCount
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id)}
        state={tableState}
        onStateChange={(state) => writeUrl(state, statusRef.current)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        isFiltered={status !== "" || showArchived}
        onResetFilters={() => { setShowArchived(false); writeUrl(tableState, ""); }}
        emptyTitle={showArchived ? "No archived projects" : "No projects yet"}
        emptyDescription={showArchived ? "Archived projects will appear here." : "Create a project to track its contract, milestones and expenses."}
        emptyAction={showArchived ? undefined : newProject}
        filters={
          <>
          <FilterField label="View">
            <Select value={showArchived ? "archived" : "active"} onChange={(event) => setShowArchived(event.target.value === "archived")}>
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
      <PortfolioProfitability />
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
