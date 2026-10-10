import { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useClients, useResourceAction } from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import type { Client } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { ClientDialog } from "./client-dialog";
import { clientDisplayName } from "./schemas";
export default function ClientsPage() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const query = useClients();
  const action = useResourceAction();
  const [editing, setEditing] = useState<Client | "new" | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);
  const base = `/org/${context.orgId}`;
  const columns = useMemo<ColumnDef<Client>[]>(
    () => [
      {
        id: "name",
        accessorFn: clientDisplayName,
        header: "Client",
        cell: ({ row }) => (
          <Link to={`${base}/clients/${row.original.id}`}>
            {clientDisplayName(row.original)}
          </Link>
        ),
      },
      { accessorKey: "contact_name", header: "Contact" },
      { accessorKey: "email", header: "Email" },
      { accessorKey: "phone", header: "Phone" },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="client" value={row.original.status} />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="page-actions">
            {role !== "viewer" && (
              <Button variant="ghost" onClick={() => setEditing(row.original)}>
                Edit client
              </Button>
            )}
            {role !== "viewer" && modules.includes("invoices") && (
              <Link to={`${base}/invoices/new?clientId=${row.original.id}`}>
                New invoice
              </Link>
            )}
            {canManage(role) && (
              <Button variant="ghost" onClick={() => setDeleting(row.original)}>
                Delete client
              </Button>
            )}
          </div>
        ),
      },
    ],
    [base, role, modules],
  );
  return (
    <ListPage
      title="Clients"
      actions={
        role !== "viewer" && (
          <Button onClick={() => setEditing("new")}>Add client</Button>
        )
      }
    >
      <DataTable
        mode="client"
        label="Clients"
        data={query.data ?? []}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {editing && (
        <ClientDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}{" "}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete client"
          description={`Delete ${deleting.name}? Linked records may prevent deletion.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            if (
              !(await action.run(
                () => clientsApi.remove(store.api, context, deleting.id),
                ["clients"],
                "Client deleted.",
              ))
            )
              throw Error("delete failed");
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
