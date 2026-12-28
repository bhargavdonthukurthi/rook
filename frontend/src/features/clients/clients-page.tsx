import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { queryKey } from "../../auth/session";
import { Building2, FilePlus, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  DataTable,
  FilterField,
  ListHeader,
  RowActions,
  Select,
  StatusBadge,
  readTableState,
  statusLabel,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type FilterChip,
  type RowActionItem,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useResourceAction } from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import type { Client } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import {
  canEditRecords,
  canManage,
  canReadBackOffice,
} from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { ClientDialog } from "./client-dialog";
import { clientDisplayName, clientStatuses } from "./schemas";
/** URL parameter that carries the status filter next to the shared `table.*` state. */
const STATUS_PARAM = "status";
function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">Not set</span>
    </>
  );
}
export default function ClientsPage() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const failure = useRef("");
  const action = useResourceAction((error) => {
    failure.current = safeMessage(error);
  });
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Client | "new" | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);
  const [lifecycle, setLifecycle] = useState<{client: Client; kind: "archive" | "restore"} | null>(null);
  const ARCHIVED_PARAM = "archived";
  const showArchived = params.get(ARCHIVED_PARAM) === "1";
  useNewDeepLink(() => setEditing("new"));
  const base = `/org/${context.orgId}`;
  const status = params.get(STATUS_PARAM) ?? "";
  const tableState = readTableState(params);
  const [search, setSearch] = useState(tableState.globalFilter);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(tableState.globalFilter), 250);
    return () => window.clearTimeout(timer);
  }, [tableState.globalFilter]);
  const sort = tableState.sorting[0];
  const query = useQuery({
    queryKey: queryKey(context, "clients", "page", search, status, showArchived, tableState.pagination.pageIndex, tableState.pagination.pageSize, sort?.id, sort?.desc),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { q: search, status, archived: showArchived, limit: tableState.pagination.pageSize, offset: tableState.pagination.pageIndex * tableState.pagination.pageSize, sort: sort?.id ?? "created_at", desc: sort?.desc ?? true }, signal),
    retry: false,
  });
  const clients = useMemo(() => query.data?.data ?? [], [query.data]);
  const rows = useMemo(
    () => clients,
    [clients],
  );
  const statusOptions = useMemo(() => {
    const values: string[] = [...clientStatuses];
    for (const c of clients)
      if (!values.includes(c.status)) values.push(c.status);
    if (status && !values.includes(status)) values.push(status);
    return values;
  }, [clients, status]);
  // DataTable resets its search and our filters in one click ("Clear filters"); both write the
  // URL from this render's params, so the newest values are kept here and re-applied to each write.
  const latestStatus = useRef(status);
  const latestArchived = useRef(showArchived);
  useEffect(() => {
    latestStatus.current = status;
    latestArchived.current = showArchived;
  }, [status, showArchived]);
  function withFilters(
    updated: URLSearchParams,
    nextStatus: string,
    nextArchived: boolean,
  ) {
    if (nextStatus) updated.set(STATUS_PARAM, nextStatus);
    else updated.delete(STATUS_PARAM);
    if (nextArchived) updated.set(ARCHIVED_PARAM, "1");
    else updated.delete(ARCHIVED_PARAM);
    return updated;
  }
  function changeStatus(next: string) {
    latestStatus.current = next;
    const updated = withFilters(
      new URLSearchParams(params),
      next,
      latestArchived.current,
    );
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  function changeArchived(next: boolean) {
    latestArchived.current = next;
    const updated = withFilters(
      new URLSearchParams(params),
      latestStatus.current,
      next,
    );
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  const chips: FilterChip[] = status
    ? [
        {
          id: STATUS_PARAM,
          label: `Status: ${statusLabel("client", status)}`,
          onRemove: () => changeStatus(""),
        },
      ]
    : [];
  const canEdit = canEditRecords(role);
  const columns = useMemo<ColumnDef<Client>[]>(
    () => [
      tableTextColumn({
        id: "name",
        enableHiding: false,
        accessorFn: clientDisplayName,
        header: "Client",
        // A cashier reads the list; a customer's record (documents, projects) is closed to them.
        cell: ({ row }) =>
          canReadBackOffice(role) ? (
            <Link to={`${base}/clients/${row.original.id}`}>
              {clientDisplayName(row.original)}
            </Link>
          ) : (
            clientDisplayName(row.original)
          ),
      }),
      tableTextColumn({
        accessorKey: "contact_name",
        header: "Contact",
        cell: ({ getValue }) => getValue<string>() || <Unset />,
      }),
      tableTextColumn({
        accessorKey: "email",
        header: "Email",
        cell: ({ getValue }) => getValue<string>() || <Unset />,
      }),
      tableTokenColumn({
        accessorKey: "phone",
        header: "Phone",
        cell: ({ getValue }) => getValue<string>() || <Unset />,
      }),
      tableTokenColumn({
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="client" value={row.original.status} />
        ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const client = row.original;
            const items: RowActionItem[] = [];
            if (canEdit && !client.archived_at && modules.includes("invoices"))
              items.push({
                label: "New invoice",
                icon: <FilePlus />,
                href: `${base}/invoices/new?clientId=${client.id}`,
              });
            // The walk-in customer is a system customer the server never deletes (409), so it gets no Delete action.
            if (canManage(role) && client.meta_json.walk_in !== true) {
              items.push({ label: client.archived_at ? "Restore" : "Archive", onSelect: () => setLifecycle({ client, kind: client.archived_at ? "restore" : "archive" }) });
              if (client.archived_at) items.push({
                label: "Delete",
                icon: <Trash2 />,
                destructive: true,
                // Open the confirmation after the modal kebab menu has fully closed; opening a
                // dialog in the same tick leaves `pointer-events: none` on the body (Radix).
                onSelect: () => window.setTimeout(() => setDeleting(client), 0),
              });
            }
            if (!canEdit && items.length === 0) return null;
            return (
              <RowActions
                subject={clientDisplayName(client)}
                primary={
                  canEdit && !client.archived_at
                    ? {
                        label: "Edit",
                        icon: <Pencil />,
                        onSelect: () => setEditing(client),
                      }
                    : undefined
                }
                items={items}
              />
            );
          },
        },
        "actions",
      ),
    ],
    [base, role, modules, canEdit],
  );
  const addClient = canEdit ? (
    <Button onClick={() => setEditing("new")}>
      <Plus aria-hidden="true" />
      Add client
    </Button>
  ) : undefined;
  return (
    <ListPage
      operational
      title="Clients"
      description="Manage client profiles, contact information, billing terms, and linked projects."
      filters={
        <ListHeader
          icon={<Building2 />}
          objectLabel="Clients"
          title="All clients"
          primaryAction={addClient}
        />
      }
    >
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "clients.list" }}
        filterChips={[
          ...chips,
          ...(showArchived
            ? [
                {
                  id: "archived",
                  label: "Archived records",
                  onRemove: () => changeArchived(false),
                },
              ]
            : []),
        ]}
        mode="server"
        rowCount={query.data?.total ?? 0}
        label="Clients"
        itemLabel={["client", "clients"]}
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id)}
        state={tableState}
        onStateChange={(state) =>
          setParams(
            withFilters(
              writeTableState(params, state),
              latestStatus.current,
              latestArchived.current,
            ),
            { replace: true },
          )
        }
        filters={
          <FilterField label="Status">
            <Select
              value={status}
              onChange={(event) => changeStatus(event.target.value)}
            >
              <option value="">All statuses</option>
              {statusOptions.map((value) => (
                <option key={value} value={value}>
                  {statusLabel("client", value)}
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
                changeArchived(event.target.value === "archived")
              }
            >
              <option value="active">Active clients</option>
              <option value="archived">Archived clients</option>
            </Select>
          </FilterField>
        }
        isFiltered={status !== "" || showArchived}
        onClearAllFilters={(next) => {
          latestStatus.current = "";
          latestArchived.current = false;
          setParams(withFilters(writeTableState(params, next), "", false), {
            replace: true,
          });
        }}
        resultCount
        emptyTitle="No clients yet"
        emptyDescription={
          canEdit
            ? "Add a client to link projects, quotes and invoices to them."
            : "Clients will appear here when they are added."
        }
        emptyAction={addClient}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {editing && (
        <ClientDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}
      {lifecycle && <ConfirmDialog open title={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} client`} description={lifecycle.kind === "archive" ? `Archive ${clientDisplayName(lifecycle.client)}? Existing records remain available.` : `Restore ${clientDisplayName(lifecycle.client)}?`} confirmLabel={lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { const ok = await action.run(() => clientsApi[lifecycle.kind](store.api, context, lifecycle.client.id), ["clients"], "Client updated."); if (!ok) throw new Error(failure.current || "Client could not be updated."); setLifecycle(null); }} />}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete client"
          description={`Delete ${clientDisplayName(deleting)}? Linked records may prevent deletion.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            failure.current = "";
            const deleted = await action.run(
              () => clientsApi.remove(store.api, context, deleting.id),
              ["clients"],
              "Client deleted.",
            );
            // ConfirmDialog keeps itself open and shows this message.
            if (!deleted)
              throw new Error(
                failure.current || "The client could not be deleted.",
              );
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}
